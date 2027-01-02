import type { HistoryImportKeptReason } from "@t3tools/contracts/historyTransfer";
import { threadIssueKeyOf } from "@t3tools/contracts/issue";
import {
  OrchestrationV2AppThreadJson,
  type OrchestrationV2AppThread,
} from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { quoteIdentifier, tableColumns, type ThreadIndexRow } from "./archiveDatabase.ts";
import type { MapPath } from "./homePaths.ts";
import { importedRow, isPayloadTable, keepFolders, UnreadableRow } from "./importedRows.ts";
import { readFiling, type SourceSettings, startedHereFiling } from "./organizationSync.ts";
import { THREADS_TABLE } from "./tables.ts";

type Sql = SqlClient.SqlClient;
type Value = string | number | null;

const RUNS = "orchestration_v2_projection_runs";
const MESSAGES = "orchestration_v2_projection_messages";
const ITEMS = "orchestration_v2_projection_turn_items";
const POSITIONS = "orchestration_v2_turn_item_positions";
const DRAFTS = "fork_message_drafts";
const UNFINISHED = "('preparing', 'queued', 'starting', 'running', 'waiting')";
const CHUNK_ROWS = 500;

/**
 * What each thread holds, cheap enough to read for every thread at once. Threads that differ here
 * are looked at one by one.
 */
const readMarks = Effect.fnUntraced(function* (sql: Sql) {
  const marks = new Map<string, string>();
  const queries = [
    `SELECT thread_id AS id, COUNT(*) || ' ' || MAX(updated_at) AS mark FROM ${MESSAGES} GROUP BY thread_id`,
    `SELECT thread_id AS id, COUNT(*) || ' ' || COALESCE(MAX(completed_at), '') AS mark FROM ${RUNS} GROUP BY thread_id`,
    ...((yield* tableColumns(sql, "main", POSITIONS)).length === 0
      ? []
      : [`SELECT thread_id AS id, MAX(ordinal) AS mark FROM ${POSITIONS} GROUP BY thread_id`]),
  ];
  for (const [index, query] of queries.entries()) {
    const rows = yield* sql.unsafe<{ readonly id: string; readonly mark: Value }>(query);
    for (const { id, mark } of rows) marks.set(id, `${marks.get(id) ?? ""}|${index}:${mark}`);
  }
  return marks;
});

const readTimes = (sql: Sql, table: string, id: string, time: string, threadId: string) =>
  Effect.map(
    sql.unsafe<{ readonly id: string; readonly time: string | null }>(
      `SELECT ${id} AS id, ${time} AS time FROM ${table} WHERE thread_id = ?`,
      [threadId],
    ),
    (rows) => new Map(rows.map((row) => [row.id, row.time ?? ""])),
  );

type Times = ReadonlyMap<string, string>;
const hasLater = (source: Times, here: Times) =>
  [...source].some(([id, time]) => time > (here.get(id) ?? "") || !here.has(id));
const latest = (...all: ReadonlyArray<Times>) => {
  let last = "";
  for (const times of all) for (const time of times.values()) if (time > last) last = time;
  return last;
};

export const compareThread = Effect.fnUntraced(function* (
  source: Sql,
  here: Sql,
  threadId: string,
) {
  const messages = {
    source: yield* readTimes(source, MESSAGES, "message_id", "updated_at", threadId),
    here: yield* readTimes(here, MESSAGES, "message_id", "updated_at", threadId),
  };
  const runs = {
    source: yield* readTimes(source, RUNS, "run_id", "completed_at", threadId),
    here: yield* readTimes(here, RUNS, "run_id", "completed_at", threadId),
  };
  const addedHere = [messages, runs].some((rows) =>
    [...rows.here.keys()].some((id) => !rows.source.has(id)),
  );
  // Nothing was said or run here that the source does not have just as it is here.
  const earlierState =
    !hasLater(messages.here, messages.source) && !hasLater(runs.here, runs.source);
  if (hasLater(messages.source, messages.here) || hasLater(runs.source, runs.here)) {
    return { newer: true, addedHere, earlierState };
  }
  const items = {
    source: yield* readTimes(source, ITEMS, "turn_item_id", "updated_at", threadId),
    here: yield* readTimes(here, ITEMS, "turn_item_id", "updated_at", threadId),
  };
  // Each machine clears old steps by itself, so a step that is only missing here is not news.
  const last = latest(messages.here, runs.here, items.here);
  const newer = [...items.source].some(([id, time]) => time > (items.here.get(id) ?? last));
  return { newer, addedHere, earlierState };
});

