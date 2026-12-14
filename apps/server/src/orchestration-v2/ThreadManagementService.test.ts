import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { expect, it } from "@effect/vitest";
import {
  CommandId,
  EnvironmentId,
  EventId,
  MessageId,
  NodeId,
  type OrchestrationV2Command,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2Run,
  type OrchestrationV2StoredEvent,
  type OrchestrationV2Subagent,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2ThreadShell,
  type OrchestrationV2TurnItem,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { AgentScope } from "@t3tools/shared/AgentScope";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import {
  ThreadWorktreeRestore,
  WorktreeRecreateError,
} from "../workspace/restoreMissingWorktree.ts";
import { CodexProviderCapabilitiesV2 } from "./Adapters/CodexAdapterV2.ts";
import * as CommandOutputHub from "./CommandOutputHub.ts";
import * as CommandReceiptStore from "./CommandReceiptStore.ts";
import { DispatchModeLimit, type DispatchModeRefusal } from "./DispatchModeLimit.ts";
import * as EventSink from "./EventSink.ts";
import * as LegacyV1ThreadImporter from "./legacy/LegacyV1ThreadImporter.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderSessionManager from "./ProviderSessionManager.ts";
import * as ProviderReplayHarness from "./testkit/ProviderReplayHarness.ts";
import * as ThreadCommandExecutor from "./ThreadCommandExecutor.ts";
import * as ThreadManagementService from "./ThreadManagementService.ts";

const driver = ProviderDriverKind.make("codex");
const codexInstanceId = ProviderInstanceId.make("codex");
const modelSelection = { instanceId: codexInstanceId, model: "gpt-5.4" };

const makeStubAdapter = (
  instanceId: ProviderInstanceId,
): ProviderAdapter.ProviderAdapterV2["Service"] => ({
  instanceId,
  driver,
  getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
  openSession: () => Effect.die("ThreadManagementService test does not execute provider turns"),
});

const makeLayer = (options?: {
  readonly settings?: Parameters<typeof ServerSettings.layerTest>[0];
  readonly adapters?: ReadonlyArray<ProviderAdapter.ProviderAdapterV2["Service"]>;
  readonly worktreeRestore?: Layer.Layer<ThreadWorktreeRestore>;
  readonly agentScope?: Layer.Layer<never>;
  readonly runEffectWorker?: boolean;
}) => {
  const layerDb = SqlitePersistence.layerMemory;
  const layerSettings = ServerSettings.layerTest(options?.settings);
  const layerCore = ProviderReplayHarness.layerWithRegistry(
    { name: "thread-management-test" },
    ProviderAdapterRegistry.layerFromAdapters(
      options?.adapters ?? [makeStubAdapter(codexInstanceId)],
    ),
    {
      databaseLayer: layerDb,
      runEffectWorker: options?.runEffectWorker ?? false,
      ...(options?.settings === undefined ? {} : { settings: options.settings }),
    },
  );
  const layerReceipts = CommandReceiptStore.layer.pipe(Layer.provide(layerDb));
  const layerMgmt = Layer.fresh(ThreadManagementService.layerWithLegacyImporter).pipe(
    Layer.provide(
      options?.worktreeRestore === undefined
        ? Layer.mergeAll(layerCore, layerReceipts, layerSettings)
        : Layer.mergeAll(
            layerCore,
            layerReceipts,
            layerSettings,
            LegacyV1ThreadImporter.layer.pipe(Layer.provide(Layer.mergeAll(layerCore, layerDb))),
            options.worktreeRestore,
          ),
    ),
  );
  const base = Layer.mergeAll(layerCore, layerReceipts, layerSettings, layerMgmt).pipe(
    Layer.provideMerge(NodeCrypto.layer),
  );
  return options?.agentScope === undefined ? base : base.pipe(Layer.provide(options.agentScope));
};

it("stamps authoritative provenance on commands that create threads or messages", () => {
  const command: OrchestrationV2Command = {
    type: "thread.create",
    createdBy: "agent",
    creationSource: "mcp",
    commandId: CommandId.make("command:thread-management:create"),
    threadId: ThreadId.make("thread:thread-management:create"),
    projectId: ProjectId.make("project:thread-management"),
    title: "Thread management",
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    linkOrigin: { sessionId: "forged", label: "Somewhere else" },
    delegatedFrom: {
      environmentId: EnvironmentId.make("environment:elsewhere"),
      threadId: ThreadId.make("thread:elsewhere"),
      title: "Somewhere else",
    },
    initialMessage: {
      messageId: MessageId.make("message:thread-management:forged"),
      text: "Forged",
      attachments: [],
    },
    workflowRun: {
      environmentId: EnvironmentId.make("environment:elsewhere"),
      runId: "run-1",
      workflow: "fix",
      step: "write",
    },
  };

  const stamped = ThreadManagementService.withCreationProvenance(command, {
    createdBy: "user",
    creationSource: "web",
  });
  expect(stamped).toMatchObject({ createdBy: "user", creationSource: "web" });
  expect(stamped).not.toHaveProperty("linkOrigin");
  expect(stamped).not.toHaveProperty("delegatedFrom");
  expect(stamped).not.toHaveProperty("initialMessage");
  expect(stamped).not.toHaveProperty("workflowRun");
});

it.effect(
  "refuses continuation dispatch on a project-disabled instance but allows replaying an accepted command",
  () => {
    const projectId = ProjectId.make("project:thread-management:chokepoint");
    const threadId = ThreadId.make("thread:thread-management:chokepoint");
    const instanceId = ProviderInstanceId.make("codex_work");
    const layer = makeLayer({
      adapters: [makeStubAdapter(instanceId)],
      settings: {
        providerInstances: { [instanceId]: { driver: "codex", enabled: true } },
        projectSettingsOverrides: {
          [projectId]: { providerInstances: { [instanceId]: { enabled: false } } },
        },
      },
    });

    return Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const receipts = yield* CommandReceiptStore.CommandReceiptStoreV2;
      const threads = yield* ThreadManagementService.ThreadManagementService;

      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("command:chokepoint:create"),
        threadId,
        projectId,
        title: "Chokepoint",
        modelSelection: { instanceId, model: "gpt-5.4" },
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "web",
      });

      const error = yield* Effect.flip(
        threads.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("command:chokepoint:disabled"),
          threadId,
          messageId: MessageId.make("message:chokepoint:disabled"),
          text: "Background task completed.",
          attachments: [],
          dispatchMode: { type: "queue_after_active" },
          createdBy: "agent",
          creationSource: "server",
        }),
      );
      expect(error).toBeInstanceOf(
        ThreadManagementService.ThreadManagementProviderInstanceDisabledError,
      );
      expect(error).toMatchObject({ projectId, instanceId });
      expect((yield* orchestrator.getThreadProjection(threadId)).runs).toHaveLength(0);

      const replayCommandId = CommandId.make("command:chokepoint:replay");
      yield* receipts.insertIfAbsent({
        commandId: replayCommandId,
        threadId,
        commandType: "message.dispatch",
        acceptedAt: yield* DateTime.now,
        resultSequence: 1,
        status: "accepted",
        error: null,
      });

      yield* threads.dispatch({
        type: "message.dispatch",
        commandId: replayCommandId,
        threadId,
        messageId: MessageId.make("message:chokepoint:replay"),
        text: "Replay accepted.",
        attachments: [],
        dispatchMode: { type: "queue_after_active" },
        createdBy: "agent",
        creationSource: "server",
      });
    }).pipe(Effect.provide(layer));
  },
);

