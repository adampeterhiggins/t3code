import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as ServerConfig from "../../config.ts";
import { ScheduledTask, ScheduledTaskError } from "@t3tools/contracts/scheduledTask";
import { type OrchestrationV2ServerCommand } from "@t3tools/contracts/orchestrationV2";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { EnvironmentId, ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";

import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

import * as Layer from "effect/Layer";
import { HandoffImport } from "../../peer/handoff/HandoffImport.ts";
import { ThreadHandoff } from "../../peer/handoff/ThreadHandoff.ts";
import * as Schema from "effect/Schema";

import * as McpSchema from "effect/ai/McpSchema";
import * as McpServer from "effect/ai/McpServer";
import * as Tool from "effect/ai/Tool";

import * as ProviderAdapterRegistry from "../../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ThreadLaunchService from "../../orchestration-v2/ThreadLaunchService.ts";
import * as GitVcsDriver from "../../vcs/GitVcsDriver.ts";
import * as GitWorkflow from "../../git/GitWorkflowService.ts";
import * as ProjectSetupScriptRunner from "../../project/ProjectSetupScriptRunner.ts";
import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import * as ThreadSearch from "../../orchestration-v2/ThreadSearch.ts";

import * as ProjectService from "../../project/ProjectService.ts";
import * as ProviderRegistry from "../../provider/ProviderRegistry.ts";
import * as SecretRequests from "../../secrets/SecretRequests.ts";
import * as CaptainClaims from "../../peer/CaptainClaims.ts";
import * as RemoteDelegation from "../../peer/RemoteDelegation.ts";
import * as ScheduledTaskService from "../../scheduledTasks/ScheduledTaskService.ts";
import * as ThreadTabs from "../../threadTabs/ThreadTabs.ts";
import * as McpContextLinks from "../McpContextLinks.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as McpHttpServer from "../McpHttpServer.ts";
import * as McpInvocationContext from "../McpInvocationContext.ts";

import * as McpToolAccessTestkit from "../McpToolAccess.testkit.ts";

import { ApprovalToolkit } from "./approval/tools.ts";
import { AttachmentToolkit } from "./attachment/tools.ts";
import { DeviceToolkit } from "./device/tools.ts";
import { EnvironmentToolkit } from "./environment/tools.ts";
import { HtmlToolkit } from "./html/tools.ts";
import { IssueLinksToolkit } from "./issueLinks/tools.ts";
import { MessageDraftsToolkit } from "./messageDrafts/tools.ts";
import { OrchestratorToolkit } from "./orchestrator/tools.ts";
import { PreviewToolkit } from "./preview/tools.ts";
import { PreviewControlsToolkit } from "./previewControls/tools.ts";
import { ProjectToolkit } from "./project/tools.ts";
import { PullRequestsToolkit } from "./pullRequests/tools.ts";
import { ThreadToolkit } from "./thread/tools.ts";
import { ThreadDeleteToolkit } from "./threadDelete/tools.ts";
import { WorktreeToolkit } from "./worktree/tools.ts";
import * as PeerForwarding from "../../peer/PeerForwarding.ts";
import * as PeerLinkRequests from "../../peer/PeerLinkRequests.ts";
import * as PeerLinks from "../../peer/PeerLinks.ts";

const layerOrchestratorToolkit = McpHttpServer.layerOrchestratorToolkit.pipe(
  Layer.provide(SqlitePersistence.layerMemory),
  Layer.provide(
    ServerConfig.layerTest(process.cwd(), { prefix: "t3-mcp-fork-" }).pipe(
      Layer.provide(NodeServices.layer),
    ),
  ),
  Layer.provide(Layer.mock(ThreadLaunchService.ThreadLaunchService)({})),
  Layer.provide(Layer.mock(GitVcsDriver.GitVcsDriver)({})),
  Layer.provide(NodeServices.layer),
);

const declaredFailure = (result: McpSchema.CallToolResult) => {
  const text = result.content[0];
  return result.isError === true && text?.type === "text" ? JSON.parse(text.text) : undefined;
};

const decodeThreadSearchResult = Schema.decodeUnknownEffect(
  ThreadToolkit.tools.t3_thread_search.successSchema,
);

// What t3_thread_move reads to land in a worktree; tests that move replace these.
const layerThreadMoveServices = Layer.mergeAll(
  Layer.mock(ProjectService.ProjectService)({}),
  Layer.mock(GitWorkflow.GitWorkflowService)({}),
  Layer.mock(GitVcsDriver.GitVcsDriver)({}),
  FileSystem.layerNoop({}),
  Layer.mock(ProjectSetupScriptRunner.ProjectSetupScriptRunner)({}),
);

const layerThreadToolkitWith = (
  moveServices: Layer.Layer<Layer.Success<typeof layerThreadMoveServices>>,
) =>
  McpHttpServer.layerThreadToolkit.pipe(
    Layer.provide(Layer.mock(ThreadSearch.ThreadSearch)({})),
    Layer.provide(Layer.mock(ScheduledTaskService.ScheduledTaskService)({})),
    Layer.provide(moveServices),
    Layer.provide(
      Layer.mock(ProviderRegistry.ProviderRegistry)({ getProviders: Effect.succeed([]) }),
    ),
    Layer.provide(Layer.mock(PeerForwarding.PeerForwarding)({})),
    Layer.provide(Layer.mock(CaptainClaims.CaptainClaims)({})),
    Layer.provide(Layer.mock(RemoteDelegation.RemoteDelegation)({})),
    Layer.provide(Layer.mock(PeerLinkRequests.PeerLinkRequests)({})),
    Layer.provide(Layer.mock(PeerLinks.PeerLinks)({})),
  );
const layerThreadToolkit = layerThreadToolkitWith(layerThreadMoveServices);

const allToolkits = [
  ApprovalToolkit,
  AttachmentToolkit,
  DeviceToolkit,
  EnvironmentToolkit,
  HtmlToolkit,
  IssueLinksToolkit,
  MessageDraftsToolkit,
  OrchestratorToolkit,
  PreviewToolkit,
  PreviewControlsToolkit,
  ProjectToolkit,
  PullRequestsToolkit,
  ThreadToolkit,
  ThreadDeleteToolkit,
  WorktreeToolkit,
];
const allTools = allToolkits.flatMap((toolkit) => Object.values(toolkit.tools));

// All toolkits share one MCP server, so a duplicate name silently shadows a tool.
it("publishes unique tool names across every toolkit", () => {
  const names = allTools.map((tool) => tool.name);
  expect(names.filter((name, index) => names.indexOf(name) !== index)).toEqual([]);
  expect(names).toEqual(expect.arrayContaining(["link_linear_issue", "t3_draft_create"]));
});

// McpServer refuses to start unless every tool's input schema has an object root.
it("gives every tool an object-rooted input schema", () => {
  const nonObjectTools = allTools
    .filter((tool) => Tool.getJsonSchema(tool).type !== "object")
    .map((tool) => tool.name);
  expect(nonObjectTools).toEqual([]);
});

const threadId = ThreadId.make("mcp-core-thread");
const scope: McpInvocationContext.McpInvocationScope = {
  environmentId: EnvironmentId.make("mcp-core-environment"),
  requestNamespace: "mcp-core-session",
  thread: {
    threadId,
    providerSessionId: "mcp-core-session",
    providerInstanceId: ProviderInstanceId.make("codex"),
  },
  client: undefined,
  issuedAt: 0,
  capabilities: new Set(["orchestration"]),
};
const client = McpSchema.McpServerClient.of({
  clientId: 1,
  protocolVersion: "2025-06-18",
  clientCapabilities: {},
  clientInfo: { name: "mcp-core", version: "1" },
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "mcp-core", version: "1" },
  },
  getClient: Effect.die("unused"),
});

