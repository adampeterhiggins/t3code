import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { HistoryTransferError } from "@t3tools/contracts/historyTransfer";

import {
  BUILD_MIGRATION_HEAD,
  checkMigrationHistory,
  runMigrations,
} from "../persistence/Migrations.ts";
import { ensureForkSchema } from "../persistence/Sqlite.ts";
import {
  GROUP_TABLES,
  PROJECTS_TABLE,
  SCHEDULED_TASKS_TABLE,
  THREAD_TABLES,
  THREADS_TABLE,
} from "./tables.ts";

/** The first migration with the tables an archive copies. */
const FIRST_ARCHIVE_MIGRATION = 55;
const PROGRESS_INTERVAL = 25;
/** Sizes SQLite's page cache for the bulk copy; the default thrashes on random text keys. */
const CACHE_KIB = 128 * 1024;

/** A webhook's token and secret are credentials, and an awaited outcome belongs to a live task. */
export const TASK_COLUMNS_LEFT_OUT = [
  "webhook_token",
  "webhook_secret",
  "last_run_webhook_delivery_id",
  "pending_outcome_thread_id",
  "pending_outcome_message_id",
];

export const quoteIdentifier = (name: string) => `"${name.replaceAll('"', '""')}"`;

/** A `file:` URI that opens a database without ever writing to it. */
export function readOnlyDatabaseUri(path: string, options: { readonly immutable: boolean }) {
  const encoded = path
    .replaceAll("\\", "/")
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
  const absolute = encoded.startsWith("/") ? encoded : `/${encoded.replace("%3A", ":")}`;
  // `immutable` also stops SQLite creating -shm files beside a backup it may not write to.
  return `file://${absolute}?mode=ro${options.immutable ? "&immutable=1" : ""}`;
}

/** The migration a source is at, or why this build cannot read it. `filename` can be a URI. */
export const readSchemaVersion = Effect.fn("HistoryArchive.readSchemaVersion")(function* (
  filename: string,
) {
  const recorded = yield* Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    return yield* sql<{ readonly id: number; readonly name: string }>`
      SELECT migration_id AS id, name FROM effect_sql_migrations ORDER BY migration_id
    `;
  }).pipe(
    Effect.provide(NodeSqliteClient.layer({ filename, readonly: true }), { local: true }),
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : Effect.fail(
            new HistoryTransferError({
              reason: "source",
              detail: "That is not a T3 Code database, or it is damaged.",
              cause: Cause.squash(cause),
            }),
          ),
    ),
  );
  const head = recorded.at(-1)?.id ?? 0;
  if (head > BUILD_MIGRATION_HEAD) {
    return yield* new HistoryTransferError({
      reason: "newer-schema",
      detail: `This history was written by a newer T3 Code (database version ${head}; this one reads up to ${BUILD_MIGRATION_HEAD}). Update T3 Code here, then try again.`,
    });
  }
  if (head < FIRST_ARCHIVE_MIGRATION) {
    return yield* new HistoryTransferError({
      reason: "unsupported-schema",
      detail:
        "This history predates the current thread format. Open it once with a current T3 Code, which converts it, then try again.",
    });
  }
  const checked = checkMigrationHistory(recorded);
  if (checked.reason !== undefined) {
    return yield* new HistoryTransferError({
      reason: "unsupported-schema",
      detail: checked.reason,
    });
  }
  return checked.latest;
});

export interface ThreadIndexRow {
  readonly threadId: string;
  readonly projectId: string;
  readonly title: string;
  readonly createdAt: string;
  readonly deleted: boolean;
  readonly parentThreadId: string | null;
  readonly relationship: string | null;
  readonly sideChat: boolean;
  readonly forkSourceThreadId: string | null;
}

