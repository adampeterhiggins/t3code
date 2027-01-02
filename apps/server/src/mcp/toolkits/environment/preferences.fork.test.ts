import { assert, it } from "@effect/vitest";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import * as ServerEnvironment from "../../../environment/ServerEnvironment.ts";
import * as McpSignIn from "../../../mcpApps/McpSignIn.ts";
import * as ThreadCommandExecutor from "../../../orchestration-v2/ThreadCommandExecutor.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import { descriptorOf } from "../../../peer/PeerLinks.testkit.ts";
import * as PeerForwarding from "../../../peer/PeerForwarding.ts";
import * as HostResources from "../../../resourceTelemetry/HostResources.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { liveThreadShell } from "../../McpToolAccess.testkit.ts";
import * as EnvironmentHandlers from "./handlers.ts";
import { EnvironmentToolkit } from "./tools.ts";

const environmentId = EnvironmentId.make("environment-here");
const threadId = ThreadId.make("thread");

const services = Layer.mergeAll(
  ServerSettings.layerTest({ pythonInterpreterPath: "/usr/bin/python3" }),
  Layer.succeed(PeerForwarding.PeerForwarding, {} as never),
  Layer.succeed(HostResources.HostResources, {} as never),
  Layer.succeed(McpSignIn.McpSignIn, {} as never),
  Layer.succeed(ThreadManagementService.ThreadManagementService, {
    getThreadShell: (thread: ThreadId) => Effect.succeed(liveThreadShell(thread)),
  } as never),
  Layer.succeed(ThreadCommandExecutor.ThreadCommandExecutor, {
    withLock: (_: ThreadId, effect: Effect.Effect<unknown>) => effect,
  } as never),
  Layer.succeed(
    ServerEnvironment.ServerEnvironment,
    ServerEnvironment.ServerEnvironment.of({
      getEnvironmentId: Effect.succeed(environmentId),
      getDescriptor: Effect.succeed(descriptorOf(environmentId, "here")),
    }),
  ),
  Layer.succeed(McpInvocationContext.McpInvocationContext, {
    environmentId,
    requestNamespace: "test",
    thread: {
      threadId,
      providerSessionId: "session",
      providerInstanceId: ProviderInstanceId.make("codex"),
    },
    client: undefined,
    capabilities: new Set(["orchestration" as const]),
    issuedAt: 0,
  }),
);

it.effect("does not set what the user has to agree to, and says which tool asks", () =>
  Effect.gen(function* () {
    const toolkit = yield* EnvironmentToolkit;
    const settings = yield* ServerSettings.ServerSettingsService;
    const update = (patch: { pythonInterpreterPath: string; environmentName?: string }) =>
      toolkit
        .handle("t3_environment_preferences_update", patch)
        .pipe(Effect.flatMap(Stream.runLast), Effect.map(Option.getOrThrow));
    const refused = yield* update({
      pythonInterpreterPath: "/tmp/python",
      environmentName: "New",
    });
    assert.isTrue(refused.isFailure);
    assert.include((refused.result as Error).message, "t3_settings_update");
    const saved = yield* settings.getSettings;
    assert.equal(saved.pythonInterpreterPath, "/usr/bin/python3");
    assert.notEqual(saved.environmentName, "New");
    yield* update({ pythonInterpreterPath: "" });
    assert.equal((yield* settings.getSettings).pythonInterpreterPath, "");
  }).pipe(
    Effect.provide(
      McpToolAccess.HandlersLayer.layer(EnvironmentHandlers.layer).pipe(
        Layer.provideMerge(services),
      ),
    ),
  ),
);
