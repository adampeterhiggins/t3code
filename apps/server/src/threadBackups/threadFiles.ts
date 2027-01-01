import {
  HISTORY_ARCHIVE_FORMAT_VERSION,
  HistoryArchiveManifest,
} from "@t3tools/contracts/historyTransfer";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ThreadBackupError } from "@t3tools/contracts/threadBackup";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import packageJson from "../../package.json" with { type: "json" };
import {
  dropDerivedSchema,
  indexArchiveThreads,
  quoteIdentifier,
  readOnlyDatabaseUri,
  readRowChunks,
  readRows,
  tableColumns,
} from "../historyTransfer/archiveDatabase.ts";
import {
  ARCHIVE_ATTACHMENTS,
  ARCHIVE_DATABASE,
  ARCHIVE_MANIFEST,
} from "../historyTransfer/HistoryExporter.ts";
import {
  GROUP_TABLES,
  PROJECTS_TABLE,
  SCHEDULED_TASKS_TABLE,
  THREAD_TABLES,
  THREADS_TABLE,
} from "../historyTransfer/tables.ts";
import { BUILD_MIGRATION_HEAD, runMigrations } from "../persistence/Migrations.ts";
import { ensureForkSchema } from "../persistence/Sqlite.ts";
import type { MachineManifest } from "./manifest.ts";

type Sql = SqlClient.SqlClient;
type Value = string | number | null;

const RUNS = "orchestration_v2_projection_runs";
const MESSAGES = "orchestration_v2_projection_messages";

/** Some rows of one table. A saved file is a sequence of these. */
const RowPart = Schema.fromJsonString(
  Schema.Struct({
    table: Schema.String,
    columns: Schema.Array(Schema.String),
    rows: Schema.Array(Schema.Array(Schema.NullOr(Schema.Union([Schema.String, Schema.Number])))),
  }),
);
const decodePart = Schema.decodeUnknownSync(RowPart);
const encodePart = Schema.encodeSync(RowPart);
const encodeManifest = Schema.encodeEffect(Schema.fromJsonString(HistoryArchiveManifest));

export interface ThreadMark {
  readonly mark: string;
  readonly lastAt: string;
  readonly messages: number;
}

/**
 * What was said and run in each thread. Steps are left out: each machine clears old ones by itself,
 * and filing or reading a thread changes none of this.
 */
export const readMarks = Effect.fn("ThreadFiles.readMarks")(function* (
  sql: Sql,
  threadId?: string,
) {
  const where = threadId === undefined ? "" : "WHERE thread_id = ?";
  const values = threadId === undefined ? [] : [threadId];
  const read = (table: string, time: string) =>
    sql.unsafe<{ readonly id: string; readonly count: number; readonly last: string | null }>(
      `SELECT thread_id AS id, COUNT(*) AS count, MAX(${time}) AS last FROM ${table} ${where} GROUP BY thread_id`,
      values,
    );
  const marks = new Map<string, ThreadMark>();
  const messages = new Map((yield* read(MESSAGES, "updated_at")).map((row) => [row.id, row]));
  const runs = new Map((yield* read(RUNS, "completed_at")).map((row) => [row.id, row]));
  for (const id of new Set([...messages.keys(), ...runs.keys()])) {
    const said = messages.get(id);
    const ran = runs.get(id);
    const times = [said?.last ?? "", ran?.last ?? ""].toSorted();
    marks.set(id, {
      mark: `${said?.count ?? 0} ${said?.last ?? ""} ${ran?.count ?? 0} ${ran?.last ?? ""}`,
      lastAt: times[1]!,
      messages: said?.count ?? 0,
    });
  }
  return marks;
});
export const EMPTY_MARK: ThreadMark = { mark: "0  0 ", lastAt: "", messages: 0 };

interface TableShape {
  readonly name: string;
  readonly thread: string;
  readonly columns: ReadonlyArray<string>;
}

export interface ThreadShapes {
  readonly head: ReadonlyArray<TableShape>;
  readonly content: ReadonlyArray<TableShape>;
  readonly groups: ReadonlyArray<TableShape>;
  readonly project: TableShape;
}

export const readThreadShapes = Effect.fn("ThreadFiles.readShapes")(function* (sql: Sql) {
  const shape = (name: string, thread: string) =>
    Effect.map(tableColumns(sql, "main", name), (columns) => ({ name, thread, columns }));
  const shapes = (tables: ReadonlyArray<{ readonly name: string; readonly thread: string }>) =>
    Effect.map(
      Effect.forEach(tables, ({ name, thread }) => shape(name, thread)),
      (all) => all.filter(({ columns }) => columns.length > 0),
    );
  return {
    head: yield* shapes([
      { name: THREADS_TABLE, thread: "thread_id" },
      ...THREAD_TABLES.filter((table) => !table.heavy),
    ]),
    content: yield* shapes(THREAD_TABLES.filter((table) => table.heavy)),
    groups: yield* shapes(GROUP_TABLES.map((name) => ({ name, thread: "group_id" }))),
    project: yield* shape(PROJECTS_TABLE, "project_id"),
  } satisfies ThreadShapes;
});

