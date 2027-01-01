import * as AgentPullRequestEnds from "./AgentPullRequestEnds.ts";
import * as ContextRepositories from "../contextRepositories/ContextRepositories.ts";
import * as ConductorWorkspace from "../project/ConductorWorkspace.ts";
import { USAGE_LIMIT_RESUME_GRACE_MS } from "@t3tools/shared/orchestrationV2ThreadError";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as FeatureFlags from "@t3tools/shared/FeatureFlags";
import * as DevinReviews from "../devinReview/DevinReviews.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ProjectCloneTracker from "../project/ProjectCloneTracker.ts";
import * as WorktreeSetupTracker from "../project/WorktreeSetupTracker.ts";
import * as SourceControlBuiltInDrivers from "../sourceControl/builtInDrivers.ts";
import * as ServerSourceControlHost from "../sourceControl/ServerSourceControlHost.ts";
import * as SourceControlRepositoryService from "../sourceControl/SourceControlRepositoryService.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import { limitRecoveryCommand } from "./usageLimitRecovery.ts";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as SourceControlProviderRegistry from "../sourceControl/SourceControlProviderRegistry.ts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EnvironmentId,
  EventId,
  MessageId,
  TurnItemId,
  ProjectId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { type DevinReviewStatus } from "@t3tools/contracts/devinReview";
import { type ModelSelection } from "@t3tools/contracts/modelSelection";
import { type OrchestrationV2Run } from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { type PullRequestDetail } from "@t3tools/contracts/pullRequest";
import { SourceControlProviderKind } from "@t3tools/contracts/sourceControl";
import * as Effect from "effect/Effect";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as SqlClient from "effect/sql/SqlClient";

import * as CheckpointStore from "../checkpointing/CheckpointStore.ts";
import * as GitWorkflow from "../git/GitWorkflowService.ts";
import * as ServerConfig from "../config.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProjectEnrichmentService from "../project/ProjectEnrichmentService.ts";
import * as ProjectSetupScriptRunner from "../project/ProjectSetupScriptRunner.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as McpSessionRegistryTestkit from "../mcp/McpSessionRegistry.testkit.ts";
import * as ModelManifest from "../provider/ModelManifest.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import * as VcsDriverRegistry from "../vcs/VcsDriverRegistry.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as WorkspacePaths from "../workspace/WorkspacePaths.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as EventSink from "./EventSink.ts";
import * as EventStore from "./EventStore.ts";
import * as ProjectionReplay from "../../testkit/ProjectionReplay.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as PullRequestWatchReactor from "./PullRequestWatchReactor.ts";
import { importForkPullRequestWatches } from "./forkPullRequestWatchImport.ts";
import * as PullRequestService from "../pullRequest/PullRequestService.ts";
import * as ProjectStore from "./ProjectStore.ts";
import { layerNoTaskFolders } from "../../testkit/ProviderTurnStartFixtures.ts";
import * as RuntimeLayer from "./runtimeLayer.ts";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import * as ThreadCommandExecutor from "./ThreadCommandExecutor.ts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";

const layerProjectSetupScriptRunnerNoScript = Layer.succeed(
  ProjectSetupScriptRunner.ProjectSetupScriptRunner,
  {
    runForThread: () => Effect.succeed({ status: "no-script" }),
  },
);

const layerWorkspacePathsNoop = Layer.succeed(WorkspacePaths.WorkspacePaths, {
  normalizeWorkspaceRoot: (workspaceRoot) => Effect.succeed(workspaceRoot),
  resolveRelativePathWithinRoot: ({ workspaceRoot, relativePath }) =>
    Effect.succeed({ absolutePath: `${workspaceRoot}/${relativePath}`, relativePath }),
});

const layerProjectEnrichmentNoop = Layer.succeed(
  ProjectEnrichmentService.ProjectEnrichmentService,
  {
    peek: () =>
      Effect.succeed({
        repositoryIdentity: null,
        faviconPath: null,
        repositoryIdentityResolved: false,
      }),
    request: () => Effect.void,
    readRepositoryIdentity: () => Effect.succeed(null),
    getAvailable: () =>
      Effect.succeed({
        repositoryIdentity: null,
        faviconPath: null,
        repositoryIdentityResolved: false,
      }),
    invalidate: () => Effect.void,
    refreshRepositoryIdentity: () => Effect.void,
    subscribeChanges: Effect.never,
  },
);

const layerServerConfig = ServerConfig.layerTest(process.cwd(), {
  prefix: "t3-orchestration-v2-runtime-layer-",
}).pipe(Layer.provide(NodeServices.layer));

const modelSelection = {
  instanceId: ProviderInstanceId.make("codex"),
  model: "gpt-5.4",
} satisfies ModelSelection;
const alternateInstanceId = ProviderInstanceId.make("codex_alternate");

const layerVcsProcess = VcsProcess.layer.pipe(Layer.provide(NodeServices.layer));

const layerGitVcsDriverTest = GitVcsDriver.layer.pipe(
  Layer.provide(layerVcsProcess),
  Layer.provide(NodeServices.layer),
);

const layerVcsDriverRegistryTest = VcsDriverRegistry.layer.pipe(
  Layer.provide(layerVcsProcess),
  Layer.provide(layerServerConfig),
  Layer.provide(NodeServices.layer),
);

const layerSourceControlProviderRegistryTest = SourceControlProviderRegistry.layer.pipe(
  Layer.provide(SourceControlBuiltInDrivers.layer),
  Layer.provide(ServerSourceControlHost.layer),
  Layer.provide(layerVcsDriverRegistryTest),
  Layer.provide(layerVcsProcess),
  Layer.provide(layerGitVcsDriverTest),
  Layer.provide(layerServerConfig),
  Layer.provide(ServerSettings.layerTest()),
  Layer.provide(FeatureFlags.layer),
  Layer.provide(FetchHttpClient.layer),
  Layer.provide(ProcessRunner.layer),
  Layer.provide(NodeCrypto.layer),
  Layer.provide(NodeServices.layer),
);

