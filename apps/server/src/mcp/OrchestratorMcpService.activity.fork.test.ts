import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerConfig from "../config.ts";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import * as Deferred from "effect/Deferred";
import { MessageId } from "@t3tools/contracts/baseSchemas";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  EnvironmentId,
  NodeId,
  ProjectId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import {
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";

import * as TestClock from "effect/testing/TestClock";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { expect, it } from "vite-plus/test";

import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as SecretRequests from "../secrets/SecretRequests.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as RemoteDelegation from "../peer/RemoteDelegation.ts";

import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import type * as McpInvocationContext from "./McpInvocationContext.ts";
import * as OrchestratorMcpService from "./OrchestratorMcpService.ts";

const codexDriver = ProviderDriverKind.make("codex");
const childRunId = RunId.make("run-mcp-child");

const layerOrchestratorService = OrchestratorMcpService.layer.pipe(
  Layer.provide(SqlitePersistence.layerMemory),
  Layer.provide(
    ServerConfig.layerTest(process.cwd(), { prefix: "t3-mcp-test-" }).pipe(
      Layer.provide(NodeServices.layer),
    ),
  ),
  Layer.provide(Layer.mock(GitVcsDriver.GitVcsDriver)({})),
  Layer.provide(NodeServices.layer),
);

const environmentId = EnvironmentId.make("environment-mcp-orchestrator-detail");
const projectId = ProjectId.make("project-mcp-orchestrator-detail");
const parentThreadId = ThreadId.make("thread-mcp-orchestrator-parent");
const childThreadId = ThreadId.make("thread-mcp-orchestrator-child");
const activeRunId = RunId.make("run-mcp-active");
const taskId = NodeId.make("node-mcp-task-1");
const now = DateTime.makeUnsafe("2026-08-04T12:00:00.000Z");

const customCodexInstanceId = ProviderInstanceId.make("codex-custom-workspace");
const parentInstanceId = ProviderInstanceId.make("codex");

const makeScope = (): McpInvocationContext.McpInvocationScope => ({
  environmentId,
  requestNamespace: "provider-session-mcp-orchestrator-detail",
  thread: {
    threadId: parentThreadId,
    providerSessionId: "provider-session-mcp-orchestrator-detail",
    providerInstanceId: parentInstanceId,
  },
  client: undefined,
  capabilities: new Set(["orchestration"]),
  issuedAt: 1,
});

function baseThread(input: {
  readonly threadId: ThreadId;
  readonly title: string;
  readonly instanceId: ProviderInstanceId;
  readonly model: string;
}) {
  return {
    id: input.threadId,
    projectId,
    title: input.title,
    createdBy: "user" as const,
    creationSource: "mcp" as const,
    modelSelection: {
      instanceId: input.instanceId,
      model: input.model,
    },
    runtimeMode: "full-access" as const,
    interactionMode: "default" as const,
    branch: null,
    worktreePath: null,
    lineage: {
      parentThreadId: null,
      relationshipToParent: null,
      rootThreadId: input.threadId,
    },
    archivedAt: null,
    deletedAt: null,
    providerInstanceId: input.instanceId,
    createdAt: now,
    updatedAt: now,
  };
}

function makeRun(input: {
  readonly id: RunId;
  readonly ordinal: number;
  readonly status: "running" | "waiting" | "cancelled" | "queued" | "completed" | "failed";
  readonly instanceId?: ProviderInstanceId;
}) {
  return {
    id: input.id,
    ordinal: input.ordinal,
    status: input.status,
    modelSelection: {
      instanceId: input.instanceId ?? parentInstanceId,
      model: "gpt-5.4",
    },
    providerInstanceId: input.instanceId ?? parentInstanceId,
    requestedAt: now,
    startedAt: input.status === "cancelled" || input.status === "queued" ? null : now,
    completedAt: input.status === "cancelled" || input.status === "completed" ? now : null,
  };
}

it("readThread includes completed user input answers in activity text", async () => {
  const requestId = "request-mcp-user-input";
  const questions = [
    {
      id: "choice",
      header: "Choice",
      question: "Choose a color",
      options: [{ label: "Blue", description: "Use blue" }],
    },
  ];
  const attachment = {
    type: "file",
    id: "attachment-mcp-user-input",
    name: "notes.txt",
    mimeType: "text/plain",
    sizeBytes: 12,
    source: { _tag: "pasted-text" },
  };
  const projection = {
    thread: baseThread({
      threadId: parentThreadId,
      title: "Parent",
      instanceId: parentInstanceId,
      model: "gpt-5.4",
    }),
    runs: [makeRun({ id: activeRunId, ordinal: 1, status: "completed" })],
    visibleTurnItems: [],
    providerTurns: [],
    runtimeRequests: [],
    messages: [],
    contextTransfers: [],
    subagents: [],
    updatedAt: now,
  } as unknown as OrchestrationV2ThreadProjection;
  const pendingItemId = TurnItemId.make("turn-item-mcp-user-input-pending");
  const completedItemId = TurnItemId.make("turn-item-mcp-user-input-completed");
  const emptyAttachmentsItemId = TurnItemId.make("turn-item-mcp-user-input-empty-attachments");
  const item = (itemId: TurnItemId, questionAnswer?: unknown) => ({
    position: itemId === pendingItemId ? 0 : itemId === completedItemId ? 1 : 2,
    visibility: "visible",
    sourceThreadId: parentThreadId,
    sourceItemId: itemId,
    item: {
      type: "user_input_request",
      runId: activeRunId,
      status: questionAnswer === undefined ? "waiting" : "completed",
      title: "User input",
      requestId,
      questions,
      ...(questionAnswer === undefined ? {} : { questionAnswer }),
      updatedAt: now,
    },
  });
  const rows = [
    item(pendingItemId),
    item(completedItemId, {
      requestId,
      answers: { choice: "blue" },
      attachmentsByQuestionId: { choice: [attachment] },
      questionTextById: { choice: "Choose a color" },
    }),
    item(emptyAttachmentsItemId, {
      requestId,
      answers: { choice: "red" },
      attachmentsByQuestionId: {},
    }),
  ];
  const layer = layerOrchestratorService.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(ThreadManagementService.ThreadManagementService)({
          getTimelinePage: (_threadId, options) => {
            const filtered = rows.filter(
              (row) =>
                (options.itemId === undefined || row.sourceItemId === options.itemId) &&
                row.position > (options.afterPosition ?? -1) &&
                row.position < (options.beforePosition ?? Number.POSITIVE_INFINITY),
            );
            return Effect.succeed({
              items: filtered.slice(
                0,
                options.limit,
              ) as unknown as OrchestrationV2ThreadProjection["visibleTurnItems"],
              totalItems: rows.length,
              hasMore: false,
              hasEarlier: false,
            });
          },
          getThreadRecords: () => Effect.succeed(projection),
          getProjectThreadRecords: () => Effect.succeed(projection),
          getRunCount: () => Effect.succeed(projection.runs.length),
          getThreadShell: () =>
            Effect.succeed(projection.thread as unknown as OrchestrationV2ThreadShell),
        } satisfies Partial<ThreadManagementService.ThreadManagementService["Service"]>),
        ServerSettings.layerTest(),
        Layer.mock(ThreadLaunchService.ThreadLaunchService)({}),
        Layer.mock(ProviderRegistry.ProviderRegistry)({ getProviders: Effect.succeed([]) }),
        Layer.mock(ProjectService.ProjectService)({}),
        Layer.mock(SecretRequests.SecretRequests)({}),
        Layer.mock(RemoteDelegation.RemoteDelegation)({}),
        Layer.mock(ScheduledTaskService.ScheduledTaskService)({
          list: () => Effect.succeed({ tasks: [] }),
        } satisfies Partial<ScheduledTaskService.ScheduledTaskService["Service"]>),
        Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({
          list: () => Effect.succeed([]),
        } satisfies Partial<ProviderAdapterRegistry.ProviderAdapterRegistryV2["Service"]>),
        NodeCrypto.layer,
      ),
    ),
  );

  await Effect.gen(function* () {
    const service = yield* OrchestratorMcpService.OrchestratorMcpService;
    const pending = yield* service.readThread(makeScope(), {
      threadId: parentThreadId,
      view: "activity",
      itemId: pendingItemId,
      maxCharsPerItem: 5_000,
    });
    expect(pending.items[0]?.text).toBe(JSON.stringify(questions));

    const completed = yield* service.readThread(makeScope(), {
      threadId: parentThreadId,
      view: "activity",
      itemId: completedItemId,
      maxCharsPerItem: 5_000,
    });
    const answer = JSON.parse(completed.items[0]?.text ?? "{}");
    // Answers lead so a truncated first page still shows them.
    expect(Object.keys(answer)[0]).toBe("answers");
    expect(answer).toEqual({
      answers: { choice: "blue" },
      attachmentsByQuestionId: {
        choice: [
          {
            type: "file",
            id: attachment.id,
            name: attachment.name,
            mimeType: attachment.mimeType,
            sizeBytes: attachment.sizeBytes,
          },
        ],
      },
      questions,
    });

    const emptyAttachments = yield* service.readThread(makeScope(), {
      threadId: parentThreadId,
      view: "activity",
      itemId: emptyAttachmentsItemId,
      maxCharsPerItem: 5_000,
    });
    expect(JSON.parse(emptyAttachments.items[0]?.text ?? "{}")).toEqual({
      answers: { choice: "red" },
      questions,
    });
  }).pipe(Effect.provide(layer), Effect.runPromise);
});

