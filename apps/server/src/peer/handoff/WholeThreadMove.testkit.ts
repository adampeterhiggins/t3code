/** Two or more T3 Codes with data folders of their own, linked both ways, that threads move between. */
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  CommandId,
  EventId,
  MessageId,
  ProjectId,
  ThreadId,
  type EnvironmentId,
} from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadProjection } from "@t3tools/contracts/orchestrationV2";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import { scopeThreadShell } from "../../../../../packages/client-runtime/src/state/models.ts";
import { filterVisibleThreadListThreads } from "../../../../../packages/client-runtime/src/state/threadListCore.ts";
import {
  type CapturedTurn,
  makeCapturingCodexAdapter,
} from "../../../testkit/CapturingCodexAdapter.ts";
import * as McpToolkitSupport from "../../../testkit/McpToolkitSupport.ts";
import * as ProviderReplayHarness from "../../../testkit/ProviderReplayHarness.ts";
import * as AssetSigner from "../../assets/AssetSigner.ts";
import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as ServerConfig from "../../config.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as HistoryExporter from "../../historyTransfer/HistoryExporter.ts";
import * as HistoryImporter from "../../historyTransfer/HistoryImporter.ts";
import * as MessageDrafts from "../../messageDrafts/MessageDrafts.ts";
import { THREAD_TABLES, THREADS_TABLE } from "../../historyTransfer/tables.ts";
import * as ServerHttp from "../../http.ts";
import * as McpHttpServer from "../../mcp/McpHttpServer.ts";
import * as CommandReceiptStore from "../../orchestration-v2/CommandReceiptStore.ts";
import * as EventSink from "../../orchestration-v2/EventSink.ts";
import * as EventStore from "../../orchestration-v2/EventStore.ts";
import * as Orchestrator from "../../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../../orchestration-v2/ProjectStore.ts";
import * as ProviderAdapterRegistry from "../../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ThreadCommandExecutor from "../../orchestration-v2/ThreadCommandExecutor.ts";
import * as ThreadImportService from "../../orchestration-v2/ThreadImportService.ts";
import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import { BUILD_MIGRATION_HEAD } from "../../persistence/Migrations.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as DocumentText from "../../provider/DocumentText.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as VcsProcess from "../../vcs/VcsProcess.ts";
import * as PeerForwarding from "../PeerForwarding.ts";
import * as PeerLinks from "../PeerLinks.ts";
import { descriptorOf, layerLinkingEnvironment, servePeer } from "../PeerLinks.testkit.ts";
import * as PeerMcpClient from "../PeerMcpClient.ts";
import * as HandoffGit from "./HandoffGit.ts";
import * as HandoffImport from "./HandoffImport.ts";
import * as ThreadHandoff from "./ThreadHandoff.ts";
import * as WholeThreadLanding from "./WholeThreadLanding.ts";
import * as WholeThreadMove from "./WholeThreadMove.ts";

export const modelSelection = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" };

export const git = (cwd: string, args: ReadonlyArray<string>) =>
  VcsProcess.VcsProcess.pipe(
    Effect.flatMap((processes) =>
      processes.run({
        operation: "WholeThreadMove.test",
        command: "git",
        cwd,
        args,
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: "Test",
          GIT_AUTHOR_EMAIL: "test@example.com",
          GIT_COMMITTER_NAME: "Test",
          GIT_COMMITTER_EMAIL: "test@example.com",
        },
      }),
    ),
    Effect.map((result) => result.stdout.trim()),
    Effect.orDie,
  );

export const layerTestHost = VcsProcess.layer.pipe(
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

/** An origin with one commit, and a clone of it for each name. */
export const makeClones = Effect.fnUntraced(function* (names: ReadonlyArray<string>) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-whole-thread-" });
  const origin = path.join(root, "origin.git");
  const seed = path.join(root, "seed");
  yield* fileSystem.makeDirectory(seed);
  yield* git(root, ["init", "--quiet", "--bare", "--initial-branch=main", origin]);
  yield* git(seed, ["init", "--quiet", "--initial-branch=main"]);
  yield* fileSystem.writeFileString(path.join(seed, "app.ts"), "export const version = 1;\n");
  yield* git(seed, ["add", "."]);
  yield* git(seed, ["commit", "--quiet", "-m", "start"]);
  yield* git(seed, ["remote", "add", "origin", origin]);
  yield* git(seed, ["push", "--quiet", "origin", "main"]);
  const forgeUrl = "https://github.com/acme/handoff-app.git";
  for (const name of names) {
    const repo = path.join(root, name);
    yield* git(root, ["clone", "--quiet", origin, repo]);
    yield* git(repo, ["remote", "set-url", "origin", forgeUrl]);
    yield* git(repo, ["config", `url.${origin}.insteadOf`, forgeUrl]);
  }
  return root;
});

