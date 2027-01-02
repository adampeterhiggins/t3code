/** One T3 Code with a data folder of its own, and threads to fill it with. */
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  MessageId,
  NodeId,
  ProjectId,
  ProviderSessionId,
  ProviderThreadId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import { type Project } from "@t3tools/contracts/project";
import { type ScheduledTaskUpsertInput } from "@t3tools/contracts/scheduledTask";
import type { ThreadGroups } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerConfig from "../config.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as EventStore from "../orchestration-v2/EventStore.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ThreadCommandExecutor from "../orchestration-v2/ThreadCommandExecutor.ts";
import {
  makeDynamicToolItem,
  makeMessage,
  makeNode,
  makeProviderThread,
  makeRun,
  makeThread,
  messageUpdatedEvent,
  nodeUpdatedEvent,
  providerThreadUpdatedEvent,
  runEvent,
  threadCreatedEvent,
  turnItemUpdatedEvent,
} from "../../testkit/PersistenceFixtures.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as RepositoryIdentityResolver from "../project/RepositoryIdentityResolver.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import * as HistoryExporter from "./HistoryExporter.ts";
import * as HistoryImporter from "./HistoryImporter.ts";

export const at = DateTime.makeUnsafe("2026-03-01T10:00:00.000Z");
export const repositoryKey = "github.com/acme/widgets";
export const attachmentOf = (threadId: string) =>
  `${threadId}-00000000-0000-4000-8000-000000000001` as const;

export interface Machine {
  /** Projects already here, by folder. */
  readonly projects?: ReadonlyArray<{ id: string; workspaceRoot: string; repository?: string }>;
  readonly savedTasks?: Array<ScheduledTaskUpsertInput>;
  readonly createdProjects?: Array<ProjectService.ProjectCreateInput>;
  readonly threadGroups?: ThreadGroups;
}

/** A service kept in memory, with only what an import asks of it. */
const fake = <I, S>(service: Context.Service<I, S>, methods: Partial<NoInfer<S>>) =>
  Layer.succeed(service, methods as S);

/** One T3 Code with its own data folder, and everything but projects and schedules real. */
export function machine(baseDir: string, options: Machine = {}) {
  const listed = (options.projects ?? []).map(
    (project) =>
      ({
        id: ProjectId.make(project.id),
        title: project.id,
        workspaceRoot: project.workspaceRoot,
        repositoryIdentity:
          project.repository === undefined ? null : { canonicalKey: project.repository },
      }) as Project,
  );
  const layerConfig = ServerConfig.layerTest(baseDir, baseDir);
  const layerDatabase = SqlitePersistence.layerConfig.pipe(Layer.provide(layerConfig));
  const layerStores = EventSink.layer.pipe(
    Layer.provideMerge(
      Layer.merge(
        EventStore.layer,
        ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layerDigest)),
      ),
    ),
  );
  return Layer.mergeAll(HistoryExporter.layer, HistoryImporter.layer).pipe(
    Layer.provideMerge(layerStores),
    Layer.provideMerge(ThreadCommandExecutor.layer),
    Layer.provideMerge(layerDatabase),
    Layer.provideMerge(ServerSettings.layerTest({ threadGroups: options.threadGroups ?? {} })),
    Layer.provideMerge(
      Layer.mergeAll(
        fake(ProjectService.ProjectService, {
          listPage: () => Effect.sync(() => ({ projects: [...listed], nextCursor: null })),
          getById: (id) =>
            Effect.sync(() => Option.fromUndefinedOr(listed.find((project) => project.id === id))),
          create: (input) =>
            Effect.sync(() => {
              options.createdProjects?.push(input);
              const project = { ...input, id: input.projectId, repositoryIdentity: null };
              listed.push(project as unknown as Project);
              return project as unknown as Project;
            }),
          update: (input) => Effect.sync(() => listed.find(({ id }) => id === input.projectId)!),
        }),
        fake(ScheduledTaskService.ScheduledTaskService, {
          upsert: (input) =>
            Effect.sync(() => {
              options.savedTasks?.push(input);
              return {} as never;
            }),
        }),
        fake(RepositoryIdentityResolver.RepositoryIdentityResolver, {
          resolve: (cwd) =>
            Effect.succeed(
              cwd.endsWith("widgets") ? ({ canonicalKey: repositoryKey } as never) : null,
            ),
        }),
      ),
    ),
    Layer.provideMerge(layerConfig),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );
}