/** Every thread of a database, oldest first. `schema` is `main`, or the name it is attached as. */
export const readThreadIndex = Effect.fn("HistoryArchive.readThreadIndex")(function* (
  sql: SqlClient.SqlClient,
  schema: "main" | "src",
) {
  const rows = yield* sql.unsafe<{
    readonly thread_id: string;
    readonly project_id: string;
    readonly title: string;
    readonly created_at: string;
    readonly deleted_at: string | null;
    readonly parent: string | null;
    readonly relationship: string | null;
    readonly side_chat: number | null;
    readonly fork_source: string | null;
  }>(`
    SELECT thread_id, project_id, title, created_at, deleted_at,
      json_extract(payload_json, '$.lineage.parentThreadId') AS parent,
      json_extract(payload_json, '$.lineage.relationshipToParent') AS relationship,
      json_extract(payload_json, '$.lineage.sideChat') AS side_chat,
      CASE WHEN json_extract(payload_json, '$.forkedFrom.type') = 'run'
        THEN json_extract(payload_json, '$.forkedFrom.threadId') END AS fork_source
    FROM ${schema}.${THREADS_TABLE}
    WHERE json_valid(payload_json)
    ORDER BY created_at, thread_id
  `);
  return rows.map((row): ThreadIndexRow => ({
    threadId: row.thread_id,
    projectId: row.project_id,
    title: row.title,
    createdAt: row.created_at,
    deleted: row.deleted_at !== null,
    parentThreadId: row.parent,
    relationship: row.relationship,
    sideChat: row.side_chat === 1,
    forkSourceThreadId: row.fork_source,
  }));
});

/** A subagent or a side chat, which is part of the thread it belongs to. */
export const isChildThread = (thread: ThreadIndexRow) =>
  thread.parentThreadId !== null && (thread.relationship === "subagent" || thread.sideChat);

/**
 * The chosen threads, plus the ones they cannot be read without: their subagents and side chats,
 * the thread a chosen subagent belongs to, and the threads a fork shows its earlier runs from,
 * which can be deleted ones.
 */
export function closeThreadSelection(
  index: ReadonlyArray<ThreadIndexRow>,
  chosen: (thread: ThreadIndexRow) => boolean,
): ReadonlyArray<ThreadIndexRow> {
  const byId = new Map(index.map((thread) => [thread.threadId, thread]));
  const children = Map.groupBy(index.filter(isChildThread), (thread) => thread.parentThreadId!);
  const selected = new Set<string>();
  const descend = index.filter((thread) => !thread.deleted && chosen(thread));
  const ascend: Array<ThreadIndexRow> = [];
  for (let thread = descend.pop(); thread !== undefined; thread = descend.pop()) {
    if (selected.has(thread.threadId)) continue;
    selected.add(thread.threadId);
    ascend.push(thread);
    descend.push(...(children.get(thread.threadId) ?? []).filter((child) => !child.deleted));
  }
  // These come along only to be read from, so they do not bring their own subagents: a chosen
  // subagent would otherwise bring every thread its parent ever started.
  for (let thread = ascend.pop(); thread !== undefined; thread = ascend.pop()) {
    const parent = isChildThread(thread) ? byId.get(thread.parentThreadId!) : undefined;
    const source =
      thread.forkSourceThreadId === null ? undefined : byId.get(thread.forkSourceThreadId);
    for (const needed of [parent, source]) {
      if (needed === undefined || selected.has(needed.threadId)) continue;
      selected.add(needed.threadId);
      ascend.push(needed);
    }
  }
  return index.filter((thread) => selected.has(thread.threadId));
}

export const tableColumns = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  schema: "main" | "src",
  table: string,
) {
  // A view or virtual table under a copied table's name is not something T3 Code wrote.
  const real = yield* sql.unsafe(
    `SELECT 1 FROM ${schema}.sqlite_master WHERE type = 'table' AND name = ? AND sql NOT LIKE 'CREATE VIRTUAL%'`,
    [table],
  );
  if (real.length === 0) return [];
  const rows = yield* sql.unsafe<{ readonly name: string; readonly hidden: number }>(
    `SELECT name, hidden FROM pragma_table_xinfo(?, ?)`,
    [table, schema],
  );
  return rows.filter((row) => row.hidden === 0).map((row) => row.name);
});