/**
 * Lets a thread that started here be brought up to date like an imported one. Only for one the
 * source has an exact continuation of, such as a thread that went on where it was copied to.
 */
export const followSource = Effect.fn("HistoryImport.followSource")(function* (threadId: string) {
  const sql = yield* SqlClient.SqlClient;
  const now = DateTime.formatIso(yield* DateTime.now);
  const [last] = yield* sql.unsafe<{ readonly at: string | null }>(
    `SELECT MAX(at) AS at FROM (
       SELECT MAX(updated_at) AS at FROM ${MESSAGES} WHERE thread_id = ?1
       UNION ALL SELECT MAX(completed_at) FROM ${RUNS} WHERE thread_id = ?1)`,
    [threadId],
  );
  yield* sql`
    INSERT OR IGNORE INTO fork_history_imports (kind, id, state, filing_json, imported_at)
    VALUES ('thread', ${threadId}, 'complete', ${startedHereFiling(last?.at ?? now)}, ${now})
  `;
});

/**
 * Whether anything happened in an imported thread here. Imported rows keep the times they had at
 * their source, all from before the import, and everything done here since is dated after it.
 */
const changeHere = Effect.fnUntraced(function* (sql: Sql, threadId: string, importedAt: string) {
  const since = (table: string, thread: string, ...columns: ReadonlyArray<string>) =>
    `EXISTS (SELECT 1 FROM ${table} WHERE ${thread} = ?1
       AND (${columns.map((column) => `${column} > ?2`).join(" OR ")}))`;
  const [state] = yield* sql.unsafe<{ readonly running: number; readonly changed: number }>(
    `SELECT
       EXISTS (SELECT 1 FROM ${RUNS} WHERE thread_id = ?1 AND status IN ${UNFINISHED}) AS running,
       ${[
         since(RUNS, "thread_id", "requested_at", "completed_at"),
         since(MESSAGES, "thread_id", "created_at", "updated_at"),
         since(ITEMS, "thread_id", "updated_at"),
         since("orchestration_v2_projection_subagents", "thread_id", "updated_at"),
         since(
           "orchestration_v2_projection_runtime_requests",
           "thread_id",
           "created_at",
           "resolved_at",
         ),
         since("orchestration_v2_projection_checkpoints", "thread_id", "captured_at"),
         since("orchestration_v2_projection_context_transfers", "target_thread_id", "updated_at"),
       ].join(" OR ")} AS changed`,
    [threadId, importedAt],
  );
  const reason: HistoryImportKeptReason | null =
    state?.running === 1 ? "running" : state?.changed === 1 ? "changed-here" : null;
  return reason;
});

export interface CatchUpPlan {
  /** Left as they were imported, with something newer at the source. */
  readonly updates: ReadonlyArray<ThreadIndexRow>;
  /** Something newer at the source, but not safe to add. */
  readonly kept: ReadonlyArray<{
    readonly thread: ThreadIndexRow;
    readonly reason: HistoryImportKeptReason;
  }>;
}

