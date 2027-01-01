import { CommandId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  HistoryTransferError,
  type HistoryImportHome,
  type HistoryImportInput,
  type HistoryImportPreview,
  type HistoryTransferJob,
} from "@t3tools/contracts/historyTransfer";
import { type OrchestrationV2AppThread } from "@t3tools/contracts/orchestrationV2";
import { ScheduledTaskUpsertInput } from "@t3tools/contracts/scheduledTask";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";

import * as ServerConfig from "../config.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as ThreadCommandExecutor from "../orchestration-v2/ThreadCommandExecutor.ts";
import { searchableThreadCondition } from "../orchestration-v2/messageSearchIndex.ts";
import { BUILD_MIGRATION_HEAD } from "../persistence/Migrations.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as RepositoryIdentityResolver from "../project/RepositoryIdentityResolver.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import {
  buildArchiveDatabase,
  closeThreadSelection,
  quoteIdentifier,
  readOnlyDatabaseUri,
  readRowChunks,
  readRows,
  readSchemaVersion,
  readThreadIndex,
  tableColumns,
  type ThreadIndexRow,
} from "./archiveDatabase.ts";
import {
  type AttachmentFiles,
  copyAttachment,
  listAttachmentFiles,
  threadAttachmentNames,
} from "./attachmentFiles.ts";
import {
  type CatchUpPlan,
  followSource,
  mergedThread,
  planCatchUp,
  planRows,
  readThreadHere,
  runStatements,
  type SourceTable,
  type Statement,
} from "./catchUp.ts";
import {
  historyCatchUpEventId,
  historyFilingEventId,
  historyImportEventId,
} from "./historyImportEvent.ts";
import {
  type HistorySource,
  locateHistorySource,
  requireFreeSpace,
  settleSourceDatabase,
} from "./historySource.ts";
import { type MapPath, makeMapPath } from "./homePaths.ts";
import { importedRow, importedThread, relocateStrategy, UnreadableRow } from "./importedRows.ts";
import {
  matchProject,
  type ProjectMatch,
  readSourceProject,
  type TargetProject,
} from "./projectMatching.ts";
import {
  applyFilingUpdate,
  caughtUpFiling,
  type GroupOrigin,
  importedFiling,
  planFilingUpdates,
  planGroupUpdates,
  recordGroups,
} from "./organizationSync.ts";
import {
  GROUP_TABLES,
  PROJECTS_TABLE,
  SCHEDULED_TASKS_TABLE,
  THREAD_TABLES,
  THREADS_TABLE,
} from "./tables.ts";

const LISTED_THREADS = 50;
/** How often a thread that keeps changing here, such as by being read, is tried again. */
const CATCH_UP_ATTEMPTS = 5;
const FREE_SPACE_HEADROOM = 1.2;

export type HistoryImportProgress = Partial<
  Pick<
    HistoryTransferJob,
    | "phase"
    | "threadsDone"
    | "threadsTotal"
    | "attachmentsCopied"
    | "existingThreads"
    | "updatedThreads"
    | "updatedGroups"
    | "caughtUpThreads"
    | "behindThreads"
    | "behindThreadCount"
    | "projectsCreated"
    | "scheduledTasks"
    | "scheduledTasksSkipped"
    | "failedThreads"
    | "failedThreadCount"
  >
>;

export interface HistoryImportOptions {
  /**
   * Threads put back as the source has them. The caller asked the user, and says when the one that
   * may go was last changed, or null for one that was deleted here.
   */
  readonly replace?: ReadonlyMap<string, string | null>;
}

const isHistoryTransferError = Schema.is(HistoryTransferError);
const decodeTask = Schema.decodeUnknownEffect(ScheduledTaskUpsertInput);
const parseJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

const toTransferError = (detail: string) => (cause: unknown) =>
  isHistoryTransferError(cause)
    ? cause
    : new HistoryTransferError({ reason: "failed", detail, cause });

export class HistoryImporter extends Context.Service<
  HistoryImporter,
  {
    /** What an import of this folder would add, without changing anything. */
    readonly preview: (
      input: HistoryImportInput,
    ) => Effect.Effect<HistoryImportPreview, HistoryTransferError>;
    /**
     * Adds the folder's threads that are not here yet, brings the others up to date where nobody
     * carried them on here, and files them as the folder has them. Stopping it keeps whole
     * threads only.
     */
    readonly import: (
      input: HistoryImportInput,
      onProgress?: (progress: HistoryImportProgress) => Effect.Effect<void>,
      options?: HistoryImportOptions,
    ) => Effect.Effect<void, HistoryTransferError>;
    /** Removes or completes the thread an import was on when the server stopped. */
    readonly recover: Effect.Effect<void, HistoryTransferError>;
  }
>()("t3/historyTransfer/HistoryImporter") {}

