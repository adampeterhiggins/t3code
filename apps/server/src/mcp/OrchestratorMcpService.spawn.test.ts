import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerConfig from "../config.ts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as RemoteDelegation from "../peer/RemoteDelegation.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { EnvironmentId, NodeId, ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  type OrchestrationV2Command,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";

import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as SecretRequests from "../secrets/SecretRequests.ts";
import * as ServerSettings from "../serverSettings.ts";
import type { McpInvocationScope } from "./McpInvocationContext.ts";
import * as OrchestratorMcpService from "./OrchestratorMcpService.ts";

const parentThreadId = ThreadId.make("thread:spawn-parent");
const projectId = ProjectId.make("project:spawn");
const codexInstanceId = ProviderInstanceId.make("codex");
const modelSelection = { instanceId: codexInstanceId, model: "gpt-5.4" };

const scope: McpInvocationScope = {
  environmentId: EnvironmentId.make("environment:spawn"),
  requestNamespace: "provider-session:spawn",
  thread: {
    threadId: parentThreadId,
    providerSessionId: "provider-session:spawn",
    providerInstanceId: codexInstanceId,
  },
  client: undefined,
  capabilities: new Set(["orchestration"]),
  issuedAt: 1,
};

const parentProjection = {
  thread: {
    id: parentThreadId,
    projectId,
    title: "Spawn parent",
    createdBy: "user",
    creationSource: "web",
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    archivedAt: null,
  },
  runs: [
    {
      id: RunId.make("run:spawn-parent"),
      ordinal: 1,
      status: "running",
      rootNodeId: NodeId.make("node:spawn-parent"),
      providerInstanceId: codexInstanceId,
      modelSelection,
    },
  ],
  contextTransfers: [],
  subagents: [],
} as unknown as OrchestrationV2ThreadProjection;

const shell = (id: ThreadId, startedByParent: boolean) =>
  ({
    id,
    creationSource: startedByParent ? "mcp" : "web",
    ...(startedByParent ? { startedBy: { kind: "thread", threadId: parentThreadId } } : {}),
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: id },
    archivedAt: null,
    settledOverride: null,
    deletedAt: null,
    activeRunId: null,
  }) as unknown as OrchestrationV2ThreadShell;

const run = <A, E>(
  body: (
    service: OrchestratorMcpService.OrchestratorMcpService["Service"],
    dispatched: Ref.Ref<ReadonlyArray<OrchestrationV2Command>>,
  ) => Effect.Effect<A, E>,
) =>
  Effect.gen(function* () {
    const dispatched = yield* Ref.make<ReadonlyArray<OrchestrationV2Command>>([]);
    const dependencies = Layer.mergeAll(
      Layer.mergeAll(NodeServices.layer, NodeCrypto.layer),
      Layer.mock(ThreadManagementService.ThreadManagementService)({
        getThreadShell: (threadId) =>
          Effect.succeed(threadId === parentThreadId ? shell(parentThreadId, false) : null),
        getShellSnapshot: () =>
          Effect.succeed({
            schemaVersion: 1,
            snapshotSequence: 0,
            threads: [shell(parentThreadId, false)],
            archivedThreads: [],
          }),
        getThreadRecords: (threadId) =>
          Effect.succeed(
            threadId === parentThreadId
              ? parentProjection
              : ({
                  thread: { id: threadId, title: "Child", modelSelection },
                  runs: [],
                } as unknown as OrchestrationV2ThreadProjection),
          ),
        dispatch: (command) =>
          Ref.update(dispatched, (commands) => [
            ...commands,
            command as OrchestrationV2Command,
          ]).pipe(Effect.as({ sequence: 1, storedEvents: [] } as never)),
        hasAcceptedReceipt: () => Effect.succeed(false),
        hasReceipt: () => Effect.succeed(false),
        assertProviderInstanceEnabled: () => Effect.void,
      }),
      Layer.mock(ProviderRegistry.ProviderRegistry)({
        getProviders: Effect.succeed([
          {
            instanceId: codexInstanceId,
            driver: ProviderDriverKind.make("codex"),
            enabled: true,
            installed: true,
            version: "test",
            status: "ready",
            auth: { status: "authenticated" },
            checkedAt: "2026-10-05T00:00:00.000Z",
            models: [{ slug: "gpt-5.4", name: "gpt-5.4", isCustom: false, capabilities: null }],
            slashCommands: [],
            skills: [],
          },
        ]),
      }),
      Layer.succeed(
        ProviderAdapterRegistry.ProviderAdapterRegistryV2,
        ProviderAdapterRegistry.ProviderAdapterRegistryV2.of({
          list: () => Effect.succeed([codexInstanceId]),
          get: (instanceId) =>
            Effect.succeed({
              instanceId,
            } as unknown as ProviderAdapter.ProviderAdapter["Service"]),
        }),
      ),
      Layer.mock(ProjectService.ProjectService)({ getById: () => Effect.succeedNone }),
      Layer.mock(ScheduledTaskService.ScheduledTaskService)({}),
      Layer.mock(ThreadLaunchService.ThreadLaunchService)({}),
      Layer.mock(SecretRequests.SecretRequests)({}),
      ServerSettings.layerTest(),
    );
    return yield* Effect.gen(function* () {
      const service = yield* OrchestratorMcpService.OrchestratorMcpService;
      return yield* body(service, dispatched);
    }).pipe(
      Effect.provide(
        OrchestratorMcpService.layer.pipe(
          Layer.provide(SqlitePersistence.layerMemory),
          Layer.provide(
            ServerConfig.layerTest(process.cwd(), { prefix: "t3-mcp-test-" }).pipe(
              Layer.provide(NodeServices.layer),
            ),
          ),
          Layer.provide(Layer.mock(RemoteDelegation.RemoteDelegation)({})),
          Layer.provide(Layer.mock(GitVcsDriver.GitVcsDriver)({})),
          Layer.provide(dependencies),
        ),
      ),
    );
  });

it.effect("records the calling thread on the threads create_threads starts", () =>
  run((service, dispatched) =>
    Effect.gen(function* () {
      yield* service.createThreads(scope, {
        threads: [{ title: "Split work" }],
        clientRequestId: "spawn-create-1",
      });
      const created = (yield* Ref.get(dispatched)).find(
        (command) => command.type === "thread.create",
      );
      assert.deepEqual(created?.type === "thread.create" ? created.startedBy : undefined, {
        kind: "thread",
        threadId: parentThreadId,
      });
    }),
  ),
);

it.effect("refuses sending to, waiting on, or interrupting the caller's own thread", () =>
  run((service, dispatched) =>
    Effect.gen(function* () {
      const sent = yield* service
        .sendToThread(scope, { threadId: parentThreadId, message: "Hello me" })
        .pipe(Effect.flip);
      assert.equal(sent.code, "invalid_request");
      const waited = yield* service
        .waitForThread(scope, { threadId: parentThreadId })
        .pipe(Effect.flip);
      assert.equal(waited.code, "invalid_request");
      const interrupted = yield* service
        .interruptThread(scope, { threadId: parentThreadId })
        .pipe(Effect.flip);
      assert.equal(interrupted.code, "invalid_request");
      assert.deepEqual(yield* Ref.get(dispatched), []);
    }),
  ),
);