const clientScope = (
  access: McpInvocationContext.McpClientCaller["access"],
): McpInvocationContext.McpInvocationScope => ({
  environmentId: EnvironmentId.make("mcp-core-environment"),
  requestNamespace: "client:session-1",
  thread: undefined,
  client: { sessionId: "session-1", label: "Claude Code", access },
  issuedAt: 0,
  capabilities: new Set(["orchestration", "worktree", "pull-requests", "issues"]),
});

it.effect("search names the calling thread, so an agent can tell its own match apart", () =>
  Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    const search = (invocation: McpInvocationContext.McpInvocationScope) =>
      server
        .callTool({ name: "t3_thread_search", arguments: { query: "release notes" } })
        .pipe(
          Effect.provideService(McpInvocationContext.McpInvocationContext, invocation),
          Effect.provideService(McpSchema.McpServerClient, client),
        );

    const fromThread = yield* search(scope);
    expect(fromThread.structuredContent).toMatchObject({
      currentThreadId: threadId,
      matches: [{ threadId }, { threadId: "earlier-thread" }],
    });

    const fromClient = yield* search(clientScope("auto"));
    expect(fromClient.structuredContent).toMatchObject({ currentThreadId: null });

    // A linked environment on an older version answers without the field.
    const fromOlderPeer = yield* decodeThreadSearchResult({ matches: [] });
    expect(fromOlderPeer).toEqual({ matches: [] });
  }).pipe(
    Effect.provide(
      McpHttpServer.layerThreadToolkit.pipe(
        Layer.provide(layerThreadMoveServices),
        Layer.provide(
          Layer.mock(ProviderRegistry.ProviderRegistry)({ getProviders: Effect.succeed([]) }),
        ),
        Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
        Layer.provide(NodeCrypto.layer),
        Layer.provide(McpToolAccessTestkit.liveThreadsLayer),
        Layer.provide(
          Layer.mock(ThreadSearch.ThreadSearch)({
            searchThreads: () =>
              Effect.succeed({
                matches: [threadId, ThreadId.make("earlier-thread")].map((id) => ({
                  threadId: id,
                  projectId: ProjectId.make("project:mcp-test"),
                  title: "Release notes",
                  source: "title" as const,
                  snippet: "",
                  messageCreatedAt: null,
                })),
              }),
          }),
        ),
        Layer.provide(Layer.mock(ScheduledTaskService.ScheduledTaskService)({})),
        Layer.provide(Layer.mock(PeerForwarding.PeerForwarding)({})),
        Layer.provide(Layer.mock(CaptainClaims.CaptainClaims)({})),
        Layer.provide(Layer.mock(RemoteDelegation.RemoteDelegation)({})),
        Layer.provide(Layer.mock(PeerLinkRequests.PeerLinkRequests)({})),
        Layer.provide(Layer.mock(PeerLinks.PeerLinks)({})),
      ),
    ),
  ),
);