/** As real providers do, each machine names its own sessions and each fresh one gets a new name. */
const withOwnSessions = (
  name: string,
  adapter: ReturnType<typeof makeCapturingCodexAdapter>,
): ReturnType<typeof makeCapturingCodexAdapter> => {
  let sessions = 0;
  return {
    ...adapter,
    openSession: (input) =>
      adapter.openSession(input).pipe(
        Effect.map((session) => ({
          ...session,
          ensureThread: (threadInput) =>
            session.ensureThread(threadInput).pipe(
              Effect.map((thread) => {
                const nativeId = `${name}:${threadInput.threadId}:${++sessions}`;
                return { ...thread, nativeThreadRef: { ...thread.nativeThreadRef, nativeId } };
              }),
            ),
        })),
      ),
  };
};

const layerCoreOf = (
  name: string,
  repo: string,
  stateDir: string,
  captured: Ref.Ref<ReadonlyArray<CapturedTurn>>,
  holdTurn: Effect.Effect<void> | undefined,
) => {
  const layerConfig = ServerConfig.layerTest(process.cwd(), stateDir);
  // On disk, because a move is read from the database file.
  const layerDatabase = SqlitePersistence.layerConfig.pipe(
    Layer.provide(layerConfig),
    Layer.provide(NodeServices.layer),
    Layer.orDie,
  );
  const layerStores = Layer.mergeAll(
    layerDatabase,
    EventStore.layer.pipe(Layer.provideMerge(layerDatabase)),
    ProjectionStore.layer.pipe(Layer.provideMerge(layerDatabase)),
  );
  const layerOrchestrator = ProviderReplayHarness.layerWithRegistry(
    {
      name,
      runtimePolicyOverride: {
        cwd: repo,
        approvalPolicy: "never",
        sandboxPolicy: { type: "readOnly", access: { type: "fullAccess" }, networkAccess: false },
      },
    },
    ProviderAdapterRegistry.layerSingle(
      withOwnSessions(
        name,
        makeCapturingCodexAdapter(captured, {
          response: `${name} replied.`,
          modelSelection,
          ...(holdTurn === undefined ? {} : { holdTurn }),
        }),
      ),
    ),
    { databaseLayer: layerDatabase },
  );
  return ThreadImportService.layer.pipe(
    Layer.provideMerge(ThreadManagement.layer),
    Layer.provideMerge(CommandReceiptStore.layer.pipe(Layer.provide(layerDatabase))),
    Layer.provideMerge(Layer.merge(layerOrchestrator, ServerSettings.layerTest())),
    Layer.provideMerge(EventSink.layer.pipe(Layer.provide(layerStores))),
    Layer.provideMerge(layerStores),
    Layer.provideMerge(VcsProcess.layer),
    Layer.provideMerge(ServerSecretStore.layer.pipe(Layer.provideMerge(layerConfig))),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );
};

const seedProject = (projectId: ProjectId, workspaceRoot: string) =>
  Effect.gen(function* () {
    const store = yield* ProjectStore.ProjectStoreV2;
    const at = "2026-10-01T00:00:00.000Z";
    yield* store.apply({
      sequence: 1,
      eventId: EventId.make(`seed-project:${projectId}`),
      aggregateKind: "project",
      aggregateId: projectId,
      occurredAt: at,
      commandId: null,
      causationEventId: null,
      correlationId: null,
      metadata: {},
      type: "project.created",
      payload: {
        projectId,
        title: "app",
        workspaceRoot,
        defaultModelSelection: null,
        scripts: [],
        createdAt: at,
        updatedAt: at,
      },
    });
  }).pipe(Effect.provide(ProjectStore.layer));

export interface MachineOptions {
  /** As a T3 Code from before threads moved whole. */
  readonly older?: boolean;
  /** How many answers to `t3_thread_import` this one loses on their way back. */
  readonly lostReplies?: Ref.Ref<number>;
  /** Runs when the other machine has said where an upload goes, before it is sent. */
  readonly beforeUpload?: Ref.Ref<Effect.Effect<void>>;
  /** Holds each turn open until this completes. */
  readonly holdTurn?: Effect.Effect<void>;
}

