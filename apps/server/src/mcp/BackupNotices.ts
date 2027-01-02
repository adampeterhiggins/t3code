import { CommandId, EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import {
  ThreadBackupOverview,
  ThreadBackupStatusInput,
} from "@t3tools/contracts/threadBackupTools";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Tool from "effect/ai/Tool";

import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as PeerForwarding from "../peer/PeerForwarding.ts";
import { forkParked, withoutParentSpan } from "../serverActivation.ts";
import * as ThreadBackups from "../threadBackups/ThreadBackups.ts";

const NOTICE_WAIT = Duration.hours(24);
/** A notice that expired while the server was down still gets one look at its job. */
const MIN_WAIT = Duration.minutes(1);
const LOOK_EVERY = "1 second";
const retryBackoff = Schedule.exponential(Duration.seconds(2)).pipe(
  Schedule.modifyDelay(({ duration }) =>
    Effect.succeed(Duration.min(duration, Duration.minutes(1))),
  ),
);

const Notice = Schema.Struct({
  callerId: ThreadId,
  /** The linked machine the job runs on; null when it runs here. */
  environmentId: Schema.NullOr(EnvironmentId),
  jobId: Schema.String,
});
type Notice = typeof Notice.Type;
const StoredNotice = Schema.Struct({ ...Notice.fields, expiresAt: Schema.String });
type StoredNotice = typeof StoredNotice.Type;
const Stored = Schema.fromJsonString(Schema.Array(StoredNotice));
const decodeStored = Schema.decodeUnknownOption(Stored);
const encodeStored = Schema.encodeSync(Stored);

/** The part of `t3_backup_status` this asks a linked machine for. */
const StatusTool = Tool.make("t3_backup_status", {
  parameters: ThreadBackupStatusInput,
  success: ThreadBackupOverview,
  failure: OrchestratorMcpFailure,
});

/**
 * For `notifyOnCompletion`: sends one message to the caller once a backup, move, restore or
 * catch-up ends, here or on a linked machine. Pending notices are stored, so a restart waits for
 * them again, and a machine that is out of reach is asked again until the notice expires.
 */
export class BackupNotices extends Context.Service<
  BackupNotices,
  {
    /** Returns once the notices are stored. Asking again for the same job sends no second message. */
    readonly watch: (notices: ReadonlyArray<Notice>) => Effect.Effect<void>;
  }
>()("t3/mcp/BackupNotices") {}

const keyOf = ({ callerId, environmentId, jobId }: Notice) =>
  `${callerId}:${environmentId ?? "here"}:${jobId}`;

type Overview = Pick<ThreadBackupOverview, "status" | "transfer">;

export const runningJobs = ({ status, transfer }: Overview) =>
  [status.job, transfer].flatMap((job) => (job?.status === "running" ? [job.id] : []));

const JOBS = { backup: "backup", store: "move to the storage device", "bring-back": "move back" };
const threads = (count: number) => `${count} ${count === 1 ? "thread" : "threads"}`;

/** How a job ended, or undefined while it runs. */
const endOf = ({ status, transfer }: Overview, jobId: string) => {
  const job = [status.job, transfer].find((candidate) => candidate?.id === jobId);
  if (job === null || job === undefined) {
    return {
      name: "backup work",
      outcome: "unknown" as const,
      detail: "T3 Code there no longer knows how it went. It may have restarted.",
    };
  }
  if (job.status === "running") return undefined;
  const transferred = job.kind === "import" || job.kind === "export" ? job : undefined;
  const name =
    job.kind === "import" || job.kind === "export"
      ? job.purpose === "catch-up"
        ? "catch-up"
        : "restore"
      : JOBS[job.kind];
  const detail =
    job.status === "failed"
      ? (job.error ?? "The server log there says why.")
      : job.status === "cancelled"
        ? "It was stopped. What was finished by then stays."
        : transferred === undefined
          ? `${threads(job.threadsDone)} done.`
          : [
              transferred.purpose === "catch-up"
                ? `${threads(transferred.caughtUpThreads)} updated, ${transferred.behindThreadCount} left alone.`
                : `${threads(transferred.threadsDone)} added or updated.`,
              ...(transferred.failedThreadCount === 0
                ? []
                : [`${threads(transferred.failedThreadCount)} could not be.`]),
            ].join(" ");
  return { name, outcome: job.status, detail };
};
type End = NonNullable<ReturnType<typeof endOf>>;

const make = Effect.gen(function* () {
  const backups = yield* ThreadBackups.ThreadBackups;
  const management = yield* ThreadManagement.ThreadManagementService;
  const forwarding = yield* PeerForwarding.PeerForwarding;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const hereId = yield* ServerEnvironment.ServerEnvironment.pipe(
    Effect.flatMap((environment) => environment.getEnvironmentId),
  );
  // Waits end with this service, before the services they read, so a shutdown keeps what they wait for.
  const waits = yield* Scope.Scope;
  const file = path.join(stateDir, "thread-backups", "notices.json");
  const pending = yield* Ref.make<ReadonlyMap<string, StoredNotice>>(new Map());
  const writing = yield* Semaphore.make(1);

  const change = Effect.fn("BackupNotices.change")(
    function* (edit: (notices: Map<string, StoredNotice>) => void) {
      const next = yield* Ref.updateAndGet(pending, (current) => {
        const copy = new Map(current);
        edit(copy);
        return copy;
      });
      yield* fs.makeDirectory(path.dirname(file), { recursive: true, mode: 0o700 });
      yield* writeFileStringAtomically({
        filePath: file,
        contents: encodeStored([...next.values()]),
      });
    },
    writing.withPermit,
    Effect.provideService(FileSystem.FileSystem, fs),
    Effect.provideService(Path.Path, path),
    // The job runs whether or not this is stored; only a restart loses the notice.
    Effect.ignoreCause({ log: true }),
  );

  const readCaller = (callerId: ThreadId) =>
    management
      .getThreadShell(callerId)
      .pipe(
        Effect.map((caller) =>
          caller === null || caller.deletedAt !== null || caller.archivedAt !== null
            ? undefined
            : caller,
        ),
      );

  const readOverview = Effect.fn("BackupNotices.readOverview")(function* (notice: StoredNotice) {
    if (notice.environmentId === null) {
      return { status: yield* backups.status, transfer: yield* backups.transfer };
    }
    const caller = yield* readCaller(notice.callerId);
    if (caller === undefined) return undefined;
    return yield* forwarding.call(
      {
        environmentId: hereId,
        requestNamespace: `backup-notice:${notice.callerId}`,
        thread: {
          threadId: notice.callerId,
          providerSessionId: `backup-notice:${notice.jobId}`,
          providerInstanceId: caller.providerInstanceId,
        },
        client: undefined,
        capabilities: new Set(["orchestration"]),
        issuedAt: 0,
      },
      StatusTool,
      notice.environmentId,
      { environmentId: notice.environmentId, wait: true },
    );
  });

  const awaitEnd = Effect.fn("BackupNotices.awaitEnd")(function* (notice: StoredNotice) {
    const remaining = Duration.max(
      MIN_WAIT,
      DateTime.distance(yield* DateTime.now, DateTime.makeUnsafe(notice.expiresAt)),
    );
    const ended = yield* readOverview(notice).pipe(
      Effect.map((overview) =>
        overview === undefined ? ("nobody" as const) : endOf(overview, notice.jobId),
      ),
      // This is also how a machine that is restarting or out of reach reads.
      Effect.retry({
        schedule: retryBackoff,
        while: (error) =>
          error._tag !== "OrchestratorMcpFailure" || error.code === "orchestration_error",
      }),
      Effect.repeat({
        until: (end) => end !== undefined,
        schedule: Schedule.spaced(LOOK_EVERY),
      }),
      Effect.catchTags({
        OrchestratorMcpFailure: (error) =>
          Effect.succeed<End>({
            name: "backup work",
            outcome: "unknown",
            detail: `T3 Code could not follow it there: ${error.message}`,
          }),
      }),
      Effect.timeoutOption(remaining),
    );
    return Option.getOrElse(ended, (): End => ({
      name: "backup work",
      outcome: "unknown",
      detail: "It was still running, or the machine out of reach, after a day.",
    }));
  });

  const deliver = Effect.fn("BackupNotices.deliver")(function* (notice: StoredNotice) {
    const end = yield* awaitEnd(notice);
    if (end === undefined || end === "nobody") return;
    if ((yield* readCaller(notice.callerId)) === undefined) return;
    const { environmentId } = notice;
    // Stable ids make a second delivery of the same notice a replay.
    const key = keyOf(notice);
    const ended = end.outcome === "unknown" ? "may have ended" : end.outcome;
    yield* management
      .dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`server:backup-notice:${key}`),
        threadId: notice.callerId,
        messageId: MessageId.make(`message:backup-notice:${key}`),
        text: `The ${end.name} you asked to hear about ${ended}. ${end.detail} For details, call t3_backup_status${environmentId === null ? "" : ` with environmentId ${environmentId}`}.`,
        notification: {
          source: { kind: "system" },
          outcome: end.outcome,
          summary: `The ${end.name} ${ended}`,
        },
        attachments: [],
        dispatchMode: { type: "queue_after_active" },
        createdBy: "agent",
        creationSource: "server",
      })
      .pipe(
        Effect.retry({
          schedule: retryBackoff.pipe(Schedule.upTo({ duration: Duration.hours(1) })),
          // A recorded rejection comes back as OrchestratorCommandPreviouslyRejectedError and ends this.
          while: ({ _tag }) =>
            _tag === "OrchestratorProjectionError" || _tag === "OrchestratorDispatchError",
        }),
      );
  });

  const follow = (notice: StoredNotice) =>
    deliver(notice).pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterrupts(cause)
          ? Effect.interrupt
          : Effect.logWarning("A backup notice was dropped", { jobId: notice.jobId, cause }),
      ),
      Effect.andThen(change((notices) => notices.delete(keyOf(notice)))),
      Effect.ignoreCause({ log: true }),
      withoutParentSpan,
      Effect.forkIn(waits),
      Effect.asVoid,
    );

  const watch: BackupNotices["Service"]["watch"] = Effect.fn("BackupNotices.watch")(
    function* (asked) {
      const expiresAt = DateTime.formatIso(DateTime.addDuration(yield* DateTime.now, NOTICE_WAIT));
      const known = yield* Ref.get(pending);
      const added = asked
        .filter((notice) => !known.has(keyOf(notice)))
        .map((notice) => ({ ...notice, expiresAt }));
      if (added.length === 0) return;
      yield* change((notices) => {
        for (const notice of added) notices.set(keyOf(notice), notice);
      });
      yield* Effect.forEach(added, follow, { discard: true });
    },
  );

  yield* forkParked(
    fs.readFileString(file).pipe(
      Effect.orElseSucceed(() => ""),
      Effect.flatMap((text) => {
        const stored = Option.getOrElse(decodeStored(text), () => []);
        return Ref.update(
          pending,
          (current) =>
            new Map([...stored.map((notice) => [keyOf(notice), notice] as const), ...current]),
        ).pipe(Effect.andThen(Effect.forEach(stored, follow, { discard: true })));
      }),
      Effect.ignoreCause({ log: true }),
    ),
  );

  return BackupNotices.of({ watch });
});

export const layer = Layer.effect(BackupNotices, make);
