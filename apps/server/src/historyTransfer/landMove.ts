import { type ProjectId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import { threadIssueKeyOf } from "@t3tools/contracts/issue";
import {
  OrchestrationV2AppThreadJson,
  type OrchestrationV2AppThread,
  type OrchestrationV2LinkOrigin,
} from "@t3tools/contracts/orchestrationV2";
import type { ProviderInteractionMode, RuntimeMode } from "@t3tools/contracts/providerPolicy";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { isChildThread, readThreadIndex, type ThreadIndexRow } from "./archiveDatabase.ts";
import { compareThread, mergedThread, withLinksFromHere } from "./catchUp.ts";
import { UnreadableRow } from "./importedRows.ts";
import { THREADS_TABLE } from "./tables.ts";

type Sql = SqlClient.SqlClient;

/**
 * - `root`: the thread that moved.
 * - `child`: its subagents and side chats, which move with it.
 * - `ancestor`: a thread a fork shows its first messages from. It only comes to be read.
 */
export type MoveRole = "root" | "child" | "ancestor";

export interface MoveMember extends ThreadIndexRow {
  readonly role: MoveRole;
}

/** The moved thread and what comes with it, whatever else the archive holds. */
export function moveFamily(
  index: ReadonlyArray<ThreadIndexRow>,
  rootId: string,
): ReadonlyArray<MoveMember> {
  const children = Map.groupBy(index.filter(isChildThread), (thread) => thread.parentThreadId!);
  const roles = new Map<string, MoveRole>([[rootId, "root"]]);
  for (const id of roles.keys()) {
    for (const child of children.get(id) ?? []) {
      if (!roles.has(child.threadId)) roles.set(child.threadId, "child");
    }
  }
  const byId = new Map(index.map((thread) => [thread.threadId, thread]));
  for (const id of roles.keys()) {
    const source = byId.get(id)?.forkSourceThreadId;
    if (source != null && byId.has(source) && !roles.has(source)) roles.set(source, "ancestor");
  }
  return index.flatMap((thread) => {
    const role = roles.get(thread.threadId);
    return role === undefined ? [] : [{ ...thread, role }];
  });
}

const decodeThread = Schema.decodeUnknownOption(
  Schema.fromJsonString(OrchestrationV2AppThreadJson),
);

/** A thread's copy on this machine. `mark` changes whenever anything in it does. */
export interface CopyHere {
  readonly thread: OrchestrationV2AppThread;
  readonly deleted: boolean;
  readonly running: boolean;
  /** Something a guest sent waits for the user, or a rewind has not ended. */
  readonly waiting: "guest" | "rewind" | null;
  /** A fork here shows its first messages from this one. */
  readonly shown: boolean;
  readonly filing: string | null;
  /** The machine it was last imported from. */
  readonly filedFrom: string | null;
  readonly mark: string;
}

export const readCopyHere = Effect.fn("HistoryImport.readCopyHere")(function* (threadId: string) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql.unsafe<{
    readonly payload: string;
    readonly deleted: number;
    readonly running: number;
    readonly waiting: CopyHere["waiting"];
    readonly shown: number;
    readonly filing: string | null;
    readonly filedFrom: string | null;
    readonly rows: string;
  }>(
    `SELECT thread.payload_json AS payload, thread.deleted_at IS NOT NULL AS deleted,
       EXISTS (SELECT 1 FROM orchestration_v2_projection_runs WHERE thread_id = ?1
         AND status IN ('preparing', 'queued', 'starting', 'running', 'waiting')) AS running,
       CASE WHEN EXISTS (SELECT 1 FROM json_each(thread.payload_json, '$.guestShare.messages') AS message
           WHERE json_extract(message.value, '$.status') = 'pending') THEN 'guest'
         WHEN EXISTS (SELECT 1 FROM orchestration_v2_effect_outbox AS effect
           WHERE effect.command_id = json_extract(thread.payload_json, '$.rollbackRequestId')
             AND effect.status IN ('pending', 'running')) THEN 'rewind' END AS waiting,
       EXISTS (SELECT 1 FROM ${THREADS_TABLE} AS fork
         WHERE fork.deleted_at IS NULL AND json_valid(fork.payload_json)
           AND json_extract(fork.payload_json, '$.forkedFrom.type') = 'run'
           AND json_extract(fork.payload_json, '$.forkedFrom.threadId') = ?1) AS shown,
       (SELECT filing_json FROM fork_history_imports WHERE kind = 'thread' AND id = ?1) AS filing,
       (SELECT source_environment_id FROM fork_history_imports WHERE kind = 'thread' AND id = ?1) AS filedFrom,
       (SELECT COUNT(*) || ' ' || COALESCE(MAX(updated_at), '')
          FROM orchestration_v2_projection_messages WHERE thread_id = ?1) || '|' ||
       (SELECT COUNT(*) || ' ' || COALESCE(MAX(completed_at), '')
          FROM orchestration_v2_projection_runs WHERE thread_id = ?1) AS rows
     FROM ${THREADS_TABLE} AS thread WHERE thread.thread_id = ?1`,
    [threadId],
  );
  if (row === undefined) return null;
  const thread = Option.getOrUndefined(decodeThread(row.payload));
  if (thread === undefined) {
    return yield* Effect.fail(
      new UnreadableRow("The copy of this thread there is damaged, so it was left as it is."),
    );
  }
  return {
    thread,
    deleted: row.deleted === 1,
    running: row.running === 1,
    waiting: row.waiting,
    shown: row.shown === 1,
    filing: row.filing,
    filedFrom: row.filedFrom,
    mark: `${row.running}${row.shown}${row.rows}${row.payload}`,
  } satisfies CopyHere;
});