/** Which threads that are already here the source can bring up to date. */
export const planCatchUp = Effect.fn("HistoryImport.planCatchUp")(function* (
  source: Sql,
  existing: ReadonlyArray<ThreadIndexRow>,
) {
  const sql = yield* SqlClient.SqlClient;
  const updates: Array<ThreadIndexRow> = [];
  const kept: Array<CatchUpPlan["kept"][number]> = [];
  if (existing.length === 0) return { updates, kept } satisfies CatchUpPlan;
  const here = new Map(
    (yield* sql.unsafe<{
      readonly id: string;
      readonly importedAt: string | null;
      readonly knownUpdatedAt: string | null;
      readonly elsewhere: number;
    }>(`
      SELECT thread_id AS id, imported.imported_at AS importedAt,
        CASE WHEN json_valid(imported.filing_json)
          THEN json_extract(imported.filing_json, '$.updatedAt') END AS knownUpdatedAt,
        json_valid(payload_json) AND (json_type(payload_json, '$.storedOn') IS 'object'
          OR json_extract(payload_json, '$.handoff.state') IN ('pending', 'departing', 'departed'))
          AS elsewhere
      FROM ${THREADS_TABLE} AS thread
      LEFT JOIN fork_history_imports AS imported
        ON imported.kind = 'thread' AND imported.state = 'complete' AND imported.id = thread_id
      WHERE deleted_at IS NULL
    `)).map((row) => [row.id, row]),
  );
  const sourceUpdatedAt = new Map(
    (yield* source.unsafe<{ readonly id: string; readonly updatedAt: string }>(
      `SELECT thread_id AS id, updated_at AS updatedAt FROM ${THREADS_TABLE}`,
    )).map((row) => [row.id, row.updatedAt]),
  );
  const sourceMarks = yield* readMarks(source);
  const hereMarks = yield* readMarks(sql);
  for (const thread of existing) {
    const id = thread.threadId;
    const local = here.get(id);
    if (local === undefined || thread.deleted) continue;
    const sameTime = local.importedAt === null || local.knownUpdatedAt === sourceUpdatedAt.get(id);
    if (sameTime && sourceMarks.get(id) === hereMarks.get(id)) continue;
    const { newer, addedHere, earlierState } = yield* compareThread(source, sql, id);
    if (!newer) continue;
    const reason =
      local.importedAt === null
        ? !earlierState || local.elsewhere === 1
          ? "not-imported"
          : yield* changeHere(sql, id, DateTime.formatIso(yield* DateTime.now))
        : ((yield* readThreadHere(id))?.reason ?? (addedHere ? "changed-here" : null));
    if (reason === null) updates.push(thread);
    else kept.push({ thread, reason });
  }
  return { updates, kept } satisfies CatchUpPlan;
});

export interface SourceTable {
  readonly name: string;
  readonly thread: string;
  readonly columns: ReadonlyArray<string>;
  readonly key: ReadonlyArray<string>;
}

export interface Statement {
  readonly sql: string;
  readonly values: ReadonlyArray<Value>;
}

/**
 * The writes that bring a thread's rows up to the source's. Nothing here is ever removed: a row
 * the source no longer has stays, and one that is as new as the source's keeps what it says.
 * Prepared before the transaction that runs them, so the server waits only for the writing.
 */