const toPart = (table: TableShape, rows: ReadonlyArray<Record<string, unknown>>) =>
  Buffer.from(
    encodePart({
      table: table.name,
      columns: table.columns,
      rows: rows.map((row) => table.columns.map((column) => row[column] as Value)),
    }),
  );

/** The thread's own row, and what files it: small, and changed without the thread going on. */
export const readHeadParts = Effect.fn("ThreadFiles.readHead")(function* (
  sql: Sql,
  shapes: ThreadShapes,
  thread: { readonly threadId: string; readonly projectId: string },
) {
  const parts: Array<Buffer> = [];
  const add = (table: TableShape, where: string, value: string) =>
    Effect.map(
      sql.unsafe<Record<string, unknown>>(
        `SELECT ${table.columns.map(quoteIdentifier).join(", ")} FROM ${table.name} WHERE ${where}`,
        [value],
      ),
      (rows) => {
        if (rows.length > 0) parts.push(toPart(table, rows));
      },
    );
  for (const table of shapes.head) yield* add(table, `${table.thread} = ?`, thread.threadId);
  for (const table of shapes.groups) {
    yield* add(
      table,
      "group_id IN (SELECT group_id FROM fork_thread_tabs WHERE thread_id = ?)",
      thread.threadId,
    );
  }
  yield* add(shapes.project, "project_id = ?", thread.projectId);
  return parts;
});

/** Everything said and done in the thread, a bounded part at a time. */
export const forEachContentPart = Effect.fnUntraced(function* <E, R>(
  sql: Sql,
  shapes: ThreadShapes,
  threadId: string,
  onPart: (part: Buffer) => Effect.Effect<void, E, R>,
) {
  for (const table of shapes.content) {
    for (const rowIds of yield* readRowChunks(sql, table, threadId)) {
      yield* onPart(toPart(table, yield* readRows(sql, table, rowIds)));
    }
  }
});

/** The attachments a thread's messages and draft show, which can be a forked thread's. */
export const readShownAttachments = Effect.fnUntraced(function* (sql: Sql, threadId: string) {
  const rows = yield* sql.unsafe<{ readonly id: unknown }>(
    `SELECT DISTINCT json_extract(attachment.value, '$.id') AS id
     FROM ${MESSAGES} AS message, json_each(message.payload_json, '$.attachments') AS attachment
     WHERE message.thread_id = ?1 AND json_valid(message.payload_json)
     UNION
     SELECT DISTINCT json_extract(attachment.value, '$.id')
     FROM fork_message_drafts AS draft, json_each(draft.attachments_json) AS attachment
     WHERE draft.thread_id = ?1 AND json_valid(draft.attachments_json)`,
    [threadId],
  );
  return rows.flatMap(({ id }) => (typeof id === "string" ? [id] : []));
});

/** What can be saved of one thread, as `ThreadBackups` found it on the device. */
export interface FetchedThread {
  readonly threadId: string;
  readonly schemaVersion: number;
  /** The parts of its two files, which fail when they are damaged. */
  readonly parts: () => AsyncIterable<Buffer>;
}

/**
 * Writes fetched threads as an archive folder, which is what an import reads. Threads can come from
 * different versions of T3 Code: each version's rows go into a database of that version, which is
 * then brought up to this one's.
 */