/** What a move does with the copy that is here. */
export type LandingStep = "insert" | "merge" | "replace" | "keep";

const refuse = (reason: string) => Effect.fail(new UnreadableRow(reason));

const CHILD_WENT_ON =
  "A subagent or side chat of this thread was carried on separately on the other machine. Nothing was moved and both copies are as they were. Carry on there, or delete that side chat or the copy of this thread on the other machine, then move this thread again.";

/**
 * Whether what arrived is the thread that left here, be it by way of other machines. Another
 * machine can hold an imported copy, and bringing that here would leave two that go on. Only a
 * move marks a thread with `movedHereAt`; imports and forks drop it.
 */
const comesFromWhereItWent = Effect.fnUntraced(function* (
  source: Sql,
  here: CopyHere,
  from: string | null,
) {
  const { handoff } = here.thread;
  if (handoff?.state !== "departed") return true;
  if (handoff.environmentId === from) return true;
  const moved = yield* source.unsafe(
    `SELECT 1 FROM ${THREADS_TABLE}
     WHERE thread_id = ? AND json_extract(payload_json, '$.movedHereAt') IS NOT NULL`,
    [here.thread.id],
  );
  return moved.length > 0;
});

/** The runs a fork shows from `parentId`, by when they were asked for. */
const inheritedRuns = (source: Sql, forkId: string) =>
  source.unsafe<{ readonly id: string; readonly at: string }>(
    `SELECT run.run_id AS id, run.requested_at AS at
     FROM orchestration_v2_projection_runs AS run
     JOIN ${THREADS_TABLE} AS fork ON fork.thread_id = ?
     JOIN orchestration_v2_projection_runs AS point
       ON point.run_id = json_extract(fork.payload_json, '$.forkedFrom.runId')
     WHERE run.thread_id = point.thread_id AND run.ordinal <= point.ordinal`,
    [forkId],
  );

/**
 * Whether the copy here can take what arrived. Work that is only here is never merged with work
 * that is only there, and never replaced: the move stops, and its user chooses.
 */