interface OpenSource {
  readonly source: HistorySource;
  readonly databasePath: string;
  readonly sql: SqlClient.SqlClient;
  readonly needsUpgrade: boolean;
  readonly index: ReadonlyArray<ThreadIndexRow>;
  /** When this history was written, or the last thing in it when nothing says. */
  readonly writtenAt: string;
}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const config = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const random = yield* SecureRandom.SecureRandom;
  const eventSink = yield* EventSink.EventSinkV2;
  const threadCommands = yield* ThreadCommandExecutor.ThreadCommandExecutor;
  const projects = yield* ProjectService.ProjectService;
  const scheduledTasks = yield* ScheduledTaskService.ScheduledTaskService;
  const repositories = yield* RepositoryIdentityResolver.RepositoryIdentityResolver;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const services = yield* Effect.context<
    FileSystem.FileSystem | Path.Path | ServerConfig.ServerConfig
  >();

  const openDatabase = Effect.fnUntraced(function* (filename: string) {
    const context = yield* Layer.build(
      NodeSqliteClient.layer({ filename, readonly: true, writerWorker: true }),
    );
    const source = Context.get(context, SqlClient.SqlClient);
    yield* source`PRAGMA trusted_schema = OFF`;
    return source;
  });

  /** Opens the folder read-only for the enclosing scope. */
  const openSource = Effect.fn("HistoryImporter.openSource")(function* (
    requested: string,
    workDir: Effect.Effect<string, HistoryTransferError, Scope.Scope>,
  ) {
    const source = yield* locateHistorySource(requested);
    const databasePath =
      source.kind === "archive" ? source.databasePath : yield* settle(source, workDir);
    const uri = readOnlyDatabaseUri(databasePath, { immutable: true });
    const needsUpgrade = (yield* readSchemaVersion(uri)) < BUILD_MIGRATION_HEAD;
    const sourceSql = yield* openDatabase(uri);
    const index = yield* readThreadIndex(sourceSql, "main");
    const [last] = yield* sourceSql.unsafe<{ readonly at: string | null }>(
      `SELECT MAX(updated_at) AS at FROM ${THREADS_TABLE}`,
    );
    return {
      source,
      databasePath,
      sql: sourceSql,
      needsUpgrade,
      index,
      writtenAt: source.manifest?.createdAt ?? last?.at ?? "",
    } satisfies OpenSource;
  });

  const settle = Effect.fnUntraced(function* (
    source: HistorySource,
    workDir: Effect.Effect<string, HistoryTransferError, Scope.Scope>,
  ) {
    const wal = yield* fileSystem
      .stat(`${source.databasePath}-wal`)
      .pipe(Effect.orElseSucceed(() => null));
    return wal === null || Number(wal.size) === 0
      ? source.databasePath
      : yield* settleSourceDatabase(source, yield* workDir);
  });

  /** A temporary folder for the enclosing scope, made only when a source needs converting. */
  const scopedWorkDir = Effect.cached(
    Effect.acquireRelease(
      Effect.gen(function* () {
        const directory = path.join(
          config.stateDir,
          `history-import-${yield* random.uuidV4().pipe(Effect.orDie)}`,
        );
        yield* fileSystem.makeDirectory(directory, { mode: 0o700 });
        return directory;
      }).pipe(Effect.mapError(toTransferError("Could not create a temporary folder."))),
      (directory) =>
        fileSystem.remove(directory, { recursive: true, force: true }).pipe(Effect.ignore),
    ),
  );

  const selectThreads = Effect.fn("HistoryImporter.selectThreads")(function* (
    index: ReadonlyArray<ThreadIndexRow>,
  ) {
    const here = new Set(
      (yield* sql.unsafe<{ readonly id: string }>(
        `SELECT thread_id AS id FROM ${THREADS_TABLE}`,
      )).map((row) => row.id),
    );
    const selected = closeThreadSelection(index, () => true);
    return {
      fresh: selected.filter((thread) => !here.has(thread.threadId)),
      existing: selected.filter((thread) => here.has(thread.threadId)),
      deleted: index.length - selected.length,
    };
  });

  const matchProjects = Effect.fn("HistoryImporter.matchProjects")(function* (
    open: Pick<OpenSource, "source" | "sql">,
    projectIds: ReadonlySet<string>,
    mapPath: MapPath | null,
  ) {
    const targets: Array<TargetProject> = [];
    for (let cursor: number | null = 0; cursor !== null;) {
      const page: Effect.Success<ReturnType<typeof projects.listPage>> = yield* projects.listPage({
        cursor,
        limit: 100,
      });
      targets.push(
        ...page.projects.map((project) => ({
          id: project.id,
          title: project.title,
          workspaceRoot: project.workspaceRoot,
          repositoryKey: project.repositoryIdentity?.canonicalKey ?? null,
        })),
      );
      cursor = page.nextCursor;
    }
    const keys = new Map(
      open.source.manifest?.projects.map((project) => [project.id, project.repositoryKey]),
    );
    const rows = yield* open.sql.unsafe<Record<string, unknown>>(
      `SELECT * FROM ${PROJECTS_TABLE} ORDER BY created_at, project_id`,
    );
    const matches = new Map<string, ProjectMatch>();
    for (const row of rows) {
      const read = readSourceProject(row, mapPath);
      if (read === null || !projectIds.has(read.id)) continue;
      const realRoot = yield* fileSystem
        .realPath(read.workspaceRoot)
        .pipe(Effect.orElseSucceed(() => null));
      const repositoryKey =
        keys.get(read.id) ??
        (realRoot === null
          ? null
          : ((yield* repositories.resolve(realRoot).pipe(Effect.orElseSucceed(() => null)))
              ?.canonicalKey ?? null));
      const match = matchProject({ ...read, realRoot, repositoryKey }, targets);
      matches.set(read.id, match);
      // A later project at the same folder joins this one, as a folder has one project.
      if (match.target === null) {
        targets.push({
          id: read.id,
          title: read.title,
          workspaceRoot: read.workspaceRoot,
          repositoryKey: null,
        });
      }
    }
    return matches;
  });

  const readTasks = Effect.fn("HistoryImporter.readTasks")(function* (
    source: SqlClient.SqlClient,
    projectIds: ReadonlySet<string>,
  ) {
    const known = new Set(
      (yield* sql<{ readonly id: string }>`
        SELECT id FROM fork_history_imports WHERE kind = 'scheduled_task'
        UNION SELECT task_id FROM scheduled_tasks
      `).map((row) => row.id),
    );
    const rows = yield* source.unsafe<Record<string, unknown>>(
      `SELECT * FROM ${SCHEDULED_TASKS_TABLE} ORDER BY created_at, task_id`,
    );
    return rows.filter(
      (row) => projectIds.has(String(row.project_id)) && !known.has(String(row.task_id)),
    );
  });

  const planOrganization = Effect.fn("HistoryImporter.planOrganization")(
    function* (
      open: Pick<OpenSource, "source" | "sql">,
      existing: ReadonlyArray<ThreadIndexRow>,
      overwrite: boolean,
    ) {
      const { manifest, threadGroups } = open.source;
      const origin: GroupOrigin = {
        environmentId: manifest?.sourceEnvironmentId ?? null,
        createdAt: manifest?.createdAt ?? null,
      };
      const { threadGroups: here } = yield* serverSettings.getSettings;
      return {
        origin,
        here,
        groups: yield* planGroupUpdates(threadGroups, here, origin, overwrite),
        threads: yield* planFilingUpdates(
          open.sql,
          new Set(existing.map((thread) => thread.threadId)),
          overwrite,
        ),
      };
    },
    Effect.provideService(SqlClient.SqlClient, sql),
  );

  /** Files the threads already here as the source has them, and brings its group settings. */
  const updateOrganization = Effect.fn("HistoryImporter.updateOrganization")(
    function* (...[open, existing, overwrite]: Parameters<typeof planOrganization>) {
      const { origin, here, groups, threads } = yield* planOrganization(open, existing, overwrite);
      const changed = Object.keys(groups.changed);
      if (changed.length > 0) {
        yield* serverSettings.updateSettings({ threadGroups: { ...here, ...groups.changed } });
      }
      yield* recordGroups(open.source.threadGroups, [...changed, ...groups.same], origin);
      let updatedThreads = 0;
      for (const update of threads.updates) {
        const id = historyFilingEventId(
          update.source.id,
          yield* random.uuidV4().pipe(Effect.orDie),
        );
        const applied = yield* applyFilingUpdate(update, id, (event) =>
          eventSink.write({ events: [event] }),
        );
        if (applied) updatedThreads += 1;
      }
      return { updatedThreads, updatedGroups: changed.length };
    },
    Effect.provideService(SqlClient.SqlClient, sql),
  );

  const planUpdates = (
    open: Pick<OpenSource, "sql">,
    existing: ReadonlyArray<ThreadIndexRow>,
  ): Effect.Effect<CatchUpPlan, SqlError.SqlError> =>
    planCatchUp(open.sql, existing).pipe(Effect.provideService(SqlClient.SqlClient, sql));

  const behind = (kept: CatchUpPlan["kept"]) => ({
    behindThreadCount: kept.length,
    behindThreads: kept
      .slice(0, LISTED_THREADS)
      .map(({ thread: { threadId, title }, reason }) => ({ threadId, title, reason })),
  });

  const projectIdsOf = (threads: ReadonlyArray<ThreadIndexRow>) =>
    new Set(threads.map((thread) => thread.projectId));

  const preview: HistoryImporter["Service"]["preview"] = Effect.fn("HistoryImporter.preview")(
    function* (input) {
      const mapPath = yield* makeMapPath(input.mapHome);
      const open = yield* openSource(input.source, yield* scopedWorkDir);
      const { fresh, existing, deleted } = yield* selectThreads(open.index);
      const used = projectIdsOf([...fresh, ...existing]);
      const matches = yield* matchProjects(open, used, mapPath);
      const tasks = yield* readTasks(open.sql, used);
      const organization = yield* planOrganization(open, existing, input.overwrite === true);
      const catchUp = yield* planUpdates(open, existing);
      const inProject = (threads: ReadonlyArray<ThreadIndexRow>, id: string) =>
        threads.filter((thread) => thread.projectId === id).length;
      return {
        kind: open.source.kind,
        source: open.source.folder,
        createdAt: open.source.manifest?.createdAt ?? null,
        needsUpgrade: open.needsUpgrade,
        newThreads: fresh.length,
        existingThreads: existing.length,
        updatedThreads: organization.threads.updates.length,
        caughtUpThreads: catchUp.updates.length,
        ...behind(catchUp.kept),
        keptThreads: organization.threads.kept,
        updatedGroups: Object.keys(organization.groups.changed).length,
        keptGroups: organization.groups.kept,
        deletedThreads: deleted,
        scheduledTasks: tasks.length,
        projects: [...matches.values()].map(({ source, match, target }) => ({
          sourceProjectId: source.id,
          title: source.title,
          workspaceRoot: source.workspaceRoot,
          match,
          targetTitle: target?.title ?? null,
          targetWorkspaceRoot: target?.workspaceRoot ?? null,
          newThreads: inProject(fresh, source.id),
          existingThreads: inProject(existing, source.id),
        })),
      };
    },
    Effect.scoped,
    Effect.provide(services),
    Effect.mapError(toTransferError("Could not read that history.")),
  );

  const threadRows = (threadId: string) =>
    THREAD_TABLES.toReversed().map(({ name, thread }) =>
      sql.unsafe(`DELETE FROM ${name} WHERE ${thread} = ?`, [threadId]),
    );

  const discardThread = (threadId: string) =>
    sql.withTransaction(
      sql.batch([
        ...threadRows(threadId),
        sql`DELETE FROM fork_history_imports WHERE kind = 'thread' AND id = ${threadId}`,
      ]),
    );

  const completeThread = (threadId: string) =>
    sql.withTransaction(
      sql.batch([
        // A fork shows the runs its source had when it was made, which the source's rows alone
        // no longer say after a rollback.
        sql.unsafe(
          `UPDATE ${THREADS_TABLE} SET fork_run_ids_json = imported.fork_run_ids_json
           FROM fork_history_imports AS imported
           WHERE imported.kind = 'thread' AND imported.id = ? AND thread_id = imported.id
             AND imported.fork_run_ids_json IS NOT NULL`,
          [threadId],
        ),
        // Messages are indexed as they are written, before their thread says it is not searchable.
        sql`
          DELETE FROM orchestration_v2_message_search
          WHERE rowid IN (
            SELECT rowid FROM orchestration_v2_projection_messages
            WHERE thread_id = ${threadId} AND streaming = 0
          ) AND NOT EXISTS (
            SELECT 1 FROM orchestration_v2_projection_threads AS threads
            WHERE threads.thread_id = ${threadId} AND ${searchableThreadCondition(sql)}
          )
        `,
        sql`
          UPDATE fork_history_imports SET state = 'complete', fork_run_ids_json = NULL
          WHERE kind = 'thread' AND id = ${threadId}
        `,
      ]),
    );

  const recover = Effect.gen(function* () {
    const unfinished = yield* sql<{ readonly id: string; readonly landed: number }>`
      SELECT id, EXISTS (
        SELECT 1 FROM orchestration_v2_projection_threads WHERE thread_id = id
      ) AS landed
      FROM fork_history_imports WHERE kind = 'thread' AND state = 'copying'
    `;
    for (const { id, landed } of unfinished) {
      yield* landed === 1 ? completeThread(id) : discardThread(id);
    }
  }).pipe(
    Effect.mapError(toTransferError("Could not clear up an earlier import.")),
    Effect.withSpan("HistoryImporter.recover"),
  );

  /** The rows of one thread in order, a bounded part at a time. */
  const copyRows = Effect.fnUntraced(function* (
    source: SqlClient.SqlClient,
    tables: ReadonlyArray<SourceTable>,
    thread: {
      readonly threadId: string;
      readonly endedAt: string;
      readonly mapPath: MapPath | null;
    },
  ) {
    const attachments = new Set<string>();
    for (const table of tables) {
      const quoted = table.columns.map(quoteIdentifier);
      const insert = `INSERT INTO ${table.name} (${quoted.join(", ")}) VALUES (${quoted.map(() => "?").join(", ")})`;
      for (const rowIds of yield* readRowChunks(source, table, thread.threadId)) {
        const chunk = yield* readRows(source, table, rowIds);
        const ready: Array<Exclude<ReturnType<typeof importedRow>, UnreadableRow>> = [];
        for (const row of chunk) {
          const checked = importedRow(table.name, row, {
            threadId: thread.threadId,
            threadColumn: table.thread,
            endedAt: thread.endedAt,
            mapPath: thread.mapPath,
          });
          if (checked instanceof UnreadableRow) return yield* Effect.fail(checked);
          ready.push(checked);
          for (const id of checked.attachmentIds) attachments.add(id);
        }
        yield* sql.withTransaction(
          sql.batch(
            ready.map(({ row }) =>
              sql.unsafe(
                insert,
                table.columns.map((column) => row[column] as string | number | null),
              ),
            ),
          ),
        );
      }
    }
    return attachments;
  });

  /** A link's address opens in the browser, so only web addresses come across. */
  const isSafeGroupRow = (row: Record<string, unknown>) =>
    typeof row.url !== "string" || /^https?:\/\//i.test(row.url);

  /** Adds the settings and links of the tab group a thread sits in, next to any that are here. */
  const groupStatements = Effect.fnUntraced(function* (
    source: SqlClient.SqlClient,
    groupColumns: ReadonlyMap<string, ReadonlyArray<string>>,
    threadId: string,
    wanted: (row: Record<string, unknown>) => boolean,
  ) {
    const statements: Array<Statement> = [];
    for (const [table, columns] of groupColumns) {
      const quoted = columns.map(quoteIdentifier).join(", ");
      const rows = yield* source.unsafe<Record<string, unknown>>(
        `SELECT ${quoted} FROM ${table}
         WHERE group_id IN (SELECT group_id FROM fork_thread_tabs WHERE thread_id = ?)`,
        [threadId],
      );
      for (const row of rows.filter((row) => isSafeGroupRow(row) && wanted(row))) {
        statements.push({
          sql: `INSERT OR IGNORE INTO ${table} (${quoted}) VALUES (${columns.map(() => "?").join(", ")})`,
          values: columns.map((column) => row[column] as string | number | null),
        });
      }
    }
    return statements;
  });

  const readSourceThread = Effect.fnUntraced(function* (
    source: SqlClient.SqlClient,
    input: Parameters<typeof importedThread>[1],
  ) {
    const [stored] = yield* source.unsafe<{
      readonly payload_json: unknown;
      readonly updated_at: string;
      readonly fork_run_ids_json: string | null;
    }>(
      `SELECT payload_json, updated_at, fork_run_ids_json FROM ${THREADS_TABLE} WHERE thread_id = ?`,
      [input.threadId],
    );
    const thread: OrchestrationV2AppThread | UnreadableRow = importedThread(
      stored?.payload_json,
      input,
    );
    if (thread instanceof UnreadableRow) return yield* Effect.fail(thread);
    return { stored: stored!, thread };
  });

  /**
   * A fork reads the turns it started from out of the thread it was made from. When that thread is
   * here but went another way, those turns are missing here or are different ones.
   */
  const requireInheritedRuns = Effect.fnUntraced(function* (
    source: SqlClient.SqlClient,
    threadId: string,
  ) {
    const [parent] = yield* source.unsafe<{ readonly id: string }>(
      `SELECT json_extract(payload_json, '$.forkedFrom.threadId') AS id
       FROM ${THREADS_TABLE} WHERE thread_id = ? AND json_valid(payload_json)
         AND json_extract(payload_json, '$.forkedFrom.type') = 'run'`,
      [threadId],
    );
    if (parent === undefined) return;
    const here = yield* sql.unsafe<{ readonly id: string; readonly at: string }>(
      `SELECT run_id AS id, requested_at AS at FROM orchestration_v2_projection_runs WHERE thread_id = ?`,
      [parent.id],
    );
    if (here.length === 0) return;
    const inherited = yield* source.unsafe<{ readonly id: string; readonly at: string }>(
      `SELECT run.run_id AS id, run.requested_at AS at
       FROM orchestration_v2_projection_runs AS run
       JOIN ${THREADS_TABLE} AS fork ON fork.thread_id = ?
       JOIN orchestration_v2_projection_runs AS point
         ON point.run_id = json_extract(fork.payload_json, '$.forkedFrom.runId')
       WHERE run.thread_id = point.thread_id AND run.ordinal <= point.ordinal`,
      [threadId],
    );
    const known = new Map(here.map((run) => [run.id, run.at]));
    if (inherited.some((run) => known.get(run.id) !== run.at)) {
      return yield* Effect.fail(
        new UnreadableRow(
          "It was forked from a thread that went on differently here, so it would show the wrong messages.",
        ),
      );
    }
  });

  const importThread = Effect.fn("HistoryImporter.importThread")(function* (input: {
    readonly source: SqlClient.SqlClient;
    readonly tables: Parameters<typeof copyRows>[1];
    readonly groupColumns: ReadonlyMap<string, ReadonlyArray<string>>;
    readonly files: AttachmentFiles;
    readonly threadId: ThreadId;
    readonly projectId: ProjectId;
    readonly archiveId: string | null;
    readonly environmentId: string | null;
    readonly mapPath: MapPath | null;
    readonly home: HistoryImportHome | undefined;
    readonly writtenAt: string;
  }) {
    const { source, threadId } = input;
    yield* requireInheritedRuns(source, threadId);
    const { stored, thread } = yield* readSourceThread(source, {
      threadId,
      projectId: input.projectId,
      mapPath: input.mapPath,
    });
    const now = yield* DateTime.now;

    // Everything written from here is undone by thread id, so nothing may be there already.
    yield* sql.withTransaction(
      Effect.gen(function* () {
        const taken = yield* sql.unsafe<{ readonly taken: number }>(
          `SELECT ${[
            `EXISTS (SELECT 1 FROM ${THREADS_TABLE} WHERE thread_id = ?1)`,
            ...THREAD_TABLES.map(
              (table) => `EXISTS (SELECT 1 FROM ${table.name} WHERE ${table.thread} = ?1)`,
            ),
          ].join(" OR ")} AS taken`,
          [threadId],
        );
        if (taken[0]?.taken !== 0) {
          return yield* Effect.fail(
            new UnreadableRow("This T3 Code already has something stored for it."),
          );
        }
        yield* sql`
          INSERT OR REPLACE INTO fork_history_imports
            (kind, id, state, archive_id, source_environment_id, fork_run_ids_json, filing_json,
             imported_at)
          VALUES ('thread', ${threadId}, 'copying', ${input.archiveId}, ${input.environmentId},
            ${stored.fork_run_ids_json}, ${importedFiling(thread, {
              updatedAt: stored.updated_at,
              sourceAt: input.writtenAt,
              home: input.home,
            })},
            ${DateTime.formatIso(now)})
        `;
      }),
    );

    return yield* Effect.gen(function* () {
      const attachmentIds = yield* copyRows(source, input.tables, {
        threadId,
        endedAt: stored.updated_at,
        mapPath: input.mapPath,
      });
      yield* runStatements(
        yield* groupStatements(source, input.groupColumns, threadId, () => true),
      );
      const copied = yield* Effect.forEach(
        threadAttachmentNames(input.files, threadId, attachmentIds),
        (name) => copyAttachment(name, input.files.directory, config.attachmentsDir),
        { concurrency: 4 },
      );
      yield* eventSink
        .write({
          events: [
            {
              id: historyImportEventId(threadId),
              type: "thread.created",
              threadId,
              providerInstanceId: thread.providerInstanceId,
              occurredAt: now,
              payload: thread,
            },
          ],
        })
        .pipe(Effect.andThen(completeThread(threadId)), Effect.uninterruptible);
      return copied.filter(Boolean).length;
    }).pipe(
      Effect.onError(() =>
        // A thread that landed is whole; only its bookkeeping is left, which the next start does.
        sql.unsafe(`SELECT 1 FROM ${THREADS_TABLE} WHERE thread_id = ?`, [threadId]).pipe(
          Effect.flatMap((landed) => (landed.length > 0 ? Effect.void : discardThread(threadId))),
          Effect.catch((cause) =>
            Effect.logWarning("could not remove a partly imported thread", { threadId, cause }),
          ),
        ),
      ),
    );
  });

  /**
   * Adds what the source has gained to a thread nobody carried on here. Everything lands in one
   * transaction, so stopping or failing leaves the thread as it was. Returns why it was left
   * alone when it changed here since the plan was made.
   */
  const catchUpThread = Effect.fn("HistoryImporter.catchUpThread")(
    function* (input: Omit<Parameters<typeof importThread>[0], "projectId" | "mapPath">) {
      const { source, threadId } = input;
      yield* followSource(threadId);
      const first = yield* readThreadHere(threadId);
      if (first === null) return yield* Effect.fail(new UnreadableRow("It is no longer here."));
      if (first.reason !== null) return first.reason;
      const home = input.home ?? first.filing.home;
      const mapPath = yield* makeMapPath(home);
      const { stored, thread } = yield* readSourceThread(source, {
        threadId,
        projectId: first.thread.projectId,
        mapPath,
      });
      const { statements, attachments } = yield* planRows(source, input.tables, {
        threadId,
        endedAt: stored.updated_at,
        mapPath,
        knownUntil: first.knownUntil,
      });
      const [tab] = yield* sql<{ readonly id: string }>`
        SELECT group_id AS id FROM fork_thread_tabs WHERE thread_id = ${threadId}
      `;
      const groups = yield* groupStatements(
        source,
        input.groupColumns,
        threadId,
        // A link from before the last import came with it, and was removed here since.
        (row) =>
          (tab === undefined || row.group_id === tab.id) &&
          (typeof row.linked_at !== "string" || row.linked_at > first.knownUntil),
      );
      const worktreeExists =
        first.thread.worktreePath !== null &&
        (yield* fileSystem
          .exists(first.thread.worktreePath)
          .pipe(Effect.orElseSucceed(() => false)));
      // Files only ever add to the folder, and a copy left by a failure is used by the next try.
      const copied = yield* Effect.forEach(
        threadAttachmentNames(input.files, threadId, attachments),
        (name) => copyAttachment(name, input.files.directory, config.attachmentsDir),
        { concurrency: 4 },
      );

      const attempt = Effect.gen(function* () {
        const here = yield* readThreadHere(threadId);
        if (here === null) return yield* Effect.fail(new UnreadableRow("It is no longer here."));
        if (here.reason !== null) return here.reason;
        const now = yield* DateTime.now;
        const merged = mergedThread(thread, here.thread, here.filing.settings, worktreeExists);
        const written = yield* eventSink.write({
          events: [
            {
              id: historyCatchUpEventId(threadId, yield* random.uuidV4().pipe(Effect.orDie)),
              type: "thread.created",
              threadId,
              providerInstanceId: merged.providerInstanceId,
              occurredAt: now,
              payload: merged,
            },
          ],
          onlyIf: Effect.gen(function* () {
            const current = yield* readThreadHere(threadId);
            if (current?.payload !== here.payload || current.reason !== null) return false;
            yield* runStatements([...statements, ...groups]);
            yield* sql`
              UPDATE fork_history_imports
              SET archive_id = ${input.archiveId}, source_environment_id = ${input.environmentId},
                imported_at = ${DateTime.formatIso(now)},
                filing_json = ${caughtUpFiling(here.filingJson, thread, {
                  updatedAt: stored.updated_at,
                  sourceAt: input.writtenAt,
                  home,
                })}
              WHERE kind = 'thread' AND id = ${threadId}
            `;
            return true;
          }).pipe(Effect.provideService(SqlClient.SqlClient, sql), Effect.orDie),
        });
        return written.length > 0 ? copied.filter(Boolean).length : null;
      });
      for (let tries = 0; tries < CATCH_UP_ATTEMPTS; tries++) {
        // A message being sent here reads the thread, then writes: it must see all of this or none.
        const result = yield* threadCommands.withLock(threadId, attempt);
        if (result !== null) return result;
      }
      return yield* Effect.fail(
        new UnreadableRow("It kept changing here. Import again to add it."),
      );
    },
    Effect.provideService(SqlClient.SqlClient, sql),
  );

  /**
   * Puts a thread back as the source has it, in place of the one here or one that was deleted
   * here. It changes in one transaction, so stopping or failing leaves what was there.
   */
  const replaceThread = Effect.fn("HistoryImporter.replaceThread")(function* (
    input: Omit<Parameters<typeof importThread>[0], "home"> & {
      readonly expected: string | null | undefined;
    },
  ) {
    const { source, threadId } = input;
    yield* requireInheritedRuns(source, threadId);
    const readHere = Effect.map(
      sql.unsafe<{
        readonly project_id: string;
        readonly updated_at: string;
        readonly deleted_at: string | null;
        readonly running: number;
        readonly shown: number;
      }>(
        `SELECT project_id, updated_at, deleted_at,
           EXISTS (SELECT 1 FROM orchestration_v2_projection_runs AS run
             WHERE run.thread_id = ?1
               AND run.status IN ('preparing', 'queued', 'starting', 'running', 'waiting')) AS running,
           EXISTS (SELECT 1 FROM ${THREADS_TABLE} AS fork
             WHERE fork.deleted_at IS NULL AND json_valid(fork.payload_json)
               AND json_extract(fork.payload_json, '$.forkedFrom.type') = 'run'
               AND json_extract(fork.payload_json, '$.forkedFrom.threadId') = ?1) AS shown
         FROM ${THREADS_TABLE} WHERE thread_id = ?1`,
        [threadId],
      ),
      (rows) => rows[0],
    );
    const here = yield* readHere;
    const refusal = (state: typeof here) =>
      state?.running === 1
        ? "It is running here. Stop it or wait for it, then restore it again."
        : state?.shown === 1
          ? "Another thread was forked from it and still shows its messages. Restore it as a new thread instead."
          : state !== undefined &&
              (state.deleted_at === null ? state.updated_at : null) !== input.expected
            ? "It changed here in the meantime, so it was left as it is. Try again."
            : null;
    const reason = refusal(here);
    if (reason !== null) return yield* Effect.fail(new UnreadableRow(reason));
    const { stored, thread } = yield* readSourceThread(source, {
      threadId,
      projectId:
        here === undefined || here.deleted_at !== null
          ? input.projectId
          : ProjectId.make(here.project_id),
      mapPath: input.mapPath,
    });
    const attachments = new Set<string>();
    const inserts: Array<Statement> = [];
    for (const table of input.tables) {
      const columns = table.columns.map(quoteIdentifier).join(", ");
      const insert = `INSERT INTO ${table.name} (${columns}) VALUES (${table.columns.map(() => "?").join(", ")})`;
      for (const rowIds of yield* readRowChunks(source, table, threadId)) {
        for (const row of yield* readRows(source, table, rowIds)) {
          const checked = importedRow(table.name, row, {
            threadId,
            threadColumn: table.thread,
            endedAt: stored.updated_at,
            mapPath: input.mapPath,
          });
          if (checked instanceof UnreadableRow) return yield* Effect.fail(checked);
          for (const id of checked.attachmentIds) attachments.add(id);
          inserts.push({
            sql: insert,
            values: table.columns.map((column) => checked.row[column] as string | number | null),
          });
        }
      }
    }
    const copied = yield* Effect.forEach(
      threadAttachmentNames(input.files, threadId, attachments),
      (name) => copyAttachment(name, input.files.directory, config.attachmentsDir),
      { concurrency: 4 },
    );
    const now = yield* DateTime.now;
    const restored: OrchestrationV2AppThread = {
      ...thread,
      archivedAt: null,
      deletedAt: null,
      updatedAt: now,
    };
    const written = yield* threadCommands.withLock(
      threadId,
      eventSink.write({
        events: [
          {
            id: historyCatchUpEventId(threadId, yield* random.uuidV4().pipe(Effect.orDie)),
            type: "thread.created",
            threadId,
            providerInstanceId: restored.providerInstanceId,
            occurredAt: now,
            payload: restored,
          },
        ],
        onlyIf: Effect.gen(function* () {
          if (refusal(yield* readHere) !== null) return false;
          yield* sql.batch(threadRows(threadId));
          yield* runStatements(inserts);
          yield* sql`
            INSERT OR REPLACE INTO fork_history_imports
              (kind, id, state, archive_id, source_environment_id, filing_json, imported_at)
            VALUES ('thread', ${threadId}, 'complete', ${input.archiveId}, ${input.environmentId},
              ${importedFiling(restored, {
                updatedAt: stored.updated_at,
                sourceAt: input.writtenAt,
                home: undefined,
              })},
              ${DateTime.formatIso(now)})
          `;
          return true;
        }).pipe(Effect.provideService(SqlClient.SqlClient, sql), Effect.orDie),
      }),
    );
    if (written.length === 0) {
      return yield* Effect.fail(
        new UnreadableRow("It changed here in the meantime, so it was left as it is. Try again."),
      );
    }
    return copied.filter(Boolean).length;
  });

  const createProject = Effect.fn("HistoryImporter.createProject")(function* ({
    source,
  }: ProjectMatch) {
    const uuid = random.uuidV4().pipe(Effect.orDie);
    const wanted = ProjectId.make(source.id);
    const used = yield* projects.getById(wanted, { includeDeleted: true });
    const projectId = Option.isNone(used)
      ? wanted
      : ProjectId.make(`project:history:${yield* uuid}`);
    const create = {
      projectId,
      title: source.title,
      workspaceRoot: source.workspaceRoot,
      allowMissingWorkspaceRoot: true,
      ...(source.defaultModelSelection === undefined
        ? {}
        : { defaultModelSelection: source.defaultModelSelection }),
      ...(source.scripts.length === 0 ? {} : { scripts: source.scripts }),
    };
    yield* projects
      .create({
        ...create,
        trackedFolders: source.trackedFolders,
        commandId: CommandId.make(`history-import:project:${yield* uuid}`),
      })
      .pipe(
        // Its extra folders or actions may not be valid here; its threads still need a home.
        Effect.catchTags({
          ProjectInvalidError: () =>
            Effect.flatMap(uuid, (id) =>
              projects.create({
                projectId,
                title: source.title,
                workspaceRoot: source.workspaceRoot,
                allowMissingWorkspaceRoot: true,
                commandId: CommandId.make(`history-import:project:${id}`),
              }),
            ),
        }),
      );
    yield* projects
      .update({
        projectId,
        commandId: CommandId.make(`history-import:project:${yield* uuid}`),
        ...(source.projectIcon === undefined ? {} : { projectIcon: source.projectIcon }),
        ...(source.faviconPath === undefined ? {} : { faviconPath: source.faviconPath }),
        ...(source.defaultThreadEnvMode === undefined
          ? {}
          : { defaultThreadEnvMode: source.defaultThreadEnvMode }),
        ...(source.pinned ? { pinned: true } : {}),
        ...(source.archived ? { archived: true } : {}),
      })
      .pipe(
        Effect.catch((cause) =>
          Effect.logWarning("an imported project kept only its name and folder", {
            projectId,
            cause,
          }),
        ),
      );
    return projectId;
  });

  /** Saves a task switched off, and without the thread when that did not come across. */
  const importTask = Effect.fn("HistoryImporter.importTask")(function* (
    row: Record<string, unknown>,
    projectId: ProjectId,
    archive: { readonly id: string | null; readonly environmentId: string | null },
    mapPath: MapPath | null,
  ) {
    const json = (value: unknown) => Option.getOrUndefined(parseJson(value));
    const schedule = json(row.schedule_json);
    const strategy = json(row.workspace_strategy_json);
    const task = yield* decodeTask({
      id: row.task_id,
      title: row.title,
      prompt: row.prompt,
      enabled: false,
      // The signing secret stays behind, and a signature check cannot be saved without one.
      schedule:
        typeof schedule === "object" &&
        schedule !== null &&
        "type" in schedule &&
        schedule.type === "webhook"
          ? { ...schedule, signature: null }
          : schedule,
      projectId,
      threadId: row.thread_id,
      threadMode: row.thread_mode,
      sendMode: row.send_mode,
      workspaceStrategy: mapPath === null ? strategy : relocateStrategy(strategy, mapPath),
      modelSelection: json(row.model_selection_json),
      runtimeMode: row.runtime_mode,
      interactionMode: row.interaction_mode,
      createdBy: row.created_by,
      creationSource: row.creation_source,
      ...(row.gate_script == null ? {} : { gateScript: row.gate_script }),
    });
    yield* scheduledTasks
      .upsert(task)
      .pipe(
        Effect.catch((error) =>
          task.threadId == null
            ? Effect.fail(error)
            : scheduledTasks.upsert({ ...task, threadId: null }),
        ),
      );
    yield* sql`
      INSERT OR REPLACE INTO fork_history_imports
        (kind, id, state, archive_id, source_environment_id, imported_at)
      VALUES ('scheduled_task', ${task.id!}, 'complete', ${archive.id}, ${archive.environmentId},
        ${DateTime.formatIso(yield* DateTime.now)})
    `;
  });

  const importHistory: HistoryImporter["Service"]["import"] = Effect.fn("HistoryImporter.import")(
    function* (input, onProgress = () => Effect.void, options = {}) {
      const mapPath = yield* makeMapPath(input.mapHome);
      yield* recover;
      const workDir = yield* scopedWorkDir;
      const open = yield* openSource(input.source, workDir);
      const selected = yield* selectThreads(open.index);
      const { fresh } = selected;
      const isReplaced = (thread: ThreadIndexRow) => options.replace?.has(thread.threadId) === true;
      const replaced = selected.existing.filter(isReplaced);
      const existing = selected.existing.filter((thread) => !isReplaced(thread));
      const catchUp = yield* planUpdates(open, existing);
      const kept = [...catchUp.kept];
      // Updates first: a new fork can read turns that its thread here is about to gain.
      const copied = [...catchUp.updates, ...replaced, ...fresh];
      yield* onProgress({
        threadsTotal: copied.length,
        existingThreads: existing.length,
        ...behind(kept),
      });
      yield* onProgress(yield* updateOrganization(open, existing, input.overwrite === true));

      const files = yield* listAttachmentFiles(open.source.attachmentsDir);
      const databaseSize = Number((yield* fileSystem.stat(open.databasePath)).size);
      const share = open.index.length === 0 ? 0 : copied.length / open.index.length;
      yield* requireFreeSpace(
        config.stateDir,
        databaseSize * share * FREE_SPACE_HEADROOM * (open.needsUpgrade ? 2 : 1),
      );

      let source = open.sql;
      if (open.needsUpgrade && copied.length > 0) {
        // Migrations write, so they run on a copy of these threads and never on the source.
        const upgraded = path.join(yield* workDir, "upgraded.sqlite");
        const wanted = new Set(copied.map((thread) => thread.threadId));
        yield* buildArchiveDatabase({
          source: open.databasePath,
          immutable: true,
          destination: upgraded,
          choose: (index) => Effect.succeed(index.filter((thread) => wanted.has(thread.threadId))),
        });
        source = yield* openDatabase(readOnlyDatabaseUri(upgraded, { immutable: true }));
      }

      const used = projectIdsOf([...fresh, ...replaced, ...existing]);
      const tasks = yield* readTasks(source, used);
      const matches = yield* matchProjects(open, used, mapPath);
      const needed = new Set([
        ...[...fresh, ...replaced].map((thread) => thread.projectId),
        ...tasks.map((task) => String(task.project_id)),
      ]);
      const projectIds = new Map<string, ProjectId>();
      let projectsCreated = 0;
      for (const [id, match] of matches) {
        if (!needed.has(id)) continue;
        if (match.target !== null) {
          // The target can itself be one this import has just created.
          projectIds.set(id, projectIds.get(match.target.id) ?? ProjectId.make(match.target.id));
          continue;
        }
        projectIds.set(id, yield* createProject(match));
        yield* onProgress({ projectsCreated: ++projectsCreated });
      }

      const archiveId = open.source.manifest?.archiveId ?? null;
      const environmentId = open.source.manifest?.sourceEnvironmentId ?? null;
      const shared = Effect.fnUntraced(function* (table: string) {
        const here = new Set(yield* tableColumns(sql, "main", table));
        return (yield* tableColumns(source, "main", table)).filter((column) => here.has(column));
      });
      const tables = (yield* Effect.forEach(THREAD_TABLES, (table) =>
        Effect.all({
          columns: shared(table.name),
          key: Effect.map(
            sql.unsafe<{ readonly name: string }>(
              `SELECT name FROM pragma_table_info(?) WHERE pk > 0 ORDER BY pk`,
              [table.name],
            ),
            (rows) => rows.map((row) => row.name),
          ),
        }).pipe(Effect.map((shape) => ({ ...table, ...shape }))),
      )).filter((table) => table.columns.length > 0);
      const groupColumns = new Map(
        (yield* Effect.forEach(GROUP_TABLES, (table) =>
          Effect.map(shared(table), (columns) => [table, columns] as const),
        )).filter(([, columns]) => columns.length > 0),
      );

      yield* fileSystem.makeDirectory(config.attachmentsDir, { recursive: true });
      yield* onProgress({ phase: "threads" });
      const failures: Array<HistoryTransferJob["failedThreads"][number]> = [];
      let failed = 0;
      let threadsDone = 0;
      let threadsTotal = copied.length;
      let attachmentsCopied = 0;
      let caughtUp = 0;
      const isFresh = new Set(fresh);
      for (const thread of copied) {
        const { threadId, projectId, title } = thread;
        const target = projectIds.get(projectId);
        const common = {
          source,
          tables,
          groupColumns,
          files,
          threadId: ThreadId.make(threadId),
          archiveId,
          environmentId,
          home: input.mapHome,
          writtenAt: open.writtenAt,
        };
        const result = yield* (
          !isFresh.has(thread) && !isReplaced(thread)
            ? catchUpThread(common)
            : target === undefined
              ? Effect.fail(new UnreadableRow("Its project is missing from this history."))
              : isReplaced(thread)
                ? replaceThread({
                    ...common,
                    projectId: target,
                    mapPath,
                    expected: options.replace?.get(threadId),
                  })
                : importThread({ ...common, projectId: target, mapPath })
        ).pipe(
          Effect.catchCause((cause) => {
            if (Cause.hasInterrupts(cause)) return Effect.failCause(cause);
            const error = Cause.squash(cause);
            return Effect.logWarning("a history import left a thread as it was", {
              threadId,
              cause: error instanceof UnreadableRow ? error.reason : error,
            }).pipe(
              Effect.as(
                error instanceof UnreadableRow
                  ? error
                  : new UnreadableRow("It could not be saved here. The server log says why."),
              ),
            );
          }),
        );
        if (result instanceof UnreadableRow) {
          failed += 1;
          if (failures.length < LISTED_THREADS) {
            failures.push({ threadId, title, reason: result.reason });
          }
        } else if (typeof result === "string") {
          kept.push({ thread, reason: result });
          yield* onProgress({ ...behind(kept), threadsTotal: --threadsTotal });
        } else {
          threadsDone += 1;
          attachmentsCopied += result;
          if (!isFresh.has(thread) && !isReplaced(thread)) caughtUp += 1;
        }
        yield* onProgress({
          threadsDone,
          caughtUpThreads: caughtUp,
          attachmentsCopied,
          failedThreadCount: failed,
          ...(result instanceof UnreadableRow ? { failedThreads: [...failures] } : {}),
        });
      }

      yield* onProgress({ phase: "finishing" });
      let saved = 0;
      let skipped = 0;
      for (const task of tasks) {
        const projectId = projectIds.get(String(task.project_id));
        const ok =
          projectId !== undefined &&
          (yield* importTask(task, projectId, { id: archiveId, environmentId }, mapPath).pipe(
            Effect.as(true),
            Effect.catch((cause) =>
              Effect.logWarning("a scheduled task was left out of a history import", {
                taskId: task.task_id,
                cause,
              }).pipe(Effect.as(false)),
            ),
          ));
        if (ok) saved += 1;
        else skipped += 1;
      }
      yield* onProgress({ scheduledTasks: saved, scheduledTasksSkipped: skipped });
    },
    Effect.scoped,
    Effect.provide(services),
    Effect.provideService(SqlClient.SqlClient, sql),
    Effect.mapError(toTransferError("The import stopped. Threads already imported are kept.")),
  );

  return HistoryImporter.of({ preview, import: importHistory, recover });
});

export const layer = Layer.effect(HistoryImporter, make);