it("readThread does not attribute the /compact T3 Code sends before a stale send to the user", async () => {
  const compactRunId = RunId.make("run-mcp-compact-on-return");
  const sendRunId = RunId.make("run-mcp-held-send");
  const compactMessageId = MessageId.make("message-mcp-compact-on-return");
  const sendMessageId = MessageId.make("message-mcp-held-send");
  const projection = {
    thread: baseThread({
      threadId: parentThreadId,
      title: "Parent",
      instanceId: parentInstanceId,
      model: "gpt-5.4",
    }),
    runs: [
      makeRun({ id: compactRunId, ordinal: 1, status: "completed" }),
      makeRun({ id: sendRunId, ordinal: 2, status: "completed" }),
    ],
    visibleTurnItems: [],
    providerTurns: [],
    runtimeRequests: [],
    messages: [
      {
        id: compactMessageId,
        threadId: parentThreadId,
        runId: compactRunId,
        role: "user",
        text: "/compact",
        attachments: [],
        createdBy: "user",
        creationSource: "web",
        idleCompaction: "onReturn",
      },
      {
        id: sendMessageId,
        threadId: parentThreadId,
        runId: sendRunId,
        role: "user",
        text: "use webgpu",
        attachments: [],
        createdBy: "user",
        creationSource: "web",
      },
    ],
    contextTransfers: [],
    subagents: [],
    updatedAt: now,
  } as unknown as OrchestrationV2ThreadProjection;
  const userRow = (position: number, runId: RunId, messageId: MessageId, text: string) => ({
    position,
    visibility: "visible",
    sourceThreadId: parentThreadId,
    sourceItemId: TurnItemId.make(`turn-item-mcp-user-${position}`),
    item: {
      type: "user_message",
      runId,
      messageId,
      status: "completed",
      title: null,
      text,
      attachments: [],
      updatedAt: now,
    },
  });
  const rows = [
    userRow(0, compactRunId, compactMessageId, "/compact"),
    {
      position: 1,
      visibility: "visible",
      sourceThreadId: parentThreadId,
      sourceItemId: TurnItemId.make("turn-item-mcp-compaction"),
      item: {
        type: "compaction",
        runId: compactRunId,
        status: "completed",
        title: null,
        summary: "Context compacted",
        updatedAt: now,
      },
    },
    userRow(2, sendRunId, sendMessageId, "use webgpu"),
  ];

  const layer = layerOrchestratorService.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(ThreadManagementService.ThreadManagementService)({
          getTimelinePage: () =>
            Effect.succeed({
              items: rows as unknown as OrchestrationV2ThreadProjection["visibleTurnItems"],
              totalItems: rows.length,
              hasMore: false,
              hasEarlier: false,
            }),
          getThreadRecords: () => Effect.succeed(projection),
          getProjectThreadRecords: () => Effect.succeed(projection),
          getRunCount: () => Effect.succeed(projection.runs.length),
          getThreadShell: () =>
            Effect.succeed(projection.thread as unknown as OrchestrationV2ThreadShell),
        } satisfies Partial<ThreadManagementService.ThreadManagementService["Service"]>),
        ServerSettings.layerTest(),
        Layer.mock(ProviderRegistry.ProviderRegistry)({
          getProviders: Effect.succeed([]),
        } satisfies Partial<ProviderRegistry.ProviderRegistry["Service"]>),
        Layer.mock(ProjectService.ProjectService)({}),
        Layer.mock(ThreadLaunchService.ThreadLaunchService)({}),
        Layer.mock(SecretRequests.SecretRequests)({}),
        Layer.mock(RemoteDelegation.RemoteDelegation)({}),
        Layer.mock(ScheduledTaskService.ScheduledTaskService)({
          list: () => Effect.succeed({ tasks: [] }),
        } satisfies Partial<ScheduledTaskService.ScheduledTaskService["Service"]>),
        Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({
          list: () => Effect.succeed([]),
        } satisfies Partial<ProviderAdapterRegistry.ProviderAdapterRegistryV2["Service"]>),
        NodeCrypto.layer,
      ),
    ),
  );

  await Effect.gen(function* () {
    const service = yield* OrchestratorMcpService.OrchestratorMcpService;
    for (const view of ["activity", "messages"] as const) {
      const result = yield* service.readThread(makeScope(), { threadId: parentThreadId, view });
      const fromUser = result.items.filter(
        (item) => item.type === "user_message" && item.createdBy === "user",
      );
      expect(fromUser.map((item) => item.text)).toEqual(["use webgpu"]);
    }
  }).pipe(Effect.provide(layer), Effect.runPromise);
});