export const planLandingStep = Effect.fn("HistoryImport.planLandingStep")(function* (
  source: Sql,
  member: MoveMember,
  family: ReadonlyArray<MoveMember>,
  here: CopyHere | null,
  /** The user deleted the moved thread here, and with it what belonged to it. */
  rootDeleted: boolean,
  /** The machine it arrives from. */
  from: string | null,
) {
  if (here === null) return "insert" satisfies LandingStep;
  const sql = yield* SqlClient.SqlClient;
  const { threadId, role } = member;
  const { handoff, storedOn } = here.thread;
  const moving = handoff?.state === "pending" || handoff?.state === "departing";
  const elsewhere =
    storedOn != null ||
    (handoff?.state === "departed" &&
      (handoff.threadId !== here.thread.id || !(yield* comesFromWhereItWent(source, here, from))));
  const { newer, earlierState } = yield* compareThread(source, sql, threadId);

  if (role === "ancestor") {
    const known = new Map(
      (yield* sql.unsafe<{ readonly id: string; readonly at: string }>(
        `SELECT run_id AS id, requested_at AS at FROM orchestration_v2_projection_runs WHERE thread_id = ?`,
        [threadId],
      )).map((run) => [run.id, run.at]),
    );
    for (const fork of family) {
      if (fork.forkSourceThreadId !== threadId) continue;
      const wanted = yield* inheritedRuns(source, fork.threadId);
      if (wanted.every((run) => known.get(run.id) === run.at)) continue;
      if (!earlierState || here.running || moving || storedOn != null) {
        return yield* refuse(
          "It was forked from a thread that went on differently on the other machine, so it would show the wrong messages there. Nothing was moved.",
        );
      }
      return "merge" satisfies LandingStep;
    }
    return "keep" satisfies LandingStep;
  }

  const which = role === "root" ? "this thread" : "one of its subagents or side chats";
  if (here.running) {
    return yield* refuse(
      `The copy of ${which} on the other machine is running or waiting for an answer. Finish or stop it there, then move the thread again. Nothing was moved.`,
    );
  }
  if (here.waiting !== null && !here.deleted) {
    return yield* refuse(
      here.waiting === "guest"
        ? `A guest's message waits for an answer in the copy of ${which} on the other machine. Send or dismiss it there, then move the thread again. Nothing was moved.`
        : `The copy of ${which} on the other machine is still being rewound. Move the thread again once that is done. Nothing was moved.`,
    );
  }
  if (moving) {
    return yield* refuse(
      `The copy of ${which} on the other machine is being moved as well. Wait for that, then try again. Nothing was moved.`,
    );
  }
  if (storedOn != null && (role === "root" || newer)) {
    return yield* refuse(
      `The other machine keeps its copy of ${which} on ${storedOn.label}. Move that copy back to the machine first, then move this thread. Nothing was moved.`,
    );
  }
  if (elsewhere) {
    if (role === "root" || newer) {
      return yield* refuse(
        `The copy of ${which} on the other machine was moved on to ${handoff?.label ?? "another machine"} and continues there. Nothing was moved.`,
      );
    }
    return "keep" satisfies LandingStep;
  }
  if (earlierState) return "merge" satisfies LandingStep;
  // Its user threw this one away, and nothing here still reads from it.
  if ((here.deleted || rootDeleted) && !here.shown) return "replace" satisfies LandingStep;
  if (role === "child" && !newer) return "keep" satisfies LandingStep;
  return yield* refuse(
    role === "root"
      ? "The other machine has a copy of this thread that was carried on separately. Nothing was moved and both copies are as they were. Carry on in the one you want, or delete the copy on the other machine, then move this thread again."
      : CHILD_WENT_ON,
  );
});

/** The subagents and side chats of a thread here. */
export const readChildren = Effect.fn("HistoryImport.readChildren")(function* (rootId: string) {
  const index = yield* readThreadIndex(yield* SqlClient.SqlClient, "main");
  return moveFamily(
    index.filter((thread) => !thread.deleted),
    rootId,
  ).flatMap((member) => (member.role === "child" ? [member.threadId] : []));
});

/**
 * Refuses when the copy here has a side chat or subagent with work of its own that the other
 * machine never had.
 */
export const requireKnownChildren = Effect.fn("HistoryImport.requireKnownChildren")(function* (
  known: ReadonlySet<string>,
  rootId: string,
) {
  const sql = yield* SqlClient.SqlClient;
  for (const threadId of yield* readChildren(rootId)) {
    if (known.has(threadId)) continue;
    const runs = yield* sql.unsafe(
      `SELECT 1 FROM orchestration_v2_projection_runs WHERE thread_id = ? LIMIT 1`,
      [threadId],
    );
    if (runs.length > 0) return yield* refuse(CHILD_WENT_ON);
  }
});

/** What the machine a thread lands on decides about it. */
export interface LandedRoot {
  readonly modelSelection: ModelSelection;
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode;
  /** Whether Thread groups is on here, so the thread can keep its group. */
  readonly keepGroup: boolean;
  /** It stays settled, with no message to continue it. */
  readonly settled: boolean;
  readonly movedSubagentBranches: ReadonlyArray<string>;
}

interface Landing {
  readonly projectId: ProjectId;
  readonly worktreePath: string | null;
  readonly branch: string | null;
  readonly now: DateTime.Utc;
  /** The link that brought it, for threads that are new here. */
  readonly linkOrigin: OrchestrationV2LinkOrigin | undefined;
}

/** These name things on the machine the thread came from. */
function withoutMachineFields(thread: OrchestrationV2AppThread): OrchestrationV2AppThread {
  const { linkedCheckouts: _checkouts, linkOrigin: _origin, ...rest } = thread;
  return rest;
}

/** Whether the thread left here and is now coming back. */
export const isReturning = (here: CopyHere | null) =>
  here?.thread.handoff?.state === "departed" && here.thread.handoff.threadId === here.thread.id;