it.effect.each([
  {
    scenario: "explains why a webhook task cannot run manually",
    tasks: [
      {
        ...Schema.decodeSync(ScheduledTask)(scheduledTask("task-webhook", "full-access")),
        schedule: { type: "webhook" as const, signature: null },
      },
    ],
    error: new ScheduledTaskError({
      message: "Webhook tasks run when their URL receives a request.",
      cause: new Error("private-webhook-cause"),
    }),
    code: "orchestration_error",
    message: "Webhook tasks run when their URL receives a request.",
  },
  {
    scenario: "reports a missing task before trying to run it",
    tasks: [],
    error: new ScheduledTaskError({ message: "must not run a missing task" }),
    code: "invalid_request",
    message: "The scheduled task was not found.",
  },
])("run_scheduled_task_now $scenario", ({ tasks, error, code, message }) =>
  Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    const result = yield* server
      .callTool({ name: "run_scheduled_task_now", arguments: { taskId: "task-webhook" } })
      .pipe(
        Effect.provideService(
          McpInvocationContext.McpInvocationContext,
          clientScope("full-access"),
        ),
        Effect.provideService(McpSchema.McpServerClient, client),
      );
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toBeUndefined();
    expect(declaredFailure(result)).toEqual({ _tag: "OrchestratorMcpFailure", code, message });
    expect(JSON.stringify(result)).not.toContain("private-");
  }).pipe(
    Effect.provide(
      McpHttpServer.layerThreadToolkit.pipe(
        Layer.provide(layerThreadMoveServices),
        Layer.provide(
          Layer.mock(ProviderRegistry.ProviderRegistry)({ getProviders: Effect.succeed([]) }),
        ),
        Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
        Layer.provide(NodeCrypto.layer),
        Layer.provide(Layer.mock(ThreadManagement.ThreadManagementService)({})),
        Layer.provide(Layer.mock(ThreadSearch.ThreadSearch)({})),
        Layer.provide(Layer.mock(PeerForwarding.PeerForwarding)({})),
        Layer.provide(Layer.mock(CaptainClaims.CaptainClaims)({})),
        Layer.provide(Layer.mock(RemoteDelegation.RemoteDelegation)({})),
        Layer.provide(Layer.mock(PeerLinkRequests.PeerLinkRequests)({})),
        Layer.provide(Layer.mock(PeerLinks.PeerLinks)({})),
        Layer.provide(
          Layer.mock(ScheduledTaskService.ScheduledTaskService)({
            list: () => Effect.succeed({ tasks }),
            runNow: () => Effect.fail(error),
          }),
        ),
      ),
    ),
  ),
);