/** A finished thread with a message, a tool call, an attachment and a native session to leave behind. */
export const seedThread = Effect.fnUntraced(function* (
  name: string,
  options: { readonly projectId?: string; readonly running?: boolean } = {},
) {
  const sink = yield* EventSink.EventSinkV2;
  const sql = yield* SqlClient.SqlClient;
  const config = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const threadId = ThreadId.make(name);
  const runId = RunId.make(`run:${name}`);
  const providerThreadId = ProviderThreadId.make(`provider:${name}`);
  const status = options.running === true ? "running" : "completed";
  const attachment = attachmentOf(name);
  yield* sink.write({
    events: [
      threadCreatedEvent(
        `created:${name}`,
        makeThread(threadId, at, {
          projectId: ProjectId.make(options.projectId ?? "widgets"),
          activeProviderThreadId: providerThreadId,
        }),
      ),
      providerThreadUpdatedEvent(
        `provider:${name}`,
        makeProviderThread(threadId, providerThreadId, at, {
          status: options.running === true ? "active" : "idle",
          providerSessionId: ProviderSessionId.make(`session:${name}`),
          nativeThreadRef: {
            driver: "codex" as never,
            nativeId: `native-${name}`,
            strength: "strong",
          },
        }),
      ),
      runEvent(
        `run:${name}`,
        "run.created",
        makeRun(threadId, runId, at, { status, providerThreadId }),
      ),
      nodeUpdatedEvent(
        `node:${name}`,
        makeNode(threadId, NodeId.make(`node:${name}`), at, { runId, status }),
      ),
      messageUpdatedEvent(
        `message:${name}`,
        makeMessage(threadId, MessageId.make(`message:${name}`), at, {
          runId,
          role: "user",
          text: `findable ${name}`,
          attachments: [
            {
              type: "image",
              id: attachment as never,
              name: "shot.png",
              mimeType: "image/png",
              sizeBytes: 4,
            },
          ],
        }),
      ),
      turnItemUpdatedEvent(
        `item:${name}`,
        makeDynamicToolItem(threadId, TurnItemId.make(`item:${name}`), at, { runId, status }),
      ),
    ],
  });
  yield* sql`
    INSERT INTO fork_message_drafts (draft_id, thread_id, text, attachments_json, origin, created_at)
    VALUES (${`draft:${name}`}, ${name}, 'later', '[]', 'user', ${DateTime.formatIso(at)})
  `;
  yield* sql`
    INSERT INTO fork_thread_tabs (thread_id, group_id, position, created_at)
    VALUES (${name}, ${name}, 0, ${DateTime.formatIso(at)})
  `;
  yield* sql`INSERT INTO fork_thread_tab_groups (group_id, name) VALUES (${name}, ${`Tabs ${name}`})`;
  yield* fileSystem.makeDirectory(config.attachmentsDir, { recursive: true });
  yield* fileSystem.writeFileString(path.join(config.attachmentsDir, `${attachment}.png`), "png!");
});

/** Another finished exchange in a seeded thread, with everything a run leaves behind. */
export const carryOn = Effect.fnUntraced(function* (
  name: string,
  time: string,
  suffix = "later",
  running = false,
  ordinal = 2,
) {
  const sink = yield* EventSink.EventSinkV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const config = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const now = DateTime.makeUnsafe(time);
  const threadId = ThreadId.make(name);
  const id = `${name}-${suffix}`;
  const runId = RunId.make(`run:${id}`);
  const providerThreadId = ProviderThreadId.make(`provider:${name}`);
  const status = running ? "running" : "completed";
  const attachment = `${name}-00000000-0000-4000-8000-${suffix === "later" ? "2" : "3"}00000000000`;
  const { thread } = yield* projections.getThreadProjection(threadId);
  yield* sink.write({
    events: [
      providerThreadUpdatedEvent(
        `provider:${id}`,
        makeProviderThread(threadId, providerThreadId, now, {
          nativeThreadRef: {
            driver: "codex" as never,
            nativeId: `native-${id}`,
            strength: "strong",
          },
        }),
      ),
      runEvent(
        `run:${id}`,
        "run.created",
        makeRun(threadId, runId, now, {
          status,
          ordinal,
          providerThreadId,
          completedAt: running ? null : now,
        }),
      ),
      nodeUpdatedEvent(
        `node:${id}`,
        makeNode(threadId, NodeId.make(`node:${id}`), now, { runId, status }),
      ),
      messageUpdatedEvent(
        `message:${id}`,
        makeMessage(threadId, MessageId.make(`message:${id}`), now, {
          runId,
          role: "user",
          text: `findable ${name} ${suffix}`,
          attachments: [
            {
              type: "image",
              id: attachment as never,
              name: "shot.png",
              mimeType: "image/png",
              sizeBytes: 4,
            },
          ],
        }),
      ),
      turnItemUpdatedEvent(
        `item:${id}`,
        makeDynamicToolItem(threadId, TurnItemId.make(`item:${id}`), now, { runId, status }),
      ),
      {
        ...threadCreatedEvent(`thread:${id}`, { ...thread, updatedAt: now }, now),
        type: "thread.metadata-updated",
      } as never,
    ],
  });
  yield* fileSystem.writeFileString(path.join(config.attachmentsDir, `${attachment}.png`), "png!");
});

/** A thread that shows `source` through its run `runId`. */
export const forkThread = Effect.fnUntraced(function* (
  name: string,
  source: string,
  runId: string,
  overrides: Parameters<typeof makeThread>[2] = {},
) {
  const sink = yield* EventSink.EventSinkV2;
  const thread = makeThread(ThreadId.make(name), at, {
    projectId: ProjectId.make("widgets"),
    forkedFrom: { type: "run", threadId: ThreadId.make(source), runId: RunId.make(runId) },
    ...overrides,
  });
  yield* sink.write({ events: [threadCreatedEvent(`created:${name}`, thread)] });
});

export const seedProject = Effect.fnUntraced(function* (id: string, workspaceRoot: string) {
  const sql = yield* SqlClient.SqlClient;
  const now = DateTime.formatIso(at);
  yield* sql`
    INSERT INTO projection_projects (project_id, title, workspace_root, scripts_json, created_at, updated_at)
    VALUES (${id}, ${id}, ${workspaceRoot}, '[]', ${now}, ${now})
  `;
});