it("taskStatus returns task.providerInstanceId rather than the driver kind", async () => {
  const parentProjection = {
    thread: baseThread({
      threadId: parentThreadId,
      title: "Parent",
      instanceId: parentInstanceId,
      model: "gpt-5.4",
    }),
    runs: [makeRun({ id: activeRunId, ordinal: 1, status: "running" })],
    visibleTurnItems: [],
    providerTurns: [],
    runtimeRequests: [],
    messages: [],
    contextTransfers: [],
    subagents: [
      {
        id: taskId,
        threadId: parentThreadId,
        runId: activeRunId,
        parentNodeId: NodeId.make("node-parent"),
        origin: "app_owned",
        createdBy: "agent",
        driver: codexDriver,
        providerInstanceId: customCodexInstanceId,
        providerThreadId: null,
        childThreadId,
        nativeTaskRef: null,
        prompt: "Inspect the custom instance.",
        title: null,
        model: "gpt-5.4",
        status: "running",
        result: null,
        startedAt: now,
        completedAt: null,
        updatedAt: now,
      },
    ],
    updatedAt: now,
  } as unknown as OrchestrationV2ThreadProjection;

  const childProjection = {
    thread: {
      ...baseThread({
        threadId: childThreadId,
        title: "Child",
        instanceId: customCodexInstanceId,
        model: "gpt-5.4",
      }),
      lineage: {
        parentThreadId,
        relationshipToParent: "subagent",
        rootThreadId: parentThreadId,
      },
      createdBy: "agent",
    },
    runs: [
      makeRun({
        id: childRunId,
        ordinal: 1,
        status: "running",
        instanceId: customCodexInstanceId,
      }),
    ],
    visibleTurnItems: [],
    providerTurns: [],
    runtimeRequests: [],
    messages: [],
    contextTransfers: [
      {
        type: "subagent_spawn",
        sourceThreadId: parentThreadId,
        targetThreadId: childThreadId,
        targetRunId: childRunId,
      },
    ],
    subagents: [],
    providerThreads: [],
    updatedAt: now,
  } as unknown as OrchestrationV2ThreadProjection;

  const layer = layerOrchestratorService.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(ThreadManagementService.ThreadManagementService)({
          getTimelinePage: () =>
            Effect.succeed({ items: [], totalItems: 0, hasMore: false, hasEarlier: false }),
          getThreadRecords: (threadId) => {
            if (threadId === parentThreadId) return Effect.succeed(parentProjection);
            if (threadId === childThreadId) return Effect.succeed(childProjection);
            return Effect.die(`unexpected thread ${threadId}`);
          },
          delegatedWaitState: (_, { subagents }) =>
            Effect.succeed({ limitedRunIds: new Set(), subagents }),
        } satisfies Partial<ThreadManagementService.ThreadManagementService["Service"]>),
        ServerSettings.layerTest(),
        Layer.mock(ThreadLaunchService.ThreadLaunchService)({}),
        Layer.mock(ProviderRegistry.ProviderRegistry)({
          getProviders: Effect.succeed([]),
        } satisfies Partial<ProviderRegistry.ProviderRegistry["Service"]>),
        Layer.mock(ProjectService.ProjectService)({}),
        Layer.mock(SecretRequests.SecretRequests)({}),
        Layer.mock(RemoteDelegation.RemoteDelegation)({}),
        Layer.mock(ScheduledTaskService.ScheduledTaskService)({
          list: () => Effect.succeed({ tasks: [] }),
        } satisfies Partial<ScheduledTaskService.ScheduledTaskService["Service"]>),
        Layer.mock(ThreadLaunchService.ThreadLaunchService)({}),
        Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({
          list: () => Effect.succeed([]),
        } satisfies Partial<ProviderAdapterRegistry.ProviderAdapterRegistryV2["Service"]>),
        NodeCrypto.layer,
      ),
    ),
  );

  await Effect.gen(function* () {
    const service = yield* OrchestratorMcpService.OrchestratorMcpService;
    const result = yield* service.taskStatus(makeScope(), taskId);
    expect(result.providerInstanceId).toBe(customCodexInstanceId);
    expect(result.providerInstanceId).not.toBe(ProviderInstanceId.make(String(codexDriver)));
    expect(result.status).toBe("running");
    expect(result.taskId).toBe(taskId);
    expect(result.childThreadId).toBe(childThreadId);
  }).pipe(Effect.provide(layer), Effect.runPromise);
});