/** Bounds how much of a thread is in memory, and how long one write holds up the server's own. */
const CHUNK_BYTES = 1024 * 1024;
const CHUNK_ROWS = 500;

interface OwnedRows {
  readonly name: string;
  /** The column that says which thread a row belongs to. */
  readonly thread: string;
  readonly columns: ReadonlyArray<string>;
}

/** The rows of one thread in order, as groups of row ids small enough to read at once. */
export const readRowChunks = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  table: OwnedRows,
  threadId: string,
) {
  const size = table.columns
    .map((column) => `COALESCE(octet_length(${quoteIdentifier(column)}), 0)`)
    .join(" + ");
  const rows = yield* sql.unsafe<{ readonly id: number; readonly bytes: number }>(
    `SELECT rowid AS id, ${size} AS bytes FROM ${table.name} WHERE ${table.thread} = ? ORDER BY rowid`,
    [threadId],
  );
  const chunks: Array<ReadonlyArray<number>> = [];
  for (let start = 0; start < rows.length;) {
    let end = start;
    for (
      let bytes = 0;
      end < rows.length && end - start < CHUNK_ROWS && (end === start || bytes < CHUNK_BYTES);
      end++
    ) {
      bytes += rows[end]!.bytes;
    }
    chunks.push(rows.slice(start, end).map((row) => row.id));
    start = end;
  }
  return chunks;
});

export const readRows = (
  sql: SqlClient.SqlClient,
  table: Pick<OwnedRows, "name" | "columns">,
  rowIds: ReadonlyArray<number>,
) =>
  sql.unsafe<Record<string, unknown>>(
    `SELECT ${table.columns.map(quoteIdentifier).join(", ")} FROM ${table.name}
     WHERE rowid IN (SELECT value FROM json_each(?)) ORDER BY rowid`,
    [`[${rowIds.join(",")}]`],
  );

/**
 * Drops what only slows a bulk copy down: triggers rebuild what an import rebuilds anyway, and
 * indexes cost more than the rows. Later migrations need both back.
 */
export const dropDerivedSchema = Effect.fnUntraced(function* (sql: SqlClient.SqlClient) {
  const dropped = yield* sql<{
    readonly type: string;
    readonly name: string;
    readonly sql: string;
  }>`
    SELECT type, name, sql FROM sqlite_master
    WHERE type IN ('trigger', 'index') AND sql IS NOT NULL
    ORDER BY type
  `;
  for (const object of dropped) {
    yield* sql.unsafe(`DROP ${object.type} ${quoteIdentifier(object.name)}`);
  }
  return dropped;
});

/** What an import looks threads up by. A migration that rebuilds a table drops its indexes. */
export const indexArchiveThreads = (sql: SqlClient.SqlClient) =>
  Effect.forEach(
    THREAD_TABLES,
    ({ name, thread }) =>
      sql.unsafe(`CREATE INDEX IF NOT EXISTS history_${name} ON ${name} (${thread})`),
    { discard: true },
  );

/**
 * Writes the chosen threads of `source` to a new database at `destination`, then brings that
 * copy up to this build's schema. `source` stays open for writing by its server: it is read in
 * one short transaction a thread, because a long one would stop the server's write-ahead log
 * from shrinking and stall it.
 */
