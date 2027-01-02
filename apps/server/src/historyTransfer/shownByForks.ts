import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as SqlClient from "effect/sql/SqlClient";

import { DEFERRED_WORK_ITEM_TYPES } from "../orchestration-v2/threadHistoryPaging.ts";
import { expireToolItemOutput } from "../orchestration-v2/toolItemStorage.ts";
import { type ImportedRow, importedRow, UnreadableRow } from "./importedRows.ts";
import { THREADS_TABLE } from "./tables.ts";

type Sql = SqlClient.SqlClient;
type Payload = Record<string, unknown>;

const RUNS = "orchestration_v2_projection_runs";
const MESSAGES = "orchestration_v2_projection_messages";
const ITEMS = "orchestration_v2_projection_turn_items";
/** Bounds how much of a thread is in memory: one row can hold a step's whole output. */
const CHUNK_ROWS = 100;
/** Any time does, as long as both copies get the same. */
const NEVER_ENDED = "1970-01-01T00:00:00.000Z";

/** All that a fork reads from the thread it was made from, for what it shows and to carry on. */
export const SHOWN_TABLES: ReadonlySet<string> = new Set([
  RUNS,
  "orchestration_v2_projection_run_attempts",
  MESSAGES,
  ITEMS,
]);

/** A live thread that shows the first runs of another. */
export interface ShowingFork {
  readonly threadId: string;
  readonly title: string;
  /** The last run it shows, by ordinal. */
  readonly through: number;
}

/**
 * The live forks that read the runs of `threadId`. A fork of a fork shows what its parent shows,
 * also once that parent is deleted. Side chats count: they hide those runs, but hand them to the
 * model when they start or change provider.
 */
export const forksShowing = Effect.fn("HistoryImport.forksShowing")(function* (threadId: string) {
  const sql = yield* SqlClient.SqlClient;
  const forks = Map.groupBy(
    yield* sql.unsafe<{
      readonly threadId: string;
      readonly title: string;
      readonly deleted: number;
      readonly source: string;
      readonly point: number | null;
    }>(
      `SELECT fork.thread_id AS threadId, fork.title, fork.deleted_at IS NOT NULL AS deleted,
         json_extract(fork.payload_json, '$.forkedFrom.threadId') AS source, run.ordinal AS point
       FROM ${THREADS_TABLE} AS fork
       LEFT JOIN ${RUNS} AS run
         ON run.run_id = json_extract(fork.payload_json, '$.forkedFrom.runId')
         AND run.thread_id = json_extract(fork.payload_json, '$.forkedFrom.threadId')
       WHERE json_valid(fork.payload_json)
         AND json_extract(fork.payload_json, '$.forkedFrom.type') = 'run'
       ORDER BY fork.created_at, fork.thread_id`,
    ),
    (fork) => fork.source,
  );
  const showing: Array<ShowingFork> = [];
  const seen = new Set([threadId]);
  const follow = (source: string, inherited: number | null) => {
    for (const { threadId, title, deleted, point } of forks.get(source) ?? []) {
      if (seen.has(threadId)) continue;
      seen.add(threadId);
      // With its run missing here, only an equal copy is sure to change nothing.
      const through = inherited ?? point ?? Number.MAX_SAFE_INTEGER;
      if (deleted === 0) showing.push({ threadId, title, through });
      follow(threadId, through);
    }
  };
  follow(threadId, null);
  return showing;
});

export const lastShown = (forks: ReadonlyArray<ShowingFork>) =>
  forks.reduce((last, { through }) => Math.max(last, through), -1);

/**
 * The rows of a thread that its forks show, as a condition on its `SHOWN_TABLES`. A V1 thread has
 * its first messages without a run, and every fork shows those.
 */
export const shownRows = (table: string, threadId: string, last: number) => ({
  sql:
    table === RUNS
      ? "ordinal <= ?"
      : `(run_id IN (SELECT run_id FROM ${RUNS} WHERE thread_id = ? AND ordinal <= ?)
          OR (run_id IS NULL AND EXISTS (SELECT 1 FROM ${THREADS_TABLE} WHERE thread_id = ?
            AND json_valid(payload_json) AND json_extract(payload_json, '$.historyOrigin') = 'v1_import')))`,
  values: table === RUNS ? [last] : [threadId, last, threadId],
});

/** Which of the source's rows forks here show. Theirs are kept, so these are not added. */
export const shownIn = Effect.fnUntraced(function* (
  source: Sql,
  { name, key }: { readonly name: string; readonly key: ReadonlyArray<string> },
  threadId: string,
  last: number,
) {
  if (last < 0 || !SHOWN_TABLES.has(name)) return new Set<unknown>();
  const shown = shownRows(name, threadId, last);
  const rows = yield* source.unsafe<{ readonly id: string }>(
    `SELECT ${key[0]!} AS id FROM ${name} WHERE thread_id = ? AND ${shown.sql}`,
    [threadId, ...shown.values],
  );
  return new Set<unknown>(rows.map((row) => row.id));
});

const isClearedStep = ({ type, status }: { type: string | null; status: string | null }) =>
  DEFERRED_WORK_ITEM_TYPES.some((cleared) => cleared === type) && status !== "failed";

const withoutOldOutput = (item: Payload) =>
  item.type === "command_execution" || item.type === "dynamic_tool"
    ? (expireToolItemOutput(item as never) as unknown as Payload)
    : item;

