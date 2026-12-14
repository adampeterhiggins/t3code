import * as SqlClient from "effect/sql/SqlClient";
import * as DocumentText from "../provider/DocumentText.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import * as WorktreeSetupTracker from "../project/WorktreeSetupTracker.ts";
import * as ProjectCloneTracker from "../project/ProjectCloneTracker.ts";
import * as TerminalManager from "../terminal/Manager.ts";
import * as CheckpointStore from "../checkpointing/CheckpointStore.ts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as ServerConfig from "../config.ts";
import { createPendingAttachmentId, resolveAttachmentPath } from "../attachmentStore.ts";
import * as ThreadMessageIntake from "./ThreadMessageIntake.ts";
import { assert, describe, it, vi } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import {
  ChatAttachmentId,
  ComposerContextId,
  type OrchestrationV2DelegatedTaskWorkspaceStrategy,
  type ChatAttachment,
  CommandId,
  EnvironmentId,
  GitCommandError,
  GitManagerError,
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  RuntimeRequestId,
  ScheduledTaskId,
  type ServerProvider,
  ThreadId,
  VcsProcessExitError,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as ContextRepositories from "../contextRepositories/ContextRepositories.ts";
import * as GitWorkflow from "../git/GitWorkflowService.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProjectSetupScriptRunner from "../project/ProjectSetupScriptRunner.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as ProviderRegistryMock from "../provider/testUtils/providerRegistryMock.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ScheduledTasks from "../scheduledTasks/ScheduledTaskService.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as SecretRequests from "../secrets/SecretRequests.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import { CodexProviderCapabilitiesV2 } from "./Adapters/CodexAdapterV2.ts";
import * as CommandReceiptStore from "./CommandReceiptStore.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as EventSink from "./EventSink.ts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import type { McpInvocationScope } from "../mcp/McpInvocationContext.ts";
import * as OrchestratorMcpService from "../mcp/OrchestratorMcpService.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as TaskFolders from "../workspace/TaskFolders.ts";
import {
  approveLayoutCommands,
  layerTaskFoldersWithGit,
  type TaskFoldersTestState,
} from "../workspace/TaskFolders.testkit.ts";
import * as ThreadLaunch from "./ThreadLaunchService.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";
import * as ProviderReplayHarness from "./testkit/ProviderReplayHarness.ts";
import * as RemoteDelegation from "../peer/RemoteDelegation.ts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";

import * as ProcessRunner from "../processRunner.ts";
import * as VcsDriverRegistry from "../vcs/VcsDriverRegistry.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";

const projectId = ProjectId.make("project:launch-test");
const otherProjectId = ProjectId.make("project:launch-other");
const dispatchIntakeCommand = (
  command: Parameters<typeof ThreadMessageIntake.dispatchCommand>[0],
) => ThreadMessageIntake.dispatchCommand(command, { managesProviders: true });
const modelSelection = {
  instanceId: ProviderInstanceId.make("codex"),
  model: "gpt-5.1-codex",
} as const;
const project = {
  id: projectId,
  title: "Project",
  workspaceRoot: "/repo",
  repositoryIdentity: null,
  faviconPath: null,
  defaultModelSelection: modelSelection,
  defaultThreadEnvMode: null,
  scripts: [],
  trackedFolders: [],
  pinnedAt: null,
  archivedAt: null,
  createdAt: "2026-06-20T00:00:00.000Z",
  updatedAt: "2026-06-20T00:00:00.000Z",
  deletedAt: null,
} as const;

const otherProject = {
  ...project,
  id: otherProjectId,
  title: "Other",
  workspaceRoot: "/other-repo",
} as const;

const adapter: ProviderAdapter.ProviderAdapterV2["Service"] = {
  instanceId: modelSelection.instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("provider execution is disabled in launch tests"),
};

interface HarnessOptions {
  readonly workspaceRoot?: string;
  readonly closeTerminal?: TerminalManager.TerminalManager["Service"]["close"];
  readonly adapters?: ReadonlyArray<ProviderAdapter.ProviderAdapterV2["Service"]>;
  readonly managedFolders?: Partial<ManagedProjectFolders.ManagedProjectFolders["Service"]>;
  /** Defaults to a project that tracks no repository, so worktrees are single checkouts. */
  readonly taskFolders?: Layer.Layer<TaskFolders.TaskFolders>;
  readonly createWorktree?: GitWorkflow.GitWorkflowService["Service"]["createWorktree"];
  readonly remoteExists?: GitWorkflow.GitWorkflowService["Service"]["remoteExists"];
  readonly hasCommit?: GitWorkflow.GitWorkflowService["Service"]["hasCommit"];
  readonly renameBranch?: GitWorkflow.GitWorkflowService["Service"]["renameBranch"];
  readonly runSetup?: ProjectSetupScriptRunner.ProjectSetupScriptRunner["Service"]["runForThread"];
  readonly generateBranchName?: TextGeneration.TextGeneration["Service"]["generateBranchName"];
  readonly ensureContextRepositories?: ContextRepositories.ContextRepositories["Service"]["ensure"];
  readonly serverSettings?: Parameters<typeof ServerSettings.layerTest>[0];
  readonly providers?: ReadonlyArray<ServerProvider>;
  readonly git?: Partial<GitWorkflow.GitWorkflowService["Service"]>;
  readonly isGitRepository?: CheckpointStore.CheckpointStore["Service"]["isGitRepository"];
}

const layerSecretRequests = Layer.succeed(SecretRequests.SecretRequests, {
  answer: () => Effect.die("unused"),
  savedRef: () => Effect.succeedNone,
  consume: () => Effect.die("unused"),
  saveToFile: () => Effect.die("unused"),
  savePasted: () => Effect.die("unused"),
});

function makeLaunchFixture(options: HarnessOptions = {}) {
  const workspaceRoot = options.workspaceRoot ?? project.workspaceRoot;
  const useGitFixture = options.workspaceRoot !== undefined;
  const layerRegistry = ProviderAdapterRegistry.layerFromAdapters(options.adapters ?? [adapter]);
  const createWorktree = vi.fn(
    options.createWorktree ??
      ((input) =>
        Effect.succeed({
          worktree: { path: "/repo-worktrees/feature", refName: input.newRefName, headSha: "abc" },
        } as never)),
  );
  const renameBranch = vi.fn(
    options.renameBranch ?? ((input) => Effect.succeed({ branch: input.newBranch })),
  );
  const removeWorktree = vi.fn(
    (_input: Parameters<GitWorkflow.GitWorkflowService["Service"]["removeWorktree"]>[0]) =>
      Effect.void,
  );
  const deleteLocalBranch = vi.fn(
    (_input: Parameters<GitWorkflow.GitWorkflowService["Service"]["deleteLocalBranch"]>[0]) =>
      Effect.void,
  );
  const runSetup = vi.fn(
    options.runSetup ?? (() => Effect.succeed({ status: "no-script" as const })),
  );
  const closeTerminal = vi.fn(options.closeTerminal ?? (() => Effect.void));
  const generateBranchName = vi.fn(
    options.generateBranchName ?? (() => Effect.succeed({ branch: "generated-branch" })),
  );
  const ensureContextRepositories = vi.fn(
    options.ensureContextRepositories ?? ((input) => Effect.succeed(input.repositories)),
  );
  const layerNode = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);
  const layerDb = SqlitePersistence.layerMemory;
  const layerConfig = ServerConfig.layerTest(workspaceRoot, {
    prefix: "t3-launch-test-",
  }).pipe(Layer.provide(layerNode));
  const layerGit = GitVcsDriver.layer.pipe(
    Layer.provideMerge(layerConfig),
    Layer.provide(layerNode),
  );
  const layerVcsDriverRegistry = VcsDriverRegistry.layer.pipe(
    Layer.provide(VcsProcess.layer.pipe(Layer.provide(layerNode))),
    Layer.provide(layerConfig),
    Layer.provide(layerNode),
  );
  const layerGitWorkflow = GitWorkflow.layerGitOnly.pipe(
    Layer.provide(layerGit),
    Layer.provide(layerVcsDriverRegistry),
    Layer.provide(layerNode),
  );
  const layerCheckpointStore = CheckpointStore.layer.pipe(
    Layer.provide(layerGit),
    Layer.provide(layerVcsDriverRegistry),
    Layer.provide(layerNode),
  );
  const layerTerminalManager = Layer.effect(
    TerminalManager.TerminalManager,
    Effect.flatMap(ServerConfig.ServerConfig, (config) =>
      TerminalManager.makeWithOptions({
        logsDir: config.terminalLogsDir,
        ptyAdapter: { spawn: () => Effect.die("unused pty") },
      }),
    ),
  ).pipe(Layer.provide(ProcessRunner.layer), Layer.provide(layerConfig), Layer.provide(layerNode));
  const layerServerSettings = ServerSettings.layerTest(options.serverSettings);
  const layerOrchestrator = ProviderReplayHarness.layerWithRegistry(
    { name: "thread-launch" },
    layerRegistry,
    {
      databaseLayer: layerDb,
      runEffectWorker: false,
      ...(options.serverSettings === undefined ? {} : { settings: options.serverSettings }),
    },
  );
  const layerReceipts = CommandReceiptStore.layer.pipe(Layer.provide(layerDb));
  const layerOutbox = EffectOutbox.layer.pipe(Layer.provide(layerDb));
  const layerProjections = ProjectionStore.layer.pipe(
    Layer.provide(NodeCrypto.layer),
    Layer.provide(layerDb),
  );
  const layerThreadManagement = Layer.fresh(ThreadManagement.layer).pipe(
    Layer.provide(Layer.mergeAll(layerOrchestrator, layerServerSettings, layerReceipts)),
  );
  const layerWorktreeSetup = WorktreeSetupTracker.layer;
  const layerExternal = Layer.mergeAll(
    layerWorktreeSetup,
    layerGit,
    layerGitWorkflow,
    layerCheckpointStore,
    layerTerminalManager,
    layerServerSettings,
    layerRegistry,
    ProviderRegistryMock.layer(options.providers),
    Layer.succeed(ContextRepositories.ContextRepositories, {
      ensure: ensureContextRepositories,
      list: () => Effect.die("unused"),
      inspect: () => Effect.die("unused"),
      remove: () => Effect.die("unused"),
    }),
    Layer.succeed(ProjectCloneTracker.ProjectCloneTracker, {
      start: () => Effect.die("unused"),
      cancel: () => Effect.succeed(false),
      retry: () => Effect.succeed(false),
      discard: () => Effect.void,
      get: () => Effect.succeed(null),
      stream: Stream.empty,
    }),
    Layer.succeed(ProjectService.ProjectService, {
      create: () => Effect.die("unused"),
      bootstrap: () => Effect.die("unused"),
      update: () => Effect.die("unused"),
      finishClone: () => Effect.die("unused"),
      delete: () => Effect.die("unused"),
      listPage: () => Effect.die("unused"),
      getById: (id) =>
        Effect.succeed(
          id === projectId
            ? Option.some({ ...project, workspaceRoot })
            : id === otherProjectId
              ? Option.some(otherProject)
              : Option.none(),
        ),
      getByWorkspaceRoot: () => Effect.succeedSome({ ...project, workspaceRoot }),
      workspaceScanDirectory: () => Effect.die("unused"),
      snapshot: Effect.die("unused"),
      getShell: () => Effect.die("unused"),
      listShells: () => Effect.succeed([{ ...project, workspaceRoot }, otherProject]),
      topologyRevision: Effect.succeed(0),
    }),
    Layer.succeed(ProjectSetupScriptRunner.ProjectSetupScriptRunner, {
      runForThread: runSetup,
    }),
    Layer.succeed(TextGeneration.TextGeneration, {
      generateTranscriptionPostProcessing: () => Effect.die("unused"),
      generateCommitMessage: () => Effect.die("unused"),
      generatePrContent: () => Effect.die("unused"),
      generateIgnoredNames: () => Effect.die("unused"),
      generateReviewGuide: () => Effect.die("unused"),
      generateThreadTitle: () => Effect.succeed({ title: "Generated title" }),
      generateBranchName,
    }),
    options.taskFolders ??
      layerTaskFoldersWithGit({
        workspaceRoot,
        trackedFolders: [],
        thread: null,
      }).pipe(Layer.provide(layerGit), Layer.orDie),
    Layer.succeed(ManagedProjectFolders.ManagedProjectFolders, {
      scratchRoot: Effect.succeedNone,
      settledScratchRoot: Effect.succeedNone,
      ensureScratchProject: Effect.die("unused"),
      isScratchProject: () => Effect.succeed(false),
      folderForThread: () => Effect.succeedNone,
      namedProjectsRoot: "/projects",
      createNamedProject: () => Effect.die("unused"),
      ...options.managedFolders,
    }),
  );
  const layerLaunch = ThreadLaunch.layer.pipe(
    Layer.updateService(GitWorkflow.GitWorkflowService, (git) =>
      useGitFixture
        ? git
        : {
            ...git,
            repositoryRoot: () => Effect.succeed(project.workspaceRoot),
            createWorktree,
            renameBranch,
            fetchWorktreeBaseCommit: () =>
              Effect.succeed({ commitSha: "remote-main-sha", remoteRefName: "origin/main" }),
            hasCommit: options.hasCommit ?? (() => Effect.succeed(false)),
            currentBranch: () => Effect.succeed(null),
            resolveWorktreeBaseRemote: () =>
              Effect.succeed({ remoteName: "origin", branchName: "main" }),
            resolvePrimaryRemoteName: () => Effect.succeed("origin"),
            resolveDefaultBranchName: () => Effect.succeed("main"),
            remoteExists: options.remoteExists ?? (() => Effect.succeed(true)),
            remoteBranchExists: () => Effect.succeed(true),
            listLocalBranchNames: () => Effect.succeed([]),
            removeWorktree,
            deleteLocalBranch,
            ...options.git,
          },
    ),
    Layer.updateService(CheckpointStore.CheckpointStore, (store) =>
      useGitFixture
        ? store
        : {
            ...store,
            isGitRepository: options.isGitRepository ?? (() => Effect.succeed(true)),
          },
    ),
    Layer.updateService(TerminalManager.TerminalManager, (manager) => ({
      ...manager,
      close: options.closeTerminal ? closeTerminal : manager.close,
    })),
    Layer.updateService(TaskFolders.TaskFolders, (folders) =>
      useGitFixture || options.taskFolders
        ? folders
        : {
            ...folders,
            plan: () => Effect.succeed(null),
            find: () => Effect.succeed(null),
          },
    ),
    Layer.provide(
      Layer.mergeAll(
        layerOrchestrator,
        layerExternal,
        layerThreadManagement,
        layerReceipts,
        layerProjections,
        IdAllocator.layer,
      ).pipe(Layer.provideMerge(layerNode)),
    ),
  );
  return {
    createWorktree,
    renameBranch,
    removeWorktree,
    deleteLocalBranch,
    runSetup,
    closeTerminal,
    generateBranchName,
    ensureContextRepositories,
    layer: Layer.mergeAll(
      layerLaunch,
      layerDb,
      layerOrchestrator,
      layerThreadManagement,
      layerOutbox,
      layerExternal,
    ).pipe(Layer.provideMerge(layerNode)),
  };
}

const makeGitRepo = Effect.fn("launchTest.makeGitRepo")(function* (prefix: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const tmp = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix }));
  const repo = path.join(tmp, "repo");
  yield* fs.makeDirectory(repo);
  for (const args of [
    ["init", "-b", "main"],
    ["config", "user.email", "launch@example.test"],
    ["config", "user.name", "Launch"],
    ["commit", "--allow-empty", "-m", "initial"],
  ]) {
    yield* git.execute({ operation: "launch-test", cwd: repo, args });
  }
  return { tmp, repo, git };
});

