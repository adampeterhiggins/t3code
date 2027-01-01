import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerConfig from "../config.ts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  EnvironmentId,
  MessageId,
  NodeId,
  ScheduledTaskId,
  ProjectId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { type OrchestratorMcpDelegateTaskInput } from "@t3tools/contracts/orchestratorMcp";
import { type Project } from "@t3tools/contracts/project";
import {
  type OrchestrationV2ThreadShell,
  type OrchestrationV2ThreadProjection,
} from "@t3tools/contracts/orchestrationV2";
import {
  type ScheduledTask,
  type ScheduledTaskUpsertInput,
} from "@t3tools/contracts/scheduledTask";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { type ServerProvider } from "@t3tools/contracts/server";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";

import {
  OrchestratorDispatchError,
  OrchestratorProjectionError,
} from "../orchestration-v2/Orchestrator.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import { buildUnavailableProviderSnapshot } from "../provider/unavailableProviderSnapshot.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as SecretRequests from "../secrets/SecretRequests.ts";
import * as RemoteDelegation from "../peer/RemoteDelegation.ts";
import type { McpInvocationScope } from "./McpInvocationContext.ts";
import { idleThreadProjection, liveThreadShell } from "./McpToolAccess.testkit.ts";
import * as OrchestratorMcpService from "./OrchestratorMcpService.ts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";

const configuredService = OrchestratorMcpService.layer.pipe(
  Layer.provide(SqlitePersistence.layerMemory),
  Layer.provide(
    ServerConfig.layerTest(process.cwd(), { prefix: "t3-mcp-fork-" }).pipe(
      Layer.provide(NodeServices.layer),
    ),
  ),
);
const layerOrchestratorService = configuredService.pipe(
  Layer.provide(Layer.mock(RemoteDelegation.RemoteDelegation)({})),
  Layer.provide(Layer.mock(GitVcsDriver.GitVcsDriver)({})),
  Layer.provide(Layer.mock(ThreadLaunchService.ThreadLaunchService)({})),
);

describe("OrchestratorMcpService", () => {
  it.effect("does not dispose delivery when a nonterminal task has no active child run", () =>
    Effect.gen(function* () {
      const parentThreadId = ThreadId.make("thread:mcp-cancel-parent");
      const childThreadId = ThreadId.make("thread:mcp-cancel-child");
      const taskId = NodeId.make("node:mcp-cancel-task");
      const dispatched = yield* Ref.make<ReadonlyArray<unknown>>([]);
      const parentProjection = {
        thread: { id: parentThreadId },
        runs: [],
        contextTransfers: [],
        subagents: [
          {
            id: taskId,
            threadId: parentThreadId,
            origin: "app_owned",
            childThreadId,
            driver: "codex",
            model: "gpt-5.6-terra",
            result: null,
            completionDelivery: { state: "pending" },
          },
        ],
      } as unknown as OrchestrationV2ThreadProjection;
      const childProjection = {
        thread: { id: childThreadId, title: "Child" },
        runs: [],
        contextTransfers: [],
        messages: [],
        subagents: [],
        providerThreads: [],
        providerTurns: [],
        runtimeRequests: [],
      } as unknown as OrchestrationV2ThreadProjection;
      const layerDependencies = Layer.mergeAll(
        NodeServices.layer,
        NodeCrypto.layer,
        Layer.mock(ThreadManagementService.ThreadManagementService)({
          delegatedWaitState: (_, { subagents }) =>
            Effect.succeed({ limitedRunIds: new Set(), subagents }),
          getThreadRecords: (threadId) =>
            Effect.succeed(threadId === parentThreadId ? parentProjection : childProjection),
          getThreadShell: (threadId) => Effect.succeed(liveThreadShell(threadId)),
          listAppOwnedChildThreadIds: () => Effect.succeed([]),
          dispatch: (command) =>
            Ref.update(dispatched, (commands) => [...commands, command]).pipe(
              Effect.as({} as never),
            ),
        }),
        ServerSettings.layerTest(),
        Layer.mock(ProviderRegistry.ProviderRegistry)({ getProviders: Effect.succeed([]) }),
        Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({
          list: () => Effect.succeed([]),
        }),
        Layer.mock(ProjectService.ProjectService)({ getById: () => Effect.succeedNone }),
        Layer.mock(SecretRequests.SecretRequests)({}),
        Layer.mock(ThreadLaunchService.ThreadLaunchService)({}),
        Layer.mock(RemoteDelegation.RemoteDelegation)({}),
        Layer.mock(ScheduledTaskService.ScheduledTaskService)({}),
      );
      const scope: McpInvocationScope = {
        environmentId: EnvironmentId.make("environment:mcp-cancel"),
        requestNamespace: "provider-session:mcp-cancel",
        thread: {
          threadId: parentThreadId,
          providerSessionId: "provider-session:mcp-cancel",
          providerInstanceId: ProviderInstanceId.make("codex"),
        },
        client: undefined,
        capabilities: new Set(["orchestration"]),
        issuedAt: 1,
      };

      yield* Effect.gen(function* () {
        const service = yield* OrchestratorMcpService.OrchestratorMcpService;
        const error = yield* service
          .cancelTask(scope, { taskId, clientRequestId: "cancel-unstarted-task" })
          .pipe(Effect.flip);
        assert.equal(error.code, "task_not_cancellable");
        assert.deepEqual(yield* Ref.get(dispatched), []);
      }).pipe(Effect.provide(layerOrchestratorService.pipe(Layer.provide(layerDependencies))));
    }),
  );

  it.effect("does not dispose delivery when the child stop fails", () =>
    Effect.gen(function* () {
      const parentThreadId = ThreadId.make("thread:mcp-cancel-failed-parent");
      const childThreadId = ThreadId.make("thread:mcp-cancel-failed-child");
      const childRunId = RunId.make("run:mcp-cancel-failed-child");
      const taskId = NodeId.make("node:mcp-cancel-failed-task");
      const dispatched = yield* Ref.make<ReadonlyArray<unknown>>([]);
      const parentProjection = {
        thread: { id: parentThreadId },
        runs: [],
        contextTransfers: [],
        subagents: [
          {
            id: taskId,
            threadId: parentThreadId,
            origin: "app_owned",
            childThreadId,
            driver: "codex",
            model: "gpt-5.6-terra",
            result: null,
            completionDelivery: { state: "pending" },
          },
        ],
      } as unknown as OrchestrationV2ThreadProjection;
      const childProjection = {
        thread: { id: childThreadId, title: "Child" },
        runs: [{ id: childRunId, status: "running" }],
        contextTransfers: [],
        messages: [],
        subagents: [],
        providerThreads: [],
        providerTurns: [],
        runtimeRequests: [],
      } as unknown as OrchestrationV2ThreadProjection;
      const layerDependencies = Layer.mergeAll(
        NodeServices.layer,
        NodeCrypto.layer,
        Layer.mock(ThreadManagementService.ThreadManagementService)({
          delegatedWaitState: (_, { subagents }) =>
            Effect.succeed({ limitedRunIds: new Set(), subagents }),
          getThreadRecords: (threadId) =>
            Effect.succeed(threadId === parentThreadId ? parentProjection : childProjection),
          getThreadShell: (threadId) => Effect.succeed(liveThreadShell(threadId)),
          listAppOwnedChildThreadIds: () => Effect.succeed([]),
          dispatch: (command) =>
            Ref.update(dispatched, (commands) => [...commands, command]).pipe(
              Effect.andThen(Effect.fail(new Error("simulated stop failure") as never)),
            ),
          stopDelegatedTasks: () => Effect.void,
          cancelDelegatedTask: ({ command, stopDescendants }) =>
            stopDescendants(() => Effect.die("No remote descendants in this test")).pipe(
              Effect.andThen(Ref.update(dispatched, (commands) => [...commands, command])),
              Effect.andThen(
                Effect.fail(
                  new OrchestratorDispatchError({
                    commandId: command.commandId,
                    commandType: command.type,
                    cause: new Error("simulated stop failure"),
                  }) as never,
                ),
              ),
            ),
        }),
        ServerSettings.layerTest(),
        Layer.mock(ProviderRegistry.ProviderRegistry)({ getProviders: Effect.succeed([]) }),
        Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({
          list: () => Effect.succeed([]),
        }),
        Layer.mock(ProjectService.ProjectService)({ getById: () => Effect.succeedNone }),
        Layer.mock(SecretRequests.SecretRequests)({}),
        Layer.mock(ThreadLaunchService.ThreadLaunchService)({}),
        Layer.mock(RemoteDelegation.RemoteDelegation)({}),
        Layer.mock(ScheduledTaskService.ScheduledTaskService)({}),
      );
      const scope: McpInvocationScope = {
        environmentId: EnvironmentId.make("environment:mcp-cancel-failed"),
        requestNamespace: "provider-session:mcp-cancel-failed",
        thread: {
          threadId: parentThreadId,
          providerSessionId: "provider-session:mcp-cancel-failed",
          providerInstanceId: ProviderInstanceId.make("codex"),
        },
        client: undefined,
        capabilities: new Set(["orchestration"]),
        issuedAt: 1,
      };

      yield* Effect.gen(function* () {
        const service = yield* OrchestratorMcpService.OrchestratorMcpService;
        const error = yield* service
          .cancelTask(scope, { taskId, clientRequestId: "cancel-failed-task" })
          .pipe(Effect.flip);
        assert.equal(error.code, "task_not_cancellable");
        assert.equal(
          error.message,
          `Unable to stop delegated task ${taskId}: simulated stop failure`,
        );
        assert.deepEqual(
          (yield* Ref.get(dispatched)).map((command) => (command as { type: string }).type),
          ["thread.stop"],
        );
      }).pipe(Effect.provide(layerOrchestratorService.pipe(Layer.provide(layerDependencies))));
    }),
  );
});