const layerPlatformTest = Layer.mergeAll(
  ConductorWorkspace.layerNoop,
  Layer.mock(ContextRepositories.ContextRepositories)({
    ensure: ({ repositories }) => Effect.succeed(repositories),
  }),
  layerProjectSetupScriptRunnerNoScript,
  layerSourceControlProviderRegistryTest,
  layerGitVcsDriverTest,
  layerVcsDriverRegistryTest,
  layerProjectEnrichmentNoop,
  layerWorkspacePathsNoop,
  FeatureFlags.layer,
  FetchHttpClient.layer,
  WorktreeSetupTracker.layer,
  ProjectCloneTracker.layer.pipe(
    Layer.provide(
      SourceControlRepositoryService.layer.pipe(
        Layer.provide(layerGitVcsDriverTest),
        Layer.provide(layerSourceControlProviderRegistryTest),
        Layer.provide(NodeServices.layer),
      ),
    ),
  ),
).pipe(
  Layer.provideMerge(
    Layer.mergeAll(NodeServices.layer, NodeCrypto.layer, NodeCrypto.layerSecureRandom),
  ),
  Layer.provide(layerServerConfig),
);

const layerCheckpointStoreTest = CheckpointStore.layer.pipe(
  Layer.provide(layerVcsDriverRegistryTest),
);

const driver = ProviderDriverKind.make("codex");
const orchestrationAdapter = {
  instanceId: modelSelection.instanceId,
  driver,
  getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
  openSession: () => Effect.die("sessions are not used by lifecycle tests"),
} as ProviderAdapter.ProviderAdapter["Service"];
const providerInstance = {
  instanceId: modelSelection.instanceId,
  driverKind: driver,
  continuationIdentity: {
    driverKind: driver,
    continuationKey: "codex:test",
  },
  displayName: "Codex test",
  enabled: true,
  snapshot: { getSnapshot: Effect.succeed({}) } as unknown as ProviderInstance["snapshot"],
  orchestrationAdapter,
  textGeneration: {} as ProviderInstance["textGeneration"],
} satisfies ProviderInstance;
const alternateProviderInstance = {
  ...providerInstance,
  instanceId: alternateInstanceId,
  continuationIdentity: {
    driverKind: driver,
    continuationKey: "codex:test:alternate",
  },
  displayName: "Codex alternate test",
  orchestrationAdapter: {
    ...orchestrationAdapter,
    instanceId: alternateInstanceId,
  },
} satisfies ProviderInstance;
const claudeInstanceId = ProviderInstanceId.make("claude_test");
const claudeDriver = ProviderDriverKind.make("claudeAgent");
const claudeProviderInstance = {
  ...providerInstance,
  instanceId: claudeInstanceId,
  driverKind: claudeDriver,
  continuationIdentity: { driverKind: claudeDriver, continuationKey: "claude:test" },
  displayName: "Claude test",
  orchestrationAdapter: {
    ...orchestrationAdapter,
    instanceId: claudeInstanceId,
    driver: claudeDriver,
  },
} satisfies ProviderInstance;

const antigravityInstanceId = ProviderInstanceId.make("antigravity_test");
const antigravityDriver = ProviderDriverKind.make("antigravity");
const antigravityProviderInstance = {
  ...providerInstance,
  instanceId: antigravityInstanceId,
  driverKind: antigravityDriver,
  continuationIdentity: { driverKind: antigravityDriver, continuationKey: "antigravity:test" },
  displayName: "Antigravity test",
  orchestrationAdapter: {
    ...orchestrationAdapter,
    instanceId: antigravityInstanceId,
    driver: antigravityDriver,
    getCapabilities: () =>
      Effect.succeed({
        ...CodexProviderCapabilities,
        turns: { ...CodexProviderCapabilities.turns, supportsNativeGoals: true },
      }),
  },
} satisfies ProviderInstance;

const layerTestProviderInstanceRegistry = Layer.merge(
  ModelManifest.layerTest,
  Layer.succeed(ProviderInstanceRegistry.ProviderInstanceRegistry, {
    getInstance: (instanceId) =>
      Effect.succeed(
        [
          providerInstance,
          alternateProviderInstance,
          claudeProviderInstance,
          antigravityProviderInstance,
        ].find((instance) => instanceId === instance.instanceId),
      ),
    listInstances: Effect.succeed([
      providerInstance,
      alternateProviderInstance,
      claudeProviderInstance,
      antigravityProviderInstance,
    ]),
    listUnavailable: Effect.succeed([]),
    streamChanges: Stream.empty,
    subscribeChanges: Effect.never,
  }),
);

const layerProjectServiceTest = RuntimeLayer.layerProjectService.pipe(
  Layer.provide(layerProjectEnrichmentNoop),
  Layer.provide(layerWorkspacePathsNoop),
  Layer.provide(layerGitVcsDriverTest),
);

const layerGitWorkflowTest = Layer.merge(
  GitWorkflow.layerGitOnly.pipe(
    Layer.provide(layerGitVcsDriverTest),
    Layer.provide(layerVcsDriverRegistryTest),
    Layer.provide(NodeServices.layer),
  ),
  layerNoTaskFolders,
);

const watchedPullRequestDetail = (input: {
  readonly projectId: ProjectId;
  readonly number: number;
  readonly at: string;
}): PullRequestDetail => ({
  provider: SourceControlProviderKind.make("github"),
  capabilities: {
    diff: true,
    comment: true,
    actions: [],
    mergeMethods: [],
    search: false,
    checksAlwaysReport: true,
    review: { inlineComment: false, reply: false, resolve: false, verdicts: [] },
    reviewers: { request: false, listCandidates: false },
  },
  viewerPermissions: {
    actions: [],
    comment: true,
    resolve: true,
    verdicts: [],
    requestReviewers: false,
  },
  projectId: input.projectId,
  projectTitle: "Watch wake",
  workspaceRoot: "/workspace/watch",
  repository: "pingdotgg/t3code",
  number: input.number,
  title: "Watched pull request",
  body: "",
  url: `https://github.com/pingdotgg/t3code/pull/${input.number}`,
  author: { login: "agent-user", name: null, avatarUrl: null },
  state: "open",
  isDraft: false,
  mergeability: "mergeable",
  additions: 1,
  deletions: 0,
  changedFiles: 1,
  headBranch: "feature",
  headSha: "abc1234def",
  baseBranch: "main",
  createdAt: input.at,
  updatedAt: input.at,
  mergedAt: null,
  closedAt: null,
  reviewers: [],
  labels: [],
  checks: [{ name: "lint", status: "failure", description: null, url: null }],
  mergeCapabilities: { merge: true, squash: true, rebase: true },
  viewer: "agent-user",
});