it.effect.each([
  { label: "fails a send that starts a turn", running: false },
  { label: "still steers a running turn", running: true },
])("sendToThread with an unrecoverable missing worktree $label", ({ running }) => {
  const projectId = ProjectId.make(`project:worktree-gone:${running}`);
  const threadId = ThreadId.make(`thread:worktree-gone:${running}`);
  const layer = makeLayer({
    worktreeRestore: Layer.succeed(ThreadWorktreeRestore, {
      markSetupPending: () => Effect.void,
      pendingSetup: () => Effect.undefined,
      setupDone: () => Effect.void,
      runSetupOnce: (_worktreePath, setup) => setup,
      restoreLeased: () => Effect.void,
      restore: () =>
        Effect.fail(
          new WorktreeRecreateError({
            worktreePath: "/worktrees/gone",
            branch: "t3/gone",
            cause: new Error("branch_checked_out_in_worktree"),
          }),
        ),
    }),
  });

  return Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const eventSink = yield* EventSink.EventSinkV2;
    const threads = yield* ThreadManagementService.ThreadManagementService;

    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make(`${threadId}:create`),
      threadId,
      projectId,
      title: "Missing worktree",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: "t3/gone",
      worktreePath: "/worktrees/gone",
      createdBy: "user",
      creationSource: "web",
    });

    if (running) {
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`${threadId}:first`),
        threadId,
        messageId: MessageId.make(`${threadId}:first`),
        text: "Running turn",
        attachments: [],
        dispatchMode: { type: "start_immediately" },
        createdBy: "user",
        creationSource: "web",
      });
      const projection = yield* orchestrator.getThreadProjection(threadId);
      const run = projection.runs[0]!;
      const now = yield* DateTime.now;
      const providerThreadId = run.providerThreadId ?? ProviderThreadId.make(`${threadId}:pt`);
      yield* eventSink.write({
        events: [
          {
            id: EventId.make(`${threadId}:run-running`),
            type: "run.updated",
            threadId,
            runId: run.id,
            occurredAt: now,
            payload: { ...run, status: "running", startedAt: now },
          },
          {
            id: EventId.make(`${threadId}:turn-running`),
            type: "provider-turn.updated",
            threadId,
            runId: run.id,
            occurredAt: now,
            payload: {
              id: ProviderTurnId.make(`${threadId}:turn`),
              providerThreadId,
              nodeId: run.rootNodeId!,
              runAttemptId: run.activeAttemptId,
              nativeTurnRef: null,
              ordinal: 1,
              status: "running",
              startedAt: now,
              completedAt: null,
            },
          },
        ],
      });
    }

    const result = yield* Effect.result(
      threads.sendToThread({
        projectId,
        threadId,
        commandId: CommandId.make(`${threadId}:send`),
        messageId: MessageId.make(`${threadId}:send`),
        text: "Reply with ok.",
        attachments: [],
        mode: "auto",
        createdBy: "agent",
        creationSource: "mcp",
      }),
    );

    if (running) {
      expect(result._tag).toBe("Success");
    } else {
      expect(result._tag).toBe("Failure");
      if (result._tag === "Failure") {
        expect(result.failure._tag).toBe("ThreadManagementWorktreeRestoreError");
      }
    }
  }).pipe(Effect.provide(layer));
});