describe("OrchestratorMcpService provider resolution", () => {
  const parentThreadId = ThreadId.make("thread:mcp-providers-parent");
  const childThreadId = ThreadId.make("thread:mcp-providers-child");
  const parentRunId = RunId.make("run:mcp-providers-parent");
  const parentNodeId = NodeId.make("node:mcp-providers-root");
  const taskId = NodeId.make("node:mcp-providers-task");
  const projectId = ProjectId.make("project:mcp-providers");
  const codexInstanceId = ProviderInstanceId.make("codex");

  const scope: McpInvocationScope = {
    environmentId: EnvironmentId.make("environment:mcp-providers"),
    requestNamespace: "provider-session:mcp-providers",
    thread: {
      threadId: parentThreadId,
      providerSessionId: "provider-session:mcp-providers",
      providerInstanceId: codexInstanceId,
    },
    client: undefined,
    capabilities: new Set(["orchestration"]),
    issuedAt: 1,
  };

  const providerSnapshot = (input: {
    readonly instanceId: ProviderInstanceId;
    readonly driver: ProviderDriverKind;
    readonly model?: string;
    readonly enabled?: boolean;
  }): ServerProvider => ({
    instanceId: input.instanceId,
    driver: input.driver,
    enabled: input.enabled ?? true,
    installed: input.enabled !== false,
    version: input.enabled === false ? null : "test",
    status: input.enabled === false ? "disabled" : "ready",
    auth: { status: input.enabled === false ? "unknown" : "authenticated" },
    ...(input.enabled === false ? { message: "Provider is disabled in T3 Code settings." } : {}),
    checkedAt: "2026-09-13T00:00:00.000Z",
    models:
      input.model === undefined
        ? []
        : [{ slug: input.model, name: input.model, isCustom: false, capabilities: null }],
    slashCommands: [],
    skills: [],
  });

  const providerRegistryLayer = (providers: ReadonlyArray<ServerProvider>) =>
    Layer.mock(ProviderRegistry.ProviderRegistry)({
      getProviders: Effect.succeed(providers),
      refreshInstance: () => Effect.succeed(providers),
    });

  const adapterRegistryLayer = (instanceIds: ReadonlyArray<ProviderInstanceId>) =>
    Layer.succeed(
      ProviderAdapterRegistry.ProviderAdapterRegistryV2,
      ProviderAdapterRegistry.ProviderAdapterRegistryV2.of({
        list: () => Effect.succeed(instanceIds),
        get: (instanceId) =>
          instanceIds.includes(instanceId)
            ? Effect.succeed({
                instanceId,
              } as unknown as ProviderAdapter.ProviderAdapter["Service"])
            : Effect.fail(
                new ProviderAdapterRegistry.ProviderAdapterRegistryLookupError({ instanceId }),
              ),
      }),
    );

  const parentProjection = (
    subagents: ReadonlyArray<unknown>,
    modelSelection: {
      readonly instanceId: ProviderInstanceId;
      readonly model: string;
      readonly options?: ReadonlyArray<{ readonly id: string; readonly value: unknown }>;
    } = { instanceId: codexInstanceId, model: "gpt-5.4" },
  ): OrchestrationV2ThreadProjection =>
    ({
      thread: {
        id: parentThreadId,
        projectId,
        title: "MCP parent",
        createdBy: "user",
        creationSource: "web",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
      },
      runs: [
        {
          id: parentRunId,
          ordinal: 1,
          status: "running",
          rootNodeId: parentNodeId,
          providerInstanceId: codexInstanceId,
          modelSelection,
        },
      ],
      contextTransfers: [],
      subagents,
    }) as unknown as OrchestrationV2ThreadProjection;

  const childProjection = {
    thread: { id: childThreadId, title: "Child" },
    runs: [],
    contextTransfers: [],
    messages: [],
    subagents: [],
    providerThreads: [],
    providerTurns: [],
    runtimeRequests: [],
    turnItems: [],
  } as unknown as OrchestrationV2ThreadProjection;

  it.effect("rejects delegation to a provider without a registered adapter", () =>
    Effect.gen(function* () {
      const forkOnlyInstanceId = ProviderInstanceId.make("forkOnly");
      const forkShadow = yield* buildUnavailableProviderSnapshot({
        driverKind: "forkOnly",
        instanceId: forkOnlyInstanceId,
        reason: "Driver 'forkOnly' is not registered in this build.",
        checkedAt: "2026-09-13T00:00:00.000Z",
      });
      const layerDependencies = Layer.mergeAll(
        NodeServices.layer,
        NodeCrypto.layer,
        Layer.mock(ThreadManagementService.ThreadManagementService)({
          delegatedWaitState: (_, { subagents }) =>
            Effect.succeed({ limitedRunIds: new Set(), subagents }),
          hasReceipt: () => Effect.succeed(false),
          getThreadRecords: () => Effect.succeed(parentProjection([])),
        }),
        ServerSettings.layerTest(),
        providerRegistryLayer([
          providerSnapshot({
            instanceId: codexInstanceId,
            driver: ProviderDriverKind.make("codex"),
            model: "gpt-5.4",
          }),
          forkShadow,
        ]),
        adapterRegistryLayer([codexInstanceId]),
        Layer.mock(ProjectService.ProjectService)({ getById: () => Effect.succeedNone }),
        Layer.mock(SecretRequests.SecretRequests)({}),
        Layer.mock(ThreadLaunchService.ThreadLaunchService)({}),
        Layer.mock(RemoteDelegation.RemoteDelegation)({}),
        Layer.mock(ScheduledTaskService.ScheduledTaskService)({}),
      );

      yield* Effect.gen(function* () {
        const service = yield* OrchestratorMcpService.OrchestratorMcpService;
        const byInstance = yield* service
          .delegateTask(scope, {
            task: "Summarize the diff.",
            target: { providerInstanceId: forkOnlyInstanceId },
            mode: "async",
            clientRequestId: "delegate-fork-1",
          })
          .pipe(Effect.flip);
        assert.equal(byInstance.code, "provider_unavailable");
        assert.isTrue(byInstance.message.includes("No V2 provider adapter is registered."));

        const byDriver = yield* service
          .delegateTask(scope, {
            task: "Summarize the diff.",
            target: { driverKind: ProviderDriverKind.make("forkOnly") },
            mode: "async",
            clientRequestId: "delegate-fork-2",
          })
          .pipe(Effect.flip);
        assert.equal(byDriver.code, "provider_unavailable");
        assert.isTrue(
          byDriver.message.includes("No V2 provider adapter is registered for driver forkOnly."),
        );
      }).pipe(Effect.provide(layerOrchestratorService.pipe(Layer.provide(layerDependencies))));
    }),
  );

  const delegateWithWorkspace = (
    workspace: Pick<OrchestratorMcpDelegateTaskInput, "workspaceStrategy" | "projectId">,
  ) =>
    Effect.gen(function* () {
      const otherProjectId = ProjectId.make("project:mcp-providers-other");
      const dispatched = yield* Ref.make<ReadonlyArray<{ readonly projectId?: ProjectId }>>([]);
      const record = (command: unknown) =>
        Ref.update(dispatched, (commands) => [
          ...commands,
          command as { readonly projectId?: ProjectId },
        ]);
      const task = {
        id: taskId,
        threadId: parentThreadId,
        runId: parentRunId,
        parentNodeId,
        origin: "app_owned",
        createdBy: "agent",
        driver: ProviderDriverKind.make("codex"),
        providerInstanceId: codexInstanceId,
        providerThreadId: null,
        childThreadId,
        nativeTaskRef: null,
        prompt: "Migrate the registry.",
        title: null,
        model: "gpt-5.4",
        status: "running",
        result: null,
        startedAt: null,
        completedAt: null,
      };
      const layerDependencies = Layer.mergeAll(
        Layer.mergeAll(NodeServices.layer, NodeCrypto.layer),
        Layer.mock(ThreadManagementService.ThreadManagementService)({
          delegatedWaitState: (_, { subagents }) =>
            Effect.succeed({ limitedRunIds: new Set(), subagents }),
          hasReceipt: () => Effect.succeed(false),
          getThreadRecords: (threadId) =>
            Ref.get(dispatched).pipe(
              Effect.map((commands) =>
                threadId === parentThreadId
                  ? parentProjection(commands.length > 0 ? [task] : [])
                  : childProjection,
              ),
            ),
          dispatch: (command) =>
            record(command).pipe(
              Effect.as({
                sequence: 1,
                storedEvents: [
                  {
                    sequence: 1,
                    commandId: null,
                    event: { type: "subagent.updated", payload: task },
                  },
                ],
              } as never),
            ),
        }),
        providerRegistryLayer([
          providerSnapshot({
            instanceId: codexInstanceId,
            driver: ProviderDriverKind.make("codex"),
            model: "gpt-5.4",
          }),
        ]),
        adapterRegistryLayer([codexInstanceId]),
        Layer.mock(ProjectService.ProjectService)({
          listShells: () =>
            Effect.succeed([
              { id: projectId, workspaceRoot: "/repos/parent" },
              { id: otherProjectId, workspaceRoot: "/repos/other" },
            ] as never),
          getById: (id) =>
            Effect.succeed(
              id === projectId || id === otherProjectId
                ? Option.some({ id } as never)
                : Option.none(),
            ),
        }),
        Layer.mock(SecretRequests.SecretRequests)({}),
        Layer.mock(ScheduledTaskService.ScheduledTaskService)({}),
        ServerSettings.layerTest(),
      );
      const worktreesByRoot: Record<string, ReadonlyArray<string>> = {
        "/repos/parent": ["/repos/parent", "/worktrees/parent/feature"],
        "/repos/other": ["/repos/other", "/worktrees/other/feature"],
      };
      const outcome = yield* Effect.gen(function* () {
        const service = yield* OrchestratorMcpService.OrchestratorMcpService;
        return yield* service.delegateTask(scope, {
          task: "Migrate the registry.",
          target: { providerInstanceId: codexInstanceId },
          mode: "async",
          clientRequestId: `delegate-worktree-${JSON.stringify(workspace)}`,
          ...workspace,
        });
      }).pipe(
        Effect.result,
        Effect.provide(
          configuredService.pipe(
            Layer.provide(Layer.mock(RemoteDelegation.RemoteDelegation)({})),
            Layer.provide(
              Layer.mock(GitVcsDriver.GitVcsDriver)({
                listWorktreePaths: (cwd) => Effect.succeed([...(worktreesByRoot[cwd] ?? [])]),
              }),
            ),
            Layer.provide(Layer.mock(ThreadLaunchService.ThreadLaunchService)({})),
            Layer.provide(layerDependencies),
          ),
        ),
      );
      return { outcome, dispatched: yield* Ref.get(dispatched), otherProjectId };
    });

  const delegateIntoWorktree = (worktreePath: string) =>
    delegateWithWorkspace({
      workspaceStrategy: { type: "existing_worktree", worktreePath, branch: "feature" },
    });

  it.effect("files a child bound to another project's worktree under that project", () =>
    Effect.gen(function* () {
      const other = yield* delegateIntoWorktree("/worktrees/other/feature");
      assert.isTrue(Result.isSuccess(other.outcome));
      assert.equal(other.dispatched[0]?.projectId, other.otherProjectId);

      const own = yield* delegateIntoWorktree("/worktrees/parent/feature");
      assert.isTrue(Result.isSuccess(own.outcome));
      assert.isUndefined(own.dispatched[0]?.projectId);
    }),
  );

  it.effect("refuses an existing worktree no project owns", () =>
    Effect.gen(function* () {
      const { outcome, dispatched } = yield* delegateIntoWorktree("/tmp/elsewhere");
      assert.isTrue(Result.isFailure(outcome));
      if (Result.isFailure(outcome)) assert.equal(outcome.failure.code, "invalid_request");
      assert.equal(dispatched.length, 0);
    }),
  );

  it.effect("files a child with a new worktree under the projectId it names", () =>
    Effect.gen(function* () {
      const other = yield* delegateWithWorkspace({
        projectId: ProjectId.make("project:mcp-providers-other"),
        workspaceStrategy: { type: "worktree", baseRef: "origin/main", branch: "child" },
      });
      assert.isTrue(Result.isSuccess(other.outcome));
      assert.equal(other.dispatched[0]?.projectId, other.otherProjectId);
    }),
  );

  it.effect("refuses projectId without a new worktree or for an unknown project", () =>
    Effect.gen(function* () {
      for (const workspace of [
        { projectId: ProjectId.make("project:mcp-providers-other") },
        {
          projectId: ProjectId.make("project:mcp-providers-other"),
          workspaceStrategy: {
            type: "existing_worktree",
            worktreePath: "/worktrees/other/feature",
          },
        },
        {
          projectId: ProjectId.make("project:missing"),
          workspaceStrategy: { type: "worktree", baseRef: "origin/main" },
        },
      ] as const) {
        const { outcome, dispatched } = yield* delegateWithWorkspace(workspace);
        assert.isTrue(Result.isFailure(outcome));
        if (Result.isFailure(outcome)) assert.equal(outcome.failure.code, "invalid_request");
        assert.equal(dispatched.length, 0);
      }
    }),
  );

  it.effect(
    "retrying an accepted driver-only delegation replays even after the project disables every candidate",
    () =>
      Effect.gen(function* () {
        const altInstanceId = ProviderInstanceId.make("codex-alt");
        const dispatched = yield* Ref.make<ReadonlyArray<unknown>>([]);
        const accepted = yield* Ref.make(false);
        const everyCandidateDisabled = yield* Ref.make(false);
        const task = {
          id: taskId,
          threadId: parentThreadId,
          runId: parentRunId,
          parentNodeId,
          origin: "app_owned",
          createdBy: "agent",
          driver: ProviderDriverKind.make("codex"),
          providerInstanceId: codexInstanceId,
          providerThreadId: null,
          childThreadId,
          nativeTaskRef: null,
          prompt: "Summarize the diff.",
          title: null,
          model: "gpt-5.4",
          status: "running",
          result: null,
          startedAt: null,
          completedAt: null,
        };
        const layerDependencies = Layer.mergeAll(
          NodeServices.layer,
          NodeCrypto.layer,
          Layer.mock(ThreadManagementService.ThreadManagementService)({
            delegatedWaitState: (_, { subagents }) =>
              Effect.succeed({ limitedRunIds: new Set(), subagents }),
            getThreadRecords: (threadId) =>
              Ref.get(accepted).pipe(
                Effect.map((isAccepted) =>
                  threadId === parentThreadId
                    ? parentProjection(isAccepted ? [task] : [])
                    : childProjection,
                ),
              ),
            hasReceipt: () => Ref.get(accepted),
            isProviderInstanceEnabledForProject: () =>
              Ref.get(everyCandidateDisabled).pipe(Effect.map((disabled) => !disabled)),
            assertProviderInstanceEnabled: ({ projectId, instanceId }) =>
              Effect.all([Ref.get(accepted), Ref.get(everyCandidateDisabled)]).pipe(
                Effect.flatMap(([isAccepted, disabled]) =>
                  isAccepted || !disabled
                    ? Effect.void
                    : Effect.fail(
                        new ThreadManagementService.ThreadManagementProviderInstanceDisabledError({
                          projectId,
                          instanceId,
                        }),
                      ),
                ),
              ),
            dispatch: (command) =>
              Ref.update(dispatched, (commands) => [...commands, command]).pipe(
                Effect.andThen(Ref.set(accepted, true)),
                Effect.as({
                  sequence: 1,
                  storedEvents: [
                    {
                      sequence: 1,
                      commandId: null,
                      event: { type: "subagent.updated", payload: task },
                    },
                  ],
                } as never),
              ),
          }),
          providerRegistryLayer([
            providerSnapshot({
              instanceId: codexInstanceId,
              driver: ProviderDriverKind.make("codex"),
              model: "gpt-5.4",
            }),
            providerSnapshot({
              instanceId: altInstanceId,
              driver: ProviderDriverKind.make("codex"),
              model: "gpt-5.4",
            }),
          ]),
          adapterRegistryLayer([codexInstanceId, altInstanceId]),
          Layer.mock(ProjectService.ProjectService)({ getById: () => Effect.succeedNone }),
          Layer.mock(SecretRequests.SecretRequests)({}),
          Layer.mock(ThreadLaunchService.ThreadLaunchService)({}),
          Layer.mock(RemoteDelegation.RemoteDelegation)({}),
          Layer.mock(ScheduledTaskService.ScheduledTaskService)({}),
          ServerSettings.layerTest(),
        );

        yield* Effect.gen(function* () {
          const service = yield* OrchestratorMcpService.OrchestratorMcpService;
          const first = yield* service.delegateTask(scope, {
            task: "Summarize the diff.",
            target: { driverKind: ProviderDriverKind.make("codex") },
            mode: "async",
            clientRequestId: "delegate-driver-retry-after-disable-1",
          });
          assert.equal(first.status, "running");

          yield* Ref.set(everyCandidateDisabled, true);

          const retry = yield* service.delegateTask(scope, {
            task: "Summarize the diff.",
            target: { driverKind: ProviderDriverKind.make("codex") },
            mode: "async",
            clientRequestId: "delegate-driver-retry-after-disable-1",
          });
          assert.equal(retry.status, "running");

          const commands = yield* Ref.get(dispatched);
          assert.equal(commands.length, 2);
          const retryCommand = commands[1] as {
            modelSelection: { instanceId: string; model: string };
          };
          assert.equal(retryCommand.modelSelection.instanceId, codexInstanceId);
        }).pipe(Effect.provide(layerOrchestratorService.pipe(Layer.provide(layerDependencies))));
      }),
  );

  it.effect("merges requested options over the parent's when the child keeps its model", () =>
    Effect.gen(function* () {
      const driver = ProviderDriverKind.make("codex");
      const parentModelSelection = {
        instanceId: codexInstanceId,
        model: "gpt-5.4",
        options: [
          { id: "reasoningEffort", value: "high" },
          { id: "contextWindow", value: "1m" },
        ],
      } as const;
      const otherModel = "gpt-5.4-mini";
      const cases = [
        {
          name: "same-model",
          model: undefined,
          expected: {
            instanceId: codexInstanceId,
            model: "gpt-5.4",
            options: [
              { id: "reasoningEffort", value: "low" },
              { id: "contextWindow", value: "1m" },
            ],
          },
        },
        {
          name: "other-model",
          model: otherModel,
          expected: {
            instanceId: codexInstanceId,
            model: otherModel,
            options: [{ id: "reasoningEffort", value: "low" }],
          },
        },
      ] as const;

      for (const testCase of cases) {
        const dispatched = yield* Ref.make<ReadonlyArray<unknown>>([]);
        const dependencies = Layer.mergeAll(
          Layer.mergeAll(NodeServices.layer, NodeCrypto.layer),
          Layer.mock(ThreadManagementService.ThreadManagementService)({
            delegatedWaitState: (_, { subagents }) =>
              Effect.succeed({ limitedRunIds: new Set(), subagents }),
            hasReceipt: () => Effect.succeed(false),
            getThreadRecords: (threadId) =>
              Effect.succeed(
                threadId === parentThreadId
                  ? parentProjection([], parentModelSelection)
                  : childProjection,
              ),
            dispatch: (command) =>
              Ref.update(dispatched, (commands) => [...commands, command]).pipe(
                Effect.as({ sequence: 1, storedEvents: [] } as never),
              ),
          }),
          Layer.mock(ProviderRegistry.ProviderRegistry)({
            getProviders: Effect.succeed([
              {
                ...providerSnapshot({ instanceId: codexInstanceId, driver, model: "gpt-5.4" }),
                models: ["gpt-5.4", otherModel].map((slug) => ({
                  slug,
                  name: slug,
                  isCustom: false,
                  capabilities: null,
                })),
              },
            ]),
          }),
          adapterRegistryLayer([codexInstanceId]),
          Layer.mock(ProjectService.ProjectService)({ getById: () => Effect.succeedNone }),
          Layer.mock(ThreadLaunchService.ThreadLaunchService)({}),
          Layer.mock(ScheduledTaskService.ScheduledTaskService)({}),
          Layer.mock(SecretRequests.SecretRequests)({}),
          ServerSettings.layerTest(),
        );

        yield* Effect.gen(function* () {
          const service = yield* OrchestratorMcpService.OrchestratorMcpService;
          yield* service
            .delegateTask(scope, {
              task: "Summarize the diff.",
              target: {
                providerInstanceId: codexInstanceId,
                ...(testCase.model === undefined ? {} : { model: testCase.model }),
                options: [{ id: "reasoningEffort", value: "low" }],
              },
              mode: "async",
              clientRequestId: `delegate-options-${testCase.name}`,
            })
            .pipe(Effect.ignore);
          const commands = yield* Ref.get(dispatched);
          const request = commands[0] as { modelSelection: unknown } | undefined;
          assert.deepEqual(request?.modelSelection, testCase.expected, testCase.name);
        }).pipe(
          Effect.provide(
            configuredService.pipe(
              Layer.provide(Layer.mock(RemoteDelegation.RemoteDelegation)({})),
              Layer.provide(Layer.mock(GitVcsDriver.GitVcsDriver)({})),
              Layer.provide(dependencies),
            ),
          ),
        );
      }
    }),
  );
  it.effect("keeps a guarded thread's delegated work guarded on any model that offers it", () =>
    Effect.gen(function* () {
      const driver = ProviderDriverKind.make("codex");
      const guardOption = {
        id: "stopAtSubscriptionLimit",
        label: "Stop at subscription limit",
        type: "boolean",
      } as const;
      // A different model, so nothing is inherited; the agent also tries to opt the child out.
      const parentModelSelection = {
        instanceId: codexInstanceId,
        model: "gpt-5.4",
        options: [{ id: "stopAtSubscriptionLimit", value: true }],
      } as const;
      const cases = [
        {
          name: "offered",
          model: "gpt-5.4-mini",
          expected: {
            instanceId: codexInstanceId,
            model: "gpt-5.4-mini",
            options: [{ id: "stopAtSubscriptionLimit", value: true }],
          },
        },
        {
          name: "not-offered",
          model: "gpt-5.4-plain",
          expected: { instanceId: codexInstanceId, model: "gpt-5.4-plain" },
        },
      ] as const;

      for (const testCase of cases) {
        const dispatched = yield* Ref.make<ReadonlyArray<unknown>>([]);
        const dependencies = Layer.mergeAll(
          Layer.mergeAll(NodeServices.layer, NodeCrypto.layer),
          Layer.mock(ThreadManagementService.ThreadManagementService)({
            delegatedWaitState: (_, { subagents }) =>
              Effect.succeed({ limitedRunIds: new Set(), subagents }),
            hasReceipt: () => Effect.succeed(false),
            getThreadRecords: (threadId) =>
              Effect.succeed(
                threadId === parentThreadId
                  ? parentProjection([], parentModelSelection)
                  : childProjection,
              ),
            dispatch: (command) =>
              Ref.update(dispatched, (commands) => [...commands, command]).pipe(
                Effect.as({ sequence: 1, storedEvents: [] } as never),
              ),
          }),
          Layer.mock(ProviderRegistry.ProviderRegistry)({
            getProviders: Effect.succeed([
              {
                ...providerSnapshot({ instanceId: codexInstanceId, driver, model: "gpt-5.4" }),
                models: [
                  { slug: "gpt-5.4", optionDescriptors: [guardOption] },
                  { slug: "gpt-5.4-mini", optionDescriptors: [guardOption] },
                  { slug: "gpt-5.4-plain", optionDescriptors: [] },
                ].map(({ slug, optionDescriptors }) => ({
                  slug,
                  name: slug,
                  isCustom: false,
                  capabilities: { optionDescriptors },
                })),
              },
            ]),
          }),
          adapterRegistryLayer([codexInstanceId]),
          Layer.mock(ProjectService.ProjectService)({ getById: () => Effect.succeedNone }),
          Layer.mock(ThreadLaunchService.ThreadLaunchService)({}),
          Layer.mock(ScheduledTaskService.ScheduledTaskService)({}),
          Layer.mock(SecretRequests.SecretRequests)({}),
          ServerSettings.layerTest(),
        );

        yield* Effect.gen(function* () {
          const service = yield* OrchestratorMcpService.OrchestratorMcpService;
          yield* service
            .delegateTask(scope, {
              task: "Summarize the diff.",
              target: {
                providerInstanceId: codexInstanceId,
                model: testCase.model,
                ...(testCase.name === "offered"
                  ? { options: [{ id: "stopAtSubscriptionLimit", value: false }] }
                  : {}),
              },
              mode: "async",
              clientRequestId: `delegate-guard-${testCase.name}`,
            })
            .pipe(Effect.ignore);
          const commands = yield* Ref.get(dispatched);
          const request = commands[0] as { modelSelection: unknown } | undefined;
          assert.deepEqual(request?.modelSelection, testCase.expected, testCase.name);
        }).pipe(
          Effect.provide(
            configuredService.pipe(
              Layer.provide(Layer.mock(RemoteDelegation.RemoteDelegation)({})),
              Layer.provide(Layer.mock(GitVcsDriver.GitVcsDriver)({})),
              Layer.provide(dependencies),
            ),
          ),
        );
      }
    }),
  );
  describe("scheduled tasks at modes above the caller's", () => {
    const projectId = ProjectId.make("project:scheduled");
    const boundThreadId = ThreadId.make("thread:scheduled-bound");
    const task = (overrides: Partial<ScheduledTask>): ScheduledTask => ({
      sendMode: "queue",
      id: ScheduledTaskId.make("scheduled-task:webhook"),
      title: "On push",
      prompt: "Do {{body.instruction}}",
      enabled: true,
      schedule: { type: "webhook", signature: null },
      projectId,
      threadId: null,
      workspaceStrategy: { type: "root" },
      modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" },
      runtimeMode: "approval-required",
      interactionMode: "default",
      createdBy: "agent",
      creationSource: "mcp",
      createdAt: "2026-10-05T00:00:00.000Z",
      updatedAt: "2026-10-05T00:00:00.000Z",
      nextRunAt: null,
      lastRunAt: null,
      lastRunStatus: "never",
      lastRunError: null,
      runCount: 0,
      webhook: {
        path: "/hooks/scheduled-task/secret",
        url: "https://t3.example/hooks/secret",
        hasSecret: false,
      },
      ...overrides,
    });
    const supervisedClient: McpInvocationScope = {
      environmentId: EnvironmentId.make("environment:scheduled"),
      requestNamespace: "client:scheduled",
      thread: undefined,
      client: {
        sessionId: "scheduled",
        label: "Claude Code",
        access: "approval-required",
      },
      capabilities: new Set(["orchestration"]),
      issuedAt: 1,
    };
    const service = (
      tasks: ReadonlyArray<ScheduledTask>,
      boundThread: OrchestrationV2ThreadShell | null,
      upserted: Ref.Ref<number>,
      saved: ScheduledTask = tasks[0]!,
      /** Stores each keyed create under the id its key derives, as the real service does. */
      created?: Ref.Ref<ReadonlyArray<ScheduledTask>>,
    ) =>
      configuredService.pipe(
        Layer.provide(Layer.mock(ThreadLaunchService.ThreadLaunchService)({})),
        Layer.provide(
          Layer.mock(GitVcsDriver.GitVcsDriver)({
            resolvePrimaryRemoteName: () => Effect.succeed("origin"),
            resolveDefaultBranchName: () => Effect.succeed("main"),
            resolveCommit: () => Effect.succeed({ commitSha: "abc123" }),
          }),
        ),
        Layer.provide(
          Layer.mergeAll(
            NodeServices.layer,
            NodeCrypto.layer,
            Layer.mock(ThreadManagementService.ThreadManagementService)({
              getThreadShell: (threadId) =>
                Effect.succeed(threadId === boundThreadId ? boundThread : null),
            }),
            ServerSettings.layerTest(),
            Layer.mock(ProviderRegistry.ProviderRegistry)({ getProviders: Effect.succeed([]) }),
            Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({
              list: () => Effect.succeed([]),
            }),
            Layer.mock(ProjectService.ProjectService)({
              getById: (id) =>
                Effect.succeedSome({
                  id,
                  workspaceRoot: "/repo/scheduled",
                  defaultModelSelection: saved.modelSelection,
                } as Project),
            }),
            Layer.mock(SecretRequests.SecretRequests)({}),
            Layer.mock(ThreadLaunchService.ThreadLaunchService)({}),
            Layer.mock(RemoteDelegation.RemoteDelegation)({}),
            Layer.mock(ScheduledTaskService.ScheduledTaskService)({
              list: () =>
                created === undefined
                  ? Effect.succeed({ tasks })
                  : Ref.get(created).pipe(Effect.map((stored) => ({ tasks: stored }))),
              upsert: (input) =>
                Ref.update(upserted, (count) => count + 1).pipe(
                  Effect.andThen(
                    created === undefined || input.commandId === undefined
                      ? Effect.void
                      : Ref.set(created, [
                          {
                            ...saved,
                            id: ScheduledTaskService.scheduledTaskIdForCommand(input.commandId),
                          },
                        ]),
                  ),
                  Effect.as({ task: saved }),
                ),
            }),
          ),
        ),
      );

    it.effect("lists a webhook task without its URL to a caller that may run it", () =>
      Effect.gen(function* () {
        const upserted = yield* Ref.make(0);
        const listed = yield* OrchestratorMcpService.OrchestratorMcpService.pipe(
          Effect.flatMap((mcp) => mcp.listScheduledTasks(supervisedClient, { projectId })),
          Effect.provide(
            service(
              [
                task({ runtimeMode: "full-access" }),
                task({ id: ScheduledTaskId.make("scheduled-task:supervised") }),
              ],
              null,
              upserted,
            ),
          ),
        );
        assert.deepEqual(
          listed.tasks.map((summary) => summary.webhookUrl),
          [undefined, undefined],
        );
      }),
    );

    it.effect("hides a webhook URL from a thread whose turn has ended", () =>
      Effect.gen(function* () {
        const callerId = ThreadId.make("thread:scheduled-ended");
        const shell = liveThreadShell(callerId, { activeRunId: null });
        const listed = yield* OrchestratorMcpService.OrchestratorMcpService.pipe(
          Effect.flatMap((mcp) =>
            mcp.listScheduledTasks(
              {
                ...supervisedClient,
                requestNamespace: "provider:scheduled-ended",
                thread: {
                  threadId: callerId,
                  providerSessionId: "provider:scheduled-ended",
                  providerInstanceId: shell.providerInstanceId,
                },
                client: undefined,
              },
              { projectId },
            ),
          ),
          Effect.provide(
            layerOrchestratorService.pipe(
              Layer.provide(
                Layer.mergeAll(
                  NodeServices.layer,
                  NodeCrypto.layer,
                  Layer.mock(ThreadManagementService.ThreadManagementService)({
                    delegatedWaitState: (_, { subagents }) =>
                      Effect.succeed({ limitedRunIds: new Set(), subagents }),
                    getThreadShell: () => Effect.succeed(null),
                    getThreadRecords: () => Effect.succeed(idleThreadProjection(shell)),
                  }),
                  ServerSettings.layerTest(),
                  Layer.mock(ProviderRegistry.ProviderRegistry)({
                    getProviders: Effect.succeed([]),
                  }),
                  Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({
                    list: () => Effect.succeed([]),
                  }),
                  Layer.mock(ProjectService.ProjectService)({}),
                  Layer.mock(SecretRequests.SecretRequests)({}),
                  Layer.mock(ThreadLaunchService.ThreadLaunchService)({}),
                  Layer.mock(RemoteDelegation.RemoteDelegation)({}),
                  Layer.mock(ScheduledTaskService.ScheduledTaskService)({
                    list: () => Effect.succeed({ tasks: [task({})] }),
                  }),
                ),
              ),
            ),
          ),
        );
        assert.equal(listed.tasks[0]?.webhookUrl, undefined);
      }),
    );

    it.effect("never shows a read-only client a webhook URL", () =>
      Effect.gen(function* () {
        const upserted = yield* Ref.make(0);
        const listed = yield* OrchestratorMcpService.OrchestratorMcpService.pipe(
          Effect.flatMap((mcp) =>
            mcp.listScheduledTasks(
              {
                ...supervisedClient,
                client: { sessionId: "scheduled", label: "Claude Code", access: "read-only" },
              },
              { projectId },
            ),
          ),
          Effect.provide(service([task({})], null, upserted)),
        );
        assert.deepEqual(
          listed.tasks.map((summary) => [summary.webhookUrl, summary.webhookSignature]),
          [[undefined, "none"]],
        );
      }),
    );

    it.effect("reports a saved task even when its bound thread cannot be read", () =>
      Effect.gen(function* () {
        const upserted = yield* Ref.make(0);
        const bound = task({ threadId: boundThreadId });
        const lookups = yield* Ref.make(0);
        const mcp = yield* OrchestratorMcpService.OrchestratorMcpService.pipe(
          Effect.provide(
            layerOrchestratorService.pipe(
              Layer.provide(
                Layer.mergeAll(
                  NodeServices.layer,
                  NodeCrypto.layer,
                  Layer.mock(ThreadManagementService.ThreadManagementService)({
                    getThreadShell: (threadId) =>
                      Ref.getAndUpdate(lookups, (count) => count + 1).pipe(
                        Effect.flatMap((count) =>
                          count === 0
                            ? Effect.succeed(
                                liveThreadShell(threadId, { runtimeMode: "approval-required" }),
                              )
                            : Effect.fail(new OrchestratorProjectionError({ threadId })),
                        ),
                      ),
                  }),
                  ServerSettings.layerTest(),
                  Layer.mock(ProviderRegistry.ProviderRegistry)({
                    getProviders: Effect.succeed([]),
                  }),
                  Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({
                    list: () => Effect.succeed([]),
                  }),
                  Layer.mock(ProjectService.ProjectService)({ getById: () => Effect.succeedNone }),
                  Layer.mock(SecretRequests.SecretRequests)({}),
                  Layer.mock(ThreadLaunchService.ThreadLaunchService)({}),
                  Layer.mock(RemoteDelegation.RemoteDelegation)({}),
                  Layer.mock(ScheduledTaskService.ScheduledTaskService)({
                    list: () => Effect.succeed({ tasks: [bound] }),
                    upsert: () =>
                      Ref.update(upserted, (count) => count + 1).pipe(Effect.as({ task: bound })),
                  }),
                ),
              ),
            ),
          ),
        );
        const updated = yield* mcp.updateScheduledTask(supervisedClient, {
          scheduledTaskId: bound.id,
          prompt: "Something else",
        });
        assert.equal(yield* Ref.get(upserted), 1);
        assert.equal(updated.scheduledTaskId, bound.id);
        assert.equal(updated.webhookUrl, undefined);
      }),
    );

    it.effect("keeps a fixed-time task's catch-up setting when only its time changes", () =>
      Effect.gen(function* () {
        const existing = task({
          schedule: { type: "fixed_time", timeOfDay: "16:57", catchUpMissed: true },
          runtimeMode: "approval-required",
        });
        const saved = yield* Ref.make<ReadonlyArray<ScheduledTaskUpsertInput["schedule"]>>([]);
        const mcp = yield* OrchestratorMcpService.OrchestratorMcpService.pipe(
          Effect.provide(
            layerOrchestratorService.pipe(
              Layer.provide(
                Layer.mergeAll(
                  Layer.mergeAll(NodeServices.layer, NodeCrypto.layer),
                  Layer.mock(ThreadManagementService.ThreadManagementService)({
                    getThreadShell: () => Effect.succeed(null),
                  }),
                  ServerSettings.layerTest(),
                  Layer.mock(ProviderRegistry.ProviderRegistry)({
                    getProviders: Effect.succeed([]),
                  }),
                  Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({
                    list: () => Effect.succeed([]),
                  }),
                  Layer.mock(ProjectService.ProjectService)({}),
                  Layer.mock(SecretRequests.SecretRequests)({}),
                  Layer.mock(ThreadLaunchService.ThreadLaunchService)({}),
                  Layer.mock(ScheduledTaskService.ScheduledTaskService)({
                    list: () => Effect.succeed({ tasks: [existing] }),
                    upsert: (input) =>
                      Ref.update(saved, (schedules) => [...schedules, input.schedule]).pipe(
                        Effect.as({ task: existing }),
                      ),
                  }),
                ),
              ),
            ),
          ),
        );
        yield* mcp.updateScheduledTask(supervisedClient, {
          scheduledTaskId: existing.id,
          schedule: { type: "fixed_time", timeOfDay: "17:30" },
        });
        yield* mcp.updateScheduledTask(supervisedClient, {
          scheduledTaskId: existing.id,
          schedule: { type: "fixed_time", timeOfDay: "17:30", catchUpMissed: false },
        });
        assert.deepEqual(yield* Ref.get(saved), [
          { type: "fixed_time", timeOfDay: "17:30", catchUpMissed: true },
          { type: "fixed_time", timeOfDay: "17:30", catchUpMissed: false },
        ]);
      }),
    );
  });

  it.effect(
    "reports the dispatch cause instead of the generic wrapper when interrupting fails",
    () =>
      Effect.gen(function* () {
        const layerDependencies = Layer.mergeAll(
          NodeServices.layer,
          NodeCrypto.layer,
          Layer.mock(ThreadManagementService.ThreadManagementService)({
            delegatedWaitState: (_, { subagents }) =>
              Effect.succeed({ limitedRunIds: new Set(), subagents }),
            getThreadShell: (threadId) => Effect.succeed(liveThreadShell(threadId)),
            getProjectThreadRecords: () => Effect.succeed(parentProjection([])),
            getThreadRecords: () => Effect.succeed(parentProjection([])),
            interruptThread: (input) =>
              Effect.fail(
                new OrchestratorDispatchError({
                  commandId: input.commandId,
                  commandType: "thread.interrupt",
                  cause: new Error("refused by the orchestrator"),
                }) as never,
              ),
          }),
          ServerSettings.layerTest(),
          Layer.mock(ProviderRegistry.ProviderRegistry)({ getProviders: Effect.succeed([]) }),
          Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({
            list: () => Effect.succeed([]),
          }),
          Layer.mock(ProjectService.ProjectService)({ getById: () => Effect.succeedNone }),
          Layer.mock(SecretRequests.SecretRequests)({}),
          Layer.mock(RemoteDelegation.RemoteDelegation)({}),
          Layer.mock(ScheduledTaskService.ScheduledTaskService)({}),
        );
        const error = yield* Effect.gen(function* () {
          const service = yield* OrchestratorMcpService.OrchestratorMcpService;
          return yield* service
            .interruptThread(
              {
                ...scope,
                thread: undefined,
                client: { sessionId: "interrupt", label: "test", access: "full-access" },
              },
              {
                threadId: parentThreadId,
                clientRequestId: "interrupt-dispatch-cause",
              },
            )
            .pipe(Effect.flip);
        }).pipe(Effect.provide(layerOrchestratorService.pipe(Layer.provide(layerDependencies))));
        assert.equal(error.code, "orchestration_error");
        assert.equal(
          error.message,
          `Unable to interrupt thread ${parentThreadId}: refused by the orchestrator`,
        );
      }),
  );
});