/** One T3 Code in `root`, with the clone `name` as its project. Starting it again is a restart. */
export const startMachine = Effect.fnUntraced(function* (
  root: string,
  name: string,
  options: MachineOptions = {},
) {
  const path = yield* Path.Path;
  const fileSystem = yield* FileSystem.FileSystem;
  const repo = path.join(root, name);
  const stateDir = path.join(root, `${name}-state`);
  const projectId = ProjectId.make(`project:${name}`);
  const descriptor = descriptorOf(
    `environment-${name}`,
    `Machine ${name}`,
    options.older === true ? {} : { wholeThreadMove: BUILD_MIGRATION_HEAD },
  );
  const turns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
  const restarted = yield* fileSystem.exists(stateDir);
  const core = yield* Layer.build(
    layerCoreOf(name, repo, stateDir, turns, options.holdTurn).pipe(Layer.fresh),
  );
  const layerCore = Layer.succeedContext(core);
  // The toolkit's support layer makes thread locks of its own. A move has to take the server's.
  const layerLocks = Layer.succeedContext(
    Context.pick(ThreadCommandExecutor.ThreadCommandExecutor)(core),
  );
  if (!restarted) yield* seedProject(projectId, repo).pipe(Effect.provide(core));

  const layerEnvironment = Layer.succeed(ServerEnvironment.ServerEnvironment, {
    getEnvironmentId: Effect.succeed(descriptor.environmentId),
    getDescriptor: Effect.succeed(descriptor),
  });
  const linking = yield* Layer.build(layerLinkingEnvironment(descriptor));
  const layerLinking = Layer.succeedContext(
    Context.pick(PeerLinks.PeerLinks, PeerMcpClient.PeerMcpClient)(linking),
  );
  const layerSupport = McpToolkitSupport.layerMcpToolkitSupport.pipe(
    Layer.provide(layerLinking),
    Layer.provide(layerEnvironment),
    Layer.provide(FetchHttpClient.layer),
    Layer.provide(layerCore),
  );
  const layerHistory = Layer.mergeAll(HistoryExporter.layer, HistoryImporter.layer).pipe(
    Layer.provide(layerLocks),
    Layer.provide(layerSupport),
    Layer.provide(layerCore),
  );
  const history = yield* Layer.build(layerHistory.pipe(Layer.fresh));
  const layerHistoryHere = Layer.succeedContext(
    Context.pick(HistoryExporter.HistoryExporter, HistoryImporter.HistoryImporter)(history),
  );

  // Receiving. Uploads are signed, stored and read with the served peer's own folder.
  const uploads = Layer.succeedContext(
    yield* Layer.build(
      Layer.mergeAll(AssetSigner.layer, DocumentText.layer).pipe(Layer.provide(layerCore)),
    ),
  );
  const drafts = yield* Layer.build(
    MessageDrafts.layer.pipe(Layer.provide(uploads), Layer.provide(layerCore), Layer.fresh),
  );
  const landing = HandoffImport.layer.pipe(Layer.provide(HandoffGit.layer));
  const received = Layer.succeedContext(
    Context.omit(ServerConfig.ServerConfig, ServerSecretStore.ServerSecretStore)(core) as never,
  ) as typeof layerCore;
  const tools = Layer.mergeAll(
    McpHttpServer.layerOrchestratorToolkit,
    McpHttpServer.layerProjectRegistration,
    McpHttpServer.layerAttachmentToolkit,
  ).pipe(
    Layer.provide(
      options.older === true
        ? landing
        : Layer.merge(
            landing,
            WholeThreadLanding.layer.pipe(
              Layer.provide(layerHistoryHere),
              Layer.provide(Layer.succeedContext(drafts)),
            ),
          ),
    ),
    Layer.provide(layerSupport),
    Layer.provide(received),
    Layer.provide(uploads),
    Layer.provide(NodeCrypto.layer),
  );
  const server = yield* Layer.build(NodeHttpServer.layerTest.pipe(Layer.fresh));
  const served = yield* servePeer(descriptor, tools, ServerHttp.layerAttachmentUploadRoute).pipe(
    Effect.provide(Layer.merge(received, uploads)),
    Effect.provide(server),
  );

  // Sending.
  const { beforeUpload, lostReplies } = options;
  const layerForwarding =
    lostReplies === undefined && beforeUpload === undefined
      ? PeerForwarding.layer
      : Layer.effect(
          PeerForwarding.PeerForwarding,
          Effect.gen(function* () {
            const peer = yield* PeerForwarding.PeerForwarding;
            return PeerForwarding.PeerForwarding.of({
              ...peer,
              call: (scope, tool, environmentId, input) =>
                peer.call(scope, tool, environmentId, input).pipe(
                  Effect.tap(() =>
                    tool.name === "t3_attachment_prepare_upload" && beforeUpload !== undefined
                      ? Effect.flatten(Ref.get(beforeUpload))
                      : Effect.void,
                  ),
                  Effect.tap(() =>
                    tool.name !== "t3_thread_import" || lostReplies === undefined
                      ? Effect.void
                      : Ref.getAndUpdate(lostReplies, (count) => Math.max(0, count - 1)).pipe(
                          Effect.flatMap((count) =>
                            count === 0
                              ? Effect.void
                              : Effect.fail(
                                  new OrchestratorMcpFailure({
                                    code: "orchestration_error",
                                    message: "The linked environment stopped answering.",
                                  }),
                                ),
                          ),
                        ),
                  ),
                ),
            });
          }),
        ).pipe(Layer.provide(PeerForwarding.layer));
  const sending = yield* Layer.build(
    ThreadHandoff.layer.pipe(
      Layer.provideMerge(layerForwarding),
      Layer.provide(
        options.older === true
          ? Layer.empty
          : WholeThreadMove.layer.pipe(Layer.provide(layerHistoryHere), Layer.provide(layerLocks)),
      ),
      Layer.provide(HandoffGit.layer),
      Layer.provide(layerSupport),
      Layer.provide(layerCore),
      Layer.provide(layerLinking),
      Layer.provide(layerEnvironment),
      Layer.provide(NodeCrypto.layer),
      Layer.provide(FetchHttpClient.layer),
      Layer.fresh,
    ),
  );

  const orchestrator = Context.get(core, Orchestrator.OrchestratorV2);
  const handoff = Context.get(sending, ThreadHandoff.ThreadHandoff);
  return {
    ...served,
    name,
    repo,
    projectId,
    turns,
    environmentId: descriptor.environmentId,
    links: Context.get(linking, PeerLinks.PeerLinks),
    drafts: Context.get(drafts, MessageDrafts.MessageDrafts),
    exporter: Context.get(history, HistoryExporter.HistoryExporter),
    importer: Context.get(history, HistoryImporter.HistoryImporter),
    sink: Context.get(core, EventSink.EventSinkV2),
    sql: Context.get(core, SqlClient.SqlClient),
    config: Context.get(core, ServerConfig.ServerConfig),
    orchestrator,
    forwarding: Context.get(sending, PeerForwarding.PeerForwarding),
    handoff,
    moveTo: (threadId: ThreadId, to: { readonly environmentId: EnvironmentId }) =>
      handoff.start({ threadId, environmentId: to.environmentId }),
  };
});