it.effect(
  "waitForThread waits past an ended run for delegated work, not for an independent queued message",
  () => {
    const projectId = ProjectId.make("project:thread-management:wait");
    const parentId = ThreadId.make("thread:thread-management:wait-parent");
    const layer = makeLayer();

    return Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const eventSink = yield* EventSink.EventSinkV2;
      const threads = yield* ThreadManagementService.ThreadManagementService;
      const now = yield* DateTime.now;

      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("wait:parent:create"),
        threadId: parentId,
        projectId,
        title: "Parent",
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
        commandId: CommandId.make("wait:parent:first"),
        threadId: parentId,
        messageId: MessageId.make("wait:parent:first"),
        text: "Delegate work",
        attachments: [],
        dispatchMode: { type: "start_immediately" },
        createdBy: "user",
        creationSource: "web",
      });
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("wait:parent:queued"),
        threadId: parentId,
        messageId: MessageId.make("wait:parent:queued"),
        text: "Independent queued send",
        attachments: [],
        dispatchMode: { type: "queue_after_active" },
        createdBy: "user",
        creationSource: "web",
      });
      const firstRun = (yield* orchestrator.getThreadProjection(parentId)).runs[0]!;

      yield* orchestrator.dispatch({
        type: "delegated_task.request",
        commandId: CommandId.make("wait:delegate"),
        parentThreadId: parentId,
        parentRunId: firstRun.id,
        parentNodeId: firstRun.rootNodeId!,
        task: "Do child work",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        completionWake: "always",
        createdBy: "agent",
        creationSource: "mcp",
      });
      const parentAfterDelegate = yield* orchestrator.getThreadProjection(parentId);
      const subagent = parentAfterDelegate.subagents[0]!;
      const childId = subagent.childThreadId!;

      // Parent's first run completes while its delegated child is still running.
      yield* eventSink.write({
        events: [
          {
            id: EventId.make("wait:parent:run1-complete"),
            type: "run.updated",
            threadId: parentId,
            runId: firstRun.id,
            occurredAt: now,
            payload: { ...firstRun, status: "completed", startedAt: now, completedAt: now },
          },
        ],
      });

      // Waiting with untilDelegatedWorkSettled stays open while the child is still running.
      const waiter = yield* threads
        .waitForThread({
          projectId,
          threadId: parentId,
          runId: firstRun.id,
          untilDelegatedWorkSettled: true,
          timeoutMs: 60_000,
        })
        .pipe(Effect.forkChild);
      yield* TestClock.adjust("50 millis");
      expect(waiter.pollUnsafe()).toBeUndefined();

      // Completing the delegated child (without finishing the unrelated queued run) resolves the wait.
      const childRun = (yield* orchestrator.getThreadProjection(childId)).runs[0]!;
      yield* eventSink.write({
        events: [
          {
            id: EventId.make("wait:child:complete"),
            type: "run.updated",
            threadId: childId,
            runId: childRun.id,
            occurredAt: now,
            payload: { ...childRun, status: "completed", completedAt: now },
          },
          {
            id: EventId.make("wait:task:complete"),
            type: "subagent.updated",
            threadId: parentId,
            runId: firstRun.id,
            occurredAt: now,
            payload: {
              ...subagent,
              status: "completed",
              result: "Done",
              completedAt: now,
              updatedAt: now,
            },
          },
        ],
      });
      yield* orchestrator.dispatch({
        type: "delegated_task.completion-delivery.dispose",
        commandId: CommandId.make("wait:task:dispose"),
        parentThreadId: parentId,
        taskId: subagent.id,
      });

      const waited = yield* Fiber.join(waiter);
      expect(waited.run?.id).toBe(firstRun.id);
      expect(waited.run?.status).toBe("completed");
    }).pipe(Effect.provide(layer));
  },
);

it.effect("forceStopThread refuses once a newer run has started without killing anything", () => {
  const projectId = ProjectId.make("project:thread-management:force-stop");
  const threadId = ThreadId.make("thread:thread-management:force-stop");
  let killed = false;
  const layer = makeLayer({
    agentScope: Layer.succeed(AgentScope, {
      ...AgentScope.defaultValue(),
      kill: () => Effect.sync(() => (killed = true)),
    }),
  });

  return Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const eventSink = yield* EventSink.EventSinkV2;
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const now = yield* DateTime.now;

    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make("force-stop:create"),
      threadId,
      projectId,
      title: "Force stop",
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
      commandId: CommandId.make("force-stop:run1"),
      threadId,
      messageId: MessageId.make("force-stop:run1"),
      text: "First run",
      attachments: [],
      dispatchMode: { type: "start_immediately" },
      createdBy: "user",
      creationSource: "web",
    });
    const run1 = (yield* orchestrator.getThreadProjection(threadId)).runs[0]!;
    yield* eventSink.write({
      events: [
        {
          id: EventId.make("force-stop:run1-done"),
          type: "run.updated",
          threadId,
          runId: run1.id,
          occurredAt: now,
          payload: { ...run1, status: "completed", completedAt: now },
        },
      ],
    });
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make("force-stop:run2"),
      threadId,
      messageId: MessageId.make("force-stop:run2"),
      text: "Newer run",
      attachments: [],
      dispatchMode: { type: "start_immediately" },
      createdBy: "user",
      creationSource: "web",
    });

    const error = yield* Effect.flip(threads.forceStopThread({ threadId, runId: run1.id }));
    expect(error.reason).toBe("superseded");
    expect(killed).toBe(false);
  }).pipe(Effect.provide(layer));
});

