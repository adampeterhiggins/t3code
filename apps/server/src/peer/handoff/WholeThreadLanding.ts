import {
  CommandId,
  type ProjectId,
  type RunId,
  type ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { HistoryTransferError } from "@t3tools/contracts/historyTransfer";
import {
  linkOriginIsFenced,
  type OrchestrationV2LinkOrigin,
} from "@t3tools/contracts/orchestrationV2";
import {
  OrchestratorMcpFailure,
  type OrchestratorMcpThreadImportInput,
  type OrchestratorMcpThreadImportResult,
  wholeThreadMoveMessageId,
} from "@t3tools/contracts/orchestratorMcp";
import type { ProviderInteractionMode, RuntimeMode } from "@t3tools/contracts/providerPolicy";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FiberMap from "effect/FiberMap";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import { deletePendingAttachment } from "../../assets/AttachmentUpload.ts";
import * as PendingUploadOwners from "../../assets/PendingUploadOwners.ts";
import {
  parseThreadSegmentFromAttachmentId,
  resolveAttachmentPathById,
} from "../../attachmentStore.ts";
import * as ServerConfig from "../../config.ts";
import * as HistoryImporter from "../../historyTransfer/HistoryImporter.ts";
import * as MessageDrafts from "../../messageDrafts/MessageDrafts.ts";
import { DispatchModeLimit, type DispatchModes } from "../../orchestration-v2/DispatchModeLimit.ts";
import type { ImportedWorkspace } from "../../orchestration-v2/ThreadImportService.ts";
import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import * as ThreadTabs from "../../threadTabs/ThreadTabs.ts";
import { unpackHistory } from "./historyParts.ts";
import { HISTORY_NEEDED } from "./WholeThreadMove.ts";

interface LandingInput extends Omit<OrchestratorMcpThreadImportInput, "history" | "projectId"> {
  readonly history: NonNullable<OrchestratorMcpThreadImportInput["history"]>;
  readonly projectId: ProjectId;
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode;
  readonly linkOrigin: OrchestrationV2LinkOrigin | undefined;
  readonly uploadOwner: string;
  /** Whether Thread groups is on here, so the thread keeps its group. */
  readonly threadGroups: boolean;
  readonly workspace: MakeWorkspace | undefined;
  /** Checkouts of their own that other tabs had, in the order they are made. */
  readonly tabWorkspaces: ReadonlyArray<{
    readonly threadIds: ReadonlyArray<ThreadId>;
    readonly make: Effect.Effect<ImportedWorkspace, OrchestratorMcpFailure>;
  }>;
}

type MakeWorkspace = (
  threadId: ThreadId,
) => Effect.Effect<ImportedWorkspace, OrchestratorMcpFailure>;

type Landed = OrchestratorMcpThreadImportResult;

/** The link a call came over, and the most its agent may do. */
interface Caller extends DispatchModes {
  readonly linkOrigin: OrchestrationV2LinkOrigin | undefined;
}

interface Landing {
  /** The thread this move already landed, once any landing under way has ended. */
  readonly landed: (
    input: OrchestratorMcpThreadImportInput,
    caller: Caller,
  ) => Effect.Effect<Landed | null, OrchestratorMcpFailure>;
  /** Lands the thread. It outlives its request, and a retry waits for the same landing. */
  readonly land: (input: LandingInput) => Effect.Effect<Landed, OrchestratorMcpFailure>;
}

/**
 * The receiving side of a move that keeps the thread's id; see `WholeThreadMove`. Null where the
 * server cannot take one, and then it does not advertise it.
 */
export const WholeThreadLanding = Context.Reference<Landing | null>(
  "t3/peer/handoff/WholeThreadLanding",
  { defaultValue: () => null },
);

/** Nothing landed, so the thread can go on where it was. */
const notLanded = (message: string) =>
  new OrchestratorMcpFailure({ code: "thread_not_found", message });

/** It may have landed, so the sender asks again before it lets the thread go on there. */
const uncertain = () =>
  new OrchestratorMcpFailure({
    code: "orchestration_error",
    message: "Could not check whether the thread landed.",
  });

/**
 * Puts a move that brings its history in front of an ordinary import: it answers a repeated call
 * with what the first one did, before anything about that call can be refused, and it says for
 * certain that a refused one did not land.
 */
export const landingWhole = <E extends OrchestratorMcpFailure, R>(
  input: OrchestratorMcpThreadImportInput,
  caller: Caller,
  importThread: Effect.Effect<Landed, E, R>,
): Effect.Effect<Landed, E | OrchestratorMcpFailure, R> =>
  input.history === undefined
    ? importThread
    : Effect.gen(function* () {
        const landing = yield* WholeThreadLanding;
        if (landing === null || !/^[0-9a-f]{8,128}$/.test(input.source.handoffId)) {
          return yield* notLanded("This T3 Code cannot take a thread with its history.");
        }
        const { linkOrigin } = caller;
        const there = yield* landing.landed(input, caller);
        if (there !== null) return there;
        // A limited link must not reach a thread that is here already, and the id it names may be one.
        if (linkOrigin === undefined || linkOriginIsFenced(linkOrigin)) {
          return yield* notLanded(
            "This link no longer has full access, so the thread cannot move with its history. Move it again.",
          );
        }
        if (input.history?.uploads.length === 0) return yield* notLanded(HISTORY_NEEDED);
        return yield* importThread.pipe(
          Effect.mapError((error) =>
            error.code === "orchestration_error" ? error : notLanded(error.message),
          ),
        );
      });

const make = Effect.gen(function* () {
  const importer = yield* HistoryImporter.HistoryImporter;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const owners = yield* PendingUploadOwners.PendingUploadOwners;
  const drafts = yield* MessageDrafts.MessageDrafts;
  const tabs = yield* Effect.serviceOption(ThreadTabs.ThreadTabs);
  const config = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const running = yield* FiberMap.make<string, Landed, OrchestratorMcpFailure>();

  const moveOf = (handoffId: string) => importer.landed(handoffId).pipe(Effect.mapError(uncertain));

  /** Sends the continuation prompt once; a retry replays the same command. */
  const startContinuation = (
    threadId: ThreadId,
    input: Pick<
      LandingInput,
      | "source"
      | "title"
      | "continuationPrompt"
      | "modelSelection"
      | "runtimeMode"
      | "interactionMode"
    >,
  ): Effect.Effect<RunId | null> => {
    const messageId = wholeThreadMoveMessageId(input.source.handoffId);
    if (input.continuationPrompt === undefined) return Effect.succeed(null);
    return threads
      .dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`command:thread-move:${input.source.handoffId}:continue`),
        threadId,
        messageId,
        linkedSender: {
          environmentId: input.source.environmentId,
          threadId: input.source.threadId,
          title: input.title,
        },
        text: input.continuationPrompt,
        attachments: [],
        modelSelection: input.modelSelection,
        dispatchMode: { type: "start_immediately" },
        createdBy: "agent",
        creationSource: "mcp",
      })
      .pipe(
        Effect.provideService(DispatchModeLimit, {
          runtimeMode: input.runtimeMode,
          interactionMode: input.interactionMode,
        }),
        Effect.andThen(threads.getThreadRecords(threadId, ["runs"])),
        Effect.map(({ runs }) => runs.find((run) => run.userMessageId === messageId)?.id ?? null),
        // The thread is here. Confirm the move even if its first run could not start.
        Effect.catch((cause) =>
          Effect.logWarning("thread-move.continuation-failed", { threadId, cause }).pipe(
            Effect.as(null),
          ),
        ),
      );
  };

  const landed: Landing["landed"] = Effect.fn("WholeThreadLanding.landed")(function* (
    input,
    { linkOrigin, runtimeMode, interactionMode },
  ) {
    const { handoffId } = input.source;
    const current = FiberMap.getUnsafe(running, handoffId);
    if (Option.isSome(current)) yield* Fiber.await(current.value);
    const there = yield* moveOf(handoffId);
    if (there === null) return null;
    const { lastRun, tabs, ...move } = there;
    const asked = input.source.threadId;
    if (move.threadId !== asked) {
      // The tab that ran the move was deleted where it came from, and another asks for it.
      if (!tabs.includes(asked)) return yield* notLanded("This move brought another thread here.");
      return { ...move, threadId: asked, created: false, runId: null };
    }
    const { thread, runs } = yield* threads
      .getThreadRecords(move.threadId, ["runs"])
      .pipe(Effect.mapError(uncertain));
    // A server that stopped right after the landing still owes the first message, unless someone
    // wrote here since, or the link may no longer start work in this thread.
    const quiet =
      thread.handoff === undefined &&
      thread.deletedAt === null &&
      !runs.some((run) => run.ordinal > lastRun);
    const existing = runs.find((run) => run.userMessageId === wholeThreadMoveMessageId(handoffId));
    const runId =
      quiet && linkOrigin !== undefined && !linkOriginIsFenced(linkOrigin)
        ? // The user may have raised the thread's modes since it landed.
          yield* startContinuation(move.threadId, { ...input, runtimeMode, interactionMode })
        : (existing?.id ?? null);
    return { ...move, created: false, runId };
  });

  const uploadsOf = Effect.fnUntraced(function* (input: LandingInput) {
    const files: Array<string> = [];
    for (const attachmentId of input.history.uploads) {
      const file =
        parseThreadSegmentFromAttachmentId(attachmentId) === "pending" &&
        owners.owns(attachmentId, input.uploadOwner)
          ? resolveAttachmentPathById({ attachmentsDir: config.attachmentsDir, attachmentId })
          : null;
      // A restart forgets who uploaded what, and old uploads are cleared away.
      if (file === null) return yield* notLanded(HISTORY_NEEDED);
      files.push(file);
    }
    return files;
  });

  const runLanding = Effect.fn("WholeThreadLanding.run")(function* (input: LandingInput) {
    const { threadId, handoffId } = input.source;
    const files = yield* uploadsOf(input);
    // Uploads the move spent stay until it landed, so a retry can use them again.
    const made: Array<ImportedWorkspace> = [];
    const makeWorkspaces = Effect.fnUntraced(function* (make: MakeWorkspace) {
      const undo = Effect.suspend(() =>
        Effect.forEach(made.splice(0).toReversed(), (workspace) => workspace.undo, {
          discard: true,
        }),
      );
      return yield* Effect.gen(function* () {
        const workspace = yield* make(threadId);
        made.push(workspace);
        const tabs = new Map<string, ImportedWorkspace>();
        for (const tab of input.tabWorkspaces) {
          const own = yield* tab.make;
          made.push(own);
          for (const id of tab.threadIds) tabs.set(id, own);
        }
        const { worktreePath, branch } = workspace;
        return { worktreePath, branch, tabs, undo };
      }).pipe(Effect.onError(() => undo));
    });
    const move = yield* Effect.gen(function* () {
      const folder = yield* fileSystem
        .makeTempDirectoryScoped({ prefix: "t3-moved-history-" })
        .pipe(Effect.mapError(() => notLanded("No temp space for the move.")));
      yield* unpackHistory(files, folder).pipe(Effect.mapError((error) => notLanded(error.detail)));
      return yield* importer
        .land({
          folder,
          handoffId,
          threadId,
          projectId: input.projectId,
          linkOrigin: input.linkOrigin,
          tabs: input.history.tabs ?? [],
          deletedChildren: input.history.deletedChildren ?? [],
          root: {
            modelSelection: input.modelSelection,
            runtimeMode: input.runtimeMode,
            interactionMode: input.interactionMode,
            keepGroup: input.threadGroups,
            settled: input.settledAt !== undefined && input.continuationPrompt === undefined,
            movedSubagentBranches: input.subagentBranches?.map(({ branch }) => branch) ?? [],
          },
          workspace:
            input.workspace === undefined
              ? undefined
              : makeWorkspaces(input.workspace).pipe(
                  Effect.mapError(
                    (cause) =>
                      new HistoryTransferError({ reason: "failed", detail: cause.message, cause }),
                  ),
                ),
        })
        .pipe(
          Effect.catch((error) =>
            // The write can commit and still report a failure.
            Effect.flatMap(moveOf(handoffId), (there) =>
              there === null
                ? Effect.logWarning("thread-move.not-landed", { threadId, cause: error }).pipe(
                    Effect.andThen(Effect.fail(notLanded(error.detail))),
                  )
                : Effect.succeed({
                    threadId: there.threadId,
                    projectId: there.projectId,
                    created: false,
                  }),
            ),
          ),
        );
    }).pipe(Effect.scoped);
    yield* drafts.refresh;
    if (Option.isSome(tabs)) yield* tabs.value.refreshLinks;
    for (const workspace of made) yield* workspace.commit ?? Effect.void;
    yield* Effect.forEach(
      input.history.uploads,
      (attachmentId) =>
        deletePendingAttachment(attachmentId).pipe(
          Effect.provideService(ServerConfig.ServerConfig, config),
          Effect.provideService(FileSystem.FileSystem, fileSystem),
          Effect.ignore,
          Effect.andThen(owners.forget(attachmentId)),
        ),
      { discard: true },
    );
    return { ...move, runId: yield* startContinuation(threadId, input) };
  });

  const land: Landing["land"] = Effect.fn("WholeThreadLanding.land")(function* (input) {
    const start = yield* FiberMap.runtime(running)<never>();
    // Nothing yields from this lookup to `start`, so a move lands once.
    const current = FiberMap.getUnsafe(running, input.source.handoffId);
    return yield* Fiber.join(
      Option.isSome(current)
        ? current.value
        : start(
            input.source.handoffId,
            Effect.flatMap(moveOf(input.source.handoffId), (there) =>
              there === null
                ? runLanding(input)
                : Effect.succeed({
                    threadId: there.threadId,
                    projectId: there.projectId,
                    created: false,
                    runId: null,
                  }),
            ),
          ),
    );
  });

  return { landed, land } satisfies Landing;
});

export const layer = Layer.effect(WholeThreadLanding, make).pipe(
  Layer.provide(PendingUploadOwners.layer),
);