const withGitRepo = <A, E>(
  prefix: string,
  run: (ctx: {
    readonly tmp: string;
    readonly repo: string;
    readonly git: GitVcsDriver.GitVcsDriver["Service"];
  }) => Effect.Effect<A, E, FileSystem.FileSystem | Path.Path>,
) =>
  Effect.gen(function* () {
    const ctx = yield* makeGitRepo(prefix);
    return yield* run(ctx);
  }).pipe(
    Effect.provide(
      GitVcsDriver.layer.pipe(
        Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix })),
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      ),
    ),
    Effect.scoped,
  );

interface LaunchOptions {
  readonly command: string;
  readonly thread?: string;
  readonly message?: string;
  readonly workspace?: ThreadLaunch.ThreadLaunchInput["workspaceStrategy"];
}
function launchInput(
  options: LaunchOptions & { readonly thread: string },
): ThreadLaunch.ThreadLaunchInput & { readonly threadId: ThreadId };
function launchInput(options: LaunchOptions): ThreadLaunch.ThreadLaunchInput;
function launchInput(options: LaunchOptions): ThreadLaunch.ThreadLaunchInput {
  return {
    commandId: CommandId.make(options.command),
    ...(options.thread === undefined ? {} : { threadId: ThreadId.make(options.thread) }),
    projectId,
    title: "New thread",
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    workspaceStrategy: options.workspace ?? { type: "root" },
    ...(options.message === undefined
      ? {}
      : {
          initialMessage: {
            messageId: MessageId.make(`${options.command}:message`),
            text: options.message,
            attachments: [],
          },
        }),
    createdBy: "user",
    creationSource: "web",
  };
}

const preparationSettled = (threadId: ThreadId) =>
  Effect.gen(function* () {
    const threads = yield* ThreadManagement.ThreadManagementService;
    const initial = yield* threads.getThreadProjection(threadId);
    const initialStatus = initial.runs[0]?.status;
    if (
      initialStatus === "starting" ||
      initialStatus === "failed" ||
      initialStatus === "cancelled"
    ) {
      return initial;
    }
    yield* threads.streamStoredEventsFrom({ threadId }).pipe(
      Stream.filter((stored) => {
        if (stored.event.type !== "run.updated") return false;
        const status = stored.event.payload.status;
        return status === "starting" || status === "failed" || status === "cancelled";
      }),
      Stream.take(1),
      Stream.runDrain,
    );
    return yield* threads.getThreadProjection(threadId);
  });

it.live("bounds concurrent first launches to one thread per command and replays idempotently", () =>
  withGitRepo("launch-concurrent-", ({ repo }) =>
    Effect.gen(function* () {
      const setupEntered = yield* Deferred.make<void>();
      const allowSetup = yield* Deferred.make<void>();
      const fixture = makeLaunchFixture({
        workspaceRoot: repo,
        runSetup: () =>
          Deferred.succeed(setupEntered, undefined).pipe(
            Effect.andThen(Deferred.await(allowSetup)),
            Effect.as({ status: "no-script" as const }),
          ),
      });
      yield* Effect.gen(function* () {
        const launches = yield* ThreadLaunch.ThreadLaunchService;
        const threads = yield* ThreadManagement.ThreadManagementService;
        const request = launchInput({
          command: "command:launch:concurrent",
          message: "Race me",
          workspace: { type: "worktree", baseRef: "main" },
        });
        const results = yield* Effect.all(
          [launches.launch(request).pipe(Effect.exit), launches.launch(request).pipe(Effect.exit)],
          { concurrency: "unbounded" },
        );
        const winner = results.find(Exit.isSuccess);
        assert.isDefined(winner);
        const threadId = winner!.value.threadId;
        for (const result of results) {
          if (Exit.isSuccess(result)) {
            assert.equal(result.value.threadId, threadId);
            continue;
          }
          const error = Cause.findErrorOption(result.cause).pipe(Option.getOrThrow);
          assert.equal(error._tag, "ThreadLaunchError");
          const retried = yield* launches.launch(request);
          assert.equal(retried.threadId, threadId);
        }

        const replayed = yield* launches.launch(request);
        assert.equal(replayed.threadId, threadId);

        const listed = yield* threads.listProjectThreads({
          projectId,
          includeSubagents: false,
        });
        assert.equal(listed.length, 1);
        const projection = yield* threads.getThreadProjection(threadId);
        assert.equal(projection.messages.length, 1);
        assert.equal(projection.runs.length, 1);
        yield* Deferred.await(setupEntered);
        assert.equal(fixture.runSetup.mock.calls.length, 1);
        yield* Deferred.succeed(allowSetup, undefined);
        const settled = yield* preparationSettled(threadId);
        assert.equal(settled.runs[0]?.status, "starting");
      }).pipe(Effect.provide(fixture.layer));
    }),
  ),
);

it.live(
  "a client without a base can launch in a plain folder but must choose a branch in a Git repository",
  () =>
    withGitRepo("launch-check-project-", ({ tmp, repo }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const plain = (yield* Path.Path).join(tmp, "plain");
        yield* fs.makeDirectory(plain);
        const request = { projectId, workspaceStrategy: { type: "worktree" } } as const;
        const resolve = Effect.flatMap(ThreadLaunch.ThreadLaunchService, (launches) =>
          launches.resolveClientWorkspaceStrategy(request),
        );
        assert.deepEqual(
          yield* resolve.pipe(Effect.provide(makeLaunchFixture({ workspaceRoot: plain }).layer)),
          { type: "root" },
        );
        const error = yield* resolve.pipe(
          Effect.provide(makeLaunchFixture({ workspaceRoot: repo }).layer),
          Effect.flip,
        );
        assert.instanceOf(error, ThreadLaunch.ThreadLaunchBaseRefRequiredError);
        const selected = yield* Effect.flatMap(ThreadLaunch.ThreadLaunchService, (launches) =>
          launches.resolveClientWorkspaceStrategy({
            projectId,
            workspaceStrategy: {
              type: "worktree",
              plainProjectBaseRef: "release",
              repositories: [{ path: repo }],
            },
          }),
        ).pipe(Effect.provide(makeLaunchFixture({ workspaceRoot: tmp }).layer));
        assert.deepEqual(selected, {
          type: "worktree",
          baseRef: "release",
          repositories: [{ path: repo }],
        });
      }),
    ),
);

it.live("an agent's launch never starts work above the modes it asks for", () =>
  withGitRepo("launch-mode-ceiling-", ({ repo }) => {
    const fixture = makeLaunchFixture({ workspaceRoot: repo });
    return Effect.gen(function* () {
      const launches = yield* ThreadLaunch.ThreadLaunchService;
      const threads = yield* ThreadManagement.ThreadManagementService;
      const created = yield* launches.launch(
        launchInput({ command: "command:launch:narrowed-retry", thread: "thread:narrowed" }),
      );
      const failed = yield* launches
        .launch({
          ...launchInput({
            command: "command:launch:narrowed-retry",
            thread: "thread:narrowed",
            message: "Run this",
          }),
          runtimeMode: "approval-required",
          interactionMode: "plan",
          createdBy: "agent",
          creationSource: "mcp",
        })
        .pipe(Effect.flip);
      assert.equal(failed._tag, "ThreadLaunchError");
      if (failed._tag === "ThreadLaunchError") {
        assert.equal(failed.operation, "dispatch-message");
      }
      const projection = yield* threads.getThreadProjection(created.threadId);
      assert.equal(projection.runs.length, 0);
      assert.equal(projection.messages.length, 0);
    }).pipe(Effect.provide(fixture.layer));
  }),
);

it.live("a run asked for a result stores what its agent submits once it fits the schema", () =>
  withGitRepo("launch-output-schema-", ({ repo }) => {
    const fixture = makeLaunchFixture({ workspaceRoot: repo, runSetup: () => Effect.never });
    const outputSchema = {
      type: "object",
      properties: { verdict: { enum: ["merge", "fix-first"] } },
      required: ["verdict"],
    };
    return Effect.gen(function* () {
      const launches = yield* ThreadLaunch.ThreadLaunchService;
      const threads = yield* ThreadManagement.ThreadManagementService;
      const input = launchInput({
        command: "command:output:launch",
        thread: "thread:output",
        message: "Review it",
        workspace: { type: "worktree", baseRef: "main" },
      });
      const launched = yield* launches.launch({
        ...input,
        initialMessage: {
          ...input.initialMessage!,
          messageId: input.initialMessage!.messageId!,
          outputSchema,
        },
      });
      const submit = (command: string, json: string) =>
        threads.submitRunOutput({
          threadId: launched.threadId,
          commandId: CommandId.make(command),
          json,
        });

      const rejected = yield* submit("command:output:bad", '{"verdict":"maybe"}').pipe(Effect.flip);
      assert.equal(rejected._tag, "ThreadManagementRunOutputRejectedError");
      const unparsed = yield* submit("command:output:text", "merge").pipe(Effect.flip);
      assert.include(unparsed.message, "not valid JSON");

      const accepted = yield* submit("command:output:good", '{"verdict":"merge","note":"kept"}');
      const stored = (yield* threads.getThreadProjection(launched.threadId)).runs.find(
        (run) => run.id === accepted.runId,
      );
      assert.deepStrictEqual(stored?.outputSchema, outputSchema);
      assert.deepStrictEqual(stored?.output?.value, { verdict: "merge", note: "kept" });

      // Asking for a structured result queues instead of steering into an active run.
      const next = yield* threads.sendToThread({
        projectId,
        commandId: CommandId.make("command:output:next"),
        threadId: launched.threadId,
        messageId: MessageId.make("message:output:next"),
        text: "Review it again",
        attachments: [],
        mode: "steer",
        outputSchema,
        createdBy: "agent",
        creationSource: "mcp",
      });
      assert.equal(next.delivery, "queued");
      assert.deepStrictEqual(next.run.outputSchema, outputSchema);
      assert.isUndefined(next.run.output);

      const unusable = yield* threads
        .sendToThread({
          projectId,
          commandId: CommandId.make("command:output:unusable"),
          threadId: launched.threadId,
          messageId: MessageId.make("message:output:unusable"),
          text: "Review it again",
          attachments: [],
          mode: "queue",
          outputSchema: { $ref: "#/$defs/Missing" },
          createdBy: "agent",
          creationSource: "mcp",
        })
        .pipe(Effect.result);
      assert.isTrue(Result.isFailure(unusable));
    }).pipe(Effect.provide(fixture.layer));
  }),
);

it.live(
  "a worktree launch runs setup scripts and layout commands only with full-access permission",
  () =>
    withGitRepo("launch-layout-auth-", ({ tmp, repo }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const ran = path.join(tmp, "ran");
        yield* fs.writeFileString(
          path.join(repo, "t3.json"),
          JSON.stringify({
            worktreeLayout: {
              create: `echo create >> "${ran}" && git worktree add -q -b "$T3_WORKTREE_BRANCH" "$T3_WORKTREE_PROJECT_PATH"`,
            },
          }),
        );
        const state: TaskFoldersTestState = {
          workspaceRoot: repo,
          trackedFolders: [],
          thread: null,
        };
        const layerGit = GitVcsDriver.layer.pipe(
          Layer.provideMerge(ServerConfig.layerTest(repo, { prefix: "t3-launch-layout-" })),
          Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        );
        const layerTaskFolders = layerTaskFoldersWithGit(state).pipe(
          Layer.provide(layerGit),
          Layer.orDie,
        );
        const readRan = fs.readFileString(ran).pipe(Effect.orElseSucceed(() => ""));

        yield* Effect.gen(function* () {
          yield* approveLayoutCommands;
          const fixture = makeLaunchFixture({
            workspaceRoot: repo,
            taskFolders: Layer.succeed(TaskFolders.TaskFolders, yield* TaskFolders.TaskFolders),
          });
          yield* Effect.gen(function* () {
            const launches = yield* ThreadLaunch.ThreadLaunchService;
            const threads = yield* ThreadManagement.ThreadManagementService;

            // Link below full access is refused before running the layout command.
            const limitedLink = yield* launches.launch({
              ...launchInput({
                command: "launch:limited-link",
                thread: "thread:limited-link",
                message: "Start",
                workspace: { type: "worktree", baseRef: "main", branch: "feature/limited-link" },
              }),
              createdBy: "agent",
              creationSource: "mcp",
              linkOrigin: {
                sessionId: "mcp-session:linked",
                label: "Linked laptop",
                access: "auto-accept-edits",
              },
            });
            const limitedResult = yield* preparationSettled(limitedLink.threadId);
            assert.equal(limitedResult.runs[0]?.status, "failed");
            assert.isNull(limitedResult.thread.worktreePath);
            assert.equal(yield* readRan, "");

            // Agent asker below full access is also refused even when requesting full-access child.
            const askerId = ThreadId.make("thread:asker-auto");
            yield* threads.dispatch({
              type: "thread.create",
              commandId: CommandId.make("asker:auto"),
              threadId: askerId,
              projectId,
              title: "Asker",
              modelSelection,
              runtimeMode: "auto",
              interactionMode: "default",
              branch: null,
              worktreePath: null,
              createdBy: "user",
              creationSource: "web",
            });
            const belowInput = launchInput({
              command: "launch:below-asker",
              thread: "thread:below-asker",
              message: "Start",
              workspace: { type: "worktree", baseRef: "main", branch: "feature/below-asker" },
            });
            const below = yield* launches.launch({
              ...belowInput,
              initialMessage: { ...belowInput.initialMessage!, senderThreadId: askerId },
              createdBy: "agent",
              creationSource: "mcp",
            });
            assert.equal((yield* preparationSettled(below.threadId)).runs[0]?.status, "failed");
            assert.equal(yield* readRan, "");

            // Full-access link runs both the approved layout command and setup script.
            const full = yield* launches.launch({
              ...launchInput({
                command: "launch:full",
                thread: "thread:full",
                message: "Start",
                workspace: { type: "worktree", baseRef: "main", branch: "feature/full" },
              }),
              createdBy: "agent",
              creationSource: "mcp",
              linkOrigin: {
                sessionId: "mcp-session:linked",
                label: "Linked laptop",
                access: "full-access",
              },
            });
            const fullSettled = yield* preparationSettled(full.threadId);
            assert.equal(fullSettled.runs[0]?.status, "starting");
            assert.equal(yield* readRan, "create\n");
            assert.equal(fixture.runSetup.mock.calls.length, 1);
          }).pipe(Effect.provide(fixture.layer));
        }).pipe(Effect.provide(layerTaskFolders));
      }),
    ),
);

it.live("a plain worktree checkout skips project setup scripts for links below full access", () =>
  withGitRepo("launch-plain-setup-auth-", ({ repo }) => {
    const fixture = makeLaunchFixture({ workspaceRoot: repo });
    return Effect.gen(function* () {
      const launches = yield* ThreadLaunch.ThreadLaunchService;
      const limited = yield* launches.launch({
        ...launchInput({
          command: "launch:plain-limited",
          thread: "thread:plain-limited",
          message: "Start",
          workspace: { type: "worktree", baseRef: "main", branch: "feature/plain-limited" },
        }),
        createdBy: "agent",
        creationSource: "mcp",
        linkOrigin: {
          sessionId: "mcp-session:linked",
          label: "Linked laptop",
          access: "auto-accept-edits",
        },
      });
      assert.equal((yield* preparationSettled(limited.threadId)).runs[0]?.status, "starting");
      assert.equal(fixture.runSetup.mock.calls.length, 0);

      const full = yield* launches.launch({
        ...launchInput({
          command: "launch:plain-full",
          thread: "thread:plain-full",
          message: "Start",
          workspace: { type: "worktree", baseRef: "main", branch: "feature/plain-full" },
        }),
        createdBy: "agent",
        creationSource: "mcp",
        linkOrigin: {
          sessionId: "mcp-session:linked",
          label: "Linked laptop",
          access: "full-access",
        },
      });
      assert.equal((yield* preparationSettled(full.threadId)).runs[0]?.status, "starting");
      assert.equal(fixture.runSetup.mock.calls.length, 1);
    }).pipe(Effect.provide(fixture.layer));
  }),
);