it.effect("run_scheduled_task_now reports why a started run failed to dispatch", () =>
  Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    const result = yield* server
      .callTool({ name: "run_scheduled_task_now", arguments: { taskId: "task-full-access" } })
      .pipe(
        Effect.provideService(
          McpInvocationContext.McpInvocationContext,
          clientScope("full-access"),
        ),
        Effect.provideService(McpSchema.McpServerClient, client),
      );
    expect(result.isError).toBe(false);
    expect(result.structuredContent).toMatchObject({
      threadId: null,
      lastRunStatus: "failed",
      lastRunError: "the provider is disabled",
    });
  }).pipe(
    Effect.provide(
      McpHttpServer.layerThreadToolkit.pipe(
        Layer.provide(layerThreadMoveServices),
        Layer.provide(
          Layer.mock(ProviderRegistry.ProviderRegistry)({ getProviders: Effect.succeed([]) }),
        ),
        Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
        Layer.provide(NodeCrypto.layer),
        Layer.provide(Layer.mock(ThreadManagement.ThreadManagementService)({})),
        Layer.provide(Layer.mock(ThreadSearch.ThreadSearch)({})),
        Layer.provide(Layer.mock(PeerForwarding.PeerForwarding)({})),
        Layer.provide(Layer.mock(CaptainClaims.CaptainClaims)({})),
        Layer.provide(Layer.mock(RemoteDelegation.RemoteDelegation)({})),
        Layer.provide(Layer.mock(PeerLinkRequests.PeerLinkRequests)({})),
        Layer.provide(Layer.mock(PeerLinks.PeerLinks)({})),
        Layer.provide(
          Layer.mock(ScheduledTaskService.ScheduledTaskService)({
            list: () =>
              Effect.succeed({ tasks: [scheduledTask("task-full-access", "full-access")] }),
            runNow: () =>
              Effect.succeed({
                threadId: null,
                task: {
                  ...(scheduledTask("task-full-access", "full-access") as object),
                  lastRunStatus: "failed" as const,
                  lastRunError: "the provider is disabled",
                },
              } as never),
          }),
        ),
      ),
    ),
  ),
);

function scheduledTask(id: string, runtimeMode: "auto" | "full-access"): never {
  return {
    id,
    title: id,
    prompt: "Check the build",
    enabled: true,
    projectId: "project-a",
    threadId: null,
    sendMode: "queue",
    schedule: { type: "interval", everyMs: 3_600_000 },
    workspaceStrategy: { type: "worktree", baseRef: "main", startFromOrigin: true },
    modelSelection: { instanceId: "codex", model: "gpt-5" },
    runtimeMode,
    interactionMode: "default",
    createdBy: "user",
    creationSource: "web",
    nextRunAt: null,
    lastRunStatus: "never",
    lastRunAt: null,
    lastRunThreadId: null,
    lastRunError: null,
    runCount: 0,
    createdAt: "2026-10-01T00:00:00.000Z",
    updatedAt: "2026-10-01T00:00:00.000Z",
  } as never;
}

it.effect("a thread's agent opens chat tabs as itself", () => {
  const opened: Array<ThreadTabs.OpenThreadTabInput> = [];
  return Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    const open = (args: Record<string, unknown>) =>
      server
        .callTool({ name: "t3_thread_tab_open", arguments: args })
        .pipe(
          Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
          Effect.provideService(McpSchema.McpServerClient, client),
        );

    const forked = yield* open({ fork: {}, message: "Review the diff" });
    expect(forked.isError).toBe(false);
    expect(opened[0]).toMatchObject({
      fork: { sourceThreadId: threadId },
      message: "Review the diff",
      startedBy: { kind: "thread", threadId },
    });
    expect(forked.structuredContent).toMatchObject({ threadId: opened[0]?.threadId, runId: "run" });
  }).pipe(
    Effect.provide(
      layerThreadToolkit.pipe(
        Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
        Layer.provide(NodeCrypto.layer),
        Layer.provide(
          Layer.mock(ThreadTabs.ThreadTabs)({
            open: (_threadId, input) => {
              opened.push(input);
              return Effect.succeed({
                group: { groupId: threadId, tabs: [] },
                runId: RunId.make("run"),
              });
            },
          }),
        ),
        Layer.provide(
          Layer.mock(ThreadManagement.ThreadManagementService)({
            getThreadShell: (id) => Effect.succeed(McpToolAccessTestkit.liveThreadShell(id)),
            getProjectThreadRecords: () =>
              Effect.succeed({
                thread: McpToolAccessTestkit.liveThreadShell(threadId),
              } as never),
          }),
        ),
      ),
    ),
  );
});