const seedProject = (input: {
  readonly projectId: ProjectId;
  readonly title: string;
  readonly workspaceRoot: string;
  readonly defaultModelSelection: ModelSelection | null;
  readonly createdAt: string;
}) =>
  Effect.flatMap(ProjectStore.ProjectStoreV2, (projects) =>
    projects.apply({
      sequence: 0,
      eventId: EventId.make(`seed:${input.projectId}`),
      aggregateKind: "project",
      aggregateId: input.projectId,
      occurredAt: input.createdAt,
      commandId: null,
      causationEventId: null,
      correlationId: null,
      metadata: {},
      type: "project.created",
      payload: {
        projectId: input.projectId,
        title: input.title,
        workspaceRoot: input.workspaceRoot,
        defaultModelSelection: input.defaultModelSelection,
        scripts: [],
        createdAt: input.createdAt,
        updatedAt: input.createdAt,
      },
    }),
  );

// Read-only oracle: projections still equal a replay of these unpruned test logs.
const layerProjectionReplayTest = ProjectionReplay.layer.pipe(
  Layer.provide(
    Layer.merge(
      EventStore.layerFromOrchestrationEventStore.pipe(
        Layer.provide(RuntimeLayer.layerEventInfrastructure),
      ),
      ProjectionStore.layer,
    ),
  ),
);

const layerTest = Layer.mergeAll(
  AgentPullRequestEnds.layer,
  RuntimeLayer.layer,
  layerProjectionReplayTest,
  RuntimeLayer.layerEventSink,
  ProjectStore.layer,
  ProjectionStore.layer,
  EffectOutbox.layer,
  ThreadCommandExecutor.layer,
).pipe(
  Layer.provide(layerGitWorkflowTest),
  Layer.provide(layerProjectServiceTest),
  Layer.provide(McpSessionRegistryTestkit.layer),
  Layer.provide(McpProviderSessions.layer),
  Layer.provide(SqlitePersistence.layerMemory),
  Layer.provide(layerCheckpointStoreTest),
  Layer.provide(layerServerConfig),
  Layer.provideMerge(ServerSettings.layerTest()),
  Layer.provide(layerTestProviderInstanceRegistry),
  Layer.provide(layerPlatformTest),
);

const layerLegacyImportTest = Layer.merge(RuntimeLayer.layer, layerProjectionReplayTest).pipe(
  Layer.provide(layerGitWorkflowTest),
  Layer.provide(layerProjectServiceTest),
  Layer.provide(McpSessionRegistryTestkit.layer),
  Layer.provide(McpProviderSessions.layer),
  Layer.provideMerge(SqlitePersistence.layerMemory),
  Layer.provide(layerCheckpointStoreTest),
  Layer.provide(layerServerConfig),
  Layer.provide(ServerSettings.layerTest()),
  Layer.provide(layerTestProviderInstanceRegistry),
  Layer.provide(layerPlatformTest),
);
it.layer(layerLegacyImportTest)("OrchestrationV2 legacy import (fork)", (it) => {
  it.effect("moves pre-v2 fork pull request watches onto their links", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const sql = yield* SqlClient.SqlClient;
      const threadId = ThreadId.make("runtime-pull-request-watch-import");
      yield* orchestrator.dispatch({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("pr-watch-import-create"),
        threadId,
        projectId: ProjectId.make("pr-watch-import-project"),
        title: "Watch import",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
      });
      const key = { host: "github.com", repository: "pingdotgg/t3code", number: 11 };
      yield* orchestrator.dispatch({
        type: "thread.pull-request.link",
        commandId: CommandId.make("pr-watch-import-link"),
        threadId,
        ...key,
        url: "https://github.com/pingdotgg/t3code/pull/11",
        source: "manual",
      });
      yield* sql`
        CREATE TABLE fork_pull_request_watches (
          thread_id TEXT NOT NULL, host TEXT NOT NULL, repository TEXT NOT NULL,
          number INTEGER NOT NULL, status TEXT NOT NULL, attempts_used INTEGER NOT NULL,
          handled_json TEXT NOT NULL, updated_at TEXT NOT NULL
        )
      `;
      yield* sql`
        INSERT INTO fork_pull_request_watches VALUES
          (${threadId}, 'github.com', 'pingdotgg/t3code', 11, 'paused', 2, '[]', '2026-10-01T00:00:00.000Z'),
          ('missing-thread', 'github.com', 'pingdotgg/t3code', 12, 'active', 0, '[]', '2026-10-01T00:00:00.000Z')
      `;

      yield* importForkPullRequestWatches;

      const watch = (yield* orchestrator.getThreadShell(threadId))?.pullRequests?.[0]?.watch;
      assert.isTrue(watch?.paused);
      const table = yield* sql`
        SELECT name FROM sqlite_master WHERE name = 'fork_pull_request_watches'
      `;
      assert.deepEqual(table, []);
    }),
  );
});