it.live(
  "cancels tracked worktree setup before provider work is released and cleans up the worktree",
  () =>
    withGitRepo("launch-cancel-setup-", ({ repo, git }) =>
      Effect.gen(function* () {
        const setupEntered = yield* Deferred.make<void>();
        const fixture = makeLaunchFixture({
          workspaceRoot: repo,
          runSetup: () =>
            Deferred.succeed(setupEntered, undefined).pipe(Effect.andThen(Effect.never)),
        });
        yield* Effect.gen(function* () {
          const launches = yield* ThreadLaunch.ThreadLaunchService;
          const tracker = yield* WorktreeSetupTracker.WorktreeSetupTracker;
          const threads = yield* ThreadManagement.ThreadManagementService;
          const outbox = yield* EffectOutbox.EffectOutboxV2;
          const input = launchInput({
            command: "command:launch:cancel-setup",
            thread: "thread:cancel-setup",
            message: "Start",
            workspace: { type: "worktree", baseRef: "main" },
          });
          const launched = yield* launches.launch(input);
          yield* Deferred.await(setupEntered);
          assert.equal((yield* tracker.get(launched.threadId))?.phase, "running");
          assert.isTrue(yield* tracker.cancel(launched.threadId));
          assert.equal((yield* tracker.get(launched.threadId))?.phase, "cancelled");
          const projection = yield* threads.getThreadProjection(launched.threadId);
          assert.equal(projection.runs[0]?.status, "failed");
          assert.isNull(projection.thread.worktreePath);
          assert.isEmpty(
            yield* outbox.listByCommandId(CommandId.make(`${input.commandId}:release`)),
          );
          assert.notInclude(yield* git.listLocalBranchNames(repo), "generated-branch");
        }).pipe(Effect.provide(fixture.layer));
      }),
    ),
);

it.live("refuses a new worktree whose explicit branch already exists", () =>
  withGitRepo("launch-branch-exists-", ({ tmp, repo, git }) =>
    Effect.gen(function* () {
      const temporaryBranch = "t3code/0b5e7a1c-3f2d-4e8a-9b6c-1d2e3f4a5b6c";
      const command = (args: ReadonlyArray<string>) =>
        git.execute({ operation: "launch-test", cwd: repo, args });
      yield* command(["branch", "feature/idle"]);
      yield* command(["branch", temporaryBranch]);
      yield* command(["tag", "refs/heads/feature/tagged"]);
      yield* command(["worktree", "add", "-b", "feature/taken", `${tmp}/taken`]);

      const fixture = makeLaunchFixture({ workspaceRoot: repo });
      yield* Effect.gen(function* () {
        const launches = yield* ThreadLaunch.ThreadLaunchService;
        const check = (branch: string, baseRef = "main") =>
          launches
            .checkWorktreeBase({
              projectId,
              workspaceStrategy: { type: "worktree", baseRef, branch },
            })
            .pipe(
              Effect.match({
                onSuccess: () => [branch, "accepted"],
                onFailure: (error) => [branch, error._tag],
              }),
            );
        assert.deepEqual(
          yield* Effect.forEach(
            ["feature/idle", "feature/taken", temporaryBranch, "feature/fresh", "feature/tagged"],
            (branch) => check(branch),
          ),
          [
            ["feature/idle", "ThreadLaunchBranchExistsError"],
            ["feature/taken", "ThreadLaunchBranchExistsError"],
            [temporaryBranch, "ThreadLaunchBranchExistsError"],
            ["feature/fresh", "accepted"],
            ["feature/tagged", "accepted"],
          ],
        );
        assert.deepEqual(yield* check("feature/taken", ":/initial"), [
          "feature/taken",
          "ThreadLaunchBranchExistsError",
        ]);
      }).pipe(Effect.provide(fixture.layer));
    }),
  ),
);

it.live("leaves delegated tasks out of the top-level project list", () =>
  withGitRepo("launch-list-filter-", ({ repo }) => {
    const fixture = makeLaunchFixture({ workspaceRoot: repo });
    return Effect.gen(function* () {
      const launches = yield* ThreadLaunch.ThreadLaunchService;
      const threads = yield* ThreadManagement.ThreadManagementService;
      const parent = yield* launches.launch(
        launchInput({
          command: "command:list:parent",
          thread: "thread:list-parent",
          message: "Hi",
        }),
      );
      const firstRun = (yield* threads.getThreadProjection(parent.threadId)).runs[0]!;
      yield* threads.dispatch({
        type: "delegated_task.request",
        commandId: CommandId.make("command:list:delegate"),
        parentThreadId: parent.threadId,
        parentRunId: firstRun.id,
        parentNodeId: firstRun.rootNodeId!,
        task: "Subtask",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        completionWake: "always",
        createdBy: "agent",
        creationSource: "mcp",
      });
      const listed = yield* threads.listProjectThreads({ projectId, includeSubagents: false });
      assert.deepEqual(
        listed.map((row) => row.id),
        [parent.threadId],
      );
    }).pipe(Effect.provide(fixture.layer));
  }),
);
const awaitThreadChange = Effect.fn("test.awaitThreadChange")(function* <E, R>(
  predicate: () => Effect.Effect<boolean, E, R>,
) {
  if (yield* predicate()) return;
  const sink = yield* EventSink.EventSinkV2;
  yield* sink.stream().pipe(
    Stream.filterEffect(() => predicate()),
    Stream.take(1),
    Stream.runDrain,
  );
});

const forkSideChat = (
  threads: ThreadManagement.ThreadManagementService["Service"],
  sourceThreadId: ThreadId,
  suffix: string,
) => {
  const targetThreadId = ThreadId.make(`thread:side-chat:${suffix}`);
  return threads
    .dispatch({
      type: "thread.fork",
      commandId: CommandId.make(`fork:side-chat:${suffix}`),
      sourceThreadId,
      targetThreadId,
      sourcePoint: { type: "latest_stable" },
      sideChat: true,
      createdBy: "user",
      creationSource: "web",
    })
    .pipe(Effect.as(targetThreadId));
};

function scratchHarness({ scratch = true }: { readonly scratch?: boolean } = {}) {
  const claimed: Array<ThreadId> = [];
  const scratchRoot = project.workspaceRoot;
  const notARepository = (operation: string, cwd: string) =>
    new GitCommandError({
      operation,
      command: "vcs-route",
      cwd,
      detail: "Failed to resolve the VCS driver for this Git command.",
    });
  const harness = makeLaunchFixture({
    managedFolders: {
      namedProjectsRoot: "/projects",
      isScratchProject: (id) => Effect.succeed(scratch && id === projectId),
      folderForThread: (input) =>
        Effect.sync(() => {
          if (!scratch || input.projectId !== projectId) return Option.none();
          claimed.push(input.threadId);
          return Option.some(`/scratch/folder-${claimed.length}`);
        }),
    },
    git: { repositoryRoot: (cwd) => Effect.succeed(cwd === scratchRoot ? null : cwd) },
    // The other project is a repository Git cannot read, which must not count as none.
    isGitRepository: (cwd) =>
      cwd === scratchRoot
        ? Effect.succeed(false)
        : Effect.fail(
            new VcsProcessExitError({
              operation: "GitVcsDriver.probeWorkTree",
              command: "git rev-parse",
              cwd,
              exitCode: 128,
              detail: "fatal: bad config line 1",
            }),
          ),
    remoteExists: (input) =>
      input.cwd === scratchRoot
        ? Effect.fail(notARepository("GitWorkflowService.remoteExists", input.cwd))
        : Effect.succeed(true),
    createWorktree: (input) =>
      input.cwd === scratchRoot
        ? Effect.fail(notARepository("GitWorkflowService.createWorktree", input.cwd))
        : Effect.succeed({
            worktree: {
              path: "/other-repo-worktrees/feature",
              refName: input.newRefName,
              headSha: "abc",
            },
          } as never),
  });
  const layerScheduledTasks = ScheduledTasks.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        harness.layer,
        NodeCrypto.layer,
        Scheduler.layer,
        layerSecretRequests,
        ManagedPolicy.layerTest(),
      ),
    ),
  );
  return {
    ...harness,
    claimed,
    layer: Layer.mergeAll(harness.layer, layerScheduledTasks),
  };
}

it.effect("renames a temporary branch with a configured prefix when generation succeeds", () => {
  const harness = makeLaunchFixture({
    serverSettings: { branchNamingMode: "static", branchNamePrefix: "my-prefix" },
    generateBranchName: () => Effect.succeed({ branch: "my-prefix/fix-parser" }),
  });
  return Effect.gen(function* () {
    const launches = yield* ThreadLaunch.ThreadLaunchService;
    const launched = yield* launches.launch(
      launchInput({
        command: "prefix-rename",
        thread: "prefix-rename-thread",
        message: "Fix the parser",
        workspace: { type: "worktree", baseRef: "main" },
      }),
    );
    const projection = yield* preparationSettled(launched.threadId);
    assert.equal(projection.thread.branch, "my-prefix/fix-parser");
    assert.match(
      harness.renameBranch.mock.calls[0]?.[0]?.oldBranch ?? "",
      /^my-prefix\/[0-9a-f]{8}$/,
    );
  }).pipe(Effect.provide(harness.layer));
});

const worktreeStrategy = { type: "worktree", baseRef: "main", startFromOrigin: true } as const;

function scheduledTaskInput(id: string, targetProjectId: ProjectId) {
  return {
    id: ScheduledTaskId.make(id),
    title: "Daily summary",
    prompt: "Summarize the day.",
    enabled: false,
    schedule: { type: "interval" as const, everyMs: 60_000 },
    projectId: targetProjectId,
    threadId: null,
    workspaceStrategy: worktreeStrategy,
    modelSelection,
    runtimeMode: "full-access" as const,
    interactionMode: "default" as const,
  };
}

it.effect("records the checkout's branch on a root launch that names none", () => {
  const harness = makeLaunchFixture({
    git: { currentBranch: () => Effect.succeed("fix/checkout-total") },
  });
  return Effect.gen(function* () {
    const launches = yield* ThreadLaunch.ThreadLaunchService;
    const launched = yield* launches.launch(
      launchInput({ command: "command:launch:root-branch", thread: "thread:launch:root-branch" }),
    );
    const threads = yield* ThreadManagement.ThreadManagementService;
    const { thread } = yield* threads.getThreadProjection(launched.threadId);
    assert.equal(thread.branch, "fix/checkout-total");
  }).pipe(Effect.provide(harness.layer));
});

it.effect("launches a worktree request for Scratch at the root, in its own folder", () => {
  const harness = scratchHarness();
  return Effect.gen(function* () {
    const launches = yield* ThreadLaunch.ThreadLaunchService;
    const launched = yield* launches.launch({
      ...launchInput({
        command: "command:launch:scratch-worktree",
        thread: "thread:launch:scratch-worktree",
        message: "Tidy my notes",
        workspace: worktreeStrategy,
      }),
      groupName: "Quick messages",
    });
    const scratch = yield* preparationSettled(launched.threadId);
    assert.equal(scratch.thread.worktreePath, "/scratch/folder-1");
    assert.equal(scratch.thread.groupName, "Quick messages");
    // Released past preparation; provider execution is disabled here.
    assert.equal(scratch.runs[0]?.status, "starting");
    assert.deepEqual(scratch.runs[0]?.workspacePreparation, {
      type: "existing_worktree",
      worktreePath: "/scratch/folder-1",
    });
    assert.equal(harness.runSetup.mock.calls[0]?.[0]?.worktreePath, "/scratch/folder-1");
    assert.equal(harness.createWorktree.mock.calls.length, 0);

    // A Git project still gets the worktree it asked for.
    const other = yield* launches.launch({
      ...launchInput({
        command: "command:launch:git-worktree",
        thread: "thread:launch:git-worktree",
        message: "Build the feature",
        workspace: worktreeStrategy,
      }),
      projectId: otherProjectId,
    });
    const git = yield* preparationSettled(other.threadId);
    assert.equal(git.runs[0]?.status, "starting");
    assert.equal(git.runs[0]?.workspacePreparation?.type, "worktree");
    assert.equal(git.thread.worktreePath, "/other-repo-worktrees/feature");
    assert.equal(git.thread.groupName ?? null, null);
    assert.equal(harness.createWorktree.mock.calls[0]?.[0]?.cwd, "/other-repo");
    assert.deepEqual(harness.claimed, [launched.threadId]);
  }).pipe(Effect.provide(harness.layer));
});

it.effect.each([false])(
  "stores a non-Git scheduled task at the root and keeps worktrees elsewhere (Scratch: %s)",
  (scratch) => {
    const harness = scratchHarness({ scratch });
    return Effect.gen(function* () {
      const tasks = yield* ScheduledTasks.ScheduledTaskService;
      const plain = yield* tasks.upsert(
        scheduledTaskInput("scheduled-task:plain-upsert", projectId),
      );
      assert.deepEqual(plain.task.workspaceStrategy, { type: "root" });
      const git = yield* tasks.upsert(
        scheduledTaskInput("scheduled-task:git-upsert", otherProjectId),
      );
      assert.deepEqual(git.task.workspaceStrategy, worktreeStrategy);
    }).pipe(Effect.provide(harness.layer));
  },
);

it.effect("runs a Scratch scheduled task saved with a worktree in its own folder", () => {
  const harness = scratchHarness();
  return Effect.gen(function* () {
    const tasks = yield* ScheduledTasks.ScheduledTaskService;
    const threads = yield* ThreadManagement.ThreadManagementService;
    const sql = yield* SqlClient.SqlClient;
    const { task } = yield* tasks.upsert(
      scheduledTaskInput("scheduled-task:scratch-stored", projectId),
    );
    // Tasks saved before Scratch was coerced still hold a worktree strategy.
    yield* sql`
      UPDATE scheduled_tasks
      SET workspace_strategy_json = ${JSON.stringify(worktreeStrategy)}
      WHERE task_id = ${task.id}
    `;
    const ran = yield* tasks.runNow({ id: task.id });
    assert.equal(ran.task.lastRunStatus, "succeeded");
    const [thread] = yield* threads.listProjectThreads({ projectId, includeSubagents: false });
    assert.isDefined(thread);
    const projection = yield* preparationSettled(thread!.id);
    assert.equal(projection.thread.scheduledTaskId, task.id);
    assert.equal(projection.runs[0]?.status, "starting");
    assert.equal(projection.thread.worktreePath, "/scratch/folder-1");
    assert.deepEqual(projection.runs[0]?.workspacePreparation, {
      type: "existing_worktree",
      worktreePath: "/scratch/folder-1",
    });
    assert.equal(harness.runSetup.mock.calls[0]?.[0]?.worktreePath, "/scratch/folder-1");
    assert.equal(harness.createWorktree.mock.calls.length, 0);
  }).pipe(Effect.provide(harness.layer));
});