it.effect("item, timeline and transcript reads carry a running command's live output", () => {
  const projectId = ProjectId.make("project:thread-management:live-output");
  const threadId = ThreadId.make("thread:thread-management:live-output");
  const itemId = TurnItemId.make("item:thread-management:live-output");
  const layer = makeLayer();

  return Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const eventSink = yield* EventSink.EventSinkV2;
    const hub = yield* CommandOutputHub.CommandOutputHub;
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const now = yield* DateTime.now;

    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make(`${threadId}:create`),
      threadId,
      projectId,
      title: "Live output",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });

    const command: OrchestrationV2TurnItem = {
      id: itemId,
      threadId,
      runId: null,
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 1,
      status: "running",
      title: null,
      startedAt: now,
      completedAt: null,
      updatedAt: now,
      type: "command_execution",
      input: "serve",
      output: "starting\n",
    };
    yield* eventSink.write({
      events: [
        {
          id: EventId.make(`${threadId}:item`),
          type: "turn-item.updated",
          threadId,
          occurredAt: now,
          payload: command,
        },
      ],
    });
    yield* hub.append({ threadId, itemId, chunk: "starting\nready\n" });

    const outputOf = (item: OrchestrationV2TurnItem | null | undefined) =>
      item?.type === "command_execution" ? item.output : undefined;
    expect(outputOf((yield* threads.getTurnItem({ threadId, itemId })).item)).toBe(
      "starting\nready\n",
    );
    const page = yield* threads.getTimelinePage(threadId, { view: "activity", limit: 10 });
    expect(outputOf(page.items[0]?.item)).toBe("starting\nready\n");
    const transcript = yield* threads.getThreadTranscript(threadId);
    expect(outputOf(transcript.items[0]?.item)).toBe("starting\nready\n");
  }).pipe(
    Effect.provide(layer),
    Effect.provideService(ServerEnvironment.ServerEnvironmentIdentity, {
      getEnvironmentId: Effect.succeed(EnvironmentId.make("environment:live-output")),
    }),
  );
});

it("leaves commands that do not create durable authored content unchanged", () => {
  const command: OrchestrationV2Command = {
    type: "run.interrupt",
    commandId: CommandId.make("command:thread-management:interrupt"),
    threadId: ThreadId.make("thread:thread-management:interrupt"),
    runId: RunId.make("run:thread-management:interrupt"),
  };

  expect(
    ThreadManagementService.withCreationProvenance(command, {
      createdBy: "user",
      creationSource: "web",
    }),
  ).toBe(command);
});

it("identifies every existing thread that must be hydrated before dispatch", () => {
  const sourceThreadId = ThreadId.make("thread:thread-management:source");
  const targetThreadId = ThreadId.make("thread:thread-management:target");
  const parentThreadId = ThreadId.make("thread:thread-management:parent");

  expect(
    ThreadManagementService.existingThreadIdsForCommand({
      type: "thread.create",
      createdBy: "user",
      creationSource: "web",
      commandId: CommandId.make("command:thread-management:create"),
      threadId: targetThreadId,
      projectId: ProjectId.make("project:thread-management"),
      title: "Created thread",
      modelSelection: {
        instanceId: ProviderInstanceId.make("codex"),
        model: "gpt-5-codex",
      },
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
    }),
  ).toEqual([]);

  expect(
    ThreadManagementService.existingThreadIdsForCommand({
      type: "thread.archive",
      commandId: CommandId.make("command:thread-management:archive"),
      threadId: targetThreadId,
    }),
  ).toEqual([targetThreadId]);

  expect(
    ThreadManagementService.existingThreadIdsForCommand({
      type: "thread.visit",
      commandId: CommandId.make("command:thread-management:visit"),
      threadId: targetThreadId,
      visitedAt: "2026-07-30T00:00:00.000Z",
    }),
  ).toEqual([]);

  expect(
    ThreadManagementService.existingThreadIdsForCommand({
      type: "thread.mark-unread",
      commandId: CommandId.make("command:thread-management:mark-unread"),
      threadId: targetThreadId,
    }),
  ).toEqual([]);

  expect(
    ThreadManagementService.existingThreadIdsForCommand({
      type: "thread.fork",
      createdBy: "user",
      creationSource: "web",
      commandId: CommandId.make("command:thread-management:fork"),
      sourceThreadId,
      targetThreadId,
      sourcePoint: {
        type: "run",
        runId: RunId.make("run:thread-management:source"),
      },
    }),
  ).toEqual([sourceThreadId]);

  expect(
    ThreadManagementService.existingThreadIdsForCommand({
      type: "thread.merge_back",
      createdBy: "user",
      creationSource: "web",
      commandId: CommandId.make("command:thread-management:merge"),
      sourceThreadId,
      targetThreadId,
      sourcePoint: {
        type: "run",
        runId: RunId.make("run:thread-management:source"),
      },
    }),
  ).toEqual([sourceThreadId, targetThreadId]);

  expect(
    ThreadManagementService.existingThreadIdsForCommand({
      type: "delegated_task.request",
      createdBy: "agent",
      creationSource: "provider",
      commandId: CommandId.make("command:thread-management:delegate"),
      parentThreadId,
      parentRunId: RunId.make("run:thread-management:parent"),
      parentNodeId: NodeId.make("node:thread-management:parent"),
      task: "Inspect the migration",
      modelSelection: {
        instanceId: ProviderInstanceId.make("codex"),
        model: "gpt-5-codex",
      },
      runtimeMode: "full-access",
      interactionMode: "default",
    }),
  ).toEqual([parentThreadId]);

  expect(
    ThreadManagementService.existingThreadIdsForCommand({
      type: "delegated_task.wake-policy",
      commandId: CommandId.make("command:thread-management:wake-policy"),
      parentThreadId,
      taskId: NodeId.make("node:thread-management:delegated"),
      completionWake: "always",
    }),
  ).toEqual([parentThreadId]);

  expect(
    ThreadManagementService.existingThreadIdsForCommand({
      type: "thread.created.record",
      commandId: CommandId.make("command:thread-management:record"),
      parentThreadId,
      parentRunId: RunId.make("run:thread-management:parent"),
      parentNodeId: NodeId.make("node:thread-management:parent"),
      targetThreadId,
      targetRunId: null,
    }),
  ).toEqual([parentThreadId, targetThreadId]);
});

