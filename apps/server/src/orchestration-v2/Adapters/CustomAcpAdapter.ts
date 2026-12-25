/** Custom agents advertise their own models, options, and modes through the shared ACP adapter. */
import type { CustomAcpSettings } from "@t3tools/contracts/settings";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { SelfInvocation } from "@t3tools/shared/nodeRuntime";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import type * as Scope from "effect/Scope";
import type * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import type * as EffectAcpErrors from "effect-acp/errors";
import type * as EffectAcpSchema from "effect-acp/compat";

import type * as AcpSessionRuntime from "@t3tools/provider-acp/server/AcpSessionRuntime";
import {
  CUSTOM_ACP_DRIVER_KIND,
  makeCustomAcpRuntime,
  resolveCustomAcpModeId,
  resolveCustomAcpModelUpdate,
} from "../../provider/acp/CustomAcpSupport.ts";
import {
  AcpProviderCapabilities,
  makeAcpAdapter,
  type AcpAdapterFlavor,
  type AcpAdapterRuntimeInput,
} from "@t3tools/provider-acp/server/adapter";

export interface CustomAcpAdapterOptions {
  readonly instanceId: ProviderInstanceId;
  readonly settings: Pick<CustomAcpSettings, "binaryPath" | "arguments">;
  /** Shown to the agent as the harness it runs in. */
  readonly harness: string;
  readonly environment: NodeJS.ProcessEnv;
  readonly childProcessSpawner: ChildProcessSpawner.ChildProcessSpawner["Service"];
  readonly selfInvocation: SelfInvocation;
  /** Slash commands the agent advertised for a workspace. */
  readonly onAvailableCommands: (
    commands: ReadonlyArray<EffectAcpSchema.AvailableCommand>,
    cwd: string,
  ) => Effect.Effect<void>;
  readonly nativeLogging?: Parameters<typeof makeAcpAdapter>[0]["nativeLogging"];
  readonly makeRuntime?: (
    input: AcpAdapterRuntimeInput,
  ) => Effect.Effect<
    AcpSessionRuntime.AcpSessionRuntime["Service"],
    EffectAcpErrors.AcpError,
    SecureRandom.SecureRandom | Scope.Scope
  >;
}

function makeCustomAcpAdapterFlavor(options: CustomAcpAdapterOptions): AcpAdapterFlavor {
  return {
    driver: CUSTOM_ACP_DRIVER_KIND,
    runtimeHarness: options.harness,
    capabilities: AcpProviderCapabilities,
    makeRuntime:
      options.makeRuntime ??
      (({ runtimePolicy: _runtimePolicy, processEnvironment, ...input }) =>
        makeCustomAcpRuntime({
          ...input,
          settings: options.settings,
          environment:
            processEnvironment === undefined
              ? options.environment
              : { ...options.environment, ...processEnvironment },
          childProcessSpawner: options.childProcessSpawner,
        })),
    applyModelSelection: Effect.fn("applyModelSelection")(function* ({
      runtime,
      startResult,
      modelSelection,
    }) {
      const configOptions = yield* runtime.getConfigOptions;
      const update = resolveCustomAcpModelUpdate({
        configOptions,
        models: startResult.sessionSetupResult.models,
        model: modelSelection.model,
      });
      if (update?.type === "config") {
        yield* runtime.setConfigOption(update.configId, update.value);
        return update.value;
      }
      if (update?.type === "session") {
        yield* runtime.setSessionModel(update.modelId);
        return update.modelId;
      }
      return undefined;
    }),
    sessionModeForPolicy: (policy, modeState) =>
      policy.interactionMode === "plan"
        ? undefined
        : resolveCustomAcpModeId({ runtimeMode: policy.runtimeMode, modeState }),
    onAvailableCommandsUpdate: options.onAvailableCommands,
  };
}

export function makeCustomAcpAdapter(options: CustomAcpAdapterOptions) {
  return makeAcpAdapter({
    instanceId: options.instanceId,
    flavor: makeCustomAcpAdapterFlavor(options),
    selfInvocation: options.selfInvocation,
    ...(options.nativeLogging === undefined ? {} : { nativeLogging: options.nativeLogging }),
  });
}