/** Whether two machines' copies of a row say the same, whatever an import did to either. */
function saysTheSame(table: string, here: ImportedRow, there: ImportedRow, threadId: string) {
  const ends = [here, there].map(
    (row) => (JSON.parse(String(row.payload_json)) as Payload).completedAt,
  );
  const read = (row: ImportedRow) => {
    const checked = importedRow(table, row, {
      threadId,
      threadColumn: "thread_id",
      // An import ends open work at a time of its own, so both end when either one did.
      endedAt: String(ends.find((end) => typeof end === "string") ?? NEVER_ENDED),
      mapPath: null,
    });
    return checked instanceof UnreadableRow
      ? null
      : (JSON.parse(String(checked.row.payload_json)) as Payload);
  };
  const [mine, theirs] = [read(here), read(there)];
  if (mine === null || theirs === null) return false;
  if (table === RUNS) {
    // The rest is bookkeeping. Ids repeat on two machines that both went on, so they say nothing.
    return ["ordinal", "requestedAt", "status", "userMessageId"].every(
      (field) => mine[field] === theirs[field],
    );
  }
  // Each machine shortens the output of old steps by itself.
  return (
    Equal.equals(mine, theirs) ||
    Equal.equals(withoutOldOutput(mine), theirs) ||
    Equal.equals(mine, withoutOldOutput(theirs))
  );
}

/**
 * The forks that show something of `threadId` which the source has differently or not at all.
 * Steps that only one of the two machines still has are no difference.
 */
export const forksInTheWay = Effect.fn("HistoryImport.forksInTheWay")(function* (
  source: Sql,
  threadId: string,
  forks: ReadonlyArray<ShowingFork>,
) {
  if (forks.length === 0) return [];
  const sql = yield* SqlClient.SqlClient;
  let same = lastShown(forks);
  for (const [table, id] of [
    [RUNS, "run_id"],
    [MESSAGES, "message_id"],
    [ITEMS, "turn_item_id"],
  ] as const) {
    const readKeys = Effect.fnUntraced(function* (from: Sql) {
      const shown = shownRows(table, threadId, same);
      const rows = yield* from.unsafe<{
        readonly id: string;
        readonly row: number;
        readonly ordinal: number;
        readonly type: string | null;
        readonly status: string | null;
      }>(
        `SELECT ${id} AS id, rowid AS row,
           ${table === RUNS ? "ordinal" : `COALESCE((SELECT ordinal FROM ${RUNS} AS run WHERE run.run_id = part.run_id), -1)`} AS ordinal,
           ${table === ITEMS ? "type, status" : "NULL AS type, NULL AS status"}
         FROM ${table} AS part WHERE thread_id = ? AND ${shown.sql}`,
        [threadId, ...shown.values],
      );
      return new Map(rows.map((row) => [row.id, row]));
    });
    const here = yield* readKeys(sql);
    const there = yield* readKeys(source);
    const pairs: Array<{ readonly here: number; readonly there: number; ordinal: number }> = [];
    for (const key of new Set([...here.keys(), ...there.keys()])) {
      const mine = here.get(key);
      const theirs = there.get(key);
      if (mine !== undefined && theirs !== undefined) {
        pairs.push({ here: mine.row, there: theirs.row, ordinal: mine.ordinal });
      } else if (!isClearedStep((mine ?? theirs)!)) {
        same = Math.min(same, (mine ?? theirs)!.ordinal - 1);
      }
    }
    pairs.sort((left, right) => left.ordinal - right.ordinal);
    const readPayloads = (from: Sql, rows: ReadonlyArray<number>) =>
      Effect.map(
        from.unsafe<ImportedRow & { readonly row: number }>(
          `SELECT rowid AS row, thread_id, ${id}, payload_json FROM ${table}
           WHERE rowid IN (SELECT value FROM json_each(?))`,
          [`[${rows.join(",")}]`],
        ),
        (found) => new Map(found.map((row) => [row.row, row])),
      );
    for (let start = 0; start < pairs.length; start += CHUNK_ROWS) {
      const chunk = pairs.slice(start, start + CHUNK_ROWS).filter(({ ordinal }) => ordinal <= same);
      if (chunk.length === 0) break;
      const mine = yield* readPayloads(
        sql,
        chunk.map((pair) => pair.here),
      );
      const theirs = yield* readPayloads(
        source,
        chunk.map((pair) => pair.there),
      );
      for (const pair of chunk) {
        const [left, right] = [mine.get(pair.here), theirs.get(pair.there)];
        if (left === undefined || right === undefined || !saysTheSame(table, left, right, threadId))
          same = Math.min(same, pair.ordinal - 1);
      }
    }
  }
  return forks.filter(({ through }) => through > same);
});

const NAMED_FORKS = 3;

/** Why a thread cannot be replaced while `forks` are in the way. */
export function inTheWay(forks: ReadonlyArray<ShowingFork>) {
  const names = forks.slice(0, NAMED_FORKS).map(({ title }) => `“${title}”`);
  const more = forks.length - names.length;
  const listed = [...names, ...(more > 0 ? [`${more} more`] : [])];
  const last = listed.pop();
  return `${listed.length === 0 ? last : `${listed.join(", ")} and ${last}`} ${
    forks.length === 1 ? "was" : "were"
  } forked from messages that are not the same in the version to restore. Nothing was changed. Restore it as a new thread instead.`;
}