it.effect.each(["full-access", "auto", "plan"] as const)(
  "t3_thread_move requires a full-access/default caller (%s)",
  (mode) => {
    const commands: OrchestrationV2ServerCommand[] = [];
    const shell = McpToolAccessTestkit.liveThreadShell(threadId, {
      runtimeMode: mode === "auto" ? "auto" : "full-access",
      interactionMode: mode === "plan" ? "plan" : "default",
    });
    return Effect.gen(function* () {
      const server = yield* McpServer.McpServer;
      const args = {
        projectId: ProjectId.make("destination"),
        clientRequestId: "move-once",
        continuationPrompt: "Continue there",
      };
      const invoke = () =>
        server
          .callTool({ name: "t3_thread_move", arguments: args })
          .pipe(
            Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
            Effect.provideService(McpSchema.McpServerClient, client),
          );
      const result = yield* invoke();
      if (mode !== "full-access") {
        expect(declaredFailure(result)).toMatchObject({ code: "capability_denied" });
        expect(commands).toHaveLength(0);
      } else {
        expect(result.isError).toBe(false);
        expect(result.structuredContent).toEqual({
          sequence: 7,
          threadId,
          projectId: "destination",
          worktreePath: null,
          branch: null,
          continuationScheduled: true,
        });
        yield* invoke();
        expect(commands).toHaveLength(2);
        expect(commands[0]).toMatchObject({
          type: "thread.project.move",
          threadId,
          projectId: "destination",
          continuationPrompt: "Continue there",
        });
        expect(commands[1]?.commandId).toBe(commands[0]?.commandId);
      }
    }).pipe(
      Effect.provide(
        layerThreadToolkit.pipe(
          Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
          Layer.provide(NodeCrypto.layer),
          Layer.provide(
            Layer.mock(ThreadManagement.ThreadManagementService)({
              getThreadShell: () => Effect.succeed(shell),
              getProjectThreadRecords: () =>
                Effect.succeed(McpToolAccessTestkit.idleThreadProjection(shell)),
              dispatch: (command) => {
                commands.push(command);
                return Effect.succeed({ sequence: 7, storedEvents: [] });
              },
            }),
          ),
        ),
      ),
    );
  },
);

it.effect.each(["existing-worktree", "pull-request", "foreign-worktree"] as const)(
  "t3_thread_move lands in the destination checkout it names (%s)",
  (strategy) => {
    const commands: OrchestrationV2ServerCommand[] = [];
    const setupRuns: string[] = [];
    const shell = McpToolAccessTestkit.liveThreadShell(threadId);
    const destination = ProjectId.make("destination");
    const project = { id: destination, workspaceRoot: "/repo", scripts: [] } as never;
    return Effect.gen(function* () {
      const server = yield* McpServer.McpServer;
      const result = yield* server
        .callTool({
          name: "t3_thread_move",
          arguments: {
            projectId: destination,
            workspaceStrategy:
              strategy === "pull-request"
                ? { type: "pull_request", reference: "https://github.com/owner/repo/pull/12" }
                : {
                    type: "existing_worktree",
                    worktreePath: strategy === "existing-worktree" ? "/repo-wt" : "/elsewhere",
                  },
          },
        })
        .pipe(
          Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
          Effect.provideService(McpSchema.McpServerClient, client),
        );
      if (strategy === "foreign-worktree") {
        expect(declaredFailure(result)).toMatchObject({ code: "invalid_request" });
        expect(commands).toHaveLength(0);
        return;
      }
      const landed =
        strategy === "pull-request"
          ? { worktreePath: "/repo-pr-12", branch: "feature/pr-12" }
          : { worktreePath: "/repo-wt", branch: "existing" };
      expect(result.structuredContent).toMatchObject({ projectId: destination, ...landed });
      expect(commands).toEqual([
        expect.objectContaining({ type: "thread.project.move", projectId: destination, ...landed }),
      ]);
      // Only a worktree the move created gets the project's setup script.
      expect(setupRuns).toEqual(strategy === "pull-request" ? ["/repo-pr-12"] : []);
    }).pipe(
      Effect.provide(
        layerThreadToolkitWith(
          Layer.mergeAll(
            Layer.mock(ProjectService.ProjectService)({
              getById: () => Effect.succeedSome(project),
            }),
            Layer.mock(GitWorkflow.GitWorkflowService)({
              localStatus: () => Effect.succeed({ refName: "existing" } as never),
              preparePullRequestThread: () =>
                Effect.succeed({
                  branch: "feature/pr-12",
                  worktreePath: "/repo-pr-12",
                } as never),
            }),
            Layer.mock(GitVcsDriver.GitVcsDriver)({
              listWorktreePaths: () => Effect.succeed(["/repo", "/repo-wt"]),
              findWorktreePath: (_, candidate) =>
                Effect.succeed(candidate === "/repo-wt" ? candidate : null),
            }),
            FileSystem.layerNoop({
              realPath: (path) => Effect.succeed(path),
            }),
            Layer.mock(ProjectSetupScriptRunner.ProjectSetupScriptRunner)({
              runForThread: (input) => {
                setupRuns.push(input.worktreePath);
                return Effect.succeed({ status: "no-script" } as never);
              },
            }),
          ),
        ).pipe(
          Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
          Layer.provide(NodeCrypto.layer),
          Layer.provide(
            Layer.mock(ThreadManagement.ThreadManagementService)({
              getThreadShell: () => Effect.succeed(shell),
              getProjectThreadRecords: () =>
                Effect.succeed(McpToolAccessTestkit.idleThreadProjection(shell)),
              dispatch: (command) => {
                commands.push(command);
                return Effect.succeed({ sequence: 7, storedEvents: [] });
              },
            }),
          ),
        ),
      ),
    );
  },
);

