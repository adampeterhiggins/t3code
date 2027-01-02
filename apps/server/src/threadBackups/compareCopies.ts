import type { ThreadBackupDifference } from "@t3tools/contracts/threadBackupTools";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";

import { compareThread } from "../historyTransfer/catchUp.ts";
import { THREADS_TABLE } from "../historyTransfer/tables.ts";

type Sql = SqlClient.SqlClient;

const RUNS = "orchestration_v2_projection_runs";
const MESSAGES = "orchestration_v2_projection_messages";
const LATEST_MESSAGES = 6;
const PREVIEW_CHARACTERS = 200;

interface Row {
  readonly id: string;
  readonly at: string;
}
interface MessageRow extends Row {
  readonly role: string;
  readonly text: string | null;
}

const readCopy = Effect.fnUntraced(function* (sql: Sql, threadId: string) {
  return {
    runs: yield* sql.unsafe<Row>(
      `SELECT run_id AS id, requested_at AS at FROM ${RUNS} WHERE thread_id = ? ORDER BY ordinal`,
      [threadId],
    ),
    messages: yield* sql.unsafe<MessageRow>(
      `SELECT message_id AS id, created_at AS at, role,
         substr(CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.text') END, 1, ${PREVIEW_CHARACTERS}) AS text
       FROM ${MESSAGES} WHERE thread_id = ? ORDER BY created_at, message_id`,
      [threadId],
    ),
  };
});
type Copy = Effect.Success<ReturnType<typeof readCopy>>;

/** A run's id only counts runs, so two machines that each went on give different runs the same one. */
const keyOf = ({ id, at }: Row) => `${id}|${at}`;
const without = <R extends Row>(rows: ReadonlyArray<R>, other: ReadonlyArray<Row>) => {
  const known = new Set(other.map(keyOf));
  return rows.filter((row) => !known.has(keyOf(row)));
};
const shown = ({ role, at, text }: MessageRow) => ({ role, at, text: (text ?? "").trim() });

const onlyIn = (copy: Copy, other: Copy) => {
  const runs = without(copy.runs, other.runs);
  const messages = without(copy.messages, other.messages);
  const times = [...runs, ...messages].map(({ at }) => at).toSorted();
  return {
    runs: runs.length,
    messages: messages.length,
    firstAt: times[0] ?? null,
    lastAt: times.at(-1) ?? null,
    latest: messages.slice(-LATEST_MESSAGES).map(shown),
  };
};

/**
 * What two copies of a thread have in common and what only one of them has. It reads both and
 * changes neither. Which copy went further is decided as an import decides it.
 */
export const compareCopies = Effect.fn("ThreadBackups.compareCopies")(function* (input: {
  readonly here: Sql;
  readonly there: Sql;
  readonly threadId: string;
  /** Threads the other machine forked from it that are not here. */
  readonly forksThere: ReadonlyArray<{ readonly threadId: string; readonly title: string }>;
}) {
  const { threadId } = input;
  const here = yield* readCopy(input.here, threadId);
  const there = yield* readCopy(input.there, threadId);
  const onlyHere = onlyIn(here, there);
  const onlyThere = onlyIn(there, here);
  const compared = yield* compareThread(input.there, input.here, threadId);
  const wentOnHere =
    compared.addedHere || !compared.earlierState || onlyHere.runs + onlyHere.messages > 0;
  const wentOnThere = compared.newer || onlyThere.runs + onlyThere.messages > 0;
  const thereRuns = new Set(there.runs.map(keyOf));
  const sharedRuns = here.runs.filter((run) => thereRuns.has(keyOf(run)));
  const lastRun = sharedRuns.at(-1);
  const thereMessages = new Set(there.messages.map(keyOf));
  const lastMessage = here.messages.findLast((message) => thereMessages.has(keyOf(message)));
  const forks = yield* input.here.unsafe<{
    readonly threadId: string;
    readonly title: string;
    readonly runId: string | null;
  }>(
    `SELECT thread_id AS threadId, title, json_extract(payload_json, '$.forkedFrom.runId') AS runId
     FROM ${THREADS_TABLE}
     WHERE deleted_at IS NULL AND json_valid(payload_json)
       AND json_extract(payload_json, '$.forkedFrom.threadId') = ?
       AND COALESCE(json_extract(payload_json, '$.lineage.sideChat'), 0) = 0
     ORDER BY created_at`,
    [threadId],
  );
  const startOf = (runId: string | null) => {
    const run = here.runs.find(({ id }) => id === runId);
    if (run !== undefined) return thereRuns.has(keyOf(run)) ? "both" : "only-here";
    return there.runs.some(({ id }) => id === runId) ? "only-there" : "unknown";
  };
  return {
    relation: wentOnThere
      ? wentOnHere
        ? "diverged"
        : "there-ahead"
      : wentOnHere
        ? "here-ahead"
        : "same",
    shared:
      lastRun === undefined
        ? null
        : {
            runs: sharedRuns.length,
            lastRunId: lastRun.id,
            lastRunAt: lastRun.at,
            lastMessage: lastMessage === undefined ? null : shown(lastMessage),
          },
    onlyHere,
    onlyThere,
    forks: [
      ...forks.map(
        ({ threadId: fork, title, runId }) =>
          ({
            threadId: ThreadId.make(fork),
            title,
            on: "here",
            startsFrom: startOf(runId),
          }) as const,
      ),
      ...input.forksThere.map((fork) => ({
        threadId: ThreadId.make(fork.threadId),
        title: fork.title,
        on: "there" as const,
        startsFrom: "unknown" as const,
      })),
    ],
  } satisfies ThreadBackupDifference;
});