it.layer(layerTest)("OrchestrationV2LayerLive lifecycle (fork)", (it) => {
  // Fork: settling keeps a thread's pull request watches; a wake brings the thread back.
  it.effect.each(["manual", "automatic"])("settling keeps pull request watches: %s", (mode) =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const maintenance = yield* ProjectionReplay.ProjectionReplay;
      const threadId = ThreadId.make(`pr-watch-settle-${mode}`);
      yield* orchestrator.dispatch({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make(`pr-watch-settle-create-${mode}`),
        threadId,
        projectId: ProjectId.make("pr-watch-settle-project"),
        title: "Settle watched PRs",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
      });
      const key = { host: "github.com", repository: "pingdotgg/t3code" };
      for (const number of [7, 8]) {
        yield* orchestrator.dispatch({
          type: "thread.pull-request.watch",
          commandId: CommandId.make(`pr-watch-settle-start-${mode}-${number}`),
          threadId,
          ...key,
          number,
          watching: true,
          link: { url: `https://github.com/pingdotgg/t3code/pull/${number}`, source: "agent" },
        });
      }
      const before = yield* orchestrator.getThreadShell(threadId);
      assert.isDefined(before?.pullRequests?.[0]?.watch);
      if (before === null) return;
      yield* orchestrator.dispatch({
        ...(mode === "manual"
          ? { type: "thread.settle" as const }
          : { type: "thread.auto-settle" as const, snapshotAt: before.updatedAt }),
        commandId: CommandId.make(`pr-watch-settle-${mode}`),
        threadId,
      });
      const watched = (shell: typeof before | null) =>
        shell?.pullRequests?.map((link) => [link.number, link.watch !== undefined]);
      assert.deepEqual(watched(yield* orchestrator.getThreadShell(threadId)), [
        [7, true],
        [8, true],
      ]);
      assert.isTrue((yield* maintenance.rebuild).valid);
      assert.deepEqual(watched(yield* orchestrator.getThreadShell(threadId)), [
        [7, true],
        [8, true],
      ]);
      // A settled thread can still start a watch.
      yield* orchestrator.dispatch({
        type: "thread.pull-request.watch",
        commandId: CommandId.make(`pr-watch-settle-new-${mode}`),
        threadId,
        ...key,
        number: 9,
        watching: true,
        link: { url: "https://github.com/pingdotgg/t3code/pull/9", source: "agent" },
      });
      assert.isTrue(
        (yield* orchestrator.getThreadShell(threadId))?.pullRequests?.some(
          (link) => link.number === 9 && link.watch !== undefined,
        ) === true,
      );
    }),
  );

  it.effect("a link watch wake lands as a message, and not on an archived thread", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const threadId = ThreadId.make("runtime-link-watch-wake");
      const projectId = ProjectId.make("link-watch-wake-project");
      yield* seedProject({
        projectId,
        title: "Link watch",
        workspaceRoot: "/workspace/link-watch",
        defaultModelSelection: null,
        createdAt: "2026-10-01T00:00:00.000Z",
      });
      yield* orchestrator.dispatch({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("link-watch-wake-create"),
        threadId,
        projectId,
        title: "Link watch",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
      });
      const wake = (id: string) => ({
        type: "thread.link-watch.wake" as const,
        commandId: CommandId.make(`server:link-watch:${id}`),
        threadId,
        messageId: MessageId.make(`message:link-watch:${id}`),
        text: "Update on the Slack thread",
        notification: {
          source: { kind: "monitor" as const },
          outcome: "updated" as const,
          summary: "Slack thread Plan: 1 new message",
        },
      });
      yield* orchestrator.dispatch(wake("1"));
      // The same wake dispatched again, as after a failed save, lands once.
      yield* orchestrator.dispatch(wake("1"));
      const { messages } = yield* orchestrator.getThreadRecords(threadId, ["messages"]);
      assert.deepEqual(
        messages.map((message) => [message.createdBy, message.notification?.summary]),
        [["agent", "Slack thread Plan: 1 new message"]],
      );

      yield* orchestrator.dispatch({
        type: "thread.archive",
        commandId: CommandId.make("link-watch-wake-archive"),
        threadId,
      });
      const refused = yield* orchestrator.dispatch(wake("2")).pipe(Effect.flip);
      assert.equal(refused._tag, "OrchestratorDispatchError");
    }),
  );

  it.effect("keeps the source thread idle if its watched pull request merges after a move", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const threadId = ThreadId.make("runtime-pull-request-watch-moved");
      const projectId = ProjectId.make("pr-watch-moved-project");
      yield* seedProject({
        projectId,
        title: "Watch merged",
        workspaceRoot: "/workspace/watch-merged",
        defaultModelSelection: null,
        createdAt: "2026-10-01T00:00:00.000Z",
      });
      yield* orchestrator.dispatch({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("pr-watch-moved-create"),
        threadId,
        projectId,
        title: "Watch merged",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
      });
      yield* orchestrator.dispatch({
        type: "thread.pull-request.watch",
        commandId: CommandId.make("pr-watch-moved-start"),
        threadId,
        host: "github.com",
        repository: "pingdotgg/t3code",
        number: 15,
        watching: true,
        link: { url: "https://github.com/pingdotgg/t3code/pull/15", source: "agent" },
      });
      const move = { type: "thread.handoff.update" as const, threadId };
      const destination = {
        handoffId: "test-move",
        environmentId: EnvironmentId.make("box"),
        label: "Box",
      };
      const startMove = orchestrator.dispatch({
        ...move,
        commandId: CommandId.make("pr-watch-moved-departing"),
        expected: null,
        handoff: { ...destination, state: "departing", projectId },
      });
      const finishMove = orchestrator.dispatch({
        ...move,
        commandId: CommandId.make("pr-watch-moved-departed"),
        expected: "departing",
        handoff: { ...destination, state: "departed", threadId: ThreadId.make("thread:on-box") },
      });

      let detailReads = 0;
      const reactor = yield* PullRequestWatchReactor.make.pipe(
        Effect.provide(
          Layer.mergeAll(
            NodeServices.layer,
            NodeCrypto.layer,
            Layer.mock(PullRequestService.PullRequestService)({
              pollsChecks: () => false,
              withSharedProjectReads: (effect) => effect,
              detail: (reference) =>
                Effect.succeed({
                  ...watchedPullRequestDetail({
                    projectId,
                    number: 15,
                    at: "2026-10-02T12:00:00.000Z",
                  }),
                  state: "merged" as const,
                  mergedAt: "2026-10-02T12:00:00.000Z",
                  mergeCommitSha: "3b2f958603a51d8c42c4ede02eee7b8cb310b2d9",
                  mergedBy: { login: "juliusmarminge", name: null, avatarUrl: null },
                }).pipe(
                  Effect.tap(() => {
                    if (reference.projectId !== projectId) return Effect.void;
                    detailReads += 1;
                    return startMove.pipe(Effect.orDie);
                  }),
                ),
              activity: () =>
                Effect.succeed({
                  comments: [],
                  commentCount: 0,
                  commentsTruncated: false,
                  reviewThreads: [],
                  commits: [],
                }),
            }),
          ),
        ),
      );
      yield* reactor.sweep;
      const { runs } = yield* orchestrator.getThreadRecords(threadId, ["runs"]);
      assert.lengthOf(runs, 0);
      yield* reactor.sweep;
      assert.exists((yield* orchestrator.getThreadShell(threadId))?.pullRequests?.[0]?.watch);
      yield* finishMove.pipe(Effect.andThen(reactor.sweep));
      assert.isUndefined((yield* orchestrator.getThreadShell(threadId))?.pullRequests?.[0]?.watch);
      assert.strictEqual(detailReads, 1);
    }),
  );

  it.effect("wakes the agent when Devin Review finishes, though GitHub is unchanged", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const threadId = ThreadId.make("runtime-pull-request-watch-devin");
      const projectId = ProjectId.make("pr-watch-devin-project");
      yield* seedProject({
        projectId,
        title: "Watch Devin",
        workspaceRoot: "/workspace/watch-devin",
        defaultModelSelection: null,
        createdAt: "2026-10-01T00:00:00.000Z",
      });
      yield* orchestrator.dispatch({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("pr-watch-devin-create"),
        threadId,
        projectId,
        title: "Watch Devin",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
      });
      yield* orchestrator.dispatch({
        type: "thread.pull-request.watch",
        commandId: CommandId.make("pr-watch-devin-start"),
        threadId,
        host: "github.com",
        repository: "pingdotgg/t3code",
        number: 16,
        watching: true,
        link: { url: "https://github.com/pingdotgg/t3code/pull/16", source: "agent" },
      });
      let devinStatus: DevinReviewStatus = "running";
      const reactor = yield* PullRequestWatchReactor.make.pipe(
        Effect.provide(
          Layer.mergeAll(
            NodeServices.layer,
            NodeCrypto.layer,
            Layer.mock(PullRequestService.PullRequestService)({
              pollsChecks: () => false,
              withSharedProjectReads: (effect) => effect,
              watchFingerprint: () => Effect.succeed({ status: "steady", remarks: "" }),
              invalidate: () => Effect.void,
              detail: () =>
                Effect.succeed(
                  watchedPullRequestDetail({
                    projectId,
                    number: 16,
                    at: "2026-10-02T12:00:00.000Z",
                  }),
                ),
              activity: () =>
                Effect.succeed({
                  comments: [],
                  commentCount: 0,
                  commentsTruncated: false,
                  reviewThreads: [],
                  commits: [],
                }),
            }),
            Layer.mock(DevinReviews.DevinReviews)({
              status: () =>
                Effect.succeed({
                  status: devinStatus,
                  commitSha: "abc1234def",
                  statusAt: "2026-10-02T12:01:00.000Z",
                }),
            }),
          ),
        ),
      );
      const wakes = Effect.map(
        orchestrator.getThreadRecords(threadId, ["messages"]),
        ({ messages }) =>
          messages.flatMap((message) =>
            message.notification == null ? [] : [message.notification.summary],
          ),
      );
      yield* reactor.sweep;
      yield* TestClock.adjust("2 minutes");
      yield* reactor.sweep;
      assert.deepEqual(yield* wakes, []);

      devinStatus = "completed";
      yield* TestClock.adjust("2 minutes");
      yield* reactor.sweep;
      yield* TestClock.adjust("2 minutes");
      yield* reactor.sweep;
      assert.deepEqual(yield* wakes, ["#16: Devin review finished"]);
    }),
  );

  it.effect("reads each watched PR as soon as its own fingerprint lands", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const projectId = ProjectId.make("pr-watch-pipeline-project");
      yield* seedProject({
        projectId,
        title: "Watch pipeline",
        workspaceRoot: "/workspace/watch-pipeline",
        defaultModelSelection: null,
        createdAt: "2026-10-01T00:00:00.000Z",
      });
      for (const number of [21, 22]) {
        const threadId = ThreadId.make(`runtime-pull-request-watch-pipeline-${number}`);
        yield* orchestrator.dispatch({
          type: "thread.create",
          createdBy: "user",
          creationSource: "web",
          commandId: CommandId.make(`pr-watch-pipeline-create-${number}`),
          threadId,
          projectId,
          title: "Watch pipeline",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
        });
        yield* orchestrator.dispatch({
          type: "thread.pull-request.watch",
          commandId: CommandId.make(`pr-watch-pipeline-start-${number}`),
          threadId,
          host: "github.com",
          repository: "pingdotgg/t3code",
          number,
          watching: true,
          link: { url: `https://github.com/pingdotgg/t3code/pull/${number}`, source: "agent" },
        });
      }
      const at = "2026-10-02T12:00:00.000Z";
      const readHead = (number: number) =>
        orchestrator
          .getThreadShell(ThreadId.make(`runtime-pull-request-watch-pipeline-${number}`))
          .pipe(Effect.map((thread) => thread?.pullRequests?.[0]?.watch?.headSha));
      // #21's host answers only after #22 has been read, so waiting on every fingerprint first
      // never finishes.
      const read22 = yield* Deferred.make<void>();
      const host = Layer.mergeAll(
        NodeServices.layer,
        NodeCrypto.layer,
        Layer.mock(PullRequestService.PullRequestService)({
          pollsChecks: () => false,
          withSharedProjectReads: (effect) => effect,
          watchFingerprint: (input) =>
            input.number === 21
              ? Deferred.await(read22).pipe(Effect.as(null))
              : Effect.succeed(null),
          detail: (input) =>
            (input.number === 22 ? Deferred.succeed(read22, undefined) : Effect.void).pipe(
              Effect.as(watchedPullRequestDetail({ projectId, number: input.number, at })),
            ),
          activity: () =>
            Effect.succeed({
              comments: [],
              commentCount: 0,
              commentsTruncated: false,
              reviewThreads: [],
              commits: [],
            }),
        }),
      );
      const reactor = yield* PullRequestWatchReactor.make.pipe(Effect.provide(host));
      yield* reactor.sweep;
      assert.equal(yield* readHead(21), "abc1234def");
      assert.equal(yield* readHead(22), "abc1234def");
    }),
  );

  it.effect("keeps watching a settled thread, and reads nothing while paused", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const threadId = ThreadId.make("runtime-pull-request-watch-pause");
      const projectId = ProjectId.make("pr-watch-pause-project");
      yield* seedProject({
        projectId,
        title: "Watch pause",
        workspaceRoot: "/workspace/watch-pause",
        defaultModelSelection: null,
        createdAt: "2026-10-01T00:00:00.000Z",
      });
      yield* orchestrator.dispatch({
        type: "thread.create",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("pr-watch-pause-create"),
        threadId,
        projectId,
        title: "Watch pause",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
      });
      const key = { host: "github.com", repository: "pingdotgg/t3code", number: 9 };
      const url = "https://github.com/pingdotgg/t3code/pull/9";
      const setWatch = (id: string, paused?: boolean) =>
        orchestrator.dispatch({
          type: "thread.pull-request.watch",
          commandId: CommandId.make(`pr-watch-pause-${id}`),
          threadId,
          ...key,
          watching: true,
          ...(paused === undefined ? {} : { paused }),
          link: { url, source: "manual" },
        });
      const watchOf = Effect.map(
        orchestrator.getThreadShell(threadId),
        (thread) => thread?.pullRequests?.[0]?.watch,
      );
      yield* setWatch("start");
      yield* orchestrator.dispatch({
        type: "thread.settle",
        commandId: CommandId.make("pr-watch-pause-settle"),
        threadId,
      });

      let reads = 0;
      const at = "2026-10-02T12:00:00.000Z";
      const reactor = yield* PullRequestWatchReactor.make.pipe(
        Effect.provide(
          Layer.mergeAll(
            Layer.mergeAll(NodeServices.layer, NodeCrypto.layer),
            Layer.mock(PullRequestService.PullRequestService)({
              pollsChecks: () => false,
              withSharedProjectReads: (effect) => effect,
              detail: (input) => {
                // The runtime is shared, so other tests' watches are swept too.
                if (input.projectId === projectId) reads += 1;
                return Effect.succeed({
                  provider: SourceControlProviderKind.make("github"),
                  capabilities: {
                    diff: true,
                    comment: true,
                    actions: [],
                    mergeMethods: [],
                    search: false,
                    review: { inlineComment: false, reply: false, resolve: false, verdicts: [] },
                    reviewers: { request: false, listCandidates: false },
                  },
                  viewerPermissions: {
                    actions: [],
                    comment: true,
                    resolve: true,
                    verdicts: [],
                    requestReviewers: false,
                  },
                  projectId,
                  projectTitle: "Watch pause",
                  workspaceRoot: "/workspace/watch-pause",
                  repository: key.repository,
                  number: key.number,
                  title: "Watched pull request",
                  body: "",
                  url,
                  author: { login: "agent-user", name: null, avatarUrl: null },
                  state: "open",
                  isDraft: false,
                  mergeability: "mergeable",
                  additions: 1,
                  deletions: 0,
                  changedFiles: 1,
                  headBranch: "feature",
                  headSha: `head-${reads}`,
                  baseBranch: "main",
                  createdAt: at,
                  updatedAt: at,
                  mergedAt: null,
                  closedAt: null,
                  reviewers: [],
                  labels: [],
                  checks: [{ name: "lint", status: "failure", description: null, url: null }],
                  mergeCapabilities: { merge: true, squash: true, rebase: true },
                  viewer: "agent-user",
                } satisfies PullRequestDetail);
              },
              activity: () =>
                Effect.succeed({
                  comments: [],
                  commentCount: 0,
                  commentsTruncated: false,
                  reviewThreads: [],
                  commits: [],
                }),
            }),
          ),
        ),
      );

      yield* reactor.sweep;
      yield* TestClock.adjust("10 minutes");
      // A later head brings the settled thread back with a follow-up.
      yield* reactor.sweep;
      const woken = yield* orchestrator.getThreadShell(threadId);
      assert.isNull(woken?.settledAt ?? null);
      assert.equal(woken?.pullRequests?.[0]?.watch?.followUps, 1);
      const { messages } = yield* orchestrator.getThreadRecords(threadId, ["messages"]);
      assert.include(messages.at(-1)?.text ?? "", "automatic follow-up 1 of 3");

      // Paused, the watch reads nothing, and a pass that read the host before the pause
      // cannot record over it.
      const beforePause = yield* watchOf;
      yield* TestClock.adjust("1 second");
      yield* setWatch("pause", true);
      assert.isTrue((yield* watchOf)?.paused);
      if (beforePause !== undefined) {
        const stale = yield* orchestrator
          .dispatch({
            type: "thread.pull-request-watch.sync",
            commandId: CommandId.make("pr-watch-pause-stale-record"),
            threadId,
            ...key,
            startedAt: beforePause.startedAt,
            watch: { ...beforePause, wakes: 1 },
          })
          .pipe(Effect.flip);
        assert.equal(stale._tag, "OrchestratorDispatchError");
        assert.isTrue((yield* watchOf)?.paused);
      }
      const readsWhilePaused = reads;
      yield* reactor.sweep;
      assert.equal(reads, readsWhilePaused);

      // Resuming restores the budget and keeps what the agent was told.
      yield* setWatch("resume", false);
      const resumed = yield* watchOf;
      assert.isFalse(resumed?.paused);
      assert.equal(resumed?.followUps, 0);
      assert.deepEqual(resumed?.failedChecks, ["lint"]);
    }),
  );

  it.effect("persists rejected command receipts across retries", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const command = {
        type: "thread.archive" as const,
        commandId: CommandId.make("runtime-layer-rejected-command"),
        threadId: ThreadId.make("runtime-layer-missing-thread"),
      };

      const first = yield* orchestrator.dispatch(command).pipe(Effect.flip);
      const retry = yield* orchestrator.dispatch(command).pipe(Effect.flip);

      assert.equal(first._tag, "OrchestratorProjectionError");
      assert.equal(retry._tag, "OrchestratorCommandPreviouslyRejectedError");
    }),
  );
});