it.effect(
  "t3_thread_list settled:false with an empty statuses list lists the unsettled threads",
  () => {
    const unsettled = McpToolAccessTestkit.liveThreadShell(ThreadId.make("unsettled-thread"));
    const settled = {
      ...McpToolAccessTestkit.liveThreadShell(ThreadId.make("settled-thread")),
      settledOverride: "settled",
    } as const;
    return Effect.gen(function* () {
      const server = yield* McpServer.McpServer;
      const result = yield* server
        .callTool({
          name: "t3_thread_list",
          arguments: { projectId: unsettled.projectId, settled: false, statuses: [] },
        })
        .pipe(
          Effect.provideService(
            McpInvocationContext.McpInvocationContext,
            clientScope("full-access"),
          ),
          Effect.provideService(McpSchema.McpServerClient, client),
        );
      expect(result.isError).toBe(false);
      expect(result.structuredContent).toMatchObject({
        threads: [{ threadId: unsettled.id, settled: false }],
        total: 1,
      });
    }).pipe(
      Effect.provide(
        layerOrchestratorToolkit.pipe(
          Layer.provide(SqlitePersistence.layerMemory),
          Layer.provide(Layer.mock(McpContextLinks.McpContextLinks)({})),
          Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
          Layer.provide(NodeCrypto.layer),
          Layer.provide(
            Layer.mock(ThreadManagement.ThreadManagementService)({
              listProjectThreads: () => Effect.succeed([unsettled, settled]),
              readShellSnapshot: () =>
                Effect.succeed(Effect.succeed({ threads: [unsettled, settled] } as never)),
            }),
          ),
          Layer.provide(ServerSettings.layerTest()),
          Layer.provide(Layer.mock(ProviderRegistry.ProviderRegistry)({})),
          Layer.provide(Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({})),
          Layer.provide(Layer.mock(ScheduledTaskService.ScheduledTaskService)({})),
          Layer.provide(
            Layer.mock(ProjectService.ProjectService)({
              getById: (projectId) =>
                Effect.succeedSome({
                  id: projectId,
                  title: "MCP test",
                  workspaceRoot: "/repo",
                  defaultModelSelection: null,
                  scripts: [],
                  createdAt: "2026-10-18T00:00:00.000Z",
                  updatedAt: "2026-10-18T00:00:00.000Z",
                  deletedAt: null,
                }),
            }),
          ),
          Layer.provide(Layer.mock(SecretRequests.SecretRequests)({})),
          Layer.provide(Layer.mock(PeerForwarding.PeerForwarding)({})),
          Layer.provide(Layer.mock(PeerLinkRequests.PeerLinkRequests)({})),
          Layer.provide(Layer.mock(PeerLinks.PeerLinks)({})),
          Layer.provide(
            Layer.mergeAll(
              Layer.mock(RemoteDelegation.RemoteDelegation)({}),
              Layer.mock(HandoffImport)({}),
              Layer.mock(ThreadHandoff)({}),
            ),
          ),
        ),
      ),
    );
  },
);