export type TestMachine = Effect.Success<ReturnType<typeof startMachine>>;

/** The thread's projection once `done` holds, read after each of its events. */
export const until = (
  machine: TestMachine,
  id: ThreadId,
  done: (projection: OrchestrationV2ThreadProjection) => boolean,
) =>
  machine.orchestrator.streamStoredEvents.pipe(
    Stream.filter((stored) => stored.event.threadId === id),
    Stream.mapEffect(() => machine.orchestrator.getThreadProjection(id)),
    Stream.filter(done),
    Stream.runHead,
    Effect.flatMap(Effect.fromOption),
    Effect.orDie,
  );

const WORKING = ["queued", "starting", "running", "waiting", "preparing"];

/** The thread once `runs` of its turns have ended. */
export const idle = (machine: TestMachine, id: ThreadId, runs = 1) =>
  until(
    machine,
    id,
    (projection) =>
      projection.runs.length >= runs &&
      projection.runs.every((run) => !WORKING.includes(run.status)),
  );

export const createThread = (
  machine: TestMachine,
  id: ThreadId,
  title = "Flaky login test",
  worktreePath: string | null = machine.repo,
) =>
  machine.orchestrator.dispatch({
    type: "thread.create",
    createdBy: "user",
    creationSource: "web",
    commandId: CommandId.make(`command:create:${id}`),
    threadId: id,
    projectId: machine.projectId,
    title,
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath,
  });