export const buildRestoreArchive = Effect.fn("ThreadFiles.buildRestoreArchive")(function* (input: {
  readonly folder: string;
  readonly from: MachineManifest;
  readonly archiveId: string;
  readonly threads: ReadonlyArray<FetchedThread>;
  readonly scheduledTasks: ReadonlyArray<Readonly<Record<string, unknown>>>;
  readonly damaged: (cause: unknown) => ThreadBackupError;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* fs.makeDirectory(path.join(input.folder, ARCHIVE_ATTACHMENTS), { recursive: true });
  const databasePath = path.join(input.folder, ARCHIVE_DATABASE);
  const bySchema = Map.groupBy(input.threads, (thread) => thread.schemaVersion);
  const versions = [...bySchema.keys()].toSorted((left, right) => right - left);
  if (versions.length === 0) versions.push(BUILD_MIGRATION_HEAD);
  const fileOf = (version: number) =>
    version === versions[0] ? databasePath : path.join(input.folder, `schema-${version}.sqlite`);

  for (const version of versions) {
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`PRAGMA journal_mode = WAL`;
      yield* sql`PRAGMA synchronous = OFF`;
      yield* runMigrations({ toMigrationInclusive: version });
      yield* ensureForkSchema();
      const dropped = yield* dropDerivedSchema(sql);
      const columnsHere = new Map<string, ReadonlySet<string>>();
      const insert = Effect.fnUntraced(function* (text: string) {
        const part = decodePart(text);
        let known = columnsHere.get(part.table);
        if (known === undefined) {
          known = new Set(yield* tableColumns(sql, "main", part.table));
          columnsHere.set(part.table, known);
        }
        const kept = part.columns.flatMap((column, index) => (known.has(column) ? [index] : []));
        if (kept.length === 0) return;
        const columns = kept.map((index) => quoteIdentifier(part.columns[index]!)).join(", ");
        // Threads of one project or tab group each bring its row.
        const statement = `INSERT OR IGNORE INTO ${part.table} (${columns}) VALUES (${kept.map(() => "?").join(", ")})`;
        yield* sql.batch(
          part.rows.map((row) =>
            sql.unsafe(
              statement,
              kept.map((index) => row[index]!),
            ),
          ),
        );
      });
      for (const thread of bySchema.get(version) ?? []) {
        const parts = thread.parts()[Symbol.asyncIterator]();
        yield* sql.withTransaction(
          Effect.gen(function* () {
            for (;;) {
              const next = yield* Effect.tryPromise({
                try: () => parts.next(),
                catch: input.damaged,
              });
              if (next.done) break;
              yield* insert(next.value.toString("utf8"));
            }
          }),
        );
      }
      if (version === versions[0] && input.scheduledTasks.length > 0) {
        for (const task of input.scheduledTasks) {
          const columns = Object.keys(task);
          yield* insert(
            encodePart({
              table: SCHEDULED_TASKS_TABLE,
              columns,
              rows: [columns.map((column) => task[column] as Value)],
            }),
          );
        }
      }
      if (version < BUILD_MIGRATION_HEAD) {
        for (const object of dropped) yield* sql.unsafe(object.sql);
        yield* runMigrations();
      }
    }).pipe(
      Effect.provide(NodeSqliteClient.layer({ filename: fileOf(version), writerWorker: true }), {
        local: true,
      }),
    );
  }

  const counts = yield* Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    for (const version of versions.slice(1)) {
      yield* sql.unsafe("ATTACH DATABASE ? AS src", [
        readOnlyDatabaseUri(fileOf(version), { immutable: false }),
      ]);
      for (const table of [
        PROJECTS_TABLE,
        THREADS_TABLE,
        ...THREAD_TABLES.map(({ name }) => name),
        ...GROUP_TABLES,
      ]) {
        const columns = (yield* tableColumns(sql, "main", table)).map(quoteIdentifier).join(", ");
        yield* sql.unsafe(
          `INSERT OR IGNORE INTO main.${table} (${columns}) SELECT ${columns} FROM src.${table}`,
        );
      }
      yield* sql`DETACH DATABASE src`;
    }
    yield* indexArchiveThreads(sql);
    const [row] = yield* sql.unsafe<{
      readonly threads: number;
      readonly messages: number;
      readonly scheduledTasks: number;
    }>(`
      SELECT (SELECT COUNT(*) FROM ${THREADS_TABLE}) AS threads,
        (SELECT COUNT(*) FROM ${MESSAGES}) AS messages,
        (SELECT COUNT(*) FROM ${SCHEDULED_TASKS_TABLE}) AS scheduledTasks
    `);
    return row!;
  }).pipe(
    Effect.provide(NodeSqliteClient.layer({ filename: databasePath, writerWorker: true }), {
      local: true,
    }),
  );
  // Outside WAL it is one file, as an import expects of an archive.
  yield* Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`PRAGMA journal_mode = DELETE`;
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: databasePath }), { local: true }));
  for (const version of versions.slice(1)) {
    yield* fs.remove(fileOf(version), { force: true });
  }

  const manifest: HistoryArchiveManifest = {
    format: "t3-history",
    formatVersion: HISTORY_ARCHIVE_FORMAT_VERSION,
    archiveId: input.archiveId,
    createdAt: input.from.writtenAt,
    appVersion: packageJson.version,
    schemaVersion: BUILD_MIGRATION_HEAD,
    sourceEnvironmentId: EnvironmentId.make(input.from.environmentId),
    counts: { ...counts, attachments: 0 },
    projects: Object.entries(input.from.projects).map(([id, project]) => ({
      id,
      ...project,
      threadCount: 0,
    })),
    threadGroups: input.from.threadGroups,
  };
  yield* fs.writeFileString(
    path.join(input.folder, ARCHIVE_MANIFEST),
    yield* encodeManifest(manifest),
    { mode: 0o600 },
  );
  return input.folder;
});

