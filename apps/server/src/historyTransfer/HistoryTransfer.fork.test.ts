// oxlint-disable-next-line effecttsgo/node-builtin-import -- expect.poll reads outside of an Effect
import * as NodeFS from "node:fs";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { type HistoryImportInput } from "@t3tools/contracts/historyTransfer";
import { RunId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import { type ScheduledTaskUpsertInput } from "@t3tools/contracts/scheduledTask";
import type { ThreadGroups } from "@t3tools/contracts/settings";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";
import * as TestClock from "effect/testing/TestClock";

import {
  makeDynamicToolItem,
  makeUserSteer,
  turnItemUpdatedEvent,
} from "../../testkit/PersistenceFixtures.ts";
import * as ServerConfig from "../config.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ThreadCommandExecutor from "../orchestration-v2/ThreadCommandExecutor.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ServerSettings from "../serverSettings.ts";
import { closeThreadSelection, type ThreadIndexRow } from "./archiveDatabase.ts";
import * as HistoryExporter from "./HistoryExporter.ts";
import * as HistoryImporter from "./HistoryImporter.ts";
import {
  at,
  attachmentOf,
  carryOn,
  forkThread,
  machine,
  repositoryKey,
  seedProject,
  seedThread,
} from "./HistoryMachine.testkit.ts";
import { THREAD_TABLES, THREADS_TABLE } from "./tables.ts";

/** What a T3 Code stores for its threads, without the fields an import is meant to change. */
const copiedRows = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const tables: Record<string, unknown> = {};
  for (const name of [THREADS_TABLE, ...THREAD_TABLES.map((table) => table.name)]) {
    const rows = yield* sql.unsafe<Record<string, unknown>>(`SELECT * FROM ${name}`);
    tables[name] = rows
      .map((row) => {
        const payload =
          typeof row.payload_json === "string" ? JSON.parse(row.payload_json) : undefined;
        // Each machine numbers its own events.
        const { last_sequence: _, ...kept } = row;
        return { ...kept, ...(payload === undefined ? {} : { payload_json: payload }) };
      })
      .toSorted((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right)));
  }
  return tables;
});

const findable = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly id: string }>`
    SELECT messages.thread_id AS id FROM orchestration_v2_message_search AS search
    JOIN orchestration_v2_projection_messages AS messages ON messages.rowid = search.rowid
    WHERE orchestration_v2_message_search MATCH 'findable' ORDER BY id
  `;
  return rows.map((row) => row.id);
});

const importFrom = (source: string, options: Omit<HistoryImportInput, "source"> = {}) =>
  Effect.gen(function* () {
    const importer = yield* HistoryImporter.HistoryImporter;
    let last: HistoryImporter.HistoryImportProgress = {};
    yield* importer.import({ source, ...options }, (progress) =>
      Effect.sync(() => {
        last = { ...last, ...progress };
      }),
    );
    return last;
  });

const exportTo = (destination: string) =>
  Effect.flatMap(HistoryExporter.HistoryExporter, (exporter) => exporter.export({ destination }));

const withFolder = <A, E, R>(use: (root: string) => Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    return yield* use(yield* fileSystem.makeTempDirectoryScoped({ prefix: "history-transfer-" }));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer));

/** An archive of threads `one` and `two` in project `widgets`, edited before it is imported. */
const makeArchive = (
  root: string,
  edit: Effect.Effect<unknown, SqlError.SqlError, SqlClient.SqlClient> = Effect.void,
) =>
  Effect.gen(function* () {
    yield* seedProject("widgets", "/old-mac/code/widgets");
    yield* seedThread("one");
    yield* seedThread("two");
    yield* edit;
    yield* exportTo(`${root}/archive`);
    return yield* copiedRows;
  }).pipe(Effect.provide(machine(`${root}/old`)));

