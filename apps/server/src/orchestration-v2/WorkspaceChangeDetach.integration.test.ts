import * as AgentSourceControlEnvironment from "../sourceControl/AgentSourceControlEnvironment.ts";
import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  MessageId,
  ProjectId,
  ProviderThreadId,
  ProviderTurnId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as WorkspaceFolders from "../workspace/WorkspaceFolders.ts";
import * as RuntimePolicy from "./RuntimePolicy.ts";
import * as Result from "effect/Result";
import { planProjectCommand } from "./ProjectCommands.ts";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { ClaudeProviderCapabilities } from "./Adapters/ClaudeAdapter.ts";
import * as EffectWorker from "./EffectWorker.ts";
import * as EventSink from "./EventSink.ts";
import * as Orchestrator from "./Orchestrator.ts";
import type {
  ProviderAdapter,
  ProviderAdapterEvent,
  ProviderAdapterTurnInput,
} from "@t3tools/provider-core/server/ProviderAdapter";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import { checkpointWorkspace } from "@t3tools/provider-testing/replayWorkspace";

const driver = ProviderDriverKind.make("claudeAgent");
const instanceId = ProviderInstanceId.make("claudeAgent");
const modelSelection = { instanceId, model: "test-model" };

// A worktree handoff re-points the thread from inside its running turn. The
// workspace change detaches the single-thread session, which closes the
// turn's event stream without a terminal event.
it.effect.each([
  { moveProject: false, stopRequested: false },
  { moveProject: true, stopRequested: false },
  { moveProject: false, stopRequested: true },
])(
  "a workspace change settles the running turn and preserves Stop (%o)",
  ({ moveProject, stopRequested }) =>
    Effect.scoped(
      Effect.gen(function* () {
        const cwd = yield* checkpointWorkspace("workspace-change-detach");
        const worktreePath = yield* checkpointWorkspace("workspace-change-detach-worktree");
        const started: ProviderAdapterTurnInput[] = [];
        const adapter: ProviderAdapter["Service"] = {
          instanceId,
          driver,
          getCapabilities: () => Effect.succeed(ClaudeProviderCapabilities),
          planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
          openSession: (input) =>
            Effect.gen(function* () {
              const events = yield* Queue.unbounded<ProviderAdapterEvent>();
              const now = yield* DateTime.now;
              return {
                instanceId,
                driver,
                providerSessionId: input.providerSessionId,
                providerSession: {
                  id: input.providerSessionId,
                  driver,
                  providerInstanceId: instanceId,
                  status: "ready",
                  cwd: input.runtimePolicy.cwd ?? cwd,
                  model: modelSelection.model,
                  capabilities: ClaudeProviderCapabilities,
                  createdAt: now,
                  updatedAt: now,
                  lastError: null,
                },
                events: Stream.fromQueue(events),
                ensureThread: ({ threadId }) =>
                  Effect.succeed({
                    id: ProviderThreadId.make(`provider-thread:claude:${threadId}`),
                    driver,
                    providerInstanceId: instanceId,
                    providerSessionId: input.providerSessionId,
                    appThreadId: threadId,
                    ownerNodeId: null,
                    nativeThreadRef: { driver, nativeId: "native-thread", strength: "strong" },
                    nativeConversationHeadRef: null,
                    status: "idle",
                    firstRunOrdinal: null,
                    lastRunOrdinal: null,
                    handoffIds: [],
                    forkedFrom: null,
                    createdAt: now,
                    updatedAt: now,
                  }),
                resumeThread: ({ providerThread }) =>
                  Effect.succeed({
                    ...providerThread,
                    providerSessionId: input.providerSessionId,
                  }),
                startTurn: (turn) =>
                  Effect.gen(function* () {
                    started.push(turn);
                    yield* Queue.offer(events, {
                      type: "provider_turn.updated",
                      driver,
                      providerTurn: {
                        id: ProviderTurnId.make(`provider-turn:${turn.attemptId}`),
                        providerThreadId: turn.providerThread.id,
                        nodeId: turn.rootNodeId,
                        runAttemptId: turn.attemptId,
                        nativeTurnRef: {
                          driver,
                          nativeId: `native:${turn.attemptId}`,
                          strength: "strong",
                        },
                        ordinal: turn.providerTurnOrdinal,
                        status: "running",
                        startedAt: now,
                        completedAt: null,
                      },
                    });
                  }),
                steerTurn: () => Effect.die("unused"),
                interruptTurn: () => Effect.die("unused"),
                respondToRuntimeRequest: () => Effect.die("unused"),
                readThreadSnapshot: () => Effect.die("unused"),
                rollbackThread: () => Effect.die("unused"),
                forkThread: () => Effect.die("unused"),
              };
            }),
        };
        yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
          const sink = yield* EventSink.EventSinkV2;
          const threadId = ThreadId.make("thread:workspace-change-detach");
          const awaitRunningTurn = (afterSequence: number) =>
            sink.stream({ threadId, afterSequence, eventType: "provider-turn.updated" }).pipe(
              Stream.filter(
                ({ event }) =>
                  event.type === "provider-turn.updated" && event.payload.status === "running",
              ),
              Stream.take(1),
              Stream.runDrain,
            );
          yield* orchestrator.dispatch({
            type: "thread.create",
            commandId: CommandId.make("create"),
            threadId,
            projectId: ProjectId.make("project:workspace-change-detach"),
            title: "Workspace change detach",
            modelSelection,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: cwd,
            createdBy: "user",
            creationSource: "web",
          });
          const beforeFirstTurn = yield* sink.latestSequence({ threadId });
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make("investigate"),
            threadId,
            messageId: MessageId.make("message:investigate"),
            text: "Investigate, then hand off to a worktree",
            attachments: [],
            dispatchMode: { type: "start_immediately" },
            createdBy: "user",
            creationSource: "web",
          });
          yield* worker.drain();
          yield* awaitRunningTurn(beforeFirstTurn);
          const first = started[0]!;
          const providerTurn = (yield* orchestrator.getThreadProjection(threadId))
            .providerTurns[0]!;
          // The handoff tool call is still in flight when the binding commits.
          const handoffCallId = TurnItemId.make("turn-item:handoff-call");
          const now = yield* DateTime.now;
          yield* sink.write({
            events: [
              {
                id: EventId.make("handoff-call"),
                type: "turn-item.updated",
                threadId,
                runId: first.runId,
                occurredAt: now,
                payload: {
                  id: handoffCallId,
                  threadId,
                  runId: first.runId,
                  nodeId: first.rootNodeId,
                  providerThreadId: providerTurn.providerThreadId,
                  providerTurnId: providerTurn.id,
                  nativeItemRef: null,
                  parentItemId: null,
                  ordinal: 100,
                  status: "running",
                  title: null,
                  startedAt: now,
                  completedAt: null,
                  updatedAt: now,
                  type: "dynamic_tool",
                  toolName: "mcp__t3-code__t3_worktree_handoff",
                  input: {},
                },
              },
            ],
          });

          if (stopRequested) {
            yield* sink.write({
              events: [
                {
                  id: EventId.make("stop-request"),
                  type: "turn-item.updated",
                  threadId,
                  runId: first.runId,
                  occurredAt: now,
                  payload: {
                    id: TurnItemId.make("turn-item:stop-request"),
                    threadId,
                    runId: first.runId,
                    nodeId: first.rootNodeId,
                    providerThreadId: providerTurn.providerThreadId,
                    providerTurnId: providerTurn.id,
                    nativeItemRef: null,
                    parentItemId: null,
                    ordinal: 101,
                    status: "completed",
                    title: "Interrupt requested",
                    startedAt: now,
                    completedAt: now,
                    updatedAt: now,
                    type: "run_interrupt_request",
                    message: "Stopped by user",
                  },
                },
              ],
            });
          }

          const destination = ProjectId.make("project:destination");
          if (moveProject) {
            const command = {
              type: "project.create" as const,
              commandId: CommandId.make("create-destination"),
              projectId: destination,
              title: "Destination",
              workspaceRoot: worktreePath,
            };
            yield* sink.commitProjectCommand({
              ...command,
              commandType: command.type,
              acceptedAt: now,
              event: Result.getOrThrow(
                planProjectCommand({
                  command,
                  state: { project: undefined, workspaceOwner: undefined },
                  eventId: EventId.make("destination-created"),
                  now,
                }),
              ),
            });
          }
          const beforeMove = yield* sink.latestSequence({ threadId });
          const move = {
            type: "thread.project.move" as const,
            commandId: CommandId.make("handoff"),
            threadId,
            projectId: destination,
            continuationPrompt: "Continue in the worktree",
          };
          const moved = yield* orchestrator.dispatch(
            moveProject
              ? move
              : {
                  type: "thread.metadata.update",
                  commandId: CommandId.make("handoff"),
                  threadId,
                  branch: "feature/handoff",
                  worktreePath,
                  expectedWorktreePath: cwd,
                },
          );
          if (moveProject) {
            const retry = yield* orchestrator.dispatch(move);
            assert.equal(retry.sequence, moved.sequence);
          }
          if (!moveProject)
            yield* orchestrator.dispatch({
              type: "message.dispatch",
              commandId: CommandId.make("continuation"),
              threadId,
              messageId: MessageId.make("message:continuation"),
              text: "Continue in the worktree",
              attachments: [],
              dispatchMode: { type: "queue_after_active" },
              createdBy: "agent",
              creationSource: "mcp",
            });
          yield* worker.drain();
          // The checkpoint can schedule queue promotion after the outbox drain returns.
          yield* sink.stream({ threadId, afterSequence: beforeMove }).pipe(
            Stream.filter(
              ({ event }) =>
                (event.type === "run.updated" || event.type === "run.created") &&
                event.payload.id !== first.runId &&
                event.payload.status === "starting",
            ),
            Stream.take(1),
            Stream.runDrain,
          );
          yield* worker.drain();
          yield* awaitRunningTurn(beforeMove);

          const after = yield* orchestrator.getThreadProjection(threadId);
          assert.deepEqual(
            after.runs.map((run) => `${run.status}${run.queueHeld === true ? ":held" : ""}`),
            [stopRequested ? "interrupted" : "completed", "running"],
          );
          assert.isUndefined(after.turnItems.find((item) => item.type === "error"));
          assert.equal(
            after.turnItems.find((item) => item.id === handoffCallId)?.status,
            "interrupted",
          );
          assert.isNotNull(after.runs[0]?.checkpointId ?? null);
          assert.equal(
            after.nodes.find((node) => node.id === first.rootNodeId)?.status,
            stopRequested ? "interrupted" : "completed",
          );
          assert.equal(
            after.turnItems.some((item) => item.type === "run_interrupt_result"),
            stopRequested,
          );
          if (!stopRequested) {
            assert.include(
              after.turnItems.flatMap((item) =>
                item.type === "system_notice" ? [item.message] : [],
              ),
              `Continuing in ${worktreePath}`,
            );
          }
          assert.equal(started[1]?.runtimePolicy.cwd, worktreePath);
          assert.equal(
            after.thread.projectId,
            moveProject ? destination : ProjectId.make("project:workspace-change-detach"),
          );
          assert.equal(after.thread.worktreePath, moveProject ? null : worktreePath);
          assert.equal(after.messages.filter((message) => message.role === "user").length, 2);
          const snapshot = yield* orchestrator.getShellSnapshot();
          assert.equal(
            snapshot.threads.find((thread) => thread.id === threadId)?.projectId,
            after.thread.projectId,
          );
        }).pipe(
          Effect.provide(
            ProviderReplayHarness.layerWithRegistry(
              { name: "workspace-change-detach" },
              ProviderAdapterRegistry.layerSingle(adapter),
              {
                runEffectWorker: false,
                ...(moveProject
                  ? {
                      runtimePolicyLayer: RuntimePolicy.layerFromProjectStore.pipe(
                        Layer.provide(AgentSourceControlEnvironment.layerNone),
                        Layer.provide(
                          Layer.merge(
                            Layer.mock(ProviderInstanceRegistry.ProviderInstanceRegistry)({
                              getInstance: () => Effect.undefined,
                            }),
                            Layer.mock(WorkspaceFolders.WorkspaceFolders)({
                              forThread: () => Effect.succeed({ folders: [], extraRoots: [] }),
                            }),
                          ),
                        ),
                      ),
                    }
                  : {}),
              },
            ),
          ),
        );
      }),
    ),
);