it("derives thread management messages from structural error attributes", () => {
  const projectId = ProjectId.make("project:thread-management:errors");
  const threadId = ThreadId.make("thread:thread-management:errors");
  const runId = RunId.make("run:thread-management:errors");
  const messageId = MessageId.make("message:thread-management:errors");
  const infrastructureCause = new Error("private sqlite detail");

  const threadNotFound = new ThreadManagementService.ThreadManagementThreadNotFoundError({
    projectId,
    threadId,
  });
  expect(threadNotFound).toMatchObject({ projectId, threadId });
  expect(threadNotFound.message).toBe(`Thread ${threadId} was not found in project ${projectId}.`);

  const runNotFound = new ThreadManagementService.ThreadManagementRunNotFoundError({
    threadId,
    runId,
  });
  expect(runNotFound).toMatchObject({ threadId, runId });
  expect(runNotFound.message).toBe(`Run ${runId} does not belong to thread ${threadId}.`);

  const archived = new ThreadManagementService.ThreadManagementThreadArchivedError({
    threadId,
  });
  expect(archived).toMatchObject({ threadId });
  expect(archived.message).toBe(`Thread ${threadId} is archived and cannot receive messages.`);

  const notSteerable = new ThreadManagementService.ThreadManagementNoSteerableRunError({
    threadId,
    mode: "restart",
  });
  expect(notSteerable).toMatchObject({
    threadId,
    mode: "restart",
  });
  expect(notSteerable.message).toBe(
    `Thread ${threadId} has no running turn that can be restarted.`,
  );

  const notInterruptible = new ThreadManagementService.ThreadManagementThreadNotInterruptibleError({
    threadId,
    runId,
  });
  expect(notInterruptible).toMatchObject({ threadId, runId });
  expect(notInterruptible.message).toBe(`Run ${runId} is not currently interruptible.`);

  const listFailure = new ThreadManagementService.ThreadManagementProjectThreadsListError({
    projectId,
    cause: infrastructureCause,
  });
  expect(listFailure).toMatchObject({ projectId, cause: infrastructureCause });
  expect(listFailure.message).toBe(`Unable to list threads in project ${projectId}.`);
  expect(listFailure.message).not.toContain(infrastructureCause.message);

  const durableProjectionFailure =
    new ThreadManagementService.ThreadManagementDurableRunProjectionError({
      threadId,
      messageId,
    });
  expect(durableProjectionFailure).toMatchObject({ threadId, messageId });
  expect(durableProjectionFailure.message).toBe(
    `Message ${messageId} was accepted on thread ${threadId} without a durable run projection.`,
  );
});

it.effect("refuses a new turn when the project effectively disables the instance", () => {
  const projectId = ProjectId.make("project:thread-management:gate-disabled");
  const instanceId = ProviderInstanceId.make("codex_work");
  const commandId = CommandId.make("command:thread-management:gate-disabled");
  const layerTest = makeLayer({
    adapters: [makeStubAdapter(instanceId)],
    settings: {
      providerInstances: { [instanceId]: { driver: "codex", enabled: true } },
      projectSettingsOverrides: {
        [projectId]: { providerInstances: { [instanceId]: { enabled: false } } },
      },
    },
  });

  return Effect.gen(function* () {
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const error = yield* Effect.flip(
      threads.assertProviderInstanceEnabled({ projectId, commandId, instanceId }),
    );

    expect(error).toBeInstanceOf(
      ThreadManagementService.ThreadManagementProviderInstanceDisabledError,
    );
    expect(error).toMatchObject({ projectId, instanceId });
    expect(error.message).toBe(
      `Provider instance "${instanceId}" is disabled for project ${projectId}.`,
    );
  }).pipe(Effect.provide(layerTest));
});

it.effect("allows a new turn when the project enables an instance the machine disabled", () => {
  const projectId = ProjectId.make("project:thread-management:gate-enabled");
  const instanceId = ProviderInstanceId.make("codex_work");
  const commandId = CommandId.make("command:thread-management:gate-enabled");
  const layerTest = makeLayer({
    adapters: [makeStubAdapter(instanceId)],
    settings: {
      providerInstances: { [instanceId]: { driver: "codex", enabled: false } },
      projectSettingsOverrides: {
        [projectId]: { providerInstances: { [instanceId]: { enabled: true } } },
      },
    },
  });

  return Effect.gen(function* () {
    const threads = yield* ThreadManagementService.ThreadManagementService;
    yield* threads.assertProviderInstanceEnabled({ projectId, commandId, instanceId });
  }).pipe(Effect.provide(layerTest));
});

it.effect("inherits the machine value when the project has no override", () => {
  const projectId = ProjectId.make("project:thread-management:gate-inherit");
  const instanceId = ProviderInstanceId.make("codex_work");
  const commandId = CommandId.make("command:thread-management:gate-inherit");
  const layerTest = makeLayer({
    adapters: [makeStubAdapter(instanceId)],
    settings: {
      providerInstances: { [instanceId]: { driver: "codex", enabled: false } },
    },
  });

  return Effect.gen(function* () {
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const error = yield* Effect.flip(
      threads.assertProviderInstanceEnabled({ projectId, commandId, instanceId }),
    );

    expect(error).toBeInstanceOf(
      ThreadManagementService.ThreadManagementProviderInstanceDisabledError,
    );
  }).pipe(Effect.provide(layerTest));
});

it.effect("starts new threads in their project's default group unless one is chosen", () => {
  const projectId = ProjectId.make("project:thread-management:default-group");
  const layerTest = makeLayer({
    settings: {
      projectSettingsOverrides: { [projectId]: { defaultThreadGroup: "Research" } },
    },
  });
  const create = (threadId: string, groupName?: string | null) =>
    ({
      type: "thread.create",
      createdBy: "user",
      creationSource: "web",
      commandId: CommandId.make(`command:${threadId}`),
      threadId: ThreadId.make(threadId),
      projectId,
      title: "Grouped thread",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      ...(groupName === undefined ? {} : { groupName }),
    }) as const;

  return Effect.gen(function* () {
    const service = yield* ThreadManagementService.ThreadManagementService;
    for (const command of [
      create("thread:default-group"),
      create("thread:chosen-group", "Later"),
      create("thread:no-group", null),
    ]) {
      yield* service.dispatch(command);
      const { thread } = yield* service.getProjectThreadRecords(command, []);
      expect(thread.groupName).toBe(
        command.groupName === undefined ? "Research" : command.groupName,
      );
    }
  }).pipe(Effect.provide(layerTest));
});

