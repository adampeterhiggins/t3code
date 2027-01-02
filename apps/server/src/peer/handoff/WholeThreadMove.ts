import { type EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2AppThread } from "@t3tools/contracts/orchestrationV2";
import { ThreadHandoffError } from "@t3tools/contracts/peerLink";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import type * as Scope from "effect/Scope";
import * as FileSystem from "effect/FileSystem";
import * as SqlClient from "effect/sql/SqlClient";

import { readThreadIndex } from "../../historyTransfer/archiveDatabase.ts";
import {
  listAttachmentFiles,
  threadAttachmentNames,
} from "../../historyTransfer/attachmentFiles.ts";
import { ARCHIVE_ATTACHMENTS, ARCHIVE_DATABASE } from "../../historyTransfer/HistoryExporter.ts";
import * as HistoryExporter from "../../historyTransfer/HistoryExporter.ts";
import { moveFamily } from "../../historyTransfer/landMove.ts";
import * as ThreadCommandExecutor from "../../orchestration-v2/ThreadCommandExecutor.ts";
import { GROUP_TABLES, THREAD_TABLES, THREADS_TABLE } from "../../historyTransfer/tables.ts";
import { BUILD_MIGRATION_HEAD } from "../../persistence/Migrations.ts";
import { fromLinkError } from "../PeerMcpClient.ts";
import * as PeerLinks from "../PeerLinks.ts";
import type { HandoffExtra } from "./HandoffGit.ts";
import { packHistory } from "./historyParts.ts";

/** The destination's answer when it has no thread for this move yet and none came with the call. */
export const HISTORY_NEEDED = "This move has not landed here yet. Send the thread's history.";

const MAX_LISTED_BRANCHES = 4_000;

/**
 * The sending side of a move that keeps the thread's id and brings its whole history. Null where
 * a server cannot do that, and then the thread moves as a new one with its messages.
 */
export class WholeThreadMove extends Context.Reference<{
  /** Whether `environmentId` takes this thread whole. */
  readonly applies: (
    thread: OrchestrationV2AppThread,
    environmentId: EnvironmentId,
  ) => Effect.Effect<boolean, ThreadHandoffError>;
  /** The other tabs of the thread, closed ones included. */
  readonly siblings: (
    threadId: ThreadId,
  ) => Effect.Effect<ReadonlyArray<ThreadId>, ThreadHandoffError>;
  /**
   * Refuses while something is unfinished in the thread or its other `tabs` that the move would
   * cut off or leave behind.
   */
  readonly requireSettledFamily: (
    threadId: ThreadId,
    tabs: ReadonlyArray<ThreadId>,
  ) => Effect.Effect<void, ThreadHandoffError>;
  /** Refuses once the link may no longer get a whole history. Each upload asks again. */
  readonly requireFullAccess: (
    environmentId: EnvironmentId,
  ) => Effect.Effect<void, ThreadHandoffError>;
  /** The thread's history as files to upload in order, kept for the enclosing scope. */
  readonly pack: (
    threadId: ThreadId,
    tabs: ReadonlyArray<ThreadId>,
  ) => Effect.Effect<
    {
      readonly parts: ReadonlyArray<{ readonly path: string; readonly bytes: number }>;
      readonly deletedChildren: ReadonlyArray<ThreadId>;
    },
    ThreadHandoffError,
    Scope.Scope
  >;
} | null>("t3/peer/handoff/WholeThreadMove", { defaultValue: () => null }) {}

/** What the agent hears about work its subagents did in checkouts of their own. */
export function subagentBranchNote(extras: ReadonlyArray<HandoffExtra>): string {
  const branches = extras.flatMap(({ branch, commit }) => (commit === null ? [] : [branch]));
  const left = extras.filter((extra) => extra.commit === null && extra.left).length;
  const names = branches.join(", ");
  return [
    branches.length === 0
      ? ""
      : names.length <= MAX_LISTED_BRANCHES
        ? ` Work your subagents did in checkouts of their own is here as the branches ${names}.`
        : ` Work your subagents did in checkouts of their own is here as ${branches.length} branches. List them with git branch --list 't3code/moved/*'.`,
    left === 0 ? "" : ` Work in ${left} other subagent checkouts stayed on the other machine.`,
  ].join("");
}