it("requestSecret closes its card when the call is aborted while the card is being recorded", async () => {
  const statuses: Array<string> = [];
  const projection = () =>
    ({
      thread: baseThread({
        threadId: parentThreadId,
        title: "Parent",
        instanceId: parentInstanceId,
        model: "gpt-5.4",
      }),
      runs: [
        { ...makeRun({ id: activeRunId, ordinal: 1, status: "running" }), rootNodeId: taskId },
      ],
      visibleTurnItems: [],
      turnItems: [],
      providerTurns: [],
      runtimeRequests: [],
      messages: [],
      contextTransfers: [],
      subagents: [],
      updatedAt: now,
    }) as unknown as OrchestrationV2ThreadProjection;

  await Effect.gen(function* () {
    const recorded = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    const layer = layerOrchestratorService.pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.mock(ThreadManagementService.ThreadManagementService)({
            getThreadRecords: () => Effect.sync(projection),
            getThreadShell: () =>
              Effect.sync(() => projection().thread as unknown as OrchestrationV2ThreadShell),
            // The pending card is stored before the dispatch returns to the caller.
            dispatch: (command) =>
              Effect.gen(function* () {
                if (command.type !== "secret_request.record") return {} as never;
                statuses.push(command.secretStatus);
                if (command.secretStatus === "pending") {
                  yield* Deferred.succeed(recorded, undefined);
                  yield* Deferred.await(release);
                }
                return {} as never;
              }),
          } satisfies Partial<ThreadManagementService.ThreadManagementService["Service"]>),
          ServerSettings.layerTest(),
          Layer.mock(ProviderRegistry.ProviderRegistry)({
            getProviders: Effect.succeed([]),
          } satisfies Partial<ProviderRegistry.ProviderRegistry["Service"]>),
          Layer.mock(ProjectService.ProjectService)({}),
          Layer.mock(SecretRequests.SecretRequests)({}),
          Layer.mock(RemoteDelegation.RemoteDelegation)({}),
          Layer.mock(ScheduledTaskService.ScheduledTaskService)({}),
          Layer.mock(ThreadLaunchService.ThreadLaunchService)({}),
          Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({}),
          NodeCrypto.layer,
        ),
      ),
    );
    yield* Effect.gen(function* () {
      const service = yield* OrchestratorMcpService.OrchestratorMcpService;
      const request = yield* service
        .requestSecret(makeScope(), {
          label: "Staging password",
          reason: "Signs in the QA account.",
        })
        .pipe(Effect.forkChild({ startImmediately: true }));
      yield* Deferred.await(recorded);
      const abort = yield* Fiber.interrupt(request).pipe(
        Effect.forkChild({ startImmediately: true }),
      );
      yield* Deferred.succeed(release, undefined);
      yield* Fiber.join(abort);
    }).pipe(Effect.provide(Layer.merge(layer, TestClock.layer())));
  }).pipe(Effect.runPromise);

  expect(statuses).toEqual(["pending", "cancelled"]);
});