export const planRows = Effect.fn("HistoryImport.planRows")(function* (
  source: Sql,
  tables: ReadonlyArray<SourceTable>,
  thread: {
    readonly threadId: string;
    readonly endedAt: string;
    readonly mapPath: MapPath | null;
    /** When the history it was last imported from was written. */
    readonly knownUntil: string;
    /** The rows here are about to be deleted, so every row of the source is wanted. */
    readonly replacesRows?: boolean;
  },
) {
  const sql = yield* SqlClient.SqlClient;
  const statements: Array<Statement> = [];
  const attachments = new Set<string>();
  for (const table of tables) {
    const keyOf = (row: Record<string, unknown>) =>
      JSON.stringify(table.key.map((column) => row[column]));
    const compared = table.columns.includes("updated_at")
      ? "updated_at"
      : table.name === POSITIONS
        ? "ordinal"
        : table.name === DRAFTS
          ? "created_at"
          : null;
    const keyColumns = [...table.key, ...(compared === null ? [] : [compared])]
      .map(quoteIdentifier)
      .join(", ");
    const readKeys = (from: Sql) =>
      from.unsafe<Record<string, Value>>(
        `SELECT rowid AS "history rowid", ${keyColumns} FROM ${table.name} WHERE ${table.thread} = ? ORDER BY rowid`,
        [thread.threadId],
      );
    const here = new Map(
      (thread.replacesRows === true ? [] : yield* readKeys(sql)).map((row) => [keyOf(row), row]),
    );
    const wanted = (yield* readKeys(source)).filter((row) => {
      const local = here.get(keyOf(row));
      // A draft the last import had came with it, and was sent or discarded here since.
      if (local === undefined) {
        return table.name !== DRAFTS || String(row.created_at) > thread.knownUntil;
      }
      if (table.name === DRAFTS) return false;
      if (table.name === POSITIONS) return row.ordinal !== local.ordinal;
      if (compared !== null) return String(row.updated_at) > String(local.updated_at);
      return isPayloadTable(table.name);
    });
    const columns = table.columns.map(quoteIdentifier);
    const insert = `INSERT INTO ${table.name} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`;
    const mine = [...table.key, ...(table.key.includes(table.thread) ? [] : [table.thread])];
    const where = mine.map((column) => `${quoteIdentifier(column)} = ?`).join(" AND ");
    const changeable = table.columns.filter((column) => !mine.includes(column));
    const update = `UPDATE ${table.name} SET ${changeable
      .map((column) => `${quoteIdentifier(column)} = ?`)
      .join(", ")} WHERE ${where}`;
    // Steps that swapped places would otherwise meet on one position.
    if (table.name === POSITIONS) {
      for (const row of wanted) {
        if (!here.has(keyOf(row))) continue;
        statements.push({
          sql: `DELETE FROM ${POSITIONS} WHERE ${where}`,
          values: mine.map((column) => row[column]!),
        });
      }
    }
    for (let start = 0; start < wanted.length; start += CHUNK_ROWS) {
      const chunk = wanted.slice(start, start + CHUNK_ROWS);
      const readRows = (from: Sql, rowids: ReadonlyArray<Value>) =>
        from.unsafe<Record<string, unknown>>(
          `SELECT ${columns.join(", ")} FROM ${table.name}
           WHERE rowid IN (SELECT value FROM json_each(?)) ORDER BY rowid`,
          [JSON.stringify(rowids)],
        );
      const rows = yield* readRows(
        source,
        chunk.map((row) => row["history rowid"]!),
      );
      const payloadsHere = new Map(
        (isPayloadTable(table.name)
          ? yield* readRows(
              sql,
              chunk.flatMap((row) => here.get(keyOf(row))?.["history rowid"] ?? []),
            )
          : []
        ).map((row) => [keyOf(row), row]),
      );
      for (const row of rows) {
        const checked = importedRow(table.name, row, {
          threadId: thread.threadId,
          threadColumn: table.thread,
          endedAt: thread.endedAt,
          mapPath: thread.mapPath,
        });
        if (checked instanceof UnreadableRow) return yield* Effect.fail(checked);
        for (const id of checked.attachmentIds) attachments.add(id);
        const key = keyOf(row);
        const local = payloadsHere.get(key);
        const ready =
          local === undefined ? checked.row : keepFolders(table.name, checked.row, local);
        if (!here.has(key) || table.name === POSITIONS) {
          statements.push({
            sql: insert,
            values: table.columns.map((column) => ready[column] as Value),
          });
        } else if (local === undefined || changeable.some((name) => ready[name] !== local[name])) {
          statements.push({
            sql: update,
            values: [...changeable, ...mine].map((column) => ready[column] as Value),
          });
        }
      }
    }
  }
  return { statements, attachments };
});

export const runStatements = Effect.fnUntraced(function* (statements: ReadonlyArray<Statement>) {
  const sql = yield* SqlClient.SqlClient;
  for (let start = 0; start < statements.length; start += CHUNK_ROWS) {
    yield* sql.batch(
      statements
        .slice(start, start + CHUNK_ROWS)
        .map((statement) => sql.unsafe(statement.sql, statement.values)),
    );
  }
});

const decodeThread = Schema.decodeUnknownOption(
  Schema.fromJsonString(OrchestrationV2AppThreadJson),
);

/** How a thread is kept here: where it is filed, what follows it, and what it may use. */
const KEPT_FIELDS = [
  "projectId",
  "archivedAt",
  "deletedAt",
  "settledOverride",
  "settledAt",
  "unsettledAt",
  "snoozedUntil",
  "snoozedAt",
  "lastSnoozeWakeAt",
  "pinnedAt",
  "pinOrderKey",
  "activeOrderKey",
  "activeOrderAt",
  "autoSettleDisabledAt",
  "backup",
  "storedOn",
  "movedHereAt",
  "settleOnMerge",
  "hiddenAt",
  "groupName",
  "group",
  "tags",
  "scheduledTaskId",
  "toolOverrides",
  "opens",
  "guestShare",
  "limitRecovery",
  "titleRegeneration",
  "handoff",
] as const satisfies ReadonlyArray<keyof OrchestrationV2AppThread>;