it.effect("files a thread bound to a scheduled task until the task is deleted", () => {
  const harness = scratchHarness();
  return Effect.gen(function* () {
    const tasks = yield* ScheduledTasks.ScheduledTaskService;
    const threads = yield* ThreadManagement.ThreadManagementService;
    const launches = yield* ThreadLaunch.ThreadLaunchService;
    const { threadId } = yield* launches.launch(
      launchInput({ command: "command:launch:bound", thread: "thread:bound" }),
    );
    const filedUnder = threads
      .getThreadProjection(threadId)
      .pipe(Effect.map((projection) => projection.thread.scheduledTaskId ?? null));
    assert.isNull(yield* filedUnder);
    const { task } = yield* tasks.upsert({
      ...scheduledTaskInput("scheduled-task:bound", projectId),
      threadId,
    });
    assert.equal(yield* filedUnder, task.id);
    yield* tasks.delete({ id: task.id });
    assert.isNull(yield* filedUnder);
  }).pipe(Effect.provide(harness.layer));
});

it.effect("names a temporary branch during checkout, before the setup script starts", () =>
  Effect.gen(function* () {
    const checkoutStarted = yield* Deferred.make<void>();
    const allowCheckout = yield* Deferred.make<void>();
    const nameGenerated = yield* Deferred.make<void>();
    const order: Array<string> = [];
    const harness = makeLaunchFixture({
      generateBranchName: () =>
        Deferred.succeed(nameGenerated, undefined).pipe(Effect.as({ branch: "generated-branch" })),
      createWorktree: (input) =>
        Deferred.succeed(checkoutStarted, undefined).pipe(
          Effect.andThen(Deferred.await(allowCheckout)),
          Effect.as({
            worktree: { path: "/repo-worktrees/temp", refName: input.newRefName, headSha: "abc" },
          } as never),
        ),
      renameBranch: (input) =>
        Effect.sync(() => order.push("rename")).pipe(Effect.as({ branch: input.newBranch })),
      runSetup: () =>
        Effect.sync(() => order.push("setup")).pipe(Effect.as({ status: "no-script" as const })),
    });
    yield* Effect.gen(function* () {
      const launches = yield* ThreadLaunch.ThreadLaunchService;
      const threads = yield* ThreadManagement.ThreadManagementService;
      const launched = yield* launches.launch(
        launchInput({
          command: "command:launch:early-branch",
          thread: "thread:launch:early-branch",
          message: "Build the feature",
          workspace: { type: "worktree", baseRef: "main", branch: "t3/abcd1234" },
        }),
      );
      yield* Deferred.await(checkoutStarted);
      // Generation runs alongside the checkout rather than after it.
      yield* Deferred.await(nameGenerated);
      yield* Deferred.succeed(allowCheckout, undefined);
      yield* awaitThreadChange(() =>
        threads
          .getThreadProjection(launched.threadId)
          .pipe(Effect.map((projection) => projection.runs[0]?.status === "starting")),
      );
      assert.deepEqual(order, ["rename", "setup"]);
      assert.deepEqual(harness.renameBranch.mock.calls[0]?.[0], {
        cwd: "/repo-worktrees/temp",
        oldBranch: "t3/abcd1234",
        newBranch: "generated-branch",
      });
      const projection = yield* threads.getThreadProjection(launched.threadId);
      assert.equal(projection.thread.branch, "generated-branch");
    }).pipe(Effect.provide(harness.layer));
  }),
);

it.effect.each(
  [false, true].flatMap((archived) =>
    [false, true].map((parentMoved) => ({ archived, parentMoved })),
  ),
)("renames shared temporary branches with %j", ({ archived, parentMoved }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const git = yield* GitVcsDriver.GitVcsDriver;
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: "launch-rename-" });
    const repo = `${directory}/repo`;
    const worktreePath = `${directory}/shared`;
    const movedPath = `${directory}/moved`;
    yield* fs.makeDirectory(repo);
    const command = (cwd: string, args: string[]) =>
      git.execute({ operation: "launch-test", cwd, args });
    yield* command(repo, ["init", "-b", "main"]);
    yield* command(repo, [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.test",
      "commit",
      "--allow-empty",
      "-m",
      "initial",
    ]);
    yield* command(repo, ["worktree", "add", "-b", "t3/abcd1234", worktreePath]);
    yield* command(repo, ["worktree", "add", "-b", "user/checkout", movedPath]);
    const branchNameStarted = yield* Deferred.make<Fiber.Fiber<unknown, unknown>>();
    const allowBranchName = yield* Deferred.make<void>();
    const harness = makeLaunchFixture({
      createWorktree: (input) =>
        Effect.succeed({
          worktree: { path: worktreePath, refName: input.newRefName, headSha: "abc" },
        } as never),
      renameBranch: git.renameBranch,
      generateBranchName: () =>
        Effect.fiber.pipe(
          Effect.flatMap((fiber) => Deferred.succeed(branchNameStarted, fiber)),
          Effect.andThen(Deferred.await(allowBranchName)),
          Effect.as({ branch: "generated-branch" }),
        ),
    });
    yield* Effect.gen(function* () {
      const launches = yield* ThreadLaunch.ThreadLaunchService;
      const threads = yield* ThreadManagement.ThreadManagementService;
      const launched = yield* launches.launch(
        launchInput({
          command: "command:launch:temp-branch",
          thread: "thread:launch:temp-branch",
          message: "Build the feature",
          workspace: { type: "worktree", baseRef: "main", branch: "t3/abcd1234" },
        }),
      );
      yield* Deferred.await(branchNameStarted);
      assert.equal(harness.createWorktree.mock.calls[0]?.[0]?.newRefName, "t3/abcd1234");
      yield* TestClock.adjust(Duration.seconds(10));
      yield* awaitThreadChange(() =>
        threads
          .getThreadProjection(launched.threadId)
          .pipe(Effect.map((projection) => projection.runs[0]?.status === "starting")),
      );
      assert.equal(
        (yield* threads.getThreadProjection(launched.threadId)).thread.branch,
        "t3/abcd1234",
      );
      const parent = yield* threads.getThreadProjection(launched.threadId);
      const run = parent.runs[0]!;
      assert.isNotNull(run.rootNodeId);
      yield* threads.dispatch({
        type: "delegated_task.request",
        commandId: CommandId.make("command:launch:temp-branch:delegate"),
        parentThreadId: launched.threadId,
        parentRunId: run.id,
        parentNodeId: run.rootNodeId!,
        task: "Work in the parent's checkout",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        createdBy: "agent",
        creationSource: "mcp",
      });
      const delegated = yield* threads.getThreadProjection(launched.threadId);
      const childThreadId = delegated.subagents[0]!.childThreadId!;
      const child = yield* threads.getThreadProjection(childThreadId);
      assert.equal(child.thread.branch, "t3/abcd1234");
      assert.equal(child.thread.worktreePath, worktreePath);
      assert.equal(child.thread.lineage.parentThreadId, launched.threadId);

      const otherThreadId = ThreadId.make("thread:launch:other-branch");
      const otherPathThreadId = ThreadId.make("thread:launch:other-worktree");
      for (const [threadId, branch, otherWorktreePath] of [
        [otherThreadId, "other-feature", worktreePath],
        [otherPathThreadId, "t3/abcd1234", "/repo-worktrees/other"],
      ] as const) {
        yield* threads.dispatch({
          type: "thread.create",
          commandId: CommandId.make(`command:create:${threadId}`),
          threadId,
          projectId,
          title: "Unrelated thread",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch,
          worktreePath: otherWorktreePath,
          createdBy: "user",
          creationSource: "web",
        });
      }
      if (archived) {
        for (const threadId of [childThreadId, otherThreadId, otherPathThreadId]) {
          yield* threads.dispatch({
            type: "thread.archive",
            commandId: CommandId.make(`command:archive:${threadId}`),
            threadId,
          });
        }
      }
      const unrelatedBeforeRename = yield* threads.getThreadProjection(otherThreadId);
      const otherPathBeforeRename = yield* threads.getThreadProjection(otherPathThreadId);
      if (parentMoved) {
        yield* threads.dispatch({
          type: "thread.metadata.update",
          commandId: CommandId.make("command:launch:parent-moved"),
          threadId: launched.threadId,
          branch: "user/checkout",
          worktreePath: movedPath,
        });
      }
      yield* Deferred.succeed(allowBranchName, undefined);
      yield* threads.streamStoredEventsFrom({ threadId: childThreadId }).pipe(
        Stream.filter(
          (stored) =>
            stored.commandId ===
            CommandId.make(`command:launch:temp-branch:branch-rename:${childThreadId}`),
        ),
        Stream.runHead,
      );
      assert.equal(yield* git.resolveBranchName(worktreePath, "HEAD"), "generated-branch");
      assert.equal(
        (yield* threads.getThreadProjection(launched.threadId)).thread.branch,
        parentMoved ? "user/checkout" : "generated-branch",
      );
      assert.equal(
        (yield* threads.getThreadProjection(launched.threadId)).thread.worktreePath,
        parentMoved ? movedPath : worktreePath,
      );
      assert.equal(
        (yield* threads.getThreadProjection(childThreadId)).thread.branch,
        "generated-branch",
      );
      assert.deepEqual(
        (yield* threads.getThreadProjection(otherThreadId)).thread,
        unrelatedBeforeRename.thread,
      );
      assert.deepEqual(
        (yield* threads.getThreadProjection(otherPathThreadId)).thread,
        otherPathBeforeRename.thread,
      );
      const staleUpdate = yield* threads
        .dispatch({
          type: "thread.metadata.update",
          commandId: CommandId.make("command:launch:stale-branch-update"),
          threadId: otherThreadId,
          branch: "generated-branch",
          expectedBranch: "t3/abcd1234",
          expectedWorktreePath: worktreePath,
        })
        .pipe(Effect.flip);
      assert.equal(staleUpdate._tag, "OrchestratorDispatchError");
      assert.deepEqual(
        (yield* threads.getThreadProjection(otherThreadId)).thread,
        unrelatedBeforeRename.thread,
      );
      assert.deepEqual(harness.renameBranch.mock.calls[0]?.[0], {
        cwd: worktreePath,
        oldBranch: "t3/abcd1234",
        newBranch: "generated-branch",
      });
    }).pipe(Effect.provide(harness.layer));
  }).pipe(
    Effect.provide(
      GitVcsDriver.layer.pipe(
        Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "launch-git-" })),
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      ),
    ),
  ),
);

it.effect("shared intake preserves durable attachment bytes after a lost launch result", () => {
  const harness = makeLaunchFixture();
  const layerFiles = ServerConfig.layerTest(process.cwd(), { prefix: "t3-message-intake-" }).pipe(
    Layer.provideMerge(
      DocumentText.layer.pipe(
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      ),
    ),
  );
  return Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const fs = yield* FileSystem.FileSystem;
    const launches = yield* ThreadLaunch.ThreadLaunchService;
    const threads = yield* ThreadManagement.ThreadManagementService;
    const pendingId = createPendingAttachmentId();
    assert.isNotNull(pendingId);
    const attachment: ChatAttachment = {
      type: "image",
      id: ChatAttachmentId.make(pendingId),
      name: "image.png",
      mimeType: "image/png",
      sizeBytes: 4,
    };
    const pendingPath = resolveAttachmentPath({
      attachmentsDir: config.attachmentsDir,
      attachment,
    });
    assert.isNotNull(pendingPath);
    yield* fs.makeDirectory(config.attachmentsDir, { recursive: true });
    yield* fs.writeFile(pendingPath, new Uint8Array([1, 2, 3, 4]));
    const input = {
      ...launchInput({ command: "intake-launch", thread: "intake-thread" }),
      initialMessage: {
        messageId: MessageId.make("intake-first"),
        text: "First [file](t3-context://v1/file/intake-file)",
        context: {
          version: 1 as const,
          records: [
            {
              version: 1 as const,
              contextId: ComposerContextId.make("intake-file"),
              kind: "file" as const,
              label: attachment.name,
              attachmentId: attachment.id,
              name: attachment.name,
              mimeType: attachment.mimeType,
              sizeBytes: attachment.sizeBytes,
            },
          ],
        },
        attachments: [attachment],
      },
    };
    const failed = yield* ThreadMessageIntake.launchThread(input).pipe(
      Effect.provideService(ThreadLaunch.ThreadLaunchService, {
        ...launches,
        launch: (request) =>
          launches.launch(request).pipe(
            Effect.andThen(
              new ThreadLaunch.ThreadLaunchError({
                operation: "create-thread",
                commandId: request.commandId,
                projectId,
                cause: "lost result after acceptance",
              }),
            ),
          ),
      }),
      Effect.flip,
    );
    assert.equal(failed._tag, "ThreadLaunchError");
    const accepted = yield* threads.getThreadProjection(input.threadId);
    const stored = accepted.messages.find(
      (message) => message.id === input.initialMessage.messageId,
    );
    assert.isDefined(stored);
    assert.notEqual(stored.attachments[0]?.id, attachment.id);
    const record = stored.context?.records[0];
    assert.isDefined(record);
    assert.equal((record as { attachmentId: string }).attachmentId, stored.attachments[0]?.id);
    const userItem = accepted.turnItems.find(
      (item) => item.type === "user_message" && item.messageId === stored.id,
    );
    assert.ok(userItem?.type === "user_message");
    assert.deepEqual(userItem.context, stored.context);
    const storedPath = resolveAttachmentPath({
      attachmentsDir: config.attachmentsDir,
      attachment: stored.attachments[0]!,
    });
    assert.isNotNull(storedPath);
    assert.deepEqual(yield* fs.readFile(storedPath), new Uint8Array([1, 2, 3, 4]));
    assert.deepEqual(yield* fs.readFile(pendingPath), new Uint8Array([1, 2, 3, 4]));

    const replayed = yield* ThreadMessageIntake.launchThread(input);
    assert.equal(replayed.projection.messages[0]?.id, stored.id);
    assert.deepEqual(replayed.projection.messages[0]?.attachments, stored.attachments);
    const claimedFiles = Effect.map(fs.readDirectory(config.attachmentsDir), (files) =>
      files.filter((name) => !name.startsWith("pending-")),
    );
    assert.equal((yield* claimedFiles).length, 1);

    const duplicate = yield* ThreadMessageIntake.launchThread({
      ...input,
      commandId: CommandId.make("intake-duplicate-create"),
      initialMessage: { ...input.initialMessage, messageId: MessageId.make("intake-duplicate") },
    }).pipe(Effect.result);
    assert.ok(Result.isFailure(duplicate));
    assert.ok(duplicate.failure._tag === "ThreadLaunchError");
    assert.equal(duplicate.failure.operation, "create-thread");
    assert.propertyVal(duplicate.failure.cause, "_tag", "OrchestratorThreadAlreadyExistsError");
    assert.equal((yield* claimedFiles).length, 1);
    assert.deepEqual(yield* fs.readFile(storedPath), new Uint8Array([1, 2, 3, 4]));
    assert.deepEqual(yield* fs.readFile(pendingPath), new Uint8Array([1, 2, 3, 4]));

    const missingProject = yield* ThreadMessageIntake.launchThread({
      ...input,
      commandId: CommandId.make("intake-no-project"),
      projectId: ProjectId.make("missing-project"),
    }).pipe(Effect.flip);
    assert.equal(missingProject._tag, "ThreadLaunchError");
    assert.equal((yield* claimedFiles).length, 1);
    const missingThread = yield* dispatchIntakeCommand({
      type: "message.dispatch",
      commandId: CommandId.make("intake-no-thread"),
      threadId: ThreadId.make("missing-thread"),
      messageId: MessageId.make("intake-missing"),
      text: "Missing",
      attachments: [attachment],
      dispatchMode: { type: "start_immediately" },
      createdBy: "user",
      creationSource: "web",
    }).pipe(Effect.flip);
    assert.equal(missingThread._tag, "OrchestratorProjectionError");
    assert.equal((yield* claimedFiles).length, 1);

    const dispatch = dispatchIntakeCommand({
      type: "message.dispatch",
      commandId: CommandId.make("intake-dispatch"),
      threadId: input.threadId,
      messageId: MessageId.make("intake-second"),
      text: "Second",
      attachments: [attachment],
      dispatchMode: { type: "queue_after_active" },
      createdBy: "user",
      creationSource: "web",
    });
    yield* dispatch;
    yield* dispatch;
    const queuedProjection = yield* threads.getThreadProjection(input.threadId);
    const queuedRun = queuedProjection.runs.find(
      (run) => run.userMessageId === MessageId.make("intake-second"),
    );
    assert.isDefined(queuedRun);
    assert.equal(queuedRun.status, "queued");
    const queuedMessage = queuedProjection.messages.find(
      (message) => message.id === queuedRun.userMessageId,
    );
    assert.isDefined(queuedMessage);
    const file = {
      type: "file" as const,
      id: ChatAttachmentId.make(createPendingAttachmentId("pdf")),
      name: "queued.pdf",
      mimeType: "application/pdf",
      sizeBytes: 4,
    };
    const filePath = resolveAttachmentPath({
      attachmentsDir: config.attachmentsDir,
      attachment: file,
    });
    assert.isNotNull(filePath);
    yield* fs.writeFile(filePath, new Uint8Array([5, 6, 7, 8]));
    const edit = dispatchIntakeCommand({
      type: "queued-run.edit",
      commandId: CommandId.make("intake-edit"),
      threadId: input.threadId,
      runId: queuedRun.id,
      text: "Edited with a file",
      attachments: [...queuedMessage.attachments, file],
    });
    yield* edit;
    yield* edit;
    const editedProjection = yield* threads.getThreadProjection(input.threadId);
    const editedMessage = editedProjection.messages.find(
      (message) => message.id === queuedRun.userMessageId,
    );
    assert.isDefined(editedMessage);
    assert.equal(editedMessage.attachments.length, 2);
    assert.deepEqual(editedMessage.attachments[0], queuedMessage.attachments[0]);
    assert.notEqual(editedMessage.attachments[1]?.id, file.id);
    const durableFilePath = resolveAttachmentPath({
      attachmentsDir: config.attachmentsDir,
      attachment: editedMessage.attachments[1]!,
    });
    assert.isNotNull(durableFilePath);
    assert.deepEqual(yield* fs.readFile(durableFilePath), new Uint8Array([5, 6, 7, 8]));
    assert.deepEqual(yield* fs.readFile(filePath), new Uint8Array([5, 6, 7, 8]));
    const beforeRejectedEdit = (yield* claimedFiles).length;
    const rejectedEdit = yield* dispatchIntakeCommand({
      type: "queued-run.edit",
      commandId: CommandId.make("intake-edit-rejected"),
      threadId: input.threadId,
      runId: queuedRun.id,
      text: "",
      attachments: [file],
    }).pipe(Effect.flip);
    assert.equal(rejectedEdit._tag, "OrchestratorCommandRejectedError");
    assert.equal((yield* claimedFiles).length, beforeRejectedEdit);
    assert.deepEqual(yield* fs.readFile(filePath), new Uint8Array([5, 6, 7, 8]));
    const send = ThreadMessageIntake.sendToThread({
      commandId: CommandId.make("intake-send"),
      projectId,
      threadId: input.threadId,
      messageId: MessageId.make("intake-third"),
      text: "Third",
      attachments: [attachment],
      mode: "queue",
      createdBy: "agent",
      creationSource: "mcp",
    });
    yield* send;
    yield* send;
    const acceptedFiles = yield* claimedFiles;
    assert.equal(acceptedFiles.length, 4);
    const final = yield* threads.getThreadProjection(input.threadId);
    assert.equal(final.messages.length, 3);
    for (const message of final.messages) {
      const path = resolveAttachmentPath({
        attachmentsDir: config.attachmentsDir,
        attachment: message.attachments[0]!,
      });
      assert.isNotNull(path);
      assert.deepEqual(yield* fs.readFile(path), new Uint8Array([1, 2, 3, 4]));
    }

    // Another client can close a question or delete the thread while the file uploads.
    yield* dispatchIntakeCommand({
      type: "runtime-request.respond",
      commandId: CommandId.make("intake-late-answer"),
      threadId: input.threadId,
      requestId: RuntimeRequestId.make("closed-question"),
      answers: { q: ["See file"] },
      attachmentsByQuestionId: { q: [file] },
    }).pipe(Effect.flip);
    yield* threads.dispatch({
      type: "thread.delete",
      commandId: CommandId.make("intake-delete"),
      threadId: input.threadId,
    });
    yield* dispatchIntakeCommand({
      type: "message.dispatch",
      commandId: CommandId.make("intake-late-send"),
      threadId: input.threadId,
      messageId: MessageId.make("intake-late"),
      text: "See file",
      attachments: [file],
      dispatchMode: { type: "queue_after_active" },
      createdBy: "user",
      creationSource: "web",
    }).pipe(Effect.flip);
    assert.sameMembers(yield* claimedFiles, acceptedFiles);
    assert.deepEqual(yield* fs.readFile(filePath), new Uint8Array([5, 6, 7, 8]));
  }).pipe(Effect.provide(Layer.mergeAll(harness.layer, layerFiles)));
});