export function landedRoot(
  source: OrchestrationV2AppThread,
  here: CopyHere | null,
  landing: Landing,
  root: LandedRoot,
): OrchestrationV2AppThread {
  const { now } = landing;
  const {
    handoff: _handoff,
    group,
    movedSubagentBranches: _moved,
    ...moved
  } = withoutMachineFields(source);
  const local = here === null || here.deleted ? undefined : here.thread;
  // What was added to a separate copy here stays. One that left took all of it along.
  const added = isReturning(here) ? undefined : local;
  const linkOrigin = here === null ? landing.linkOrigin : here.thread.linkOrigin;
  const pullRequests = withLinksFromHere(moved.pullRequests, added?.pullRequests, (link) =>
    link.url.toLowerCase(),
  );
  const issues = withLinksFromHere(moved.issues, added?.issues, threadIssueKeyOf);
  const tags = [...new Set([...(moved.tags ?? []), ...(added?.tags ?? [])])];
  return {
    ...moved,
    ...(pullRequests.length === 0 ? {} : { pullRequests }),
    ...(issues.length === 0 ? {} : { issues }),
    ...(tags.length === 0 ? {} : { tags: tags as typeof moved.tags }),
    ...(root.keepGroup && group != null ? { group } : {}),
    ...(linkOrigin === undefined ? {} : { linkOrigin }),
    ...(root.movedSubagentBranches.length === 0
      ? {}
      : { movedSubagentBranches: [...root.movedSubagentBranches] }),
    projectId: landing.projectId,
    worktreePath: landing.worktreePath,
    branch: landing.branch,
    providerInstanceId: root.modelSelection.instanceId,
    modelSelection: root.modelSelection,
    runtimeMode: root.runtimeMode,
    interactionMode: root.interactionMode,
    movedHereAt: DateTime.formatIso(now),
    archivedAt: null,
    deletedAt: null,
    hiddenAt: null,
    snoozedUntil: null,
    snoozedAt: null,
    activeOrderKey: local?.activeOrderKey ?? null,
    activeOrderAt: local?.activeOrderAt ?? null,
    ...(root.settled
      ? { settledOverride: "settled" as const, settledAt: source.settledAt ?? source.updatedAt }
      : { settledOverride: null, settledAt: null, unsettledAt: now }),
    updatedAt: root.settled ? source.updatedAt : now,
  };
}

export function landedChild(
  source: OrchestrationV2AppThread,
  here: CopyHere | null,
  landing: Landing,
  /** It has a checkout here that the thread it belongs to did not work in. */
  keepsCheckout: boolean,
): OrchestrationV2AppThread {
  const { worktreePath, branch } = landing;
  const moved = withoutMachineFields(source);
  if (here === null) {
    return {
      ...moved,
      ...(landing.linkOrigin === undefined ? {} : { linkOrigin: landing.linkOrigin }),
      projectId: landing.projectId,
      worktreePath,
      branch,
    };
  }
  return {
    ...mergedThread(moved, here.thread, undefined, true),
    ...(here.thread.linkOrigin === undefined ? {} : { linkOrigin: here.thread.linkOrigin }),
    projectId: landing.projectId,
    // It is part of the thread that moved, so it is there when that is.
    ...(here.deleted ? { deletedAt: source.deletedAt } : {}),
    // A guest was shown the copy here, not what was added elsewhere.
    guestShare: null,
    ...(keepsCheckout ? {} : { worktreePath, branch }),
  };
}

/** A thread that only came to be read from stays out of the lists here. */
export function landedAncestor(
  source: OrchestrationV2AppThread,
  here: CopyHere | null,
  landing: Landing,
): OrchestrationV2AppThread {
  const moved = withoutMachineFields(source);
  if (here !== null) {
    return {
      ...mergedThread(moved, here.thread, undefined, true),
      ...(here.thread.linkOrigin === undefined ? {} : { linkOrigin: here.thread.linkOrigin }),
    };
  }
  return {
    ...moved,
    ...(landing.linkOrigin === undefined ? {} : { linkOrigin: landing.linkOrigin }),
    projectId: landing.projectId,
    worktreePath: null,
    branch: null,
    archivedAt: source.archivedAt ?? landing.now,
  };
}

/** The move that `handoffId` names, once its thread is here. */
export const readLandedMove = Effect.fn("HistoryImport.readLandedMove")(function* (
  handoffId: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{
    readonly threadId: ThreadId;
    readonly projectId: ProjectId;
    readonly lastRun: number;
  }>`
    SELECT thread.thread_id AS threadId, thread.project_id AS projectId,
      COALESCE(json_extract(moved.filing_json, '$.lastRun'), 0) AS lastRun
    FROM fork_history_imports AS moved
    JOIN orchestration_v2_projection_threads AS thread
      ON thread.thread_id = json_extract(moved.filing_json, '$.threadId')
    WHERE moved.kind = 'move' AND moved.id = ${handoffId}
  `;
  return row ?? null;
});