describe("OrchestratorMcpService usage-limit resume", () => {
  it.effect("resumes a usage-limited thread once per request", () =>
    Effect.gen(function* () {
      const threadId = ThreadId.make("thread:mcp-limited");
      const limitedRunId = RunId.make("run:mcp-limited");
      const continuationRunId = RunId.make("run:mcp-limited-continuation");
      const resetAt = "2026-10-09T20:00:00.000Z";
      let shell: OrchestrationV2ThreadShell = {
        ...liveThreadShell(threadId, { activeRunId: null }),
        status: "failed",
        latestRunId: limitedRunId,
        lastErrorClass: "usage_limit",
        usageLimitResetAt: resetAt,
      };
      let records = { messages: [] as Array<unknown>, runs: [] as Array<unknown> };
      const dispatched = yield* Ref.make<ReadonlyArray<unknown>>([]);
      const layerDependencies = Layer.mergeAll(
        Layer.mergeAll(NodeServices.layer, NodeCrypto.layer),
        Layer.mock(ThreadManagementService.ThreadManagementService)({
          delegatedWaitState: (_, { subagents }) =>
            Effect.succeed({ limitedRunIds: new Set(), subagents }),
          getThreadShell: () => Effect.succeed(shell),
          getProjectThreadRecords: () => Effect.succeed(idleThreadProjection(shell)),
          getThreadRecords: () => Effect.sync(() => records as never),
          dispatch: (command) =>
            Ref.update(dispatched, (commands) => [...commands, command]).pipe(
              Effect.andThen(
                Effect.sync(() => {
                  records = {
                    messages: [
                      {
                        id: MessageId.make(`limit-resume-now:${command.commandId}`),
                        runId: continuationRunId,
                      },
                    ],
                    runs: [{ id: continuationRunId, status: "queued" }],
                  };
                  shell = { ...shell, status: "running", lastErrorClass: null };
                }),
              ),
              Effect.as({} as never),
            ),
        }),
        Layer.mock(ProviderRegistry.ProviderRegistry)({ getProviders: Effect.succeed([]) }),
        Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({
          list: () => Effect.succeed([]),
        }),
        Layer.mock(ProjectService.ProjectService)({}),
        Layer.mock(SecretRequests.SecretRequests)({}),
        ServerSettings.layerTest(),
        Layer.mock(ThreadLaunchService.ThreadLaunchService)({}),
        Layer.mock(ScheduledTaskService.ScheduledTaskService)({}),
      );
      const scope: McpInvocationScope = {
        environmentId: EnvironmentId.make("environment:mcp-limited"),
        requestNamespace: "client:mcp-limited",
        thread: undefined,
        client: { sessionId: "session-limited", label: "Claude Code", access: "full-access" },
        capabilities: new Set(["orchestration"]),
        issuedAt: 1,
      };

      yield* Effect.gen(function* () {
        const service = yield* OrchestratorMcpService.OrchestratorMcpService;
        const stale = yield* service
          .resumeUsageLimitedThread(scope, {
            threadId,
            runId: RunId.make("run:mcp-older"),
          })
          .pipe(Effect.flip);
        assert.equal(stale.code, "thread_not_usage_limited");

        const resumed = yield* service.resumeUsageLimitedThread(scope, {
          threadId,
          clientRequestId: "resume-1",
        });
        assert.equal(resumed.runId, continuationRunId);
        assert.equal(resumed.status, "queued");
        const [command] = yield* Ref.get(dispatched);
        assert.deepInclude(command as object, {
          type: "thread.usage-limit.resume-now",
          threadId,
          runId: limitedRunId,
          createdBy: "agent",
          creationSource: "mcp",
        });

        // A retry finds the continuation it already sent instead of failing.
        const retried = yield* service.resumeUsageLimitedThread(scope, {
          threadId,
          clientRequestId: "resume-1",
        });
        assert.deepEqual(retried, resumed);
        assert.lengthOf(yield* Ref.get(dispatched), 1);

        const again = yield* service
          .resumeUsageLimitedThread(scope, { threadId, clientRequestId: "resume-2" })
          .pipe(Effect.flip);
        assert.equal(again.code, "thread_not_usage_limited");
      }).pipe(
        Effect.provide(
          configuredService.pipe(
            Layer.provide(Layer.mock(RemoteDelegation.RemoteDelegation)({})),
            Layer.provide(Layer.mock(GitVcsDriver.GitVcsDriver)({})),
            Layer.provide(layerDependencies),
          ),
        ),
      );
    }),
  );
});