const withLayoutProject = <A, E>(
  test: (context: {
    readonly ran: Effect.Effect<string>;
    readonly harness: ReturnType<typeof makeLaunchFixture>;
  }) => Effect.Effect<A, E, Layer.Success<ReturnType<typeof makeLaunchFixture>["layer"]>>,
  options: Omit<HarnessOptions, "taskFolders"> = {},
) => {
  const state: TaskFoldersTestState = { workspaceRoot: "/unset", trackedFolders: [], thread: null };
  const layerGit = GitVcsDriver.layer.pipe(
    Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t3-launch-layout-" })),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );
  const layerTaskFolders = layerTaskFoldersWithGit(state).pipe(
    Layer.provide(layerGit),
    Layer.orDie,
  );
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const git = yield* GitVcsDriver.GitVcsDriver;
    const tmp = yield* fileSystem.realPath(
      yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-launch-layout-" }),
    );
    const shop = path.join(tmp, "shop");
    const ran = path.join(tmp, "ran");
    yield* fileSystem.makeDirectory(shop);
    for (const args of [
      ["init", "-b", "main"],
      ["config", "user.email", "launch@example.test"],
      ["config", "user.name", "Launch"],
      ["commit", "--allow-empty", "-m", "initial"],
    ]) {
      yield* git.execute({ operation: "launch-test", cwd: shop, args });
    }
    yield* fileSystem.writeFileString(
      path.join(shop, "t3.json"),
      JSON.stringify({
        worktreeLayout: {
          create: `echo create >> "${ran}" && git worktree add -q -b "$T3_WORKTREE_BRANCH" "$T3_WORKTREE_PROJECT_PATH"`,
        },
      }),
    );
    state.workspaceRoot = shop;
    yield* Effect.gen(function* () {
      yield* approveLayoutCommands;
      // The one service the approval was recorded with, not a second one with its own records.
      const harness = makeLaunchFixture({
        ...options,
        taskFolders: Layer.succeed(TaskFolders.TaskFolders, yield* TaskFolders.TaskFolders),
      });
      return yield* test({
        ran: fileSystem.readFileString(ran).pipe(Effect.orElseSucceed(() => "")),
        harness,
      }).pipe(Effect.provide(harness.layer));
    }).pipe(Effect.provide(layerTaskFolders));
  }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, layerGit)), Effect.scoped);
};

const concurrentTaskFolderUses = [
  "side chat",
  "side chat without a run",
  "independent launch",
] as const;

it.live.each(concurrentTaskFolderUses)("cancels task folder setup with %s", (concurrent) => {
  const state: TaskFoldersTestState = { workspaceRoot: "/unset", trackedFolders: [], thread: null };
  const layerGit = GitVcsDriver.layer.pipe(
    Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t3-launch-folders-" })),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );
  const layerTaskFolders = layerTaskFoldersWithGit(state).pipe(
    Layer.provide(layerGit),
    Layer.orDie,
  );
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const git = yield* GitVcsDriver.GitVcsDriver;
    const run = (cwd: string, ...args: ReadonlyArray<string>) =>
      git
        .execute({ operation: "launch-test", cwd, args })
        .pipe(Effect.map((result) => result.stdout.trim()));
    // A project folder that is not a repository, holding two that are.
    const shop = yield* fileSystem.realPath(
      yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-launch-folders-" }),
    );
    const repositories = [path.join(shop, "api"), path.join(shop, "web")];
    for (const folder of repositories) {
      yield* fileSystem.makeDirectory(folder);
      yield* run(folder, "init", "-b", "main");
      yield* run(folder, "config", "user.email", "launch@example.test");
      yield* run(folder, "config", "user.name", "Launch");
      yield* fileSystem.writeFileString(path.join(folder, "README.md"), "start\n");
      yield* run(folder, "add", ".");
      yield* run(folder, "commit", "-m", "initial");
    }
    state.workspaceRoot = shop;
    state.trackedFolders = repositories.map((folder) => ({
      path: folder,
      name: path.basename(folder),
    }));
    const entered = yield* Deferred.make<void>();
    const parentId = ThreadId.make("thread:task-folder");
    const messageLess = concurrent === "side chat without a run";
    const expectedBranch = messageLess ? "feature/launch" : "generated-branch";
    const harness = makeLaunchFixture({
      taskFolders: layerTaskFolders,
      runSetup: ({ threadId }) =>
        threadId === parentId
          ? Deferred.succeed(entered, undefined).pipe(Effect.andThen(Effect.never))
          : Effect.succeed({ status: "no-script" }),
    });
    yield* Effect.gen(function* () {
      const launches = yield* ThreadLaunch.ThreadLaunchService;
      const tracker = yield* WorktreeSetupTracker.WorktreeSetupTracker;
      const threads = yield* ThreadManagement.ThreadManagementService;
      const taskFolders = yield* TaskFolders.TaskFolders;
      const launched = yield* launches.launch(
        launchInput({
          command: "launch:task-folder",
          thread: parentId,
          ...(messageLess ? {} : { message: "Start" }),
          workspace: {
            type: "worktree",
            baseRef: "main",
            ...(messageLess ? { branch: expectedBranch } : {}),
          },
        }),
      );
      yield* Deferred.await(entered);

      const { thread, runs } = yield* threads.getThreadProjection(launched.threadId);
      if (messageLess) {
        assert.isEmpty(runs);
      } else {
        assert.equal(runs[0]?.status, "preparing");
        assert.equal(runs[0]?.workspacePreparation?.type, "worktree");
      }
      const taskFolder = yield* taskFolders.find(thread.worktreePath!);
      assert.equal(thread.worktreePath, taskFolder?.projectPath);
      assert.equal(thread.branch, expectedBranch);
      assert.sameMembers(
        taskFolder!.repositories.map((repository) => repository.repositoryPath),
        repositories,
      );
      for (const repository of taskFolder!.repositories) {
        assert.equal(
          yield* run(repository.worktreePath, "symbolic-ref", "--short", "HEAD"),
          expectedBranch,
        );
      }
      const stages = (yield* tracker.get(launched.threadId))!.stages;
      assert.deepEqual(
        stages.map((stage) => [stage.id, stage.status]),
        [
          ["fetch", "skipped"],
          ["checkout", "done"],
          ["submodules", "skipped"],
          ["setup-script", "running"],
          ...(messageLess ? [] : [["agent", "pending"]]),
        ],
      );
      assert.match(stages[1]?.detail ?? "", /\(2 of 2\)$/);

      if (concurrent === "independent launch") {
        const checkoutPath = taskFolder!.repositories[0]!.worktreePath;
        const sentinel = path.join(checkoutPath, "sentinel.txt");
        const shared = yield* launches.launch(
          launchInput({
            command: "launch:existing-checkout",
            thread: "thread:existing-checkout",
            workspace: { type: "existing_worktree", worktreePath: checkoutPath },
          }),
        );
        assert.equal(shared.projection.thread.worktreePath, checkoutPath);
        yield* fileSystem.writeFileString(sentinel, "edit");
        assert.isTrue(yield* tracker.cancel(launched.threadId));
        assert.equal(yield* fileSystem.readFileString(sentinel), "edit");
        assert.equal((yield* taskFolders.find(taskFolder!.root))?.root, taskFolder!.root);
        assert.equal(
          (yield* threads.getThreadProjection(launched.threadId)).thread.worktreePath,
          taskFolder!.projectPath,
        );
        const sideChatId = yield* forkSideChat(threads, launched.threadId, "after-cancellation");
        assert.equal(
          (yield* threads.getThreadProjection(sideChatId)).thread.worktreePath,
          taskFolder!.projectPath,
        );
        return;
      }
      const refused = yield* forkSideChat(threads, launched.threadId, "during-setup").pipe(
        Effect.flip,
      );
      assert.equal(refused._tag, "OrchestratorDispatchError");
      assert.isTrue(yield* tracker.cancel(launched.threadId));

      assert.isNull((yield* threads.getThreadProjection(launched.threadId)).thread.worktreePath);
      assert.isNull(yield* taskFolders.find(taskFolder!.root));
      assert.isFalse(yield* fileSystem.exists(taskFolder!.root));
      for (const folder of repositories) {
        assert.equal(yield* run(folder, "branch", "--list", expectedBranch), "");
        assert.notInclude(yield* run(folder, "worktree", "list", "--porcelain"), taskFolder!.root);
      }
    }).pipe(Effect.provide(harness.layer));
  }).pipe(Effect.provide(layerGit), Effect.scoped);
});

it.effect("stops an in-flight branch rename when tracked setup is cancelled", () =>
  Effect.gen(function* () {
    const setupEntered = yield* Deferred.make<void>();
    const branchNameStarted = yield* Deferred.make<void>();
    const allowBranchName = yield* Deferred.make<void>();
    const branchNameInterrupted = yield* Deferred.make<void>();
    const renameAttempted = yield* Deferred.make<void>();
    const harness = makeLaunchFixture({
      renameBranch: (input) =>
        Deferred.succeed(renameAttempted, undefined).pipe(Effect.as({ branch: input.newBranch })),
      runSetup: () => Deferred.succeed(setupEntered, undefined).pipe(Effect.andThen(Effect.never)),
      generateBranchName: () =>
        Deferred.succeed(branchNameStarted, undefined).pipe(
          Effect.andThen(Deferred.await(allowBranchName)),
          Effect.as({ branch: "generated-branch" }),
          Effect.onInterrupt(() => Deferred.succeed(branchNameInterrupted, undefined)),
        ),
    });
    yield* Effect.gen(function* () {
      const launches = yield* ThreadLaunch.ThreadLaunchService;
      const tracker = yield* WorktreeSetupTracker.WorktreeSetupTracker;
      const threads = yield* ThreadManagement.ThreadManagementService;
      const launched = yield* launches.launch(
        launchInput({
          command: "launch:cancel-renaming",
          thread: "thread:cancel-renaming",
          message: "Start",
          workspace: { type: "worktree", baseRef: "main" },
        }),
      );
      yield* Deferred.await(branchNameStarted);
      // Setup starts on the temporary branch once the bounded wait for a name gives up.
      yield* TestClock.adjust(Duration.seconds(10));
      yield* Deferred.await(setupEntered);
      assert.isTrue(yield* tracker.cancel(launched.threadId));
      yield* Deferred.succeed(allowBranchName, undefined);
      yield* Effect.raceFirst(
        Deferred.await(branchNameInterrupted),
        Deferred.await(renameAttempted),
      );
      assert.isTrue(
        yield* Deferred.isDone(branchNameInterrupted),
        "the cancelled setup's branch rename kept running",
      );
      assert.equal(harness.renameBranch.mock.calls.length, 0);
      assert.isNull((yield* threads.getThreadProjection(launched.threadId)).thread.worktreePath);
      assert.equal(
        harness.deleteLocalBranch.mock.calls[0]?.[0].refName,
        harness.createWorktree.mock.calls[0]?.[0].newRefName,
      );
    }).pipe(Effect.provide(harness.layer));
  }),
);