describe("history export and import", () => {
  it("takes a chosen subagent's parent without the parent's other subagents", () => {
    const thread = (threadId: string, parentThreadId: string | null): ThreadIndexRow => ({
      threadId,
      projectId: "project",
      title: threadId,
      createdAt: "2026-01-01T00:00:00.000Z",
      deleted: false,
      parentThreadId,
      relationship: parentThreadId === null ? null : "subagent",
      sideChat: false,
      forkSourceThreadId: null,
    });
    const index = [
      thread("root", null),
      thread("chosen", "root"),
      thread("sibling", "root"),
      thread("grandchild", "chosen"),
    ];
    const select = (id: string) =>
      closeThreadSelection(index, ({ threadId }) => threadId === id).map((row) => row.threadId);
    expect(select("chosen")).toEqual(["root", "chosen", "grandchild"]);
    expect(select("root")).toEqual(index.map((row) => row.threadId));
  });

  it.effect("brings every copied row across and adds nothing the second time", () =>
    withFolder((root) =>
      Effect.gen(function* () {
        const before = yield* makeArchive(root);
        yield* Effect.gen(function* () {
          const projections = yield* ProjectionStore.ProjectionStoreV2;
          const sql = yield* SqlClient.SqlClient;
          const fileSystem = yield* FileSystem.FileSystem;
          const config = yield* ServerConfig.ServerConfig;
          expect(yield* importFrom(`${root}/archive`)).toMatchObject({
            threadsDone: 2,
            failedThreadCount: 0,
            projectsCreated: 1,
            attachmentsCopied: 2,
          });

          const after = yield* copiedRows;
          const providerThreads = "orchestration_v2_projection_provider_threads";
          expect({ ...after, [providerThreads]: null }).toEqual({
            ...before,
            [providerThreads]: null,
          });
          // The next run has to start a new native session from the thread's history.
          const thread = yield* projections.getThreadProjection(ThreadId.make("one"));
          expect(thread.providerThreads).toMatchObject([
            {
              status: "error",
              providerSessionId: null,
              nativeMetadata: { foreignNativeId: "native-one" },
            },
          ]);
          expect(yield* findable).toEqual(["one", "two"]);
          const counts = yield* sql`
            SELECT item_count FROM orchestration_v2_projection_thread_item_counts
          `;
          expect(counts).toEqual([{ item_count: 1 }, { item_count: 1 }]);
          expect((yield* fileSystem.readDirectory(config.attachmentsDir)).toSorted()).toEqual([
            `${attachmentOf("one")}.png`,
            `${attachmentOf("two")}.png`,
          ]);

          expect(yield* importFrom(`${root}/archive`)).toMatchObject({
            threadsTotal: 0,
            existingThreads: 2,
          });
          expect(yield* copiedRows).toEqual(after);
        }).pipe(Effect.provide(machine(`${root}/new`)));
      }),
    ),
  );

  it.effect("leaves threads that are already here alone and joins their project", () =>
    withFolder((root) =>
      Effect.gen(function* () {
        yield* makeArchive(root);
        const createdProjects: Array<ProjectService.ProjectCreateInput> = [];
        yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const importer = yield* HistoryImporter.HistoryImporter;
          yield* seedThread("one", { projectId: "here" });
          yield* sql`UPDATE orchestration_v2_projection_messages SET search_text = 'kept'`;
          const rowsOfOne = sql`
            SELECT * FROM orchestration_v2_projection_messages WHERE thread_id = 'one'
          `;
          const before = yield* rowsOfOne;

          expect(yield* importer.preview({ source: `${root}/archive` })).toMatchObject({
            newThreads: 1,
            existingThreads: 1,
            projects: [{ match: "repository", targetTitle: "here", newThreads: 1 }],
          });
          expect(yield* importFrom(`${root}/archive`)).toMatchObject({ threadsDone: 1 });
          expect(yield* rowsOfOne).toEqual(before);
          expect(
            yield* sql`SELECT thread_id, project_id FROM orchestration_v2_projection_threads ORDER BY thread_id`,
          ).toEqual([
            { thread_id: "one", project_id: "here" },
            { thread_id: "two", project_id: "here" },
          ]);
          expect(createdProjects).toEqual([]);
        }).pipe(
          Effect.provide(
            machine(`${root}/new`, {
              createdProjects,
              projects: [
                { id: "here", workspaceRoot: "/new-mac/widgets", repository: repositoryKey },
              ],
            }),
          ),
        );
      }),
    ),
  );

  it.effect("ends running work and switches scheduled tasks off", () =>
    withFolder((root) =>
      Effect.gen(function* () {
        yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* seedProject("widgets", "/old-mac/code/widgets");
          yield* seedThread("busy", { running: true });
          const now = DateTime.formatIso(at);
          yield* sql`
            INSERT INTO scheduled_tasks (task_id, title, prompt, enabled, schedule_json, project_id,
              workspace_strategy_json, model_selection_json, runtime_mode, interaction_mode,
              created_by, creation_source, created_at, updated_at, next_run_at, last_run_status,
              run_count, webhook_token, webhook_secret)
            VALUES ('task', 'Hook', 'Do it', 1,
              '{"type":"webhook","signature":{"header":"x-sig","encoding":"hex","prefix":""},"maxDeliveryAgeMinutes":null}',
              'widgets', '{"type":"root"}', '{"instanceId":"codex","model":"gpt-5.4"}', 'full-access',
              'default', 'user', 'web', ${now}, ${now}, NULL, 'never', 0, 'hook-token', 'hook-secret')
          `;
          yield* exportTo(`${root}/archive`);
        }).pipe(Effect.provide(machine(`${root}/old`)));

        const savedTasks: Array<ScheduledTaskUpsertInput> = [];
        yield* Effect.gen(function* () {
          const projections = yield* ProjectionStore.ProjectionStoreV2;
          expect(yield* importFrom(`${root}/archive`)).toMatchObject({ scheduledTasks: 1 });
          const thread = yield* projections.getThreadProjection(ThreadId.make("busy"));
          expect(thread.runs.map((run) => run.status)).toEqual(["interrupted"]);
          expect(thread.turnItems.map((item) => item.status)).toEqual(["interrupted"]);
          expect(savedTasks).toMatchObject([
            { id: "task", enabled: false, schedule: { type: "webhook", signature: null } },
          ]);
          // Deleting it here must not bring it back.
          expect(yield* importFrom(`${root}/archive`)).toMatchObject({ scheduledTasks: 0 });
        }).pipe(Effect.provide(machine(`${root}/new`, { savedTasks })));

        const fileSystem = yield* FileSystem.FileSystem;
        const archive = yield* fileSystem.readFile(`${root}/archive/history.sqlite`);
        expect(Buffer.from(archive).includes("hook-")).toBe(false);
      }),
    ),
  );

  it.effect("reads a plain backup without writing to it", () =>
    withFolder((root) =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        yield* makeArchive(root);
        const config = yield* Effect.provide(
          ServerConfig.ServerConfig,
          ServerConfig.layerTest(`${root}/old`, `${root}/old`),
        );
        yield* fileSystem.copy(config.stateDir, `${root}/backup`);
        const listing = fileSystem.readDirectory(`${root}/backup`, { recursive: true });
        const before = yield* listing;
        const bytes = yield* fileSystem.readFile(`${root}/backup/statev2.sqlite`);

        yield* Effect.gen(function* () {
          const importer = yield* HistoryImporter.HistoryImporter;
          expect(yield* importer.preview({ source: `${root}/backup` })).toMatchObject({
            kind: "backup",
            newThreads: 2,
            projects: [{ match: "path" }],
          });
          expect(yield* importFrom(`${root}/backup`)).toMatchObject({ threadsDone: 2 });
          expect(yield* findable).toEqual(["one", "two"]);
        }).pipe(
          Effect.provide(
            machine(`${root}/new`, {
              projects: [{ id: "here", workspaceRoot: "/old-mac/code/widgets" }],
            }),
          ),
        );
        expect(yield* listing).toEqual(before);
        expect(yield* fileSystem.readFile(`${root}/backup/statev2.sqlite`)).toEqual(bytes);
      }),
    ),
  );

  it.effect("moves the folders it works in to a new home and leaves the chat as it was", () =>
    withFolder((root) =>
      Effect.gen(function* () {
        const scopes = "orchestration_v2_projection_checkpoint_scopes";
        yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* seedProject("widgets", "/Users/old/code/widgets");
          yield* seedProject("elsewhere", "/Users/older/code/elsewhere");
          yield* sql`
            UPDATE projection_projects SET tracked_folders_json = '[{"path":"/Users/old/code/lib","name":"lib"}]'
            WHERE project_id = 'widgets'
          `;
          yield* seedThread("one");
          yield* seedThread("two", { projectId: "elsewhere" });
          yield* sql`
            UPDATE orchestration_v2_projection_threads
            SET payload_json = json_set(payload_json, '$.worktreePath', '/Users/old/.t3/worktrees/one')
            WHERE thread_id = 'one'
          `;
          yield* sql`
            UPDATE orchestration_v2_projection_runs
            SET payload_json = json_set(payload_json, '$.workspacePreparation',
              json('{"type":"worktree","baseRef":"main","repositories":[{"path":"/Users/old/code/lib"}]}'))
            WHERE thread_id = 'one'
          `;
          yield* sql`
            UPDATE orchestration_v2_projection_messages
            SET payload_json = json_set(payload_json, '$.text', '/Users/old/code/widgets/a.ts')
            WHERE thread_id = 'one'
          `;
          const now = DateTime.formatIso(at);
          yield* sql`
            INSERT INTO scheduled_tasks (task_id, title, prompt, enabled, schedule_json, project_id,
              workspace_strategy_json, model_selection_json, runtime_mode, interaction_mode,
              created_by, creation_source, created_at, updated_at, next_run_at, last_run_status,
              run_count)
            VALUES ('task', 'Nightly', 'Look in /Users/old', 1, '{"type":"interval","everyMs":3600000}',
              'widgets', '{"type":"existing_worktree","worktreePath":"/Users/old/.t3/worktrees/one"}',
              '{"instanceId":"codex","model":"gpt-5.4"}', 'full-access', 'default', 'user', 'web',
              ${now}, ${now}, NULL, 'never', 0)
          `;
          const scope = {
            id: "scope:one",
            threadId: "one",
            runId: null,
            nodeId: "node:one",
            parentScopeId: null,
            providerThreadId: null,
            kind: "root_run",
            ordinalWithinParent: 0,
            advancesAppRunCount: true,
            cwd: "/Users/old/.t3/worktrees/one",
            repositoryPath: "/Users/old/code/lib",
            createdAt: DateTime.formatIso(at),
          };
          const columns = yield* sql.unsafe<{ readonly name: string; readonly notnull: number }>(
            `SELECT name, "notnull" FROM pragma_table_info('${scopes}')`,
          );
          const values: Record<string, unknown> = {
            scope_id: scope.id,
            thread_id: scope.threadId,
            node_id: scope.nodeId,
            kind: scope.kind,
            payload_json: JSON.stringify(scope),
          };
          const set = columns.filter(({ name, notnull }) => name in values || notnull === 1);
          yield* sql.unsafe(
            `INSERT INTO ${scopes} (${set.map(({ name }) => name).join(", ")})
             VALUES (${set.map(() => "?").join(", ")})`,
            set.map(({ name }) => (values[name] ?? 0) as string | number),
          );
          yield* exportTo(`${root}/archive`);
        }).pipe(Effect.provide(machine(`${root}/old`)));

        const savedTasks: Array<ScheduledTaskUpsertInput> = [];
        const createdProjects: Array<ProjectService.ProjectCreateInput> = [];
        yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const importer = yield* HistoryImporter.HistoryImporter;
          const input = {
            source: `${root}/archive`,
            mapHome: { from: "/Users/old/", to: "/Users/new" },
          };
          const roots = (yield* importer.preview(input)).projects.map(
            (project) => project.workspaceRoot,
          );
          expect(roots.toSorted()).toEqual([
            "/Users/new/code/widgets",
            "/Users/older/code/elsewhere",
          ]);
          expect(yield* importFrom(input.source, { mapHome: input.mapHome })).toMatchObject({
            threadsDone: 2,
            failedThreadCount: 0,
          });
          expect(createdProjects.find((project) => project.projectId === "widgets")).toMatchObject({
            workspaceRoot: "/Users/new/code/widgets",
            trackedFolders: [{ path: "/Users/new/code/lib" }],
          });
          const payload = (table: string) =>
            Effect.map(
              sql.unsafe<{ readonly payload_json: string }>(
                `SELECT payload_json FROM ${table} WHERE thread_id = 'one'`,
              ),
              (rows) => rows.map((row) => JSON.parse(row.payload_json)),
            );
          const worktreePath = "/Users/new/.t3/worktrees/one";
          expect(yield* payload(THREADS_TABLE)).toMatchObject([{ worktreePath }]);
          expect(yield* payload("orchestration_v2_projection_runs")).toMatchObject([
            {
              workspacePreparation: { repositories: [{ path: "/Users/new/code/lib" }] },
            },
          ]);
          expect(yield* payload(scopes)).toMatchObject([
            { cwd: worktreePath, repositoryPath: "/Users/new/code/lib" },
          ]);
          expect(yield* payload("orchestration_v2_projection_messages")).toMatchObject([
            { text: "/Users/old/code/widgets/a.ts" },
          ]);
          expect(savedTasks).toMatchObject([
            { prompt: "Look in /Users/old", workspaceStrategy: { worktreePath } },
          ]);
          const refused = yield* Effect.flip(
            importer.preview({ ...input, mapHome: { from: "/Users/old", to: "new" } }),
          );
          expect(refused).toMatchObject({ reason: "selection" });
        }).pipe(Effect.provide(machine(`${root}/new`, { createdProjects, savedTasks })));
      }),
    ),
  );

  it.effect("finishes an import that stopped, without half a thread in between", () =>
    withFolder((root) =>
      Effect.gen(function* () {
        yield* makeArchive(root);
        yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const importer = yield* HistoryImporter.HistoryImporter;
          const stopped = yield* importer
            .import({ source: `${root}/archive` }, (progress) =>
              progress.threadsDone === 1 ? Effect.interrupt : Effect.void,
            )
            .pipe(Effect.exit);
          expect(Exit.hasInterrupts(stopped)).toBe(true);
          expect(yield* findable).toEqual(["one"]);

          // What a server that lost power partway through the second thread leaves behind.
          yield* sql`
            INSERT INTO fork_history_imports (kind, id, state, imported_at)
            VALUES ('thread', 'two', 'copying', '2026-03-01T10:00:00.000Z')
          `;
          yield* sql`
            INSERT INTO fork_message_drafts (draft_id, thread_id, text, attachments_json, origin, created_at)
            VALUES ('draft:two', 'two', 'half', '[]', 'user', '2026-03-01T10:00:00.000Z')
          `;
          expect(yield* importFrom(`${root}/archive`)).toMatchObject({
            threadsDone: 1,
            failedThreadCount: 0,
          });
          expect(yield* findable).toEqual(["one", "two"]);
          expect(yield* sql`SELECT text FROM fork_message_drafts`).toEqual([
            { text: "later" },
            { text: "later" },
          ]);
          expect(yield* sql`SELECT DISTINCT state FROM fork_history_imports`).toEqual([
            { state: "complete" },
          ]);
        }).pipe(Effect.provide(machine(`${root}/new`)));
      }),
    ),
  );

  it.effect("converts a copy of history from an older T3 Code", () =>
    withFolder((root) =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        // Read by what it records, as a database that stopped updating there would be.
        const before = yield* makeArchive(
          root,
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) => sql`DELETE FROM effect_sql_migrations WHERE migration_id > 136`,
          ),
        );
        const config = yield* Effect.provide(
          ServerConfig.ServerConfig,
          ServerConfig.layerTest(`${root}/old`, `${root}/old`),
        );
        yield* fileSystem.copy(config.stateDir, `${root}/backup`);
        const bytes = yield* fileSystem.readFile(`${root}/backup/statev2.sqlite`);
        yield* Effect.gen(function* () {
          const importer = yield* HistoryImporter.HistoryImporter;
          const { stateDir } = yield* ServerConfig.ServerConfig;
          expect(yield* importer.preview({ source: `${root}/backup` })).toMatchObject({
            needsUpgrade: true,
            newThreads: 2,
          });
          expect(yield* importFrom(`${root}/backup`)).toMatchObject({ threadsDone: 2 });
          const messages = "orchestration_v2_projection_messages";
          expect((yield* copiedRows)[messages]).toEqual(before[messages]);
          expect(
            (yield* fileSystem.readDirectory(stateDir)).filter((name) =>
              name.startsWith("history-import"),
            ),
          ).toEqual([]);
        }).pipe(Effect.provide(machine(`${root}/new`)));
        expect(yield* fileSystem.readFile(`${root}/backup/statev2.sqlite`)).toEqual(bytes);
      }),
    ),
  );

  it.effect("refuses history from a newer T3 Code", () =>
    withFolder((root) =>
      Effect.gen(function* () {
        yield* makeArchive(
          root,
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) =>
              sql`INSERT INTO effect_sql_migrations (migration_id, name) VALUES (9999, 'later')`,
          ),
        ).pipe(Effect.exit);
        const config = yield* Effect.provide(
          ServerConfig.ServerConfig,
          ServerConfig.layerTest(`${root}/old`, `${root}/old`),
        );
        const fileSystem = yield* FileSystem.FileSystem;
        yield* fileSystem.copy(config.stateDir, `${root}/backup`);
        const error = yield* importFrom(`${root}/backup`).pipe(
          Effect.flip,
          Effect.provide(machine(`${root}/new`)),
        );
        expect(error).toMatchObject({ reason: "newer-schema" });
        expect(error.message).toContain("Update T3 Code");
      }),
    ),
  );

  it.effect("leaves out a thread whose attachment points outside the folder", () =>
    withFolder((root) =>
      Effect.gen(function* () {
        yield* makeArchive(
          root,
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) => sql`
              UPDATE orchestration_v2_projection_messages
              SET payload_json = json_set(payload_json, '$.attachments[0].id', '../../settings')
              WHERE thread_id = 'one'
            `,
          ),
        );
        yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          expect(yield* importFrom(`${root}/archive`)).toMatchObject({
            threadsDone: 1,
            failedThreads: [{ threadId: "one" }],
          });
          for (const { name, thread } of THREAD_TABLES) {
            expect(yield* sql.unsafe(`SELECT 1 FROM ${name} WHERE ${thread} = 'one'`)).toEqual([]);
          }
          expect(yield* findable).toEqual(["two"]);
        }).pipe(Effect.provide(machine(`${root}/new`)));
      }),
    ),
  );

  it.effect("updates groups and settled state on a later import, keeping changes made here", () =>
    withFolder((root) =>
      Effect.gen(function* () {
        const file = (threadId: string, group: string | null, settled: boolean, at: string) =>
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) => sql`
              UPDATE orchestration_v2_projection_threads
              SET updated_at = ${at}, payload_json = json_set(payload_json,
                '$.groupName', ${group},
                '$.settledOverride', ${settled ? "settled" : null},
                '$.settledAt', ${settled ? at : null},
                '$.worktreePath', '/old-mac/wt',
                '$.updatedAt', ${at})
              WHERE thread_id = ${threadId}
            `,
          );
        const filed = Effect.flatMap(
          SqlClient.SqlClient,
          (sql) => sql`
            SELECT thread_id AS id, json_extract(payload_json, '$.groupName') AS "group",
              json_extract(payload_json, '$.settledOverride') AS settled
            FROM orchestration_v2_projection_threads ORDER BY thread_id
          `,
        );
        const saveGroups = (threadGroups: ThreadGroups) =>
          Effect.gen(function* () {
            const config = yield* ServerConfig.ServerConfig;
            const fileSystem = yield* FileSystem.FileSystem;
            yield* fileSystem.writeFileString(
              config.settingsPath,
              JSON.stringify({ threadGroups }),
            );
          });
        const exportAs = (name: string, change: Parameters<typeof file>, groups: ThreadGroups) =>
          Effect.gen(function* () {
            yield* TestClock.setTime(Date.parse(change[3]));
            yield* file(...change);
            yield* saveGroups(groups);
            yield* exportTo(`${root}/${name}`);
          }).pipe(Effect.provide(machine(`${root}/old`)));
        yield* makeArchive(root, file("two", "Work", false, "2026-03-02T10:00:00.000Z"));
        yield* exportAs("first", ["one", null, false, "2026-03-02T10:00:00.000Z"], {
          Work: { accent: "blue" },
          Quick: { showSettled: false },
        });
        yield* exportAs("second", ["one", "Work", true, "2026-03-03T10:00:00.000Z"], {
          Work: { accent: "red" },
          Quick: { showSettled: true },
        });

        yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const settings = yield* ServerSettings.ServerSettingsService;
          const importer = yield* HistoryImporter.HistoryImporter;
          const groups = Effect.map(settings.getSettings, ({ threadGroups }) => threadGroups);
          expect(yield* importFrom(`${root}/first`)).toMatchObject({ updatedGroups: 2 });
          expect(yield* groups).toEqual({
            Work: { accent: "blue" },
            Quick: { showSettled: false },
          });

          // Changed here: thread two left its group, and Quick got a colour.
          yield* file("two", "Mine", false, "2026-03-02T12:00:00.000Z");
          yield* settings.updateSettings({
            threadGroups: { ...(yield* groups), Quick: { accent: "green" } },
          });
          expect(yield* importer.preview({ source: `${root}/second` })).toMatchObject({
            updatedThreads: 1,
            keptThreads: 1,
            updatedGroups: 1,
            keptGroups: 1,
          });
          expect(yield* importFrom(`${root}/second`)).toMatchObject({
            updatedThreads: 1,
            updatedGroups: 1,
          });
          expect(yield* filed).toEqual([
            { id: "one", group: "Work", settled: "settled" },
            { id: "two", group: "Mine", settled: null },
          ]);
          expect(yield* groups).toEqual({
            Work: { accent: "red" },
            Quick: { accent: "green" },
          });
          // Its settle script ran where it was settled, and could remove a worktree here.
          expect(yield* sql`SELECT * FROM pending_settle_scripts`).toEqual([]);

          // The older folder must not undo the newer one.
          expect(yield* importFrom(`${root}/first`)).toMatchObject({
            updatedThreads: 0,
            updatedGroups: 0,
          });

          expect(yield* importFrom(`${root}/second`, { overwrite: true })).toMatchObject({
            updatedThreads: 1,
            updatedGroups: 1,
          });
          expect(yield* filed).toEqual([
            { id: "one", group: "Work", settled: "settled" },
            { id: "two", group: "Work", settled: null },
          ]);
          expect(yield* groups).toEqual({
            Work: { accent: "red" },
            Quick: { showSettled: true },
          });
        }).pipe(Effect.provide(machine(`${root}/new`)));
      }),
    ),
  );

  describe("catching up a thread that is already here", () => {
    const exportOld = <E>(
      root: string,
      name: string,
      change: Effect.Effect<unknown, E, Layer.Success<ReturnType<typeof machine>>>,
    ) =>
      Effect.gen(function* () {
        yield* change;
        yield* exportTo(`${root}/${name}`);
        return yield* copiedRows;
      }).pipe(Effect.provide(machine(`${root}/old`)));
    const setTime = (time: string) => TestClock.setTime(Date.parse(time));
    const messagesOf = (threadId: string) =>
      Effect.map(
        Effect.flatMap(
          SqlClient.SqlClient,
          (sql) => sql<{ readonly text: string }>`
            SELECT json_extract(payload_json, '$.text') AS text
            FROM orchestration_v2_projection_messages
            WHERE thread_id = ${threadId} ORDER BY created_at
          `,
        ),
        (rows) => rows.map((row) => row.text),
      );

    it.effect("adds everything the source gained, and keeps how the thread is filed here", () =>
      withFolder((root) =>
        Effect.gen(function* () {
          yield* makeArchive(root);
          const providerThreads = "orchestration_v2_projection_provider_threads";
          yield* setTime("2026-03-02T10:00:00.000Z");
          yield* Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            yield* importFrom(`${root}/archive`);
            yield* sql`
              UPDATE orchestration_v2_projection_threads
              SET payload_json = json_set(payload_json, '$.groupName', 'Mine',
                '$.pinnedAt', '2026-03-02T11:00:00.000Z', '$.title', 'Renamed here',
                '$.titleRenamed', json('true'))
              WHERE thread_id = 'one'
            `;
            // Old steps are cleared on each machine by itself.
            yield* sql`DELETE FROM orchestration_v2_projection_turn_items WHERE thread_id = 'two'`;
          }).pipe(Effect.provide(machine(`${root}/new`)));

          const before = yield* exportOld(
            root,
            "later",
            carryOn("one", "2026-03-03T10:00:00.000Z"),
          );
          yield* setTime("2026-03-04T10:00:00.000Z");
          yield* Effect.gen(function* () {
            const importer = yield* HistoryImporter.HistoryImporter;
            const projections = yield* ProjectionStore.ProjectionStoreV2;
            const fileSystem = yield* FileSystem.FileSystem;
            const config = yield* ServerConfig.ServerConfig;
            expect(yield* importer.preview({ source: `${root}/later` })).toMatchObject({
              newThreads: 0,
              caughtUpThreads: 1,
              behindThreadCount: 0,
            });
            expect(yield* importFrom(`${root}/later`)).toMatchObject({
              threadsDone: 1,
              caughtUpThreads: 1,
              failedThreadCount: 0,
              attachmentsCopied: 1,
            });
            const ofOne = (tables: Record<string, unknown>) =>
              Object.fromEntries(
                THREAD_TABLES.filter(({ name }) => name !== providerThreads).map(
                  ({ name, thread }) => [
                    name,
                    (tables[name] as ReadonlyArray<Record<string, unknown>>).filter(
                      (row) => row[thread] === "one",
                    ),
                  ],
                ),
              );
            const after = yield* copiedRows;
            expect(ofOne(after)).toEqual(ofOne(before));
            const thread = yield* projections.getThreadProjection(ThreadId.make("one"));
            expect(thread.thread).toMatchObject({
              title: "Renamed here",
              groupName: "Mine",
              pinnedAt: DateTime.makeUnsafe("2026-03-02T11:00:00.000Z"),
              updatedAt: DateTime.makeUnsafe("2026-03-03T10:00:00.000Z"),
            });
            expect(thread.providerThreads).toMatchObject([
              { status: "error", nativeMetadata: { foreignNativeId: "native-one-later" } },
            ]);
            expect(yield* findable).toEqual(["one", "one", "two"]);
            expect(
              (yield* fileSystem.readDirectory(config.attachmentsDir)).filter((name) =>
                name.startsWith("one-"),
              ),
            ).toHaveLength(2);

            // Neither the same folder again nor the older one has anything to add.
            for (const folder of ["later", "archive"]) {
              expect(yield* importFrom(`${root}/${folder}`)).toMatchObject({
                threadsTotal: 0,
                behindThreadCount: 0,
              });
            }
            expect(yield* copiedRows).toEqual(after);
          }).pipe(Effect.provide(machine(`${root}/new`)));
        }),
      ),
    );

    it.effect("puts what comes next after the steps a catch-up brought", () =>
      withFolder((root) =>
        Effect.gen(function* () {
          const writeStep = (name: string, time: DateTime.Utc) =>
            Effect.flatMap(EventSink.EventSinkV2, (sink) =>
              sink.write({
                events: [
                  turnItemUpdatedEvent(
                    `event:${name}:${DateTime.formatIso(time)}`,
                    makeDynamicToolItem(ThreadId.make("one"), TurnItemId.make(name), time, {
                      runId: null,
                      status: "completed",
                    }),
                  ),
                ],
              }),
            );
          yield* makeArchive(root);
          yield* exportOld(root, "first", writeStep("step:first", at));
          yield* exportOld(
            root,
            "later",
            Effect.andThen(
              carryOn("one", "2026-03-03T10:00:00.000Z"),
              writeStep("step:source", DateTime.makeUnsafe("2026-03-03T10:00:00.000Z")),
            ),
          );
          yield* setTime("2026-03-02T10:00:00.000Z");
          yield* Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            yield* importFrom(`${root}/first`);
            // The server now remembers where this thread's steps end.
            yield* writeStep("step:first", at);
            yield* setTime("2026-03-04T10:00:00.000Z");
            expect(yield* importFrom(`${root}/later`)).toMatchObject({ caughtUpThreads: 1 });
            yield* writeStep("step:here", DateTime.makeUnsafe("2026-03-04T10:00:00.000Z"));
            expect(
              yield* sql`
                SELECT turn_item_id AS id, ordinal FROM orchestration_v2_projection_turn_items
                WHERE thread_id = 'one' AND run_id IS NULL ORDER BY ordinal, id
              `,
            ).toEqual([
              { id: "step:first", ordinal: 1 },
              { id: "step:source", ordinal: 2 },
              { id: "step:here", ordinal: 3 },
            ]);
          }).pipe(Effect.provide(machine(`${root}/new`)));
        }),
      ),
    );

    it.effect("leaves a thread alone when it was carried on here or is running here", () =>
      withFolder((root) =>
        Effect.gen(function* () {
          yield* makeArchive(root);
          yield* setTime("2026-03-02T10:00:00.000Z");
          yield* Effect.gen(function* () {
            yield* importFrom(`${root}/archive`);
            yield* carryOn("one", "2026-03-02T11:00:00.000Z", "here");
            yield* carryOn("two", "2026-03-02T11:00:00.000Z", "here", true);
            // Only ever here, so nothing says what changed since the two were the same.
            yield* seedThread("native");
            yield* carryOn("native", "2026-03-02T11:00:00.000Z", "here");
          }).pipe(Effect.provide(machine(`${root}/new`)));
          yield* exportOld(
            root,
            "later",
            Effect.gen(function* () {
              yield* seedThread("native");
              for (const name of ["one", "two", "native"]) {
                yield* carryOn(name, "2026-03-03T10:00:00.000Z");
              }
            }),
          );
          yield* setTime("2026-03-04T10:00:00.000Z");
          yield* Effect.gen(function* () {
            const importer = yield* HistoryImporter.HistoryImporter;
            const before = yield* copiedRows;
            const kept = {
              behindThreadCount: 3,
              behindThreads: expect.arrayContaining([
                expect.objectContaining({ threadId: "one", reason: "changed-here" }),
                expect.objectContaining({ threadId: "two", reason: "running" }),
                expect.objectContaining({ threadId: "native", reason: "not-imported" }),
              ]),
            };
            expect(yield* importer.preview({ source: `${root}/later` })).toMatchObject({
              caughtUpThreads: 0,
              ...kept,
            });
            expect(yield* importFrom(`${root}/later`, { overwrite: true })).toMatchObject({
              threadsTotal: 0,
              ...kept,
            });
            expect(yield* copiedRows).toEqual(before);
          }).pipe(Effect.provide(machine(`${root}/new`)));
        }),
      ),
    );

    it.effect("replaces a thread only as it was when its caller saved it", () =>
      withFolder((root) =>
        Effect.gen(function* () {
          yield* makeArchive(root);
          yield* Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            const importer = yield* HistoryImporter.HistoryImporter;
            const source = `${root}/archive`;
            yield* importFrom(source);
            const changedAt = Effect.map(
              sql<{ readonly at: string }>`
                SELECT updated_at AS at FROM orchestration_v2_projection_threads
                WHERE thread_id = 'one'
              `,
              (rows) => rows[0]!.at,
            );
            const replaceAsOf = (at: string | null) => {
              let failed: ReadonlyArray<{ readonly reason: string }> = [];
              return importer
                .import(
                  { source },
                  ({ failedThreads = failed }) => Effect.sync(() => void (failed = failedThreads)),
                  { replace: new Map([["one", at]]) },
                )
                .pipe(Effect.map(() => failed.map(({ reason }) => reason)));
            };
            const saved = yield* changedAt;
            yield* carryOn("one", "2026-03-02T11:00:00.000Z", "here");
            const before = yield* copiedRows;
            for (const at of [saved, null]) {
              expect(yield* replaceAsOf(at)).toEqual([expect.stringContaining("changed here")]);
            }
            expect(yield* copiedRows).toEqual(before);
            expect(yield* replaceAsOf(yield* changedAt)).toEqual([]);
            expect(yield* copiedRows).not.toEqual(before);
          }).pipe(Effect.provide(machine(`${root}/new`)));
        }),
      ),
    );

    const steer = {
      ...makeUserSteer(ThreadId.make("one"), RunId.make("run:one"), at),
      ordinal: 2,
    };
    /** Two machines that share two runs of `one` and then each went on, both with a run 3. */
    const split = Effect.fnUntraced(function* (root: string) {
      yield* makeArchive(root);
      yield* exportOld(
        root,
        "shared",
        Effect.gen(function* () {
          const sink = yield* EventSink.EventSinkV2;
          yield* carryOn("one", "2026-03-01T11:00:00.000Z", "second");
          // An import ends what was still waiting, so the two copies differ in that.
          yield* sink.write({ events: [turnItemUpdatedEvent("steer", steer)] });
        }),
      );
      yield* setTime("2026-03-02T10:00:00.000Z");
      yield* Effect.gen(function* () {
        yield* importFrom(`${root}/shared`);
        yield* carryOn("one", "2026-03-02T11:00:00.000Z", "third", false, 3);
      }).pipe(Effect.provide(machine(`${root}/new`)));
      yield* exportOld(
        root,
        "later",
        Effect.gen(function* () {
          yield* carryOn("one", "2026-03-03T10:00:00.000Z", "third", false, 3);
          yield* carryOn("one", "2026-03-03T11:00:00.000Z", "fourth", false, 4);
        }),
      );
      yield* setTime("2026-03-04T10:00:00.000Z");
    });
    /** Replaces `one` as it is now, and says why it was refused. */
    const replaceOne = Effect.fnUntraced(function* (source: string) {
      const importer = yield* HistoryImporter.HistoryImporter;
      const sql = yield* SqlClient.SqlClient;
      const [here] = yield* sql<{ readonly at: string }>`
        SELECT updated_at AS at FROM orchestration_v2_projection_threads WHERE thread_id = 'one'
      `;
      let failed: ReadonlyArray<{ readonly reason: string }> = [];
      yield* importer.import(
        { source },
        ({ failedThreads = failed }) => Effect.sync(() => void (failed = failedThreads)),
        { replace: new Map([["one", here!.at]]) },
      );
      return failed.map(({ reason }) => reason);
    });
    const shownBy = (names: ReadonlyArray<string>) =>
      Effect.flatMap(ProjectionStore.ProjectionStoreV2, (projections) =>
        Effect.forEach(names, (name) =>
          Effect.map(
            projections.getThreadProjection(ThreadId.make(name)),
            (projection) => projection.visibleTurnItems,
          ),
        ),
      );

    it.effect("replaces a thread under its forks, which show what they did, and follows it", () =>
      withFolder((root) =>
        Effect.gen(function* () {
          yield* split(root);
          const forks = ["before", "at", "nested", "orphan"];
          yield* Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            yield* forkThread("before", "one", "run:one");
            yield* forkThread("at", "one", "run:one-second");
            yield* carryOn("at", "2026-03-02T12:00:00.000Z", "own", false, 1);
            yield* forkThread("nested", "at", "run:at-own");
            yield* forkThread("middle", "one", "run:one-second");
            yield* carryOn("middle", "2026-03-02T12:00:00.000Z", "own", false, 1);
            yield* forkThread("orphan", "middle", "run:middle-own");
            yield* forkThread("gone", "one", "run:one-third");
            yield* sql`
              UPDATE orchestration_v2_projection_threads
              SET deleted_at = '2026-03-02T13:00:00.000Z',
                payload_json = json_set(payload_json, '$.deletedAt', '2026-03-02T13:00:00.000Z')
              WHERE thread_id IN ('gone', 'middle')
            `;
            // This machine cleared an old step that the other still has.
            yield* sql`
              DELETE FROM orchestration_v2_projection_turn_items WHERE turn_item_id = 'item:one'
            `;
            const before = yield* shownBy(forks);
            expect(before.map((items) => items.length)).toEqual([2, 4, 5, 5]);

            expect(yield* replaceOne(`${root}/later`)).toEqual([]);
            expect(yield* shownBy(forks)).toEqual(before);
            expect(yield* messagesOf("one")).toEqual([
              "findable one",
              "findable one second",
              "findable one third",
              "findable one fourth",
            ]);
            const [third] = yield* sql<{ readonly at: string }>`
              SELECT requested_at AS at FROM orchestration_v2_projection_runs
              WHERE run_id = 'run:one-third'
            `;
            expect(third!.at).toBe("2026-03-03T10:00:00.000Z");
          }).pipe(Effect.provide(machine(`${root}/new`)));

          yield* exportOld(
            root,
            "latest",
            carryOn("one", "2026-03-05T10:00:00.000Z", "fifth", false, 5),
          );
          yield* setTime("2026-03-06T10:00:00.000Z");
          yield* Effect.gen(function* () {
            // A fork that goes on does not keep its parent from being brought up to date.
            yield* carryOn("before", "2026-03-06T10:00:00.000Z", "own", false, 1);
            const before = yield* shownBy(forks);
            expect(before[0]).toHaveLength(3);
            expect(yield* importFrom(`${root}/latest`)).toMatchObject({
              caughtUpThreads: 1,
              behindThreadCount: 0,
              failedThreadCount: 0,
            });
            expect((yield* messagesOf("one")).at(-1)).toBe("findable one fifth");
            // A catch-up brings a cleared step back. It is cleared again in time.
            const shown = (all: typeof before) =>
              all.map((items) =>
                items.filter((row) => row.sourceItemId !== "item:one").map(({ item }) => item),
              );
            expect(shown(yield* shownBy(forks))).toEqual(shown(before));
          }).pipe(Effect.provide(machine(`${root}/new`)));
        }),
      ),
    );

    it.effect("does not replace a thread whose forks show what the copy has differently", () =>
      withFolder((root) =>
        Effect.gen(function* () {
          yield* split(root);
          yield* exportOld(
            root,
            "ended",
            Effect.flatMap(EventSink.EventSinkV2, (sink) =>
              sink.write({
                events: [
                  turnItemUpdatedEvent("ended", {
                    ...steer,
                    status: "interrupted",
                    completedAt: at,
                  }),
                ],
              }),
            ),
          );
          yield* Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            const importer = yield* HistoryImporter.HistoryImporter;
            const refused = Effect.fnUntraced(function* (...names: ReadonlyArray<string>) {
              const before = yield* copiedRows;
              const reason = yield* importer.replaceRefusal(`${root}/later`, ThreadId.make("one"));
              expect(reason?.match(/“[^”]*”/g)).toEqual(names.map((name) => `“Thread ${name}”`));
              expect(yield* replaceOne(`${root}/later`)).toEqual([reason]);
              expect(yield* copiedRows).toEqual(before);
            });
            yield* forkThread("before", "one", "run:one");
            yield* forkThread("at", "one", "run:one-second");
            // Both machines have a run with this id, of two different messages.
            yield* forkThread("after", "one", "run:one-third");
            yield* carryOn("after", "2026-03-02T12:00:00.000Z", "own", false, 1);
            yield* forkThread("nested", "after", "run:after-own");
            yield* refused("after", "nested");

            // Deleting the fork leaves the one made from it.
            const remove = (name: string) => sql`
              UPDATE orchestration_v2_projection_threads SET deleted_at = '2026-03-02T13:00:00.000Z'
              WHERE thread_id = ${name}
            `;
            yield* remove("after");
            yield* refused("nested");
            yield* remove("nested");
            expect(
              yield* importer.replaceRefusal(`${root}/later`, ThreadId.make("one")),
            ).toBeNull();

            // It can also be this machine where something is still waiting.
            const sink = yield* EventSink.EventSinkV2;
            yield* sink.write({ events: [turnItemUpdatedEvent("waiting", steer)] });
            expect(
              yield* importer.replaceRefusal(`${root}/ended`, ThreadId.make("one")),
            ).toBeNull();

            const say = (text: string) => sql`
              UPDATE orchestration_v2_projection_messages
              SET payload_json = json_set(payload_json, '$.text', ${text})
              WHERE message_id = 'message:one-second'
            `;
            yield* say("something else");
            yield* refused("at");
            yield* say("findable one second");
            yield* sql`
              UPDATE orchestration_v2_projection_turn_items
              SET payload_json = json_set(payload_json, '$.toolName', 'another')
              WHERE turn_item_id = 'item:one'
            `;
            yield* refused("at", "before");
          }).pipe(Effect.provide(machine(`${root}/new`)));
        }),
      ),
    );

    it.effect("does not replace a thread that was forked while it was being compared", () =>
      withFolder((root) =>
        Effect.gen(function* () {
          yield* split(root);
          yield* Effect.gen(function* () {
            const threadCommands = yield* ThreadCommandExecutor.ThreadCommandExecutor;
            const fileSystem = yield* FileSystem.FileSystem;
            const { attachmentsDir } = yield* ServerConfig.ServerConfig;
            const attachment = `${attachmentsDir}/${attachmentOf("one")}.png`;
            yield* fileSystem.remove(attachment);
            const { replacing, before } = yield* threadCommands.withLock(
              ThreadId.make("one"),
              Effect.gen(function* () {
                const replacing = yield* replaceOne(`${root}/later`).pipe(Effect.forkChild);
                // Attachments are copied after the forks were compared, and before the writing.
                yield* Effect.promise(() =>
                  expect.poll(() => NodeFS.existsSync(attachment)).toBe(true),
                );
                yield* forkThread("after", "one", "run:one-third");
                return { replacing, before: yield* copiedRows };
              }),
            );
            expect(yield* Fiber.join(replacing)).toEqual([
              expect.stringContaining("changed here in the meantime"),
            ]);
            expect(yield* copiedRows).toEqual(before);
          }).pipe(Effect.provide(machine(`${root}/new`)));
        }),
      ),
    );

    it.effect("updates a thread whole or not at all, and a subagent's with its own", () =>
      withFolder((root) =>
        Effect.gen(function* () {
          yield* makeArchive(
            root,
            Effect.flatMap(
              SqlClient.SqlClient,
              (sql) => sql`
                UPDATE orchestration_v2_projection_threads
                SET payload_json = json_set(payload_json, '$.lineage.parentThreadId', 'one',
                  '$.lineage.relationshipToParent', 'subagent')
                WHERE thread_id = 'two'
              `,
            ),
          );
          yield* setTime("2026-03-02T10:00:00.000Z");
          yield* importFrom(`${root}/archive`).pipe(Effect.provide(machine(`${root}/new`)));
          yield* exportOld(
            root,
            "later",
            Effect.gen(function* () {
              yield* carryOn("one", "2026-03-03T10:00:00.000Z");
              yield* carryOn("two", "2026-03-03T10:00:00.000Z");
            }),
          );
          yield* setTime("2026-03-04T10:00:00.000Z");
          yield* Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            const before = yield* copiedRows;
            // Fails on the last rows of thread one, after its messages were written.
            yield* sql`
              CREATE TRIGGER fail_one BEFORE INSERT ON orchestration_v2_projection_turn_items
              WHEN new.thread_id = 'one' BEGIN SELECT RAISE(ABORT, 'full'); END
            `;
            const importer = yield* HistoryImporter.HistoryImporter;
            const stopped = yield* importer
              .import({ source: `${root}/later` }, (progress) =>
                progress.failedThreadCount === 1 ? Effect.interrupt : Effect.void,
              )
              .pipe(Effect.exit);
            expect(Exit.hasInterrupts(stopped)).toBe(true);
            expect(yield* copiedRows).toEqual(before);

            yield* sql`DROP TRIGGER fail_one`;
            expect(yield* importFrom(`${root}/later`)).toMatchObject({
              caughtUpThreads: 2,
              failedThreadCount: 0,
            });
            // A subagent's messages stay out of search.
            expect(yield* findable).toEqual(["one", "one"]);
            for (const name of ["one", "two"]) {
              expect(yield* messagesOf(name)).toEqual([
                `findable ${name}`,
                `findable ${name} later`,
              ]);
            }
          }).pipe(Effect.provide(machine(`${root}/new`)));
        }),
      ),
    );

    const setThread = (name: string, ...pairs: ReadonlyArray<string>) =>
      Effect.flatMap(SqlClient.SqlClient, (sql) =>
        sql.unsafe(
          `UPDATE ${THREADS_TABLE} SET payload_json = json_set(payload_json, ${pairs
            .map((value, index) => (index % 2 === 0 ? `'$.${value}'` : `json('${value}')`))
            .join(", ")}) WHERE thread_id = ?`,
          [name],
        ),
      );
    const threadHere = (name: string) =>
      Effect.flatMap(ProjectionStore.ProjectionStoreV2, (projections) =>
        Effect.map(
          projections.getThreadProjection(ThreadId.make(name)),
          (projection) => projection.thread,
        ),
      );

    it.effect("keeps the model, permissions and folder chosen here, and follows the source's", () =>
      withFolder((root) =>
        Effect.gen(function* () {
          yield* makeArchive(
            root,
            Effect.all([
              setThread("one", "titleRenamed", "true", "title", '"First"'),
              setThread("two", "titleRenamed", "true", "title", '"First"'),
            ]),
          );
          yield* setTime("2026-03-02T10:00:00.000Z");
          yield* Effect.gen(function* () {
            yield* importFrom(`${root}/archive`);
            yield* setThread(
              "one",
              "runtimeMode",
              '"approval-required"',
              "interactionMode",
              '"plan"',
              "modelSelection",
              '{"instanceId":"claudeAgent","model":"mine"}',
              "providerInstanceId",
              '"claudeAgent"',
              "branch",
              '"mine"',
            );
          }).pipe(Effect.provide(machine(`${root}/new`)));
          const there = { instanceId: "codex", model: "newer" };
          yield* exportOld(
            root,
            "later",
            Effect.gen(function* () {
              for (const name of ["one", "two"]) {
                yield* setThread(
                  name,
                  "title",
                  '"Second"',
                  "modelSelection",
                  JSON.stringify(there),
                  "worktreePath",
                  '"/Users/old/wt"',
                );
                yield* carryOn(name, "2026-03-03T10:00:00.000Z");
              }
            }),
          );
          yield* setTime("2026-03-04T10:00:00.000Z");
          yield* Effect.gen(function* () {
            expect(yield* importFrom(`${root}/later`)).toMatchObject({ caughtUpThreads: 2 });
            expect(yield* threadHere("one")).toMatchObject({
              title: "Second",
              runtimeMode: "approval-required",
              interactionMode: "plan",
              modelSelection: { instanceId: "claudeAgent", model: "mine" },
              providerInstanceId: "claudeAgent",
              branch: "mine",
              worktreePath: null,
            });
            expect(yield* threadHere("two")).toMatchObject({
              title: "Second",
              modelSelection: there,
              providerInstanceId: "codex",
              worktreePath: "/Users/old/wt",
            });
          }).pipe(Effect.provide(machine(`${root}/new`)));
        }),
      ),
    );

    it.effect("leaves alone a thread that moved on, and a fork of one that went another way", () =>
      withFolder((root) =>
        Effect.gen(function* () {
          yield* makeArchive(root);
          yield* setTime("2026-03-02T10:00:00.000Z");
          yield* Effect.gen(function* () {
            yield* importFrom(`${root}/archive`);
            yield* carryOn("one", "2026-03-02T11:00:00.000Z", "here");
            yield* setThread(
              "two",
              "handoff",
              '{"state":"departed","handoffId":"h","environmentId":"c","label":"C","threadId":"two"}',
            );
          }).pipe(Effect.provide(machine(`${root}/new`)));
          yield* exportOld(
            root,
            "later",
            Effect.gen(function* () {
              for (const name of ["one", "two"]) yield* carryOn(name, "2026-03-03T10:00:00.000Z");
              const fork = (run: string) => [
                "forkedFrom",
                `{"type":"run","threadId":"one","runId":"${run}"}`,
              ];
              yield* seedThread("early-fork");
              yield* setThread("early-fork", ...fork("run:one"));
              yield* seedThread("late-fork");
              yield* setThread("late-fork", ...fork("run:one-later"));
            }),
          );
          yield* setTime("2026-03-04T10:00:00.000Z");
          yield* Effect.gen(function* () {
            expect(yield* importFrom(`${root}/later`)).toMatchObject({
              threadsDone: 1,
              behindThreads: expect.arrayContaining([
                expect.objectContaining({ threadId: "one", reason: "changed-here" }),
                expect.objectContaining({ threadId: "two", reason: "changed-here" }),
              ]),
              failedThreads: [expect.objectContaining({ threadId: "late-fork" })],
            });
            expect(yield* messagesOf("early-fork")).toEqual(["findable early-fork"]);
            expect(yield* messagesOf("late-fork")).toEqual([]);
            expect((yield* threadHere("two")).handoff).toMatchObject({ state: "departed" });
          }).pipe(Effect.provide(machine(`${root}/new`)));
        }),
      ),
    );

    it.effect("brings a draft written after the folder was made and before it was imported", () =>
      withFolder((root) =>
        Effect.gen(function* () {
          const draft = (id: string, time: string) =>
            Effect.flatMap(
              SqlClient.SqlClient,
              (sql) => sql`
                INSERT INTO fork_message_drafts
                  (draft_id, thread_id, text, attachments_json, origin, created_at)
                VALUES (${id}, 'one', 'later', '[]', 'user', ${time})
              `,
            );
          const drafts = Effect.flatMap(
            SqlClient.SqlClient,
            (sql) => sql`SELECT draft_id AS id FROM fork_message_drafts WHERE thread_id = 'one'`,
          );
          yield* setTime("2026-03-01T12:00:00.000Z");
          yield* makeArchive(root);
          yield* setTime("2026-03-02T10:00:00.000Z");
          yield* Effect.gen(function* () {
            yield* importFrom(`${root}/archive`);
            const sql = yield* SqlClient.SqlClient;
            yield* sql`DELETE FROM fork_message_drafts`;
          }).pipe(Effect.provide(machine(`${root}/new`)));
          yield* exportOld(
            root,
            "later",
            Effect.andThen(
              draft("between", "2026-03-01T18:00:00.000Z"),
              carryOn("one", "2026-03-03T10:00:00.000Z"),
            ),
          );
          yield* setTime("2026-03-04T10:00:00.000Z");
          yield* Effect.gen(function* () {
            expect(yield* importFrom(`${root}/later`)).toMatchObject({ caughtUpThreads: 1 });
            // The draft the first import brought was discarded here, and stays discarded.
            expect(yield* drafts).toEqual([{ id: "between" }]);
          }).pipe(Effect.provide(machine(`${root}/new`)));
        }),
      ),
    );

    it.effect("waits for a message being sent here, then leaves the thread to it", () =>
      withFolder((root) =>
        Effect.gen(function* () {
          yield* makeArchive(root);
          yield* setTime("2026-03-02T10:00:00.000Z");
          yield* importFrom(`${root}/archive`).pipe(Effect.provide(machine(`${root}/new`)));
          yield* exportOld(root, "later", carryOn("one", "2026-03-03T10:00:00.000Z"));
          yield* setTime("2026-03-04T10:00:00.000Z");
          yield* Effect.gen(function* () {
            const importer = yield* HistoryImporter.HistoryImporter;
            const commands = yield* ThreadCommandExecutor.ThreadCommandExecutor;
            const started = yield* Deferred.make<void>();
            let behind: unknown;
            const importing = yield* commands.withLock(
              ThreadId.make("one"),
              Effect.gen(function* () {
                const fiber = yield* importer
                  .import({ source: `${root}/later` }, (progress) => {
                    behind = progress.behindThreads ?? behind;
                    return progress.phase === "threads"
                      ? Deferred.succeed(started, undefined)
                      : Effect.void;
                  })
                  .pipe(Effect.forkChild);
                yield* Deferred.await(started);
                // Far more reads than the import needs to reach its own write.
                for (let read = 0; read < 200; read++) {
                  expect(yield* messagesOf("one")).toEqual(["findable one"]);
                }
                yield* carryOn("one", "2026-03-04T10:00:01.000Z", "here");
                return fiber;
              }),
            );
            yield* Fiber.join(importing);
            expect(behind).toEqual([
              expect.objectContaining({ threadId: "one", reason: "changed-here" }),
            ]);
            expect(yield* messagesOf("one")).toEqual(["findable one", "findable one here"]);
          }).pipe(Effect.provide(machine(`${root}/new`)));
        }),
      ),
    );

    it.effect("catches up from an older backup, moving folders as the first import did", () =>
      withFolder((root) =>
        Effect.gen(function* () {
          const inWorktree = (name: string) =>
            Effect.flatMap(
              SqlClient.SqlClient,
              (sql) => sql`
                UPDATE orchestration_v2_projection_threads
                SET payload_json = json_set(payload_json, '$.worktreePath', ${`/Users/old/wt/${name}`})
                WHERE thread_id = 'one'
              `,
            );
          yield* makeArchive(root, inWorktree("first"));
          yield* setTime("2026-03-02T10:00:00.000Z");
          yield* importFrom(`${root}/archive`, {
            mapHome: { from: "/Users/old", to: "/Users/new" },
          }).pipe(Effect.provide(machine(`${root}/new`)));
          yield* Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            const config = yield* ServerConfig.ServerConfig;
            const fileSystem = yield* FileSystem.FileSystem;
            yield* carryOn("one", "2026-03-03T10:00:00.000Z");
            yield* inWorktree("second");
            yield* sql`DELETE FROM effect_sql_migrations WHERE migration_id > 136`;
            yield* fileSystem.copy(config.stateDir, `${root}/backup`);
          }).pipe(Effect.provide(machine(`${root}/old`)));
          yield* setTime("2026-03-04T10:00:00.000Z");
          yield* Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            expect(yield* importFrom(`${root}/backup`)).toMatchObject({ caughtUpThreads: 1 });
            expect(yield* messagesOf("one")).toEqual(["findable one", "findable one later"]);
            expect(
              yield* sql`
              SELECT json_extract(payload_json, '$.worktreePath') AS folder
              FROM orchestration_v2_projection_threads WHERE thread_id = 'one'
            `,
            ).toEqual([{ folder: "/Users/new/wt/second" }]);
          }).pipe(Effect.provide(machine(`${root}/new`)));
        }),
      ),
    );
  });
});