const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));
const parse = (text: string): unknown => Option.getOrUndefined(decodeJson(text));

/** Every column that holds an id of something inside a thread, besides the ones in the payload. */
const isIdColumn = (column: string) => column === "id" || column.endsWith("_id");

/**
 * Gives the threads of an archive new ids throughout, so an import adds them as new threads beside
 * the ones they were made from. Ids appear as whole strings in columns and payloads, and every one
 * that names a row of these threads is replaced wherever it appears.
 */
export const copyAsNewThreads = Effect.fn("ThreadFiles.copyAsNewThreads")(function* (
  databasePath: string,
  threadIds: ReadonlySet<string>,
  suffix: string,
) {
  yield* Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const tables = yield* Effect.forEach(
      [{ name: THREADS_TABLE, thread: "thread_id" }, ...THREAD_TABLES],
      (table) =>
        Effect.all({
          columns: tableColumns(sql, "main", table.name),
          keys: Effect.map(
            sql.unsafe<{ readonly name: string }>(
              `SELECT name FROM pragma_table_info(?) WHERE pk > 0`,
              [table.name],
            ),
            (rows) => rows.map((row) => row.name).filter(isIdColumn),
          ),
        }).pipe(Effect.map((shape) => ({ ...table, ...shape }))),
    );
    const ids = new Map([...threadIds].map((id) => [id, `${id}-${suffix}`]));
    for (const table of tables) {
      for (const key of table.keys) {
        for (const threadId of threadIds) {
          const rows = yield* sql.unsafe<{ readonly id: unknown }>(
            `SELECT DISTINCT ${quoteIdentifier(key)} AS id FROM ${table.name} WHERE ${table.thread} = ?`,
            [threadId],
          );
          for (const { id } of rows) {
            if (typeof id === "string" && !ids.has(id)) ids.set(id, `${id}-${suffix}`);
          }
        }
      }
    }
    const replaceIn = (value: unknown): unknown => {
      if (typeof value === "string") return ids.get(value) ?? value;
      if (Array.isArray(value)) return value.map(replaceIn);
      if (typeof value !== "object" || value === null) return value;
      return Object.fromEntries(
        Object.entries(value).map(([key, entry]) => [ids.get(key) ?? key, replaceIn(entry)]),
      );
    };
    const replaceValue = (column: string, value: unknown): Value => {
      if (typeof value !== "string") return value as Value;
      if (!column.endsWith("_json")) return ids.get(value) ?? value;
      const parsed = parse(value);
      return parsed === undefined ? value : JSON.stringify(replaceIn(parsed));
    };
    /** A copy is a thread of its own: not pinned, not moved away, and nothing posts into it. */
    const asCopy = (row: Record<string, unknown>): Record<string, unknown> => {
      const payload = typeof row.payload_json === "string" ? parse(row.payload_json) : null;
      if (typeof payload !== "object" || payload === null) return row;
      const thread = payload as Record<string, unknown> & {
        readonly lineage?: { readonly relationshipToParent?: unknown };
      };
      const title = `${String(row.title)} (restored)`;
      const isSubagent = thread.lineage?.relationshipToParent === "subagent";
      const { handoff: _handoff, scheduledTaskId: _task, ...kept } = thread;
      const copy = { ...kept, pinnedAt: null, pinOrderKey: null, ...(isSubagent ? {} : { title }) };
      return {
        ...row,
        ...(isSubagent ? {} : { title }),
        payload_json: JSON.stringify(copy),
      };
    };
    yield* sql`PRAGMA foreign_keys = OFF`;
    for (const table of tables) {
      // A copy starts on its own, outside the original's tab group.
      if (table.name === "fork_thread_tabs") {
        for (const threadId of threadIds) {
          yield* sql.unsafe(`DELETE FROM ${table.name} WHERE ${table.thread} = ?`, [threadId]);
        }
        continue;
      }
      const shape = { name: table.name, thread: table.thread, columns: table.columns };
      const columns = table.columns.map(quoteIdentifier);
      for (const threadId of threadIds) {
        for (const rowIds of yield* readRowChunks(sql, shape, threadId)) {
          const read = yield* readRows(sql, shape, rowIds);
          const rows = table.name === THREADS_TABLE ? read.map(asCopy) : read;
          yield* sql.withTransaction(
            sql.batch([
              ...rowIds.map((id) => sql.unsafe(`DELETE FROM ${table.name} WHERE rowid = ?`, [id])),
              ...rows.map((row) =>
                sql.unsafe(
                  `INSERT INTO ${table.name} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`,
                  table.columns.map((column) => replaceValue(column, row[column])),
                ),
              ),
            ]),
          );
        }
      }
    }
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: databasePath }), { local: true }));
  return [...threadIds].map((id) => `${id}-${suffix}`);
});