const layerReceiptsTest = CommandReceiptStore.layer.pipe(
  Layer.provide(SqlitePersistence.layerMemory),
);

it.effect("classifies projection infrastructure failures separately from a missing thread", () => {
  const projectId = ProjectId.make("project:thread-management:projection-failure");
  const threadId = ThreadId.make("thread:thread-management:projection-failure");
  const infrastructureCause = new Error("sqlite read failed");
  const projectionError = new Orchestrator.OrchestratorProjectionError({
    threadId,
    cause: infrastructureCause,
  });
  const layerTest = ThreadManagementService.layer.pipe(
    Layer.provide(Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({})),
    Layer.provide(
      Layer.mock(Orchestrator.OrchestratorV2)({
        getThreadRecords: () => Effect.fail(projectionError),
      }),
    ),
    Layer.provide(ServerSettings.layerTest()),
    Layer.provide(layerReceiptsTest),
  );

  return Effect.gen(function* () {
    const service = yield* ThreadManagementService.ThreadManagementService;
    const error = yield* Effect.flip(service.getProjectThreadRecords({ projectId, threadId }, []));

    expect(error).toBeInstanceOf(ThreadManagementService.ThreadManagementProjectionLoadError);
    expect(error).toMatchObject({
      projectId,
      threadId,
      cause: projectionError,
    });
    expect(error.message).toBe(`Unable to load thread ${threadId} in project ${projectId}.`);
  }).pipe(Effect.provide(layerTest));
});

it.effect("uses thread-not-found only after a projection loads outside the project", () => {
  const projectId = ProjectId.make("project:thread-management:requested");
  const otherProjectId = ProjectId.make("project:thread-management:other");
  const threadId = ThreadId.make("thread:thread-management:wrong-project");
  const projection = {
    thread: {
      id: threadId,
      projectId: otherProjectId,
      deletedAt: null,
    },
  } as OrchestrationV2ThreadProjection;
  const layerTest = ThreadManagementService.layer.pipe(
    Layer.provide(Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({})),
    Layer.provide(
      Layer.mock(Orchestrator.OrchestratorV2)({
        getThreadRecords: () => Effect.succeed(projection),
      }),
    ),
    Layer.provide(ServerSettings.layerTest()),
    Layer.provide(layerReceiptsTest),
  );

  return Effect.gen(function* () {
    const service = yield* ThreadManagementService.ThreadManagementService;
    const error = yield* Effect.flip(service.getProjectThreadRecords({ projectId, threadId }, []));

    expect(error).toBeInstanceOf(ThreadManagementService.ThreadManagementThreadNotFoundError);
    expect(error).toMatchObject({ projectId, threadId });
    expect("cause" in error).toBe(false);
  }).pipe(Effect.provide(layerTest));
});

it.effect("preserves failed legacy materialization when reading checkpoint context", () => {
  const threadId = ThreadId.make("thread:thread-management:checkpoint-import-failure");
  const importError = new LegacyV1ThreadImporter.LegacyV1ThreadImportError({
    threadId,
    operation: "hydrate transcript for",
    cause: new Error("checkpoint import failed"),
  });
  const layerTest = ThreadManagementService.layerWithLegacyImporter.pipe(
    Layer.provide(Layer.mock(CommandOutputHub.CommandOutputHub)({})),
    Layer.provide(Layer.mock(ThreadWorktreeRestore)({})),
    Layer.provide(Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({})),
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(Orchestrator.OrchestratorV2)({
          getCheckpointContext: () =>
            Effect.succeed({ runs: [], checkpointScopes: [], checkpoints: [] }),
        }),
        Layer.mock(LegacyV1ThreadImporter.LegacyV1ThreadImporter)({
          ensureTranscript: () => Effect.fail(importError),
        }),
      ),
    ),
    Layer.provide(ServerSettings.layerTest()),
    Layer.provide(layerReceiptsTest),
  );
  return Effect.gen(function* () {
    const service = yield* ThreadManagementService.ThreadManagementService;
    const error = yield* service.getCheckpointContext(threadId).pipe(Effect.flip);
    expect(error).toBeInstanceOf(Orchestrator.OrchestratorProjectionError);
    expect(error).toMatchObject({ threadId, cause: importError });
  }).pipe(Effect.provide(layerTest));
});