describe("OrchestratorMcpService thread lookup", () => {
  const bareId = ThreadId.make("5d0b4a3e-8c1f-4a52-9d37-2f6c7e1b9a04");
  const launched = liveThreadShell(ThreadId.make(`mcp:${bareId}`));
  const client: McpInvocationScope = {
    environmentId: EnvironmentId.make("environment:thread-lookup"),
    requestNamespace: "client:thread-lookup",
    thread: undefined,
    client: { sessionId: "thread-lookup", label: "Claude Code", access: "full-access" },
    capabilities: new Set(["orchestration"]),
    issuedAt: 1,
  };
  const service = (
    shells: ReadonlyArray<OrchestrationV2ThreadShell>,
    sent: Ref.Ref<number>,
    overrides: Partial<ThreadManagementService.ThreadManagementService["Service"]> = {},
  ) =>
    layerOrchestratorService.pipe(
      Layer.provide(
        Layer.mergeAll(
          NodeServices.layer,
          NodeCrypto.layer,
          Layer.mock(ThreadManagementService.ThreadManagementService)({
            getThreadShell: (threadId) =>
              Effect.succeed(shells.find((shell) => shell.id === threadId) ?? null),
            sendToThread: () => Ref.update(sent, (count) => count + 1).pipe(Effect.as({} as never)),
            ...overrides,
          }),
          ServerSettings.layerTest(),
          Layer.mock(ProviderRegistry.ProviderRegistry)({ getProviders: Effect.succeed([]) }),
          Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({
            list: () => Effect.succeed([]),
          }),
          Layer.mock(ProjectService.ProjectService)({ getById: () => Effect.succeedNone }),
          Layer.mock(SecretRequests.SecretRequests)({}),
          Layer.mock(RemoteDelegation.RemoteDelegation)({}),
          Layer.mock(ScheduledTaskService.ScheduledTaskService)({}),
        ),
      ),
    );

  it.effect("rejects waiting on the caller's own thread without a shell lookup", () =>
    Effect.gen(function* () {
      const sent = yield* Ref.make(0);
      return yield* Effect.gen(function* () {
        const mcp = yield* OrchestratorMcpService.OrchestratorMcpService;
        const result = yield* mcp
          .waitForThread(
            {
              ...client,
              thread: {
                threadId: launched.id,
                providerSessionId: "provider-session:wait-self",
                providerInstanceId: ProviderInstanceId.make("codex"),
              },
            },
            { threadId: launched.id },
          )
          .pipe(Effect.flip);
        assert.equal(result.code, "invalid_request");
      }).pipe(
        Effect.provide(
          service([], sent, {
            getThreadShell: () => Effect.die("Unexpected shell lookup for the caller"),
            getThreadRecords: () => Effect.succeed(idleThreadProjection(launched)),
            waitForThread: () =>
              Effect.succeed({ threadId: launched.id, run: null, timedOut: false }),
          }),
        ),
      );
    }),
  );
});
