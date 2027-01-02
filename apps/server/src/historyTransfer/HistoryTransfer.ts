import {
  type HistoryExportInput,
  type HistoryImportInput,
  type HistoryImportPreview,
  HistoryTransferError,
  type HistoryTransferJob,
  type HistoryTransferStatus,
} from "@t3tools/contracts/historyTransfer";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import * as HistoryExporter from "./HistoryExporter.ts";
import * as HistoryImporter from "./HistoryImporter.ts";

const PROGRESS_INTERVAL = "250 millis";

const isHistoryTransferError = Schema.is(HistoryTransferError);

/**
 * Runs one export or import at a time for this server. A transfer belongs to the server, not to
 * the client that started it, so closing a window or losing a connection does not stop it.
 */
export class HistoryTransfer extends Context.Service<
  HistoryTransfer,
  {
    readonly preview: (
      input: HistoryImportInput,
    ) => Effect.Effect<HistoryImportPreview, HistoryTransferError>;
    readonly startExport: (
      input: HistoryExportInput,
    ) => Effect.Effect<HistoryTransferJob, HistoryTransferError>;
    readonly startImport: (
      input: HistoryImportInput,
    ) => Effect.Effect<HistoryTransferJob, HistoryTransferError>;
    /** Runs an import that gets its folders by itself, such as from a storage device. */
    readonly startImportWork: (
      path: string,
      purpose: NonNullable<HistoryTransferJob["purpose"]>,
      work: (
        onProgress: (
          progress: HistoryImporter.HistoryImportProgress & Pick<HistoryTransferJob, "progress">,
        ) => Effect.Effect<void>,
      ) => Effect.Effect<void, HistoryTransferError>,
    ) => Effect.Effect<HistoryTransferJob, HistoryTransferError>;
    /** Stops the running transfer and waits until nothing half-written is left. */
    readonly cancel: Effect.Effect<HistoryTransferStatus>;
    readonly status: Effect.Effect<HistoryTransferStatus>;
    /** The current status, then each change. */
    readonly changes: Stream.Stream<HistoryTransferStatus>;
  }
>()("t3/historyTransfer/HistoryTransfer") {}

const make = Effect.gen(function* () {
  const exporter = yield* HistoryExporter.HistoryExporter;
  const importer = yield* HistoryImporter.HistoryImporter;
  const random = yield* SecureRandom.SecureRandom;
  const scope: Scope.Scope = yield* Effect.scope;
  const current = yield* SubscriptionRef.make<HistoryTransferStatus>({ job: null });
  const running = yield* Ref.make<Fiber.Fiber<void> | null>(null);
  const starting = yield* Semaphore.make(1);

  const update = (change: Partial<HistoryTransferJob>) =>
    SubscriptionRef.update(current, ({ job }) => ({
      job: job === null ? null : { ...job, ...change },
    }));

  const start = Effect.fn("HistoryTransfer.start")(function* (
    kind: HistoryTransferJob["kind"],
    path: string,
    work: Effect.Effect<Partial<HistoryTransferJob>, HistoryTransferError>,
    purpose?: HistoryTransferJob["purpose"],
  ) {
    const { job: previous } = yield* SubscriptionRef.get(current);
    if (previous?.status === "running") {
      return yield* new HistoryTransferError({
        reason: "busy",
        detail: `An ${previous.kind} is already running. Wait for it, or stop it first.`,
      });
    }
    const job: HistoryTransferJob = {
      id: yield* random.uuidV4().pipe(Effect.orDie),
      kind,
      ...(purpose === undefined ? {} : { purpose }),
      path,
      status: "running",
      phase: "preparing",
      threadsDone: 0,
      threadsTotal: 0,
      attachmentsCopied: 0,
      existingThreads: 0,
      updatedThreads: 0,
      updatedGroups: 0,
      caughtUpThreads: 0,
      behindThreads: [],
      behindThreadCount: 0,
      projectsCreated: 0,
      scheduledTasks: 0,
      scheduledTasksSkipped: 0,
      failedThreads: [],
      failedThreadCount: 0,
      error: null,
      startedAt: DateTime.formatIso(yield* DateTime.now),
      finishedAt: null,
    };
    yield* SubscriptionRef.set(current, { job });
    const fiber = yield* work.pipe(
      Effect.onExit((exit) =>
        Effect.gen(function* () {
          const finishedAt = DateTime.formatIso(yield* DateTime.now);
          if (Exit.isSuccess(exit)) {
            return yield* update({ ...exit.value, status: "completed", finishedAt });
          }
          if (Cause.hasInterrupts(exit.cause)) {
            return yield* update({ status: "cancelled", finishedAt });
          }
          const error = Cause.squash(exit.cause);
          yield* Effect.logWarning("history transfer failed", { kind, cause: exit.cause });
          yield* update({
            status: "failed",
            error: isHistoryTransferError(error) ? error.detail : `The ${kind} failed.`,
            finishedAt,
          });
        }),
      ),
      Effect.ignoreCause,
      Effect.forkIn(scope),
    );
    yield* Ref.set(running, fiber);
    return job;
  }, starting.withPermit);

  yield* importer.recover.pipe(
    Effect.catch((error) =>
      Effect.logWarning("could not clear up a stopped history import", { cause: error }),
    ),
  );

  const startExport: HistoryTransfer["Service"]["startExport"] = Effect.fn(
    "HistoryTransfer.startExport",
  )((input) =>
    start(
      "export",
      input.destination,
      exporter
        .export(input, (progress) =>
          progress.phase === "threads"
            ? update({ phase: "threads", threadsDone: progress.done, threadsTotal: progress.total })
            : progress.phase === "attachments"
              ? update({ phase: "attachments", attachmentsCopied: progress.copied })
              : update({ phase: "finishing" }),
        )
        .pipe(
          Effect.map(({ path, manifest: { counts } }) => ({
            path,
            threadsDone: counts.threads,
            threadsTotal: counts.threads,
            scheduledTasks: counts.scheduledTasks,
          })),
        ),
    ),
  );

  const startImport: HistoryTransfer["Service"]["startImport"] = Effect.fn(
    "HistoryTransfer.startImport",
  )((input) => start("import", input.source, Effect.as(importer.import(input, update), {})));

  const startImportWork: HistoryTransfer["Service"]["startImportWork"] = Effect.fn(
    "HistoryTransfer.startImportWork",
  )((path, purpose, work) => start("import", path, Effect.as(work(update), {}), purpose));

  return HistoryTransfer.of({
    preview: importer.preview,
    startExport,
    startImport,
    startImportWork,
    cancel: Ref.getAndSet(running, null).pipe(
      Effect.flatMap((fiber) => (fiber === null ? Effect.void : Fiber.interrupt(fiber))),
      Effect.andThen(SubscriptionRef.get(current)),
      Effect.withSpan("HistoryTransfer.cancel"),
    ),
    status: SubscriptionRef.get(current),
    // Thousands of threads go by; a client only needs to see where it is now.
    changes: SubscriptionRef.changes(current).pipe(
      Stream.buffer({ capacity: 1, strategy: "sliding" }),
      Stream.schedule(Schedule.spaced(PROGRESS_INTERVAL)),
    ),
  });
});

export const layer = Layer.effect(HistoryTransfer, make).pipe(
  Layer.provide(Layer.merge(HistoryExporter.layer, HistoryImporter.layer)),
);