it.effect.each([
  { finalStatus: "completed" as const, timedOut: false },
  { finalStatus: "failed" as const, timedOut: false },
  { finalStatus: "cancelled" as const, timedOut: false },
  { finalStatus: "interrupted" as const, timedOut: false },
  { finalStatus: "rolled_back" as const, timedOut: false },
  { finalStatus: "running" as const, timedOut: true },
  { finalStatus: "missing" as const },
])("waitForThread timeout final read when selected run is $finalStatus", (scenario) =>
  Effect.gen(function* () {
    const projectId = ProjectId.make("project:thread-management:wait-timeout");
    const threadId = ThreadId.make("thread:thread-management:wait-timeout");
    const runId = RunId.make("run:thread-management:wait-timeout");
    const subscribed = yield* Deferred.make<void>();
    let reads = 0;
    const projection = (status: OrchestrationV2Run["status"] | "missing") =>
      ({
        thread: { id: threadId, projectId, deletedAt: null },
        runs: status === "missing" ? [] : [{ id: runId, status }],
        messages: [],
      }) as unknown as OrchestrationV2ThreadProjection;
    const layerTest = ThreadManagementService.layer.pipe(
      Layer.provide(Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({})),
      Layer.provide(
        Layer.mock(Orchestrator.OrchestratorV2)({
          getThreadEventSequence: () => Effect.succeed(0),
          restartContinuationPending: () => Effect.succeed(false),
          streamStoredEventsFrom: () =>
            Stream.fromEffect(Deferred.succeed(subscribed, undefined)).pipe(
              Stream.drain,
              Stream.concat(Stream.never),
            ),
          getThreadRecords: () =>
            Effect.sync(() => {
              reads += 1;
              return projection(reads === 1 ? "running" : scenario.finalStatus);
            }),
        }),
      ),
      Layer.provide(ServerSettings.layerTest()),
      Layer.provide(layerReceiptsTest),
    );
    const service = yield* ThreadManagementService.ThreadManagementService.pipe(
      Effect.provide(layerTest),
    );
    const fiber = yield* service
      .waitForThread({
        projectId,
        threadId,
        runId,
        timeoutMs: 1,
      })
      .pipe(Effect.result, Effect.forkChild);
    yield* Deferred.await(subscribed);
    yield* TestClock.adjust(Duration.millis(1));
    const result = yield* Fiber.join(fiber);

    if (scenario.finalStatus === "missing") {
      expect(result._tag).toBe("Failure");
      expect(result).toMatchObject({
        failure: expect.any(ThreadManagementService.ThreadManagementRunNotFoundError),
      });
      expect(result).toMatchObject({
        failure: { threadId, runId },
      });
    } else {
      expect(result._tag).toBe("Success");
      expect(result).toMatchObject({
        success: {
          threadId,
          timedOut: scenario.timedOut,
          run: { id: runId, status: scenario.finalStatus },
        },
      });
    }
  }),
);

it.effect("waitForThread reads the run again only when the run updates", () =>
  Effect.gen(function* () {
    const projectId = ProjectId.make("project:thread-management:wait-event");
    const threadId = ThreadId.make("thread:thread-management:wait-event");
    const runId = RunId.make("run:thread-management:wait-event");
    const subscribed = yield* Deferred.make<void>();
    const events = yield* Queue.unbounded<OrchestrationV2StoredEvent>();
    let status: OrchestrationV2Run["status"] = "running";
    let reads = 0;
    const stored = (sequence: number, event: object) =>
      ({ sequence, event: { threadId, ...event } }) as unknown as OrchestrationV2StoredEvent;
    const layerTest = ThreadManagementService.layer.pipe(
      Layer.provide(Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({})),
      Layer.provide(
        Layer.mock(Orchestrator.OrchestratorV2)({
          getThreadEventSequence: () => Effect.succeed(0),
          restartContinuationPending: () => Effect.succeed(false),
          streamStoredEventsFrom: (input) =>
            input?.eventType === "run.updated"
              ? Stream.fromEffect(Deferred.succeed(subscribed, undefined)).pipe(
                  Stream.drain,
                  Stream.concat(Stream.fromQueue(events)),
                )
              : Stream.never,
          getThreadRecords: () =>
            Effect.sync(() => {
              reads += 1;
              return {
                thread: { id: threadId, projectId, deletedAt: null },
                runs: [{ id: runId, status }],
              } as unknown as OrchestrationV2ThreadProjection;
            }),
        }),
      ),
      Layer.provide(ServerSettings.layerTest()),
      Layer.provide(layerReceiptsTest),
    );
    const service = yield* ThreadManagementService.ThreadManagementService.pipe(
      Effect.provide(layerTest),
    );
    const fiber = yield* service
      .waitForThread({ projectId, threadId, runId, timeoutMs: 60 * 60 * 1_000 })
      .pipe(Effect.forkChild);
    yield* Deferred.await(subscribed);
    status = "completed";
    yield* Queue.offer(events, stored(1, { type: "run.updated", payload: { id: "other-run" } }));
    yield* Queue.offer(events, stored(2, { type: "run.updated", payload: { id: runId, status } }));
    const result = yield* Fiber.join(fiber);

    expect(result).toMatchObject({ timedOut: false, run: { id: runId, status: "completed" } });
    expect(reads).toBe(2);
  }),
);