export const buildArchiveDatabase = Effect.fn("HistoryArchive.build")(function* (input: {
  readonly source: string;
  readonly immutable: boolean;
  readonly destination: string;
  readonly choose: (
    index: ReadonlyArray<ThreadIndexRow>,
  ) => Effect.Effect<ReadonlyArray<ThreadIndexRow>, HistoryTransferError>;
  readonly onProgress?: (done: number, total: number) => Effect.Effect<void>;
}) {
  const source = readOnlyDatabaseUri(input.source, { immutable: input.immutable });
  const schemaVersion = yield* readSchemaVersion(source);
  const copied = yield* Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    // Nothing reads this file until it is complete, so a crash only costs a rerun.
    yield* sql`PRAGMA journal_mode = WAL`;
    yield* sql`PRAGMA synchronous = OFF`;
    yield* sql`PRAGMA temp_store = MEMORY`;
    yield* sql.unsafe(`PRAGMA cache_size = -${CACHE_KIB}`);
    yield* runMigrations({ toMigrationInclusive: schemaVersion });
    yield* ensureForkSchema();
    const migrates = schemaVersion < BUILD_MIGRATION_HEAD;
    const dropped = yield* dropDerivedSchema(sql);
    yield* sql.unsafe("ATTACH DATABASE ? AS src", [source]);
    const copyStatement = Effect.fnUntraced(function* (
      table: string,
      where: string,
      omitted: ReadonlyArray<string> = [],
    ) {
      const available = yield* tableColumns(sql, "src", table);
      const target = new Set(yield* tableColumns(sql, "main", table));
      const columns = available
        .filter((column) => target.has(column) && !omitted.includes(column))
        .map(quoteIdentifier);
      return columns.length === 0
        ? null
        : `INSERT INTO main.${table} (${columns.join(", ")}) SELECT ${columns.join(", ")} FROM src.${table} ${where}`;
    });
    const perThread = (yield* Effect.forEach(
      [
        { name: THREADS_TABLE, thread: "thread_id" },
        ...THREAD_TABLES.filter((table) => table.heavy),
      ],
      ({ name, thread }) =>
        Effect.map(copyStatement(name, `WHERE ${thread} = ?`), (copy) => ({
          copy,
          remove: `DELETE FROM main.${name} WHERE ${thread} = ?`,
        })),
    )).flatMap(({ copy, remove }) => (copy === null ? [] : [{ copy, remove }]));
    const copyThread = (threadId: string) =>
      sql.batch(perThread.map(({ copy }) => sql.unsafe(copy, [threadId])));

    const startSequence = (yield* sql.unsafe<{ readonly sequence: number }>(
      `SELECT COALESCE(MAX(sequence), 0) AS sequence FROM src.orchestration_events`,
    ))[0]!.sequence;
    const first = yield* input.choose(yield* readThreadIndex(sql, "src"));
    const done = new Set<string>();
    for (const { threadId } of first) {
      yield* sql.withTransaction(copyThread(threadId));
      done.add(threadId);
      if (done.size % PROGRESS_INTERVAL === 0) {
        yield* input.onProgress?.(done.size, first.length) ?? Effect.void;
      }
    }
    yield* input.onProgress?.(done.size, first.length) ?? Effect.void;

    yield* indexArchiveThreads(sql);

    // One last read sees everything at a single moment: threads that changed since their copy, new
    // ones, and the small tables that change without an event.
    yield* sql.withTransaction(
      Effect.gen(function* () {
        const changed = yield* sql.unsafe<{ readonly id: string }>(
          `SELECT DISTINCT stream_id AS id FROM src.orchestration_events WHERE sequence > ? AND aggregate_kind = 'thread'`,
          [startSequence],
        );
        const final = new Set(
          (yield* input.choose(yield* readThreadIndex(sql, "src"))).map((row) => row.threadId),
        );
        const stale = new Set(changed.map((row) => row.id).filter((id) => done.has(id)));
        for (const id of done) if (!final.has(id)) stale.add(id);
        for (const id of stale) {
          yield* sql.batch(perThread.map(({ remove }) => sql.unsafe(remove, [id])));
        }
        for (const id of final) if (!done.has(id) || stale.has(id)) yield* copyThread(id);

        const inSelection = `IN (SELECT thread_id FROM main.${THREADS_TABLE})`;
        const statements = yield* Effect.all([
          ...THREAD_TABLES.filter((table) => !table.heavy).map(({ name, thread }) =>
            copyStatement(name, `WHERE ${thread} ${inSelection}`),
          ),
          copyStatement(
            PROJECTS_TABLE,
            `WHERE project_id IN (SELECT project_id FROM main.${THREADS_TABLE})`,
          ),
          copyStatement(
            SCHEDULED_TASKS_TABLE,
            `WHERE project_id IN (SELECT project_id FROM main.${THREADS_TABLE})
               AND (thread_id IS NULL OR thread_id ${inSelection})`,
            TASK_COLUMNS_LEFT_OUT,
          ),
        ]);
        for (const statement of statements) {
          if (statement !== null) yield* sql.unsafe(statement);
        }
        for (const table of GROUP_TABLES) {
          const statement = yield* copyStatement(
            table,
            "WHERE group_id IN (SELECT group_id FROM main.fork_thread_tabs)",
          );
          if (statement !== null) yield* sql.unsafe(statement);
        }
      }),
    );
    yield* sql`DETACH DATABASE src`;
    if (migrates) {
      for (const object of dropped) yield* sql.unsafe(object.sql);
      yield* runMigrations();
      yield* indexArchiveThreads(sql);
    }
    const [counts] = yield* sql.unsafe<{
      readonly threads: number;
      readonly messages: number;
      readonly scheduledTasks: number;
    }>(`
      SELECT (SELECT COUNT(*) FROM ${THREADS_TABLE}) AS threads,
        (SELECT COUNT(*) FROM orchestration_v2_projection_messages) AS messages,
        (SELECT COUNT(*) FROM ${SCHEDULED_TASKS_TABLE}) AS scheduledTasks
    `);
    return counts!;
  }).pipe(
    Effect.provide(NodeSqliteClient.layer({ filename: input.destination, writerWorker: true }), {
      local: true,
    }),
  );
  // Outside WAL the archive is one file, and opens from a read-only disk.
  yield* Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`PRAGMA journal_mode = DELETE`;
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: input.destination }), { local: true }));
  return copied;
});