it.effect("starts the agent of a new worktree thread only after its branch is renamed", () =>
  Effect.gen(function* () {
    const branchNameStarted = yield* Deferred.make<void>();
    const allowBranchName = yield* Deferred.make<void>();
    const releasedAtRename = yield* Deferred.make<boolean>();
    let releaseEffects: Effect.Effect<ReadonlyArray<unknown>> = Effect.succeed([]);
    const harness = makeLaunchFixture({
      generateBranchName: () =>
        Deferred.succeed(branchNameStarted, undefined).pipe(
          Effect.andThen(Deferred.await(allowBranchName)),
          Effect.as({ branch: "generated-branch" }),
        ),
      renameBranch: (input) =>
        Effect.suspend(() => releaseEffects).pipe(
          Effect.flatMap((effects) => Deferred.succeed(releasedAtRename, effects.length > 0)),
          Effect.as({ branch: input.newBranch }),
        ),
    });
    yield* Effect.gen(function* () {
      const launches = yield* ThreadLaunch.ThreadLaunchService;
      const tracker = yield* WorktreeSetupTracker.WorktreeSetupTracker;
      const outbox = yield* EffectOutbox.EffectOutboxV2;
      const input = launchInput({
        command: "launch:release-after-rename",
        thread: "thread:release-after-rename",
        message: "Start",
        workspace: { type: "worktree", baseRef: "main" },
      });
      releaseEffects = outbox
        .listByCommandId(CommandId.make(`${input.commandId}:release`))
        .pipe(Effect.orDie);
      const launched = yield* launches.launch(input);
      yield* Deferred.await(branchNameStarted);
      yield* tracker.stream({ threadId: launched.threadId, includeProjectCheck: true }).pipe(
        Stream.filter(
          (snapshot) =>
            snapshot?.stages.some((stage) => stage.id === "checkout" && stage.status === "done") ===
            true,
        ),
        Stream.runHead,
      );
      yield* Deferred.succeed(allowBranchName, undefined);
      assert.isFalse(
        yield* Deferred.await(releasedAtRename),
        "the agent's run was released while its branch still had the temporary name",
      );
    }).pipe(Effect.provide(harness.layer));
  }),
);

it.effect("shows an async setup as done while branch naming continues in the background", () =>
  Effect.gen(function* () {
    const branchNameStarted = yield* Deferred.make<void>();
    const allowBranchName = yield* Deferred.make<void>();
    const harness = makeLaunchFixture({
      runSetup: () =>
        Effect.succeed({
          status: "started" as const,
          async: true,
          scriptId: "setup",
          scriptName: "Setup",
          scriptCommand: "vp install",
          terminalId: "setup",
          cwd: "/repo-worktrees/feature",
          completion: Effect.succeed({ exitCode: 0, durationMs: 1 }),
        }),
      generateBranchName: () =>
        Deferred.succeed(branchNameStarted, undefined).pipe(
          Effect.andThen(Deferred.await(allowBranchName)),
          Effect.as({ branch: "generated-branch" }),
        ),
    });
    yield* Effect.gen(function* () {
      const launches = yield* ThreadLaunch.ThreadLaunchService;
      const tracker = yield* WorktreeSetupTracker.WorktreeSetupTracker;
      const launched = yield* launches.launch(
        launchInput({
          command: "launch:async-setup-before-name",
          thread: "thread:async-setup-before-name",
          message: "Start",
          workspace: { type: "worktree", baseRef: "main" },
        }),
      );
      yield* Deferred.await(branchNameStarted);
      yield* TestClock.adjust("10 seconds");
      const snapshot = yield* tracker
        .stream({ threadId: launched.threadId, includeProjectCheck: true })
        .pipe(
          Stream.filter(
            (current) =>
              current?.stages.some(
                (stage) =>
                  (stage.id === "setup-script" &&
                    (stage.status === "done" || stage.status === "failed")) ||
                  (stage.id === "agent" && stage.status === "done"),
              ) === true,
          ),
          Stream.runHead,
        );
      const stages = Option.getOrUndefined(snapshot)?.stages ?? [];
      const setupStage = stages.find((stage) => stage.id === "setup-script");
      assert.equal(setupStage?.status, "done");
      assert.isNotNull(setupStage?.endedAt ?? null);
      assert.equal(stages.find((stage) => stage.id === "agent")?.status, "done");
      assert.isFalse(yield* Deferred.isDone(allowBranchName));
      yield* Deferred.succeed(allowBranchName, undefined);
    }).pipe(Effect.provide(harness.layer));
  }),
);

const repositoryRecord = {
  version: 1 as const,
  contextId: ComposerContextId.make("context-api"),
  kind: "repository" as const,
  label: "acme/api",
  nameWithOwner: "acme/api",
  remoteUrl: "https://github.com/acme/api.git",
  directoryName: "api",
};
const repositoryContext = { version: 1 as const, records: [repositoryRecord] };
const clonedOutcome = {
  status: "cloned" as const,
  path: ".context/api",
  detail: null,
  git: {
    branch: "main",
    headSha: "abc1234",
    upstream: "origin/main",
    ahead: 0,
    behind: 0,
    changedFiles: 0,
  },
  fetched: false,
};
const intakeFiles = ServerConfig.layerTest(process.cwd(), { prefix: "t3-launch-flow-" }).pipe(
  Layer.provideMerge(
    DocumentText.layer.pipe(
      Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
    ),
  ),
);

function firstMessageCommand(threadId: ThreadId, text: string, context?: typeof repositoryContext) {
  return {
    type: "message.dispatch" as const,
    commandId: CommandId.make(`command:${threadId}:first-message`),
    threadId,
    messageId: MessageId.make(`${threadId}:first-message`),
    text,
    attachments: [],
    ...(context === undefined ? {} : { context }),
    dispatchMode: { type: "start_immediately" as const },
    createdBy: "user" as const,
    creationSource: "web" as const,
  };
}

it.effect("prepares a message-less launch, then names its branch from the first message", () =>
  Effect.gen(function* () {
    const setupStarted = yield* Deferred.make<void>();
    const allowSetup = yield* Deferred.make<void>();
    const harness = makeLaunchFixture({
      runSetup: () =>
        Deferred.succeed(setupStarted, undefined).pipe(
          Effect.andThen(Deferred.await(allowSetup)),
          Effect.as({ status: "no-script" as const }),
        ),
    });
    yield* Effect.gen(function* () {
      const launches = yield* ThreadLaunch.ThreadLaunchService;
      const threads = yield* ThreadManagement.ThreadManagementService;
      const tracker = yield* WorktreeSetupTracker.WorktreeSetupTracker;
      const launched = yield* launches.launch(
        launchInput({
          command: "command:launch:message-less",
          thread: "thread:launch:message-less",
          workspace: { type: "worktree", baseRef: "main" },
        }),
      );
      yield* Deferred.await(setupStarted);
      assert.deepEqual(
        (yield* tracker.get(launched.threadId))?.stages.map((stage) => stage.id),
        ["fetch", "checkout", "submodules", "setup-script"],
      );
      const temporaryBranch = (yield* threads.getThreadProjection(launched.threadId)).thread.branch;
      assert.isNotNull(temporaryBranch);
      assert.match(temporaryBranch, /^t3\/[0-9a-f]{8}$/u);
      assert.equal(harness.generateBranchName.mock.calls.length, 0);

      // The first message waits for the workspace instead of starting without it.
      const sent = yield* dispatchIntakeCommand(
        firstMessageCommand(launched.threadId, "Fix the login page"),
      ).pipe(Effect.forkChild);
      assert.isUndefined(sent.pollUnsafe());
      assert.equal(yield* threads.getMessageCount(launched.threadId), 0);
      yield* Deferred.succeed(allowSetup, undefined);
      yield* Fiber.join(sent);
      assert.equal((yield* tracker.get(launched.threadId))?.phase, "done");

      yield* awaitThreadChange(() =>
        threads
          .getThreadProjection(launched.threadId)
          .pipe(Effect.map((projection) => projection.thread.branch === "generated-branch")),
      );
      assert.equal(harness.generateBranchName.mock.calls[0]?.[0]?.message, "Fix the login page");
      assert.deepEqual(harness.renameBranch.mock.calls[0]?.[0], {
        cwd: "/repo-worktrees/feature",
        oldBranch: temporaryBranch,
        newBranch: "generated-branch",
      });
    }).pipe(Effect.provide(Layer.merge(harness.layer, intakeFiles)));
  }),
);

it.effect("clones attached repositories into a new worktree before the setup script", () => {
  const order: Array<string> = [];
  const harness = makeLaunchFixture({
    ensureContextRepositories: (input) =>
      Effect.sync(() => order.push(`ensure:${input.cwd}`)).pipe(
        Effect.as(input.repositories.map((record) => ({ ...record, outcome: clonedOutcome }))),
      ),
    runSetup: () =>
      Effect.sync(() => order.push("setup")).pipe(Effect.as({ status: "no-script" as const })),
  });
  return Effect.gen(function* () {
    const launches = yield* ThreadLaunch.ThreadLaunchService;
    const threads = yield* ThreadManagement.ThreadManagementService;
    const tracker = yield* WorktreeSetupTracker.WorktreeSetupTracker;
    const input = launchInput({
      command: "command:launch:context-repositories",
      thread: "thread:launch:context-repositories",
      message: "Compare with the API",
      workspace: { type: "worktree", baseRef: "main", branch: "feature" },
    });
    const launched = yield* launches.launch({
      ...input,
      initialMessage: {
        ...input.initialMessage!,
        messageId: input.initialMessage!.messageId!,
        context: repositoryContext,
      },
    });
    yield* awaitThreadChange(() =>
      threads
        .getThreadProjection(launched.threadId)
        .pipe(Effect.map((projection) => projection.runs[0]?.status === "starting")),
    );
    assert.deepEqual(order, ["ensure:/repo-worktrees/feature", "setup"]);
    const stage = (yield* tracker.get(launched.threadId))?.stages.find(
      (candidate) => candidate.id === "context-repositories",
    );
    assert.equal(stage?.status, "done");
    assert.equal(stage?.detail, "1 cloned");
    // The committed message, and the user turn item the prompt is built from, carry the outcome.
    const projection = yield* threads.getThreadProjection(launched.threadId);
    assert.deepEqual(projection.messages[0]?.context?.records[0], {
      ...repositoryRecord,
      outcome: clonedOutcome,
    });
    const userItem = projection.turnItems.find((item) => item.type === "user_message");
    assert.deepEqual(userItem?.type === "user_message" ? userItem.context?.records[0] : undefined, {
      ...repositoryRecord,
      outcome: clonedOutcome,
    });
  }).pipe(Effect.provide(harness.layer));
});

it.effect(
  "clones attached repositories into an existing workspace before the message lands",
  () => {
    const harness = makeLaunchFixture({
      ensureContextRepositories: (input) =>
        Effect.succeed(input.repositories.map((record) => ({ ...record, outcome: clonedOutcome }))),
    });
    return Effect.gen(function* () {
      const launches = yield* ThreadLaunch.ThreadLaunchService;
      const threads = yield* ThreadManagement.ThreadManagementService;
      const tracker = yield* WorktreeSetupTracker.WorktreeSetupTracker;
      const launched = yield* launches.launch(
        launchInput({
          command: "command:launch:existing-workspace",
          thread: "thread:launch:existing-workspace",
          workspace: {
            type: "existing_worktree",
            worktreePath: "/repo-worktrees/existing",
            branch: "feature",
          },
        }),
      );
      yield* awaitThreadChange(() =>
        threads
          .getThreadProjection(launched.threadId)
          .pipe(Effect.map((projection) => projection.thread.worktreePath !== null)),
      );
      yield* dispatchIntakeCommand(
        firstMessageCommand(launched.threadId, "Read the API", repositoryContext),
      );
      assert.equal(
        harness.ensureContextRepositories.mock.calls[0]?.[0]?.cwd,
        "/repo-worktrees/existing",
      );
      const projection = yield* threads.getThreadProjection(launched.threadId);
      assert.deepEqual(projection.messages[0]?.context?.records[0], {
        ...repositoryRecord,
        outcome: clonedOutcome,
      });
      // The clone had a setup card of its own while it ran.
      const card = yield* tracker.get(launched.threadId);
      assert.deepEqual(
        card?.stages.map((stage) => [stage.id, stage.status]),
        [["context-repositories", "done"]],
      );
    }).pipe(Effect.provide(Layer.merge(harness.layer, intakeFiles)));
  },
);

function delegationLayer(
  harness: ReturnType<typeof makeLaunchFixture>,
  git: Partial<GitVcsDriver.GitVcsDriver["Service"]>,
) {
  const tasks = ScheduledTasks.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        harness.layer,
        Scheduler.layer,
        layerSecretRequests,
        ManagedPolicy.layerTest(),
      ),
    ),
  );
  return OrchestratorMcpService.layer.pipe(
    Layer.updateService(GitVcsDriver.GitVcsDriver, (driver) => ({ ...driver, ...git })),
    Layer.provide(
      Layer.mergeAll(
        harness.layer,
        tasks,
        layerSecretRequests,
        Layer.succeed(RemoteDelegation.RemoteDelegation, {
          delegate: () => Effect.die("unused"),
          followUp: () => Effect.die("unused"),
          cancel: () => Effect.die("unused"),
          runStatus: () => Effect.die("unused"),
          start: () => Effect.die("unused"),
        }),
      ),
    ),
  );
}