it.effect.each([
  "running",
  "missing",
  "completed",
  "unsupported",
  "missing-native-id",
  "wrong-thread",
  "no-session",
  "unsupported-runtime",
  "provider-failed",
  "provider-timeout",
  "within-limit",
  "runtime-raised",
  "interaction-raised",
] as const)("stops a persisted workflow with state %s", (state) =>
  Effect.gen(function* () {
    const threadId = ThreadId.make("thread:workflow-stop");
    const subagentId = NodeId.make("node:workflow-stop");
    const runId = RunId.make("run:workflow-stop");
    const providerThreadId = ProviderThreadId.make("provider-thread:workflow-stop");
    const providerSessionId = ProviderSessionId.make("provider-session:workflow-stop");
    const driver = ProviderDriverKind.make("claudeAgent");
    const instanceId = ProviderInstanceId.make("claudeAgent");
    const now = yield* DateTime.now;
    let targetModes: Pick<OrchestrationV2ThreadShell, "runtimeMode" | "interactionMode"> = {
      runtimeMode: "approval-required",
      interactionMode: "plan",
    };
    const task: OrchestrationV2Subagent = {
      id: subagentId,
      threadId,
      runId,
      parentNodeId: NodeId.make("node:workflow-parent"),
      origin: "provider_native",
      createdBy: "agent",
      driver,
      providerInstanceId: instanceId,
      providerThreadId: null,
      childThreadId: null,
      nativeTaskRef:
        state === "missing-native-id"
          ? null
          : {
              driver,
              nativeId: "native-workflow-id",
              strength: "strong",
            },
      workflow: { phases: [], agents: [] },
      prompt: "Run the workflow",
      title: null,
      model: null,
      status: state === "completed" ? "completed" : "running",
      result: null,
      startedAt: now,
      completedAt: null,
      updatedAt: now,
      ...(state === "unsupported" ? { driver: ProviderDriverKind.make("codex") } : {}),
    };
    const providerThread: OrchestrationV2ProviderThread = {
      id: providerThreadId,
      driver,
      providerInstanceId: instanceId,
      providerSessionId,
      appThreadId: state === "wrong-thread" ? ThreadId.make("other-thread") : threadId,
      ownerNodeId: null,
      nativeThreadRef: { driver, nativeId: "native-thread", strength: "strong" },
      nativeConversationHeadRef: null,
      status: "idle",
      firstRunOrdinal: 1,
      lastRunOrdinal: 1,
      handoffIds: [],
      forkedFrom: null,
      pendingBackgroundTasks: [],
      contextUsage: null,
      nativeMetadata: null,
      goal: null,
      createdAt: now,
      updatedAt: now,
    };
    const calls: Array<{ taskId: string; providerThread: OrchestrationV2ProviderThread }> = [];
    const stopStarted = yield* Deferred.make<void>();
    const runtime = {
      driver,
      providerSessionId,
      instanceId,
      ...(state === "unsupported-runtime"
        ? {}
        : {
            stopTask: (input: (typeof calls)[number]) =>
              state === "provider-failed"
                ? Effect.fail(
                    new ProviderAdapter.ProviderAdapterProtocolError({
                      driver,
                      detail: "private provider detail",
                    }),
                  )
                : state === "provider-timeout"
                  ? Deferred.succeed(stopStarted, undefined).pipe(Effect.andThen(Effect.never))
                  : Effect.sync(() => {
                      calls.push(input);
                    }),
          }),
    } as unknown as ProviderAdapter.ProviderAdapterV2SessionRuntime;
    const layerTest = ThreadManagementService.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.mock(Orchestrator.OrchestratorV2)({
            getThreadRecords: () =>
              Effect.sync(
                () =>
                  ({
                    thread: { id: threadId, deletedAt: null, ...targetModes },
                    subagents: state === "missing" ? [] : [task],
                    runs: [{ id: runId, providerThreadId }],
                    providerThreads: [providerThread],
                  }) as unknown as OrchestrationV2ThreadProjection,
              ),
          }),
          Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({
            get: (id) => {
              expect(id).toBe(providerSessionId);
              return Effect.succeed(state === "no-session" ? Option.none() : Option.some(runtime));
            },
          }),
        ),
      ),
      Layer.provide(ServerSettings.layerTest()),
      Layer.provide(layerReceiptsTest),
    );
    yield* Effect.gen(function* () {
      const service = yield* ThreadManagementService.ThreadManagementService;
      const refused = yield* Ref.make<DispatchModeRefusal | undefined>(undefined);
      const stop = service
        .stopWorkflow({ threadId, subagentId })
        .pipe(
          Effect.provideService(
            DispatchModeLimit,
            state === "within-limit" || state === "runtime-raised" || state === "interaction-raised"
              ? { runtimeMode: "approval-required", interactionMode: "plan", refused }
              : undefined,
          ),
          Effect.result,
        );
      const executor = yield* ThreadCommandExecutor.ThreadCommandExecutor;
      let result: Effect.Success<typeof stop>;
      if (state === "runtime-raised" || state === "interaction-raised") {
        const started = yield* Deferred.make<void>();
        const pending = yield* executor.withLock(
          threadId,
          Effect.gen(function* () {
            const fiber = yield* Deferred.succeed(started, undefined).pipe(
              Effect.andThen(stop),
              Effect.forkChild,
            );
            yield* Deferred.await(started);
            targetModes =
              state === "runtime-raised"
                ? { ...targetModes, runtimeMode: "full-access" }
                : { ...targetModes, interactionMode: "default" };
            return fiber;
          }),
        );
        result = yield* Fiber.join(pending);
      } else if (state === "provider-timeout") {
        const finished = yield* Ref.make(false);
        const pending = yield* stop.pipe(
          Effect.tap(() => Ref.set(finished, true)),
          Effect.forkChild,
        );
        yield* Deferred.await(stopStarted);
        yield* TestClock.adjust("15 seconds");
        expect(yield* Ref.get(finished)).toBe(true);
        result = yield* Fiber.join(pending);
        expect(yield* executor.withLock(threadId, Effect.succeed("lock-released"))).toBe(
          "lock-released",
        );
      } else {
        result = yield* stop;
      }
      if (state === "running" || state === "within-limit") {
        expect(result).toMatchObject({ _tag: "Success" });
        expect(calls).toEqual([{ taskId: "native-workflow-id", providerThread }]);
        expect(task.status).toBe("running");
      } else {
        expect(result).toMatchObject({
          _tag: "Failure",
          failure: {
            _tag: "OrchestrationV2StopWorkflowError",
            threadId,
            subagentId,
            reason:
              state === "missing" || state === "completed"
                ? "not-running"
                : state === "unsupported" || state === "unsupported-runtime"
                  ? "unsupported"
                  : state === "provider-failed" || state === "provider-timeout"
                    ? "stop-failed"
                    : "unavailable",
          },
        });
        expect(calls).toEqual([]);
        if (state === "provider-timeout") {
          expect(result).toMatchObject({ failure: { cause: { _tag: "TimeoutError" } } });
        }
        if (state === "runtime-raised" || state === "interaction-raised") {
          expect(yield* Ref.get(refused)).toEqual({
            threadId,
            ...targetModes,
            mode: state === "runtime-raised" ? "runtime" : "interaction",
          });
        }
      }
    }).pipe(Effect.provide(Layer.merge(layerTest, ThreadCommandExecutor.layer)));
  }),
);