/** Opens `id` as a tab beside `beside`, in the same checkout unless it gets one of its own. */
export const openTab = Effect.fnUntraced(function* (
  machine: TestMachine,
  beside: ThreadId,
  id: string,
  worktreePath?: string,
) {
  const tab = ThreadId.make(id);
  const { sql } = machine;
  const { thread } = yield* machine.orchestrator.getThreadProjection(beside);
  const group = sql`COALESCE((SELECT group_id FROM fork_thread_tabs WHERE thread_id = ${beside}), ${beside})`;
  yield* sql`
    INSERT OR IGNORE INTO fork_thread_tabs (thread_id, group_id, position, created_at)
    VALUES (${beside}, ${beside}, 0, '2026-10-01T00:00:00.000Z')
  `;
  yield* sql`
    INSERT INTO fork_thread_tabs (thread_id, group_id, position, created_at)
    SELECT ${tab}, ${group}, MAX(position) + 1, '2026-10-01T00:00:00.000Z'
    FROM fork_thread_tabs WHERE group_id = ${group}
  `;
  yield* createThread(machine, tab, id, worktreePath ?? thread.worktreePath);
  return tab;
});

/** The thread's tabs in order, closed ones in brackets. */
export const tabsOf = (machine: TestMachine, id: ThreadId) =>
  machine.sql<{ readonly tab: string }>`
    SELECT CASE WHEN thread.archived_at IS NULL THEN tab.thread_id
      ELSE '(' || tab.thread_id || ')' END AS tab
    FROM fork_thread_tabs AS tab
    JOIN orchestration_v2_projection_threads AS thread ON thread.thread_id = tab.thread_id
    WHERE thread.deleted_at IS NULL
      AND tab.group_id = (SELECT group_id FROM fork_thread_tabs WHERE thread_id = ${id})
    ORDER BY tab.position
  `.pipe(Effect.map((rows) => rows.map((row) => row.tab)));

export const dispatchMessage = (machine: TestMachine, threadId: ThreadId, text: string) =>
  machine.orchestrator.dispatch({
    type: "message.dispatch",
    createdBy: "user",
    creationSource: "web",
    commandId: CommandId.make(`command:send:${machine.name}:${threadId}:${text}`),
    threadId,
    messageId: MessageId.make(`message:${machine.name}:${threadId}:${text}`),
    text,
    attachments: [],
    dispatchMode: { type: "start_immediately" },
  });

/** Sends `text` and waits for the turn it starts. */
export const say = Effect.fnUntraced(function* (
  machine: TestMachine,
  threadId: ThreadId,
  text: string,
) {
  const { runs } = yield* machine.orchestrator.getThreadProjection(threadId);
  yield* dispatchMessage(machine, threadId, text);
  return yield* idle(machine, threadId, runs.length + 1);
});

/** What was said in the thread, as it shows. */
export const transcript = (machine: TestMachine, id: ThreadId) =>
  machine.orchestrator
    .getThreadProjection(id)
    .pipe(
      Effect.map(({ turnItems }) =>
        turnItems
          .toSorted((left, right) => left.ordinal - right.ordinal)
          .flatMap((item) =>
            item.type === "user_message" || item.type === "assistant_message"
              ? [item.text.startsWith("This thread was just moved here") ? "MOVED" : item.text]
              : [],
          ),
      ),
    );

/** Every stored row about a thread, to show that nothing about it changed. */
export const storedRows = Effect.fnUntraced(function* (machine: TestMachine, id: ThreadId) {
  const rows: Record<string, unknown> = {};
  for (const { name, thread } of [{ name: THREADS_TABLE, thread: "thread_id" }, ...THREAD_TABLES]) {
    rows[name] = yield* machine.sql.unsafe(`SELECT * FROM ${name} WHERE ${thread} = ?`, [id]);
  }
  return rows;
});

/** Puts every thread of `from` on `to` with its id, as a history import does. */
export const importHistory = Effect.fnUntraced(function* (
  from: TestMachine,
  to: TestMachine,
  folder: string,
) {
  yield* from.exporter.export({ destination: folder });
  yield* to.importer.import({ source: folder });
});

/** The rows a sidebar connected to all of `machines` lists. */
export const sidebarRows = Effect.fnUntraced(function* (machines: ReadonlyArray<TestMachine>) {
  const shells = yield* Effect.forEach(machines, (machine) =>
    machine.orchestrator
      .getShellSnapshot()
      .pipe(
        Effect.map((snapshot) =>
          snapshot.threads.map((thread) => scopeThreadShell(machine.environmentId, thread)),
        ),
      ),
  );
  return filterVisibleThreadListThreads(shells.flat()).map(
    (thread) => `${thread.environmentId}/${thread.id}`,
  );
});