it.layer(layerTest)("usage-limit recovery (fork)", (it) => {
  it.effect.each(["interrupted", "usage_limit"] as const)(
    "manually resumes an %s run ahead of its queued message only once",
    (reason) =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const events = yield* EventSink.EventSinkV2;
        const threadId = ThreadId.make(`manual-resume:${reason}`);
        const projectId = ProjectId.make(`manual-resume:project:${reason}`);
        const now = yield* DateTime.now;
        const createdAt = DateTime.formatIso(now);
        yield* seedProject({
          projectId,
          title: "Resume project",
          workspaceRoot: process.cwd(),
          defaultModelSelection: modelSelection,
          createdAt,
        });
        yield* orchestrator.dispatch({
          type: "thread.create",
          commandId: CommandId.make(`manual-resume:create:${reason}`),
          threadId,
          projectId,
          title: "Interrupted thread",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          createdBy: "user",
          creationSource: "web",
        });
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make(`manual-resume:start:${reason}`),
          threadId,
          messageId: MessageId.make(`manual-resume:start:${reason}`),
          text: "Start work.",
          attachments: [],
          dispatchMode: { type: "defer_start" },
          createdBy: "user",
          creationSource: "web",
        });
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make(`manual-resume:queue:${reason}`),
          threadId,
          messageId: MessageId.make(`manual-resume:queue:${reason}`),
          text: "Follow up.",
          attachments: [],
          dispatchMode: { type: "queue_after_active" },
          createdBy: "user",
          creationSource: "web",
        });
        const [source, queued] = (yield* orchestrator.getThreadProjection(threadId)).runs as [
          OrchestrationV2Run,
          OrchestrationV2Run,
        ];
        // Hold the queue like user Stop so the terminal worker cannot start it before explicit resume.
        yield* events.write({
          events: [
            {
              id: EventId.make(`manual-resume:hold:${reason}`),
              type: "run.updated",
              threadId,
              occurredAt: now,
              payload: { ...queued, queueHeld: true },
            },
            {
              id: EventId.make(`manual-resume:stop:${reason}`),
              type: "run.updated",
              threadId,
              occurredAt: now,
              payload: {
                ...source,
                status: reason === "interrupted" ? "interrupted" : "failed",
                completedAt: now,
              },
            },
          ],
        });
        let scheduledResume: ReturnType<typeof limitRecoveryCommand> = null;
        if (reason === "usage_limit") {
          const resetAt = DateTime.formatIso(DateTime.add(now, { minutes: 1 }));
          yield* events.write({
            events: [
              {
                id: EventId.make(`manual-resume:error:${reason}`),
                type: "turn-item.updated",
                threadId,
                occurredAt: now,
                payload: {
                  id: TurnItemId.make(`manual-resume:error:${reason}`),
                  type: "error",
                  threadId,
                  runId: source.id,
                  nodeId: source.rootNodeId,
                  providerThreadId: null,
                  providerTurnId: null,
                  nativeItemRef: null,
                  parentItemId: null,
                  ordinal: 2,
                  status: "failed",
                  title: "Usage limit reached",
                  startedAt: now,
                  completedAt: now,
                  updatedAt: now,
                  failure: {
                    class: "usage_limit",
                    message: "Plan limit reached.",
                    code: "usageLimitExceeded",
                    retryable: null,
                    resetAt,
                  },
                },
              },
            ],
          });
          const shell = (yield* orchestrator.getShellSnapshot()).threads.find(
            (thread) => thread.id === threadId,
          )!;
          yield* orchestrator.dispatch(
            limitRecoveryCommand(shell, true, DateTime.toEpochMillis(now))!,
          );
          const armed = (yield* orchestrator.getShellSnapshot()).threads.find(
            (thread) => thread.id === threadId,
          )!;
          scheduledResume = limitRecoveryCommand(
            armed,
            true,
            Date.parse(resetAt) + USAGE_LIMIT_RESUME_GRACE_MS,
          );
          assert.isNotNull(scheduledResume);
        }
        const resume = (suffix: string) => ({
          type: "message.dispatch" as const,
          commandId: CommandId.make(`manual-resume:${suffix}:${reason}`),
          threadId,
          messageId: MessageId.make(`manual-resume:${suffix}:${reason}`),
          manualContinuationOfRunId: source.id,
          text: "Continue where you left off.",
          attachments: [],
          dispatchMode: { type: "start_immediately" as const },
          createdBy: "user" as const,
          creationSource: "web" as const,
        });
        yield* orchestrator.dispatch(resume("first"));
        const after = yield* orchestrator.getThreadProjection(threadId);
        assert.lengthOf(after.runs, 3);
        assert.equal(after.runs[1]?.status, "queued");
        assert.equal(after.runs[2]?.status, "starting");
        assert.equal(after.runs[2]?.manualContinuationOfRunId, source.id);
        const resumeMessage = after.messages.find(
          (message) => message.id === resume("first").messageId,
        );
        assert.equal(resumeMessage?.text, "");
        assert.equal(resumeMessage?.notification?.summary, "Resumed thread");
        assert.isFalse(
          after.turnItems.some(
            (item) => item.runId === after.runs[2]?.id && item.type === "user_message",
          ),
        );
        assert.equal(
          (yield* orchestrator.dispatch(resume("second")).pipe(Effect.exit))._tag,
          "Failure",
        );
        if (scheduledResume !== null) {
          yield* TestClock.adjust(60_000 + USAGE_LIMIT_RESUME_GRACE_MS);
          yield* orchestrator.dispatch(scheduledResume);
        }
        assert.lengthOf((yield* orchestrator.getThreadProjection(threadId)).runs, 3);
      }),
  );

  it.effect("resumes a usage-limited run now and notes arm and cancel in its turn", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const events = yield* EventSink.EventSinkV2;
      const threadId = ThreadId.make("resume-now:thread");
      const projectId = ProjectId.make("resume-now:project");
      const now = yield* DateTime.now;
      yield* seedProject({
        projectId,
        title: "Resume now project",
        workspaceRoot: process.cwd(),
        defaultModelSelection: modelSelection,
        createdAt: DateTime.formatIso(now),
      });
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("resume-now:create"),
        threadId,
        projectId,
        title: "Limited thread",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "web",
      });
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("resume-now:message"),
        threadId,
        messageId: MessageId.make("resume-now:message"),
        text: "Work on this.",
        attachments: [],
        dispatchMode: { type: "defer_start" },
        createdBy: "user",
        creationSource: "web",
      });
      const run = (yield* orchestrator.getThreadProjection(threadId)).runs[0]!;
      const resetAt = DateTime.formatIso(DateTime.add(now, { hours: 1 }));
      yield* events.write({
        commandId: CommandId.make("resume-now:failure"),
        events: [
          {
            id: EventId.make("resume-now:run"),
            type: "run.updated",
            threadId,
            occurredAt: now,
            payload: { ...run, status: "failed", completedAt: now },
          },
          {
            id: EventId.make("resume-now:error"),
            type: "turn-item.updated",
            threadId,
            occurredAt: now,
            payload: {
              id: TurnItemId.make("resume-now:error"),
              type: "error",
              threadId,
              runId: run.id,
              nodeId: run.rootNodeId,
              providerThreadId: null,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal: 2,
              status: "failed",
              title: "Usage limit reached",
              startedAt: now,
              completedAt: now,
              updatedAt: now,
              failure: {
                class: "usage_limit",
                message: "Plan limit reached.",
                code: "usageLimitExceeded",
                retryable: null,
                resetAt,
              },
            },
          },
        ],
      });
      const notices = Effect.map(orchestrator.getThreadProjection(threadId), (projection) =>
        projection.turnItems.flatMap((item) =>
          item.type === "system_notice" && item.runId === run.id ? [item.title] : [],
        ),
      );
      for (const autoResume of [true, true, false]) {
        yield* orchestrator.dispatch({
          type: "thread.metadata.update",
          commandId: CommandId.make(`resume-now:arm:${autoResume}:${yield* DateTime.now}`),
          threadId,
          limitRecovery: { runId: run.id, resetAt, autoResume },
        });
        yield* TestClock.adjust("1 second");
      }
      // Re-arming an armed recovery is not a change, so it adds no notice.
      assert.deepEqual(yield* notices, ["Auto-resume scheduled", "Auto-resume cancelled"]);

      const resumeNow = (suffix: string, runId = run.id) =>
        orchestrator
          .dispatch({
            type: "thread.usage-limit.resume-now",
            commandId: CommandId.make(`resume-now:${suffix}`),
            threadId,
            runId,
            createdBy: "user",
            creationSource: "web",
          })
          .pipe(Effect.exit);
      assert.equal((yield* resumeNow("stale", RunId.make("resume-now:other-run")))._tag, "Failure");
      assert.equal((yield* resumeNow("first"))._tag, "Success");
      const after = yield* orchestrator.getThreadProjection(threadId);
      assert.lengthOf(after.runs, 2);
      assert.equal(after.runs[1]?.status, "starting");
      const continuation = after.messages.find((message) => message.runId === after.runs[1]?.id);
      assert.equal(continuation?.role, "user");
      assert.equal(continuation?.text, "");
      assert.equal(continuation?.notification?.summary, "Resumed thread");
      // The stop is no longer the latest run, so a second click changes nothing.
      assert.equal((yield* resumeNow("second"))._tag, "Failure");
      assert.lengthOf((yield* orchestrator.getThreadProjection(threadId)).runs, 2);
    }),
  );

  it.effect("resumes a usage-limited run now on the model picked since the limit", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const events = yield* EventSink.EventSinkV2;
      const threadId = ThreadId.make("resume-now-switch:thread");
      const projectId = ProjectId.make("resume-now-switch:project");
      const now = yield* DateTime.now;
      yield* seedProject({
        projectId,
        title: "Resume now switch project",
        workspaceRoot: process.cwd(),
        defaultModelSelection: modelSelection,
        createdAt: DateTime.formatIso(now),
      });
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("resume-now-switch:create"),
        threadId,
        projectId,
        title: "Limited thread",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "web",
      });
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("resume-now-switch:message"),
        threadId,
        messageId: MessageId.make("resume-now-switch:message"),
        text: "Work on this.",
        attachments: [],
        dispatchMode: { type: "defer_start" },
        createdBy: "user",
        creationSource: "web",
      });
      const run = (yield* orchestrator.getThreadProjection(threadId)).runs[0]!;
      yield* events.write({
        commandId: CommandId.make("resume-now-switch:failure"),
        events: [
          {
            id: EventId.make("resume-now-switch:run"),
            type: "run.updated",
            threadId,
            occurredAt: now,
            payload: { ...run, status: "failed", completedAt: now },
          },
          {
            id: EventId.make("resume-now-switch:error"),
            type: "turn-item.updated",
            threadId,
            occurredAt: now,
            payload: {
              id: TurnItemId.make("resume-now-switch:error"),
              type: "error",
              threadId,
              runId: run.id,
              nodeId: run.rootNodeId,
              providerThreadId: null,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal: 2,
              status: "failed",
              title: "Usage limit reached",
              startedAt: now,
              completedAt: now,
              updatedAt: now,
              failure: {
                class: "usage_limit",
                message: "Plan limit reached.",
                code: "usageLimitExceeded",
                retryable: null,
                resetAt: DateTime.formatIso(DateTime.add(now, { hours: 1 })),
              },
            },
          },
        ],
      });

      const switched = { instanceId: alternateInstanceId, model: "gpt-5.5" } as const;
      yield* orchestrator.dispatch({
        type: "thread.usage-limit.resume-now",
        commandId: CommandId.make("resume-now-switch:resume"),
        threadId,
        runId: run.id,
        modelSelection: switched,
        createdBy: "user",
        creationSource: "web",
      });
      const after = yield* orchestrator.getThreadProjection(threadId);
      assert.lengthOf(after.runs, 2);
      assert.equal(after.runs[1]?.providerInstanceId, alternateInstanceId);
      assert.deepEqual(after.runs[1]?.modelSelection, switched);
    }),
  );
});