/** The source's links, with any that were made here since. */
export function withLinksFromHere<Link>(
  source: ReadonlyArray<Link> | undefined,
  here: ReadonlyArray<Link> | undefined,
  keyOf: (link: Link) => string,
) {
  const byKey = new Map(here?.map((link) => [keyOf(link), link]));
  const merged = (source ?? []).map((link) => byKey.get(keyOf(link)) ?? link);
  const known = new Set(merged.map(keyOf));
  return [...merged, ...(here ?? []).filter((link) => !known.has(keyOf(link)))];
}

const RUN_SETTINGS = [
  "modelSelection",
  "runtimeMode",
  "interactionMode",
  "linkedCheckouts",
] as const;

/**
 * The thread with the source's progress and everything the user decides about it kept as it is
 * here. What it runs with follows the source only while it is still what the last import set;
 * when that is not known it stays, so an import never loosens a permission chosen here.
 */
export function mergedThread(
  source: OrchestrationV2AppThread,
  here: OrchestrationV2AppThread,
  known: SourceSettings | undefined,
  worktreeExists: boolean,
): OrchestrationV2AppThread {
  const changed = (field: keyof SourceSettings) =>
    known === undefined || !Equal.equals(here[field] ?? null, known[field] ?? null);
  const merged: Record<string, unknown> = { ...source };
  const kept = [...KEPT_FIELDS, ...RUN_SETTINGS.filter(changed)];
  for (const field of changed("modelSelection") ? [...kept, "providerInstanceId" as const] : kept) {
    if (here[field] === undefined) delete merged[field];
    else merged[field] = here[field];
  }
  const visits = [source.lastVisitedAt, here.lastVisitedAt].filter((time) => time !== null);
  return {
    ...(merged as OrchestrationV2AppThread),
    ...(here.titleRenamed === true && changed("title")
      ? { title: here.title, titleRenamed: true }
      : {}),
    ...(worktreeExists || changed("worktreePath") || changed("branch")
      ? { worktreePath: here.worktreePath, branch: here.branch }
      : {}),
    ...(source.pullRequests === undefined && here.pullRequests === undefined
      ? {}
      : {
          pullRequests: withLinksFromHere(source.pullRequests, here.pullRequests, (link) =>
            link.url.toLowerCase(),
          ),
        }),
    ...(source.issues === undefined && here.issues === undefined
      ? {}
      : { issues: withLinksFromHere(source.issues, here.issues, threadIssueKeyOf) }),
    lastVisitedAt:
      visits.length === 0 ? null : visits.reduce((left, right) => DateTime.max(left, right)),
    updatedAt: DateTime.max(source.updatedAt, here.updatedAt),
  };
}

/** The thread as it is here now, and why it must be left alone, if it must. */
export const readThreadHere = Effect.fn("HistoryImport.readThreadHere")(function* (
  threadId: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql.unsafe<{
    readonly payload: string;
    readonly importedAt: string;
    readonly filing: string | null;
  }>(
    `SELECT payload_json AS payload, imported.imported_at AS importedAt,
       imported.filing_json AS filing
     FROM ${THREADS_TABLE} AS thread
     JOIN fork_history_imports AS imported
       ON imported.kind = 'thread' AND imported.state = 'complete' AND imported.id = thread_id
     WHERE thread_id = ? AND deleted_at IS NULL`,
    [threadId],
  );
  const thread = Option.getOrUndefined(decodeThread(row?.payload));
  if (row === undefined || thread === undefined) return null;
  const filing = readFiling(row.filing);
  const { handoff } = thread;
  // It continues on another machine from here. One that had already left its source came that way.
  const moved =
    handoff !== undefined &&
    handoff.state !== "failed" &&
    handoff.handoffId !== filing.settings?.handoff?.handoffId;
  return {
    payload: row.payload,
    filing,
    filingJson: row.filing,
    knownUntil: filing.sourceAt ?? row.importedAt,
    thread,
    reason:
      (yield* changeHere(sql, threadId, row.importedAt)) ??
      (moved || thread.storedOn != null ? ("changed-here" as const) : null),
  };
});