describe("delegated tasks with a workspace of their own", () => {
  const codexProvider: ServerProvider = {
    instanceId: modelSelection.instanceId,
    driver: ProviderDriverKind.make("codex"),
    enabled: true,
    installed: true,
    version: "test",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-10-05T00:00:00.000Z",
    models: [
      {
        slug: modelSelection.model,
        name: modelSelection.model,
        isCustom: false,
        capabilities: null,
      },
    ],
    slashCommands: [],
    skills: [],
  };

  /** The launch harness plus the MCP service an agent's delegate_task call reaches. */
  function delegationHarness(options: HarnessOptions = {}) {
    const harness = makeLaunchFixture({ ...options, providers: [codexProvider] });
    const worktreesByRoot: Record<string, ReadonlyArray<string>> = {
      "/repo": ["/repo", "/repo-worktrees/parent", "/repo-worktrees/existing"],
      "/other-repo": ["/other-repo", "/other-repo-worktrees/feature"],
    };
    const service = delegationLayer(harness, {
      listWorktreePaths: (cwd) => Effect.succeed([...(worktreesByRoot[cwd] ?? [])]),
    });
    return { ...harness, layer: Layer.merge(harness.layer, service) };
  }

  /** A parent thread in its own worktree with an active run, as an agent calling MCP sees it. */
  const startParent = (name: string, runtimeMode: "full-access" | "approval-required") =>
    Effect.gen(function* () {
      const threads = yield* ThreadManagement.ThreadManagementService;
      const threadId = ThreadId.make(`thread:${name}:parent`);
      yield* threads.dispatch({
        type: "thread.create",
        commandId: CommandId.make(`command:${name}:parent`),
        threadId,
        projectId,
        title: "Parent",
        modelSelection,
        runtimeMode,
        interactionMode: "default",
        branch: "parent-branch",
        worktreePath: "/repo-worktrees/parent",
        createdBy: "user",
        creationSource: "web",
      });
      yield* threads.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`command:${name}:parent-message`),
        threadId,
        messageId: MessageId.make(`message:${name}:parent`),
        text: "Fan the work out",
        attachments: [],
        modelSelection,
        dispatchMode: { type: "start_immediately" },
        createdBy: "user",
        creationSource: "web",
      });
      const scope: McpInvocationScope = {
        environmentId: EnvironmentId.make("environment:delegate-workspace"),
        requestNamespace: `provider-session:${name}`,
        thread: {
          threadId,
          providerSessionId: `provider-session:${name}`,
          providerInstanceId: modelSelection.instanceId,
        },
        client: undefined,
        capabilities: new Set(["orchestration"]),
        issuedAt: 1,
      };
      return { threadId, scope };
    });

  const delegate = (
    name: string,
    workspaceStrategy?: OrchestrationV2DelegatedTaskWorkspaceStrategy,
  ) =>
    Effect.gen(function* () {
      const service = yield* OrchestratorMcpService.OrchestratorMcpService;
      const parent = yield* startParent(name, "full-access");
      const result = yield* service.delegateTask(parent.scope, {
        task: "Build the feature in its own checkout.",
        mode: "async",
        clientRequestId: `delegate:${name}`,
        ...(workspaceStrategy === undefined ? {} : { workspaceStrategy }),
      });
      return { parent, result };
    });

  /** Resolves with the first persisted event that matches, replaying history first. */
  const awaitEvent = (
    threadId: ThreadId,
    eventType: "run.updated" | "subagent.updated",
    matches: (payload: Record<string, unknown>) => boolean,
  ) =>
    Effect.gen(function* () {
      const events = yield* EventSink.EventSinkV2;
      const found = yield* events.stream({ threadId, eventType }).pipe(
        Stream.filter((stored) => matches(stored.event.payload as Record<string, unknown>)),
        Stream.runHead,
      );
      assert.isTrue(Option.isSome(found));
    });

  it.effect("prepares and binds a new worktree before the child's agent starts", () => {
    const harness = delegationHarness();
    return Effect.gen(function* () {
      const threads = yield* ThreadManagement.ThreadManagementService;
      const { parent, result } = yield* delegate("worktree", { type: "worktree", baseRef: "main" });
      assert.equal(result.status, "running");

      yield* awaitEvent(result.childThreadId!, "run.updated", (run) => run.status === "starting");
      const child = yield* threads.getThreadProjection(result.childThreadId!);
      assert.equal(child.thread.worktreePath, "/repo-worktrees/feature");
      // Named from the task before the setup script ran, as a launch is.
      assert.equal(child.thread.branch, "generated-branch");
      assert.equal(child.thread.lineage.parentThreadId, parent.threadId);
      assert.equal(child.thread.lineage.relationshipToParent, "subagent");
      assert.equal(child.runs[0]?.status, "starting");
      assert.equal(child.checkpointScopes[0]?.cwd, "/repo-worktrees/feature");
      assert.equal(
        harness.createWorktree.mock.calls[0]?.[0]?.baseRefName,
        "refs/remotes/origin/main",
      );
      assert.deepEqual(
        harness.runSetup.mock.calls.map(([input]) => [input.threadId, input.worktreePath]),
        [[result.childThreadId, "/repo-worktrees/feature"]],
      );

      // Still the caller's subagent, and the caller keeps its own checkout.
      const parentProjection = yield* threads.getThreadProjection(parent.threadId);
      assert.equal(parentProjection.thread.worktreePath, "/repo-worktrees/parent");
      const task = parentProjection.subagents.find((candidate) => candidate.id === result.taskId);
      assert.equal(task?.childThreadId, result.childThreadId);
      assert.equal(task?.origin, "app_owned");
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect("binds an existing worktree without creating one", () => {
    const harness = delegationHarness();
    return Effect.gen(function* () {
      const threads = yield* ThreadManagement.ThreadManagementService;
      const { result } = yield* delegate("existing", {
        type: "existing_worktree",
        worktreePath: "/repo-worktrees/existing",
        branch: "feature/existing",
      });
      yield* awaitEvent(result.childThreadId!, "run.updated", (run) => run.status === "starting");
      const child = yield* threads.getThreadProjection(result.childThreadId!);
      assert.equal(child.thread.worktreePath, "/repo-worktrees/existing");
      assert.equal(child.thread.branch, "feature/existing");
      assert.equal(child.thread.projectId, projectId);
      assert.equal(harness.createWorktree.mock.calls.length, 0);
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect("binds another project's worktree and prepares it with that project's setup", () => {
    const harness = delegationHarness();
    return Effect.gen(function* () {
      const threads = yield* ThreadManagement.ThreadManagementService;
      const { result } = yield* delegate("cross-project", {
        type: "existing_worktree",
        worktreePath: "/other-repo-worktrees/feature",
        branch: "feature",
      });
      yield* awaitEvent(result.childThreadId!, "run.updated", (run) => run.status === "starting");
      const child = yield* threads.getThreadProjection(result.childThreadId!);
      assert.equal(child.thread.projectId, otherProjectId);
      assert.equal(child.thread.worktreePath, "/other-repo-worktrees/feature");
      assert.equal(harness.runSetup.mock.calls[0]?.[0].projectCwd, "/other-repo");
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect("shares the parent's checkout and starts at once without a workspace strategy", () => {
    const harness = delegationHarness();
    return Effect.gen(function* () {
      const threads = yield* ThreadManagement.ThreadManagementService;
      const { result } = yield* delegate("shared");
      const child = yield* threads.getThreadProjection(result.childThreadId!);
      assert.equal(child.thread.worktreePath, "/repo-worktrees/parent");
      assert.equal(child.thread.branch, "parent-branch");
      assert.equal(child.runs[0]?.status, "starting");
      assert.equal(harness.createWorktree.mock.calls.length, 0);
      assert.equal(harness.runSetup.mock.calls.length, 0);
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect("fails the task with the preparation error and removes the partial worktree", () => {
    const harness = delegationHarness({
      createWorktree: (_input, options) =>
        (options?.progress?.onWorktreeClaimed?.("/repo-worktrees/partial") ?? Effect.void).pipe(
          Effect.andThen(Effect.fail(new Error("checkout failed") as never)),
        ),
    });
    return Effect.gen(function* () {
      const threads = yield* ThreadManagement.ThreadManagementService;
      const service = yield* OrchestratorMcpService.OrchestratorMcpService;
      const { parent, result } = yield* delegate("failure", { type: "worktree", baseRef: "main" });

      yield* awaitEvent(
        parent.threadId,
        "subagent.updated",
        (task) => task.id === result.taskId && task.status === "failed",
      );
      const status = yield* service.taskStatus(parent.scope, result.taskId);
      assert.equal(status.status, "failed");
      assert.include(
        status.summary ?? "",
        "Workspace preparation failed during provision worktree",
      );
      assert.include(status.summary ?? "", "checkout failed");
      const child = yield* threads.getThreadProjection(result.childThreadId!);
      assert.equal(child.thread.worktreePath, null);
      assert.deepEqual(
        harness.removeWorktree.mock.calls.map(([input]) => input.path),
        ["/repo-worktrees/partial"],
      );
    }).pipe(Effect.provide(harness.layer));
  });

  it.effect("requires a full-access/default caller, as t3_thread_launch does", () => {
    const harness = delegationHarness();
    return Effect.gen(function* () {
      const threads = yield* ThreadManagement.ThreadManagementService;
      const service = yield* OrchestratorMcpService.OrchestratorMcpService;
      const parent = yield* startParent("denied", "approval-required");
      const error = yield* service
        .delegateTask(parent.scope, {
          task: "Build the feature in its own checkout.",
          workspaceStrategy: { type: "worktree", baseRef: "main" },
        })
        .pipe(Effect.flip);
      assert.equal(error.code, "capability_denied");
      const projection = yield* threads.getThreadProjection(parent.threadId);
      assert.deepEqual(projection.subagents, []);
      assert.equal(harness.createWorktree.mock.calls.length, 0);
    }).pipe(Effect.provide(harness.layer));
  });
});

it.effect("runs a person's worktree request in a plain folder with nothing to check out", () =>
  Effect.gen(function* () {
    const harness = makeLaunchFixture({
      isGitRepository: (cwd) => Effect.succeed(cwd !== project.workspaceRoot),
    });
    yield* Effect.gen(function* () {
      const launches = yield* ThreadLaunch.ThreadLaunchService;
      const worktree = { type: "worktree", baseRef: "HEAD" } as const;
      assert.deepEqual(
        yield* launches.resolveClientWorkspaceStrategy({ projectId, workspaceStrategy: worktree }),
        { type: "root" },
      );
      // A repository keeps its worktree, and naming repositories still goes through the checks.
      assert.deepEqual(
        yield* launches.resolveClientWorkspaceStrategy({
          projectId: otherProjectId,
          workspaceStrategy: worktree,
        }),
        worktree,
      );
      const chosen = { ...worktree, repositories: [{ path: "/repo/api" }] };
      assert.deepEqual(
        yield* launches.resolveClientWorkspaceStrategy({ projectId, workspaceStrategy: chosen }),
        chosen,
      );
    }).pipe(Effect.provide(harness.layer));
  }),
);

it.effect.each([
  { name: "a base ref that resolves", baseRef: "main", commits: ["main", "HEAD"] },
  {
    name: "a base ref only origin has",
    baseRef: "remote-only",
    startFromOrigin: true,
    commits: ["HEAD"],
  },
  {
    name: "a base ref a remote branch carries",
    baseRef: "remote-only",
    commits: ["HEAD"],
    remoteBranch: true,
  },
  { name: "a repository with no commits yet", baseRef: "main", commits: [] },
  { name: "the previous checkout", baseRef: "-", commits: ["@{-1}", "HEAD"] },
  { name: "a commit search", baseRef: ":/fix", commits: ["HEAD"] },
  { name: "a folder that is not a repository", baseRef: "main", commits: null },
])("leaves $name to the launch", (testCase) =>
  Effect.gen(function* () {
    const { commits } = testCase;
    const harness = makeLaunchFixture({
      git: { hasRefNamed: () => Effect.succeed(testCase.remoteBranch === true) },
      hasCommit: ({ refName }) =>
        commits === null
          ? Effect.fail(
              new GitCommandError({
                operation: "GitWorkflowService.hasCommit",
                command: "git rev-parse",
                cwd: "/repo",
                detail: "Not a Git repository.",
              }),
            )
          : Effect.succeed(commits.includes(refName)),
    });
    yield* Effect.gen(function* () {
      const launches = yield* ThreadLaunch.ThreadLaunchService;
      yield* launches.checkWorktreeBase({
        projectId,
        workspaceStrategy: {
          type: "worktree",
          baseRef: testCase.baseRef,
          ...(testCase.startFromOrigin === undefined
            ? {}
            : { startFromOrigin: testCase.startFromOrigin }),
        },
      });
    }).pipe(Effect.provide(harness.layer));
  }),
);

it.effect.each([
  { name: "checked out in another worktree", worktreePath: "/repo-worktrees/feature" },
  { name: "not checked out anywhere", worktreePath: null },
])("refuses a new worktree whose branch already exists, $name", (testCase) =>
  Effect.gen(function* () {
    const harness = makeLaunchFixture({
      hasCommit: ({ refName }) =>
        Effect.succeed(["feature", "refs/heads/feature"].includes(refName)),
      git: {
        listLocalBranchNames: () => Effect.succeed(["feature"]),
        listRefs: () =>
          Effect.succeed({
            refs: [
              {
                name: "feature",
                current: false,
                isDefault: false,
                worktreePath: testCase.worktreePath,
              },
            ],
            isRepo: true,
            hasPrimaryRemote: true,
            nextCursor: null,
            totalCount: 1,
          }),
      },
    });
    yield* Effect.gen(function* () {
      const launches = yield* ThreadLaunch.ThreadLaunchService;
      const error = yield* launches
        .checkWorktreeBase({
          projectId,
          workspaceStrategy: { type: "worktree", baseRef: "feature", branch: "feature" },
        })
        .pipe(Effect.flip);
      assert.deepInclude(error, {
        _tag: "ThreadLaunchBranchExistsError",
        branch: "feature",
        worktreePath: testCase.worktreePath,
      });
      // A fresh branch name from the same base is fine.
      yield* launches.checkWorktreeBase({
        projectId,
        workspaceStrategy: { type: "worktree", baseRef: "feature", branch: "feature-review" },
      });
    }).pipe(Effect.provide(harness.layer));
  }),
);

it.effect("starts a thread from a pull request in the worktree the composer would use", () => {
  const preparePullRequestThread = vi.fn(
    (
      _input: Parameters<GitWorkflow.GitWorkflowService["Service"]["preparePullRequestThread"]>[0],
    ) =>
      Effect.succeed({
        pullRequest: {
          number: 42,
          title: "Fix it",
          url: "https://github.com/owner/repo/pull/42",
          baseBranch: "main",
          headBranch: "ben/fix",
          state: "open" as const,
        },
        branch: "ben/fix",
        worktreePath: "/repo-worktrees/ben-fix",
        isOnPullRequestHead: true,
      }),
  );
  const harness = makeLaunchFixture({ git: { preparePullRequestThread } });
  return Effect.gen(function* () {
    const launches = yield* ThreadLaunch.ThreadLaunchService;
    const threads = yield* ThreadManagement.ThreadManagementService;
    const result = yield* launches.launch(
      launchInput({
        command: "command:launch:pull-request",
        thread: "thread:launch:pull-request",
        message: "Review the PR",
        workspace: { type: "pull_request", reference: "https://github.com/owner/repo/pull/42" },
      }),
    );
    // The thread is created on the checkout, not on a placeholder later swapped in.
    assert.equal(result.projection.thread.worktreePath, "/repo-worktrees/ben-fix");
    assert.equal(result.projection.thread.branch, "ben/fix");
    assert.deepEqual(preparePullRequestThread.mock.calls[0]?.[0], {
      cwd: "/repo",
      reference: "https://github.com/owner/repo/pull/42",
      mode: "worktree",
    });
    yield* awaitThreadChange(() => Effect.sync(() => harness.runSetup.mock.calls.length === 1));
    assert.equal(harness.runSetup.mock.calls[0]?.[0]?.worktreePath, "/repo-worktrees/ben-fix");
    assert.equal(harness.createWorktree.mock.calls.length, 0);
    assert.equal(harness.generateBranchName.mock.calls.length, 0);
    const projection = yield* threads.getThreadProjection(result.threadId);
    assert.equal(projection.thread.worktreePath, "/repo-worktrees/ben-fix");
    assert.equal(projection.thread.branch, "ben/fix");
  }).pipe(Effect.provide(harness.layer));
});

it.effect("starts a local pull request thread in the project checkout", () => {
  const harness = makeLaunchFixture({
    git: {
      preparePullRequestThread: () =>
        Effect.succeed({
          pullRequest: {
            number: 42,
            title: "Fix it",
            url: "https://github.com/owner/repo/pull/42",
            baseBranch: "main",
            headBranch: "ben/fix",
            state: "open" as const,
          },
          branch: "ben/fix",
          worktreePath: null,
          isOnPullRequestHead: true,
        }),
    },
  });
  return Effect.gen(function* () {
    const launches = yield* ThreadLaunch.ThreadLaunchService;
    const result = yield* launches.launch(
      launchInput({
        command: "command:launch:pull-request-local",
        thread: "thread:launch:pull-request-local",
        workspace: { type: "pull_request", reference: "42", mode: "local" },
      }),
    );
    assert.equal(result.projection.thread.worktreePath, null);
    assert.equal(result.projection.thread.branch, "ben/fix");
  }).pipe(Effect.provide(harness.layer));
});

it.effect("creates no thread when the pull request cannot be checked out", () => {
  const harness = makeLaunchFixture({
    git: {
      preparePullRequestThread: () =>
        Effect.fail(
          new GitManagerError({
            operation: "preparePullRequestThread",
            cwd: "/repo",
            detail: "This PR branch is already checked out in the main repo.",
          }),
        ),
    },
  });
  return Effect.gen(function* () {
    const launches = yield* ThreadLaunch.ThreadLaunchService;
    const threads = yield* ThreadManagement.ThreadManagementService;
    const error = yield* launches
      .launch(
        launchInput({
          command: "command:launch:pull-request-failed",
          thread: "thread:launch:pull-request-failed",
          message: "Review the PR",
          workspace: { type: "pull_request", reference: "42" },
        }),
      )
      .pipe(Effect.flip);
    assert.equal(error._tag, "ThreadLaunchPullRequestError");
    assert.include(error.message, "already checked out in the main repo");
    const shells = yield* threads.listProjectThreads({ projectId, includeSubagents: true });
    assert.equal(shells.length, 0);
  }).pipe(Effect.provide(harness.layer));
});

it.effect("replays an accepted send after the project disables the instance", () => {
  const harness = makeLaunchFixture();
  const layerFiles = ServerConfig.layerTest(process.cwd(), { prefix: "t3-send-retry-" }).pipe(
    Layer.provideMerge(
      DocumentText.layer.pipe(
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      ),
    ),
  );
  return Effect.gen(function* () {
    const launches = yield* ThreadLaunch.ThreadLaunchService;
    const settings = yield* ServerSettings.ServerSettingsService;
    const created = yield* launches.launch(
      launchInput({
        command: "command:send:retry-setup",
        thread: "thread:send:retry-after-disable",
      }),
    );

    const sendInput = {
      commandId: CommandId.make("command:send:retry-after-disable"),
      projectId,
      threadId: created.threadId,
      messageId: MessageId.make("message:send:retry-after-disable"),
      text: "Hello again",
      attachments: [],
      mode: "auto" as const,
      createdBy: "user" as const,
      creationSource: "web" as const,
    };
    const first = yield* ThreadMessageIntake.sendToThread(sendInput);

    yield* settings.updateSettings({
      projectSettingsOverrides: {
        [projectId]: { providerInstances: { [modelSelection.instanceId]: { enabled: false } } },
      },
    });

    const retry = yield* ThreadMessageIntake.sendToThread(sendInput);
    assert.equal(retry.message.id, first.message.id);

    const fresh = yield* ThreadMessageIntake.sendToThread({
      ...sendInput,
      commandId: CommandId.make("command:send:fresh-after-disable"),
      messageId: MessageId.make("message:send:fresh-after-disable"),
    }).pipe(Effect.flip);
    if (fresh._tag !== "ThreadManagementProviderInstanceDisabledError") {
      assert.fail(`expected ThreadManagementProviderInstanceDisabledError, got ${fresh._tag}`);
    }
  }).pipe(Effect.provide(Layer.mergeAll(harness.layer, layerFiles)));
});

it.effect.each(
  (["codex", "claudeAgent"] as const).flatMap((driver) =>
    [
      { failSetup: false, failResolve: false },
      { failSetup: true, failResolve: false },
      { failSetup: false, failResolve: true },
      // Only a parent with its own checkout can hold a commit the project lacks.
      ...(driver === "codex" ? [] : [{ failSetup: false, failResolve: false, foreignBase: true }]),
      { failSetup: false, failResolve: false, cancelSetup: true },
      { failSetup: false, failResolve: false, cancelSetup: true, cancelAsync: true },
    ].map((failures) => ({
      driver,
      cancelSetup: false,
      cancelAsync: false,
      foreignBase: false,
      ...failures,
    })),
  ),
)(
  "prepares $driver delegated worktrees before execution, setup failure=$failSetup, commit failure=$failResolve, base outside project=$foreignBase, cancellation=$cancelSetup, async=$cancelAsync",
  ({ driver, failSetup, failResolve, foreignBase, cancelSetup, cancelAsync }) =>
    Effect.gen(function* () {
      const setupEntered = yield* Deferred.make<void>();
      const allowSetup = yield* Deferred.make<void>();
      const terminalClosed = yield* Deferred.make<void>();
      const childInstanceId = ProviderInstanceId.make(`child-${driver}`);
      const parentWorktree = driver === "codex" ? null : "/parent-worktree";
      const parentBranch = "parent-feature";
      const parentBranchRef = `refs/heads/${parentBranch}`;
      const parentCommit = "parent-local-commit";
      const resolveCommit = vi.fn((input: { readonly cwd: string; readonly revision: string }) =>
        failResolve || (foreignBase && input.cwd === "/repo")
          ? Effect.fail(
              new GitCommandError({
                operation: "resolveCommit",
                command: "git",
                cwd: "/private-checkout",
                detail: "private Git failure details",
              }),
            )
          : Effect.succeed({
              commitSha:
                parentWorktree !== null && input.revision === parentBranchRef
                  ? "moved-branch-commit"
                  : parentCommit,
            }),
      );
      const harness = makeLaunchFixture({
        closeTerminal: () => Deferred.succeed(terminalClosed, undefined).pipe(Effect.asVoid),
        adapters: [
          adapter,
          { ...adapter, instanceId: childInstanceId, driver: ProviderDriverKind.make(driver) },
        ],
        serverSettings: {
          providerInstances: {
            [childInstanceId]: { driver: ProviderDriverKind.make(driver), config: {} },
          },
        },
        hasCommit: () => Effect.succeed(true),
        providers: [
          {
            instanceId: childInstanceId,
            driver: ProviderDriverKind.make(driver),
            enabled: true,
            installed: true,
            version: "test",
            checkedAt: "2026-10-13T00:00:00.000Z",
            slashCommands: [],
            skills: [],
            status: "ready",
            auth: { status: "authenticated" },
            models: [{ slug: "child-model", name: "Child", isCustom: true, capabilities: null }],
          },
        ],
        runSetup: () =>
          cancelSetup
            ? Effect.succeed({
                status: "started" as const,
                async: cancelAsync,
                scriptId: "setup",
                scriptName: "Setup",
                scriptCommand: "setup",
                terminalId: "setup",
                cwd: "/repo-worktrees/feature",
                completion: Deferred.succeed(setupEntered, undefined).pipe(
                  Effect.andThen(Deferred.await(allowSetup)),
                  Effect.as({ exitCode: 0, durationMs: 0 }),
                ),
              })
            : Deferred.succeed(setupEntered, undefined).pipe(
                Effect.andThen(Deferred.await(allowSetup)),
                Effect.andThen(
                  failSetup
                    ? Effect.fail(
                        new ProjectSetupScriptRunner.ProjectSetupScriptOperationError({
                          threadId: "child",
                          worktreePath: "/repo-worktrees/feature",
                          operation: "openTerminal",
                          cause: "setup failed",
                        }),
                      )
                    : Effect.succeed({ status: "no-script" as const }),
                ),
              ),
      });
      const layerService = delegationLayer(harness, { resolveCommit });
      yield* Effect.gen(function* () {
        const service = yield* OrchestratorMcpService.OrchestratorMcpService;
        const threads = yield* ThreadManagement.ThreadManagementService;
        const parentThreadId = ThreadId.make("thread:delegated-worktree-parent");
        yield* threads.dispatch({
          type: "thread.create",
          commandId: CommandId.make("create-parent"),
          threadId: parentThreadId,
          projectId,
          title: "Parent",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: parentBranch,
          worktreePath: parentWorktree,
          createdBy: "user",
          creationSource: "web",
        });
        yield* threads.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("start-parent"),
          threadId: parentThreadId,
          messageId: MessageId.make("parent-message"),
          text: "Delegate work",
          attachments: [],
          dispatchMode: { type: "start_immediately" },
          createdBy: "user",
          creationSource: "web",
        });
        const scope = {
          environmentId: EnvironmentId.make("delegated-worktree-test"),
          requestNamespace: "parent-session",
          thread: {
            threadId: parentThreadId,
            providerSessionId: "parent-session",
            providerInstanceId: modelSelection.instanceId,
          },
          client: undefined,
          capabilities: new Set(["orchestration"] as const),
          issuedAt: 1,
        };
        const input = {
          task: "Implement the child task",
          target: { providerInstanceId: childInstanceId, model: "child-model" },
          isolation: "worktree" as const,
          clientRequestId: "isolated-child",
        };
        if (failResolve) {
          const error = yield* service.delegateTask(scope, input).pipe(Effect.flip);
          assert.equal(error.code, "invalid_request");
          assert.equal(error.message, "Unable to resolve the parent checkout commit.");
          assert.isEmpty((yield* threads.getThreadProjection(parentThreadId)).subagents);
          assert.equal(harness.createWorktree.mock.calls.length, 0);
          return;
        }
        if (foreignBase) {
          const error = yield* service.delegateTask(scope, input).pipe(Effect.flip);
          assert.equal(error.code, "invalid_request");
          assert.include(error.message, 'Isolation "worktree" creates the child checkout');
          assert.notInclude(error.message, "private Git failure details");
          assert.isEmpty((yield* threads.getThreadProjection(parentThreadId)).subagents);
          assert.equal(harness.createWorktree.mock.calls.length, 0);
          return;
        }
        const delegated = yield* service.delegateTask(scope, input);
        yield* Deferred.await(setupEntered);
        const child = yield* cancelAsync
          ? preparationSettled(delegated.childThreadId!)
          : threads.getThreadProjection(delegated.childThreadId!);
        assert.equal(child.thread.lineage.parentThreadId, parentThreadId);
        assert.equal(child.thread.worktreePath, "/repo-worktrees/feature");
        assert.equal(child.runs[0]?.status, cancelAsync ? "starting" : "preparing");
        assert.equal(child.thread.modelSelection.instanceId, childInstanceId);
        assert.equal(child.thread.modelSelection.model, "child-model");
        const expectedLookups = [
          [{ cwd: parentWorktree ?? "/repo", revision: "HEAD" }],
          ...(parentWorktree === null ? [] : [[{ cwd: "/repo", revision: parentCommit }]]),
          [{ cwd: "/repo", revision: parentBranchRef }],
        ];
        assert.deepEqual(resolveCommit.mock.calls, expectedLookups);
        assert.equal(
          harness.createWorktree.mock.calls[0]?.[0].refName,
          parentWorktree === null ? parentBranch : parentCommit,
        );
        assert.equal((yield* service.delegateTask(scope, input)).taskId, delegated.taskId);
        assert.equal(harness.createWorktree.mock.calls.length, 1);
        assert.equal(resolveCommit.mock.calls.length, expectedLookups.length);
        if (!cancelAsync) assert.isEmpty(child.checkpointScopes);
        const parent = yield* threads.getThreadProjection(parentThreadId);
        assert.equal(parent.thread.worktreePath, parentWorktree);
        assert.equal(parent.thread.branch, parentBranch);
        if (cancelSetup) {
          const afterSequence = yield* threads.getThreadEventSequence(delegated.childThreadId!);
          yield* service.cancelTask(scope, { taskId: delegated.taskId });
          yield* Deferred.await(terminalClosed);
          if (!cancelAsync) {
            yield* threads
              .streamStoredEventsFrom({ threadId: delegated.childThreadId!, afterSequence })
              .pipe(
                Stream.filter(
                  (stored) =>
                    stored.event.type === "thread.metadata-updated" &&
                    stored.event.payload.worktreePath === null,
                ),
                Stream.runHead,
              );
          }
          assert.equal(harness.closeTerminal.mock.calls.length, 1);
          assert.equal(harness.removeWorktree.mock.calls.length, cancelAsync ? 0 : 1);
          const cancelled = yield* threads.getThreadProjection(delegated.childThreadId!);
          assert.equal(cancelled.runs[0]?.status, "interrupted");
          if (cancelAsync) {
            assert.equal(cancelled.thread.worktreePath, "/repo-worktrees/feature");
            assert.equal(cancelled.checkpointScopes[0]?.cwd, "/repo-worktrees/feature");
          } else {
            assert.isNull(cancelled.thread.worktreePath);
            assert.isEmpty(cancelled.checkpointScopes);
          }
          return;
        }
        yield* Deferred.succeed(allowSetup, undefined);
        yield* threads
          .streamStoredEventsFrom({ threadId: delegated.childThreadId!, eventType: "run.updated" })
          .pipe(
            Stream.filter(
              (stored) =>
                stored.event.type === "run.updated" &&
                stored.event.payload.status === (failSetup ? "failed" : "starting"),
            ),
            Stream.runHead,
          );
        const prepared = yield* threads.getThreadProjection(delegated.childThreadId!);
        if (failSetup) {
          assert.isEmpty(prepared.checkpointScopes);
        } else {
          assert.equal(prepared.checkpointScopes[0]?.cwd, "/repo-worktrees/feature");
        }
      }).pipe(Effect.provide(Layer.merge(harness.layer, layerService)));
    }),
);

it.live("a repeated launch is prepared for the thread that asked for the accepted one", () =>
  withLayoutProject(({ ran }) =>
    Effect.gen(function* () {
      const launches = yield* ThreadLaunch.ThreadLaunchService;
      const threads = yield* ThreadManagement.ThreadManagementService;
      const asker = Effect.fnUntraced(function* (
        name: string,
        runtimeMode: "full-access" | "auto",
      ) {
        const threadId = ThreadId.make(`thread:asker-${name}`);
        yield* threads.dispatch({
          type: "thread.create",
          commandId: CommandId.make(`asker:${name}`),
          threadId,
          projectId,
          title: "Asker",
          modelSelection,
          runtimeMode,
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          createdBy: "user",
          creationSource: "web",
        });
        return threadId;
      });
      const below = yield* asker("below", "auto");
      const above = yield* asker("above", "full-access");
      const workspaceStrategy = {
        type: "worktree",
        baseRef: "main",
        branch: "feature/repeated",
      } as const;
      const input = launchInput({
        command: "launch:repeated",
        thread: "thread:repeated",
        message: "Start",
        workspace: workspaceStrategy,
      });
      // The launch as it was accepted, its run still waiting to be prepared: what a
      // server that stopped before preparing it holds when it starts again.
      yield* threads.dispatch({
        type: "thread.create",
        commandId: input.commandId,
        threadId: input.threadId,
        projectId,
        title: input.title,
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: "feature/repeated",
        worktreePath: null,
        createdBy: "agent",
        creationSource: "mcp",
        initialMessage: {
          ...input.initialMessage!,
          messageId: input.initialMessage!.messageId!,
          senderThreadId: below,
          workspaceStrategy,
        },
      });

      const repeated = yield* launches.launch({
        ...input,
        initialMessage: {
          ...input.initialMessage!,
          messageId: input.initialMessage!.messageId!,
          senderThreadId: above,
        },
        createdBy: "agent",
        creationSource: "mcp",
      });
      assert.isTrue(repeated.resumed);

      const settled = yield* preparationSettled(repeated.threadId);
      assert.equal(settled.messages[0]?.senderThreadId, below);
      assert.equal(settled.runs[0]?.status, "failed");
      assert.isNull(settled.thread.worktreePath);
      assert.equal(yield* ran, "");
    }),
  ),
);