/** What a finished archive database refers to outside itself. */
export const readArchiveContents = Effect.fn("HistoryArchive.readContents")(function* (
  databasePath: string,
) {
  return yield* Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const threads = yield* sql.unsafe<{ readonly id: string }>(
      `SELECT thread_id AS id FROM ${THREADS_TABLE}`,
    );
    const attachments = yield* sql.unsafe<{ readonly id: string }>(`
      SELECT DISTINCT json_extract(attachment.value, '$.id') AS id
      FROM orchestration_v2_projection_messages AS message,
        json_each(message.payload_json, '$.attachments') AS attachment
      WHERE json_valid(message.payload_json) AND id IS NOT NULL
    `);
    const projects = yield* sql.unsafe<{
      readonly id: string;
      readonly title: string;
      readonly workspaceRoot: string;
      readonly threadCount: number;
    }>(`
      SELECT project.project_id AS id, project.title, project.workspace_root AS workspaceRoot,
        (SELECT COUNT(*) FROM ${THREADS_TABLE} AS thread
         WHERE thread.project_id = project.project_id) AS threadCount
      FROM ${PROJECTS_TABLE} AS project
      ORDER BY project.created_at, project.project_id
    `);
    const groups = yield* sql.unsafe<{ readonly name: string }>(`
      SELECT DISTINCT json_extract(payload_json, '$.groupName') AS name FROM ${THREADS_TABLE}
      WHERE json_valid(payload_json) AND name IS NOT NULL
    `);
    return {
      groupNames: groups.map((row) => row.name),
      threadIds: threads.map((row) => row.id),
      attachmentIds: attachments.map((row) => String(row.id)),
      projects: projects.map((row) => ({ ...row })),
    };
  }).pipe(
    Effect.provide(
      NodeSqliteClient.layer({ filename: databasePath, readonly: true, writerWorker: true }),
      { local: true },
    ),
  );
});