const failed = (message: string) => (cause: unknown) =>
  new ThreadHandoffError({ reason: "failed", message, cause });

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const links = yield* PeerLinks.PeerLinks;
  const exporter = yield* HistoryExporter.HistoryExporter;
  const threadCommands = yield* ThreadCommandExecutor.ThreadCommandExecutor;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  /** The link's server, unless the link is limited: that gets no whole history. */
  const fullAccess = Effect.fnUntraced(function* (environmentId: EnvironmentId) {
    const { link, capabilities } = yield* links
      .resolve(environmentId)
      .pipe(Effect.mapError((error) => failed(fromLinkError(error).message)(error)));
    return link.access === "full-access" ? capabilities : null;
  });

  const refuse = (message: string) => new ThreadHandoffError({ reason: "refused", message });

  const requireFullAccess = Effect.fn("WholeThreadMove.requireFullAccess")(function* (
    environmentId: EnvironmentId,
  ) {
    if ((yield* fullAccess(environmentId)) === null) {
      return yield* refuse(
        "The link to the other machine no longer has full access. Move the thread again.",
      );
    }
  });

  const siblings = Effect.fn("WholeThreadMove.siblings")((threadId: ThreadId) =>
    sql<{ readonly id: string }>`
        SELECT sibling.thread_id AS id FROM fork_thread_tabs AS tab
        JOIN fork_thread_tabs AS sibling ON sibling.group_id = tab.group_id
        JOIN orchestration_v2_projection_threads AS thread ON thread.thread_id = sibling.thread_id
        WHERE tab.thread_id = ${threadId} AND sibling.thread_id != ${threadId}
          AND thread.deleted_at IS NULL
        ORDER BY sibling.position, sibling.created_at
      `.pipe(
      Effect.map((rows) => rows.map((row) => ThreadId.make(row.id))),
      Effect.mapError(failed("The thread's other tabs could not be read.")),
    ),
  );

  const requireSettledFamily = Effect.fn("WholeThreadMove.requireSettledFamily")(function* (
    threadId: ThreadId,
    tabs: ReadonlyArray<ThreadId>,
  ) {
    const unreadable = failed("The thread's subagents and side chats could not be read.");
    const index = yield* readThreadIndex(sql, "main").pipe(Effect.mapError(unreadable));
    const family = new Map(
      moveFamily(
        index.filter((thread) => !thread.deleted),
        threadId,
        tabs,
      )
        .filter((member) => member.role !== "ancestor")
        .map((member) => [member.threadId, member.role]),
    );
    const unfinished = yield* sql<{ readonly id: string; readonly what: string }>`
      SELECT thread_id AS id, 'run' AS what FROM orchestration_v2_projection_runs
      WHERE status IN ('preparing', 'queued', 'starting', 'running', 'waiting')
      UNION SELECT thread.thread_id, 'rewind' FROM orchestration_v2_effect_outbox AS effect
      JOIN orchestration_v2_projection_threads AS thread ON thread.thread_id = effect.thread_id
      WHERE effect.status IN ('pending', 'running')
        AND effect.command_id = json_extract(thread.payload_json, '$.rollbackRequestId')
      UNION SELECT thread.thread_id, 'guest' FROM orchestration_v2_projection_threads AS thread,
        json_each(thread.payload_json, '$.guestShare.messages') AS message
      WHERE json_extract(message.value, '$.status') = 'pending'
    `.pipe(Effect.mapError(unreadable));
    for (const { id, what } of unfinished) {
      const role = family.get(id);
      if (role === undefined) continue;
      if (what === "guest") {
        return yield* refuse(
          "A guest's message is waiting for your answer. Send or dismiss it, then move the thread.",
        );
      }
      if (what === "rewind") {
        return yield* refuse("The thread is still being rewound. Move it once that is done.");
      }
      // The thread's own run has been waited for.
      if (role === "tab") {
        return yield* refuse(
          "Another tab of this thread is still working. Stop it or let it finish, then move the thread.",
        );
      }
      if (role === "child") {
        return yield* refuse(
          "A subagent or side chat of this thread is still working. Stop it or let it finish, then move the thread.",
        );
      }
    }
  });

  /** Takes out what the thread's new home has no use for and its user did not choose to send. */
  const keepToTheThread = Effect.fn("WholeThreadMove.keepToTheThread")(
    function* (archiveDir: string, threadId: ThreadId, tabs: ReadonlyArray<ThreadId>) {
      const archive = yield* SqlClient.SqlClient;
      const index = yield* readThreadIndex(archive, "main");
      const family = moveFamily(index, threadId, tabs);
      const roles = new Map(family.map((member) => [member.threadId, member.role]));
      const ancestors = family.filter(({ role }) => role === "ancestor").map((m) => m.threadId);
      // An export also brings the thread a side chat belongs to, which no move shows or lands.
      const strangers = index.flatMap((thread) =>
        roles.has(thread.threadId) ? [] : [thread.threadId],
      );
      const attachmentsDir = path.join(archiveDir, ARCHIVE_ATTACHMENTS);
      const files = yield* listAttachmentFiles(attachmentsDir);
      // Deleted rows would otherwise stay readable in the file.
      yield* archive`PRAGMA secure_delete = ON`;
      yield* archive`DELETE FROM scheduled_tasks`;
      yield* archive`UPDATE projection_projects SET scripts_json = '[]'`;
      yield* archive`
        UPDATE orchestration_v2_projection_threads
        SET payload_json = json_remove(payload_json, '$.guestShare')
        WHERE json_type(payload_json, '$.guestShare') IS NOT NULL
      `;
      const drafted = yield* archive<{ readonly id: string }>`
        SELECT DISTINCT json_extract(file.value, '$.id') AS id
        FROM fork_message_drafts AS draft, json_each(draft.attachments_json) AS file
        WHERE draft.thread_id IN ${archive.in([...ancestors, ...strangers, ""])}
          AND json_extract(file.value, '$.id') IS NOT NULL
      `;
      for (const { name, thread } of [
        ...THREAD_TABLES.toReversed(),
        { name: THREADS_TABLE, thread: "thread_id" },
      ]) {
        yield* archive`
          DELETE FROM ${archive(name)} WHERE ${archive(thread)} IN ${archive.in([...strangers, ""])}
        `;
      }
      yield* archive`
        DELETE FROM fork_message_drafts WHERE thread_id IN ${archive.in([...ancestors, ""])}
      `;
      yield* archive`
        DELETE FROM fork_thread_tabs WHERE thread_id NOT IN ${archive.in([threadId, ...tabs])}
      `;
      for (const table of GROUP_TABLES) {
        yield* archive`
          DELETE FROM ${archive(table)} WHERE group_id NOT IN (SELECT group_id FROM fork_thread_tabs)
        `;
      }
      // A file goes unless a message that stays shows it.
      const shown = new Set(
        (yield* archive<{ readonly id: string | null }>`
          SELECT DISTINCT json_extract(file.value, '$.id') AS id
          FROM orchestration_v2_projection_messages AS message,
            json_each(message.payload_json, '$.attachments') AS file
        `).flatMap(({ id }) => files.byId.get((id ?? "").toLowerCase()) ?? []),
      );
      const unwanted = new Set([
        ...drafted.flatMap(({ id }) => files.byId.get(id.toLowerCase()) ?? []),
        ...strangers.flatMap((id) => [...threadAttachmentNames(files, id, [])]),
      ]);
      yield* Effect.forEach(
        [...unwanted].filter((name) => !shown.has(name)),
        (name) => fileSystem.remove(path.join(attachmentsDir, name)),
        { discard: true },
      );
    },
    (write, archiveDir) =>
      write.pipe(
        Effect.provide(
          NodeSqliteClient.layer({ filename: path.join(archiveDir, ARCHIVE_DATABASE) }),
          { local: true },
        ),
      ),
  );

  return WholeThreadMove.of({
    applies: Effect.fn("WholeThreadMove.applies")(function* (thread, environmentId) {
      if (thread.lineage.relationshipToParent === "subagent" || thread.lineage.sideChat === true) {
        return false;
      }
      const capabilities = yield* fullAccess(environmentId);
      if ((capabilities?.wholeThreadMove ?? 0) < BUILD_MIGRATION_HEAD) return false;
      // The threads a captain runs count as its subagents, and they must not leave with it. A captain
      // on another machine knows the thread it took over only by this copy.
      const captains = yield* sql`
        SELECT 1 FROM orchestration_v2_projection_threads
        WHERE thread_id IN ${sql.in([thread.id, ...(yield* siblings(thread.id))])}
          AND (json_type(payload_json, '$.captain') = 'object'
            OR json_extract(payload_json, '$.delegatedFrom.claimId') IS NOT NULL)
      `.pipe(Effect.mapError(failed("The thread's other tabs could not be read.")));
      return captains.length === 0;
    }),
    siblings,
    requireSettledFamily,
    requireFullAccess,
    pack: Effect.fn("WholeThreadMove.pack")(function* (threadId, tabs) {
      const children = moveFamily(
        yield* readThreadIndex(sql, "main").pipe(
          Effect.mapError(failed("The thread's subagents and side chats could not be read.")),
        ),
        threadId,
        tabs,
      ).filter((member) => member.role === "child");
      // A message to one of them may have got past the check for a move before this began. It
      // holds its thread's lock until it is saved, and any later one is refused.
      yield* Effect.forEach(
        children.filter((child) => !child.deleted),
        (child) => threadCommands.withLock(ThreadId.make(child.threadId), Effect.void),
        { discard: true },
      );
      const folder = yield* fileSystem
        .makeTempDirectoryScoped({ prefix: "t3-move-history-" })
        .pipe(Effect.mapError(failed("No temp space for the move.")));
      const archive = path.join(folder, "archive");
      yield* exporter
        .export({ destination: archive, threadIds: [threadId, ...tabs] })
        .pipe(Effect.mapError((error) => failed(error.detail)(error)));
      yield* requireSettledFamily(threadId, tabs);
      yield* keepToTheThread(archive, threadId, tabs).pipe(
        Effect.mapError(failed("The thread's history could not be packed.")),
      );
      const parts = yield* packHistory(archive, folder).pipe(
        Effect.mapError((error) => failed(error.detail)(error)),
      );
      yield* fileSystem.remove(archive, { recursive: true }).pipe(Effect.ignore);
      return {
        parts,
        deletedChildren: children
          .filter((child) => child.deleted)
          .map((child) => ThreadId.make(child.threadId)),
      };
    }),
  });
});

export const layer = Layer.effect(WholeThreadMove, make);
