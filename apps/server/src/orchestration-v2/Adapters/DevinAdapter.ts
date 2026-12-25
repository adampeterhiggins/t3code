/** Shares registry Devin protocol handling while applying the dedicated instance configuration. */
import { type DevinSettings } from "@t3tools/contracts/settings";
import { type ModelSelection } from "@t3tools/contracts/modelSelection";
import { ProviderDriverKind, type ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { type OrchestrationV2ProviderCapabilities } from "@t3tools/contracts/orchestrationV2";
import type { SelfInvocation } from "@t3tools/shared/nodeRuntime";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import type * as Scope from "effect/Scope";
import type * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import type * as EffectAcpErrors from "effect-acp/errors";

import type * as AcpSessionRuntime from "@t3tools/provider-acp/server/AcpSessionRuntime";
import {
  applyDevinAcpModelSelection,
  DEVIN_ACP_CLIENT_CAPABILITIES_META,
  makeDevinAcpRuntime,
  resolveDevinModeId,
} from "../../provider/acp/DevinAcpSupport.ts";
import {
  DEVIN_CONTEXT_OPTION_ID,
  inferDevinContextWindowTokens,
} from "../../provider/devinModelCatalog.ts";
import {
  hasCandidateSkillMention,
  planDevinSkillDispatch,
} from "../../provider/Drivers/DevinSkillDispatch.ts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import {
  AcpProviderCapabilities,
  makeAcpAdapter,
  type AcpAdapterFlavor,
  type AcpAdapterRuntimeInput,
} from "@t3tools/provider-acp/server/adapter";
import {
  extractDevinSubagentUpdate,
  normalizeDevinSessionUpdate,
  normalizeDevinToolCall,
} from "@t3tools/provider-acp-registry/server/devinAcp";

export const DEVIN_PROVIDER = ProviderDriverKind.make("devin");

const DevinProviderCapabilities = {
  ...AcpProviderCapabilities,
  sessions: {
    ...AcpProviderCapabilities.sessions,
    supportsModelSwitchInSession: true,
  },
  subagents: {
    ...AcpProviderCapabilities.subagents,
    supportsSubagents: true,
    exposesSubagentThreadIds: true,
    emitsSubagentLifecycle: true,
  },
  tools: {
    ...AcpProviderCapabilities.tools,
    supportsMcpTools: true,
  },
} satisfies OrchestrationV2ProviderCapabilities;

export interface DevinAdapterOptions {
  readonly instanceId: ProviderInstanceId;
  readonly settings: Pick<DevinSettings, "binaryPath">;
  /** The instance's process environment, including its private `XDG_DATA_HOME`. */
  readonly environment: NodeJS.ProcessEnv;
  readonly childProcessSpawner: ChildProcessSpawner.ChildProcessSpawner["Service"];
  readonly selfInvocation: SelfInvocation;
  /** Enabled, user-invocable skill names for a workspace (`devin skills list`). */
  readonly skillNames: (cwd: string) => Effect.Effect<ReadonlySet<string>>;
  readonly nativeLogging?: Parameters<typeof makeAcpAdapter>[0]["nativeLogging"];
  readonly makeRuntime?: (
    input: AcpAdapterRuntimeInput,
  ) => Effect.Effect<
    AcpSessionRuntime.AcpSessionRuntime["Service"],
    EffectAcpErrors.AcpError,
    SecureRandom.SecureRandom | Scope.Scope
  >;
}

/**
 * The context window for a grouped Devin selection: the 1M context variant
 * when selected, else the family's known window.
 */
export function devinModelContextWindow(selection: ModelSelection): number | undefined {
  const context = selection.options?.find((option) => option.id === DEVIN_CONTEXT_OPTION_ID);
  if (context?.value === "1m") return 1_000_000;
  return inferDevinContextWindowTokens(selection.model);
}

/**
 * Rewrites known `$skill` mentions to Devin's `@skills:name`. Discovery only
 * runs when the prompt has a candidate token; failures send the text as is.
 */
export function dispatchDevinSkills(input: {
  readonly text: string;
  readonly cwd: string | null;
  readonly skillNames: (cwd: string) => Effect.Effect<ReadonlySet<string>>;
}): Effect.Effect<string> {
  if (input.cwd === null || !hasCandidateSkillMention(input.text)) {
    return Effect.succeed(input.text);
  }
  return input
    .skillNames(input.cwd)
    .pipe(Effect.map((names) => planDevinSkillDispatch(input.text, names)?.prompt ?? input.text));
}

function makeDevinAcpAdapterFlavor(options: DevinAdapterOptions): AcpAdapterFlavor {
  return {
    driver: DEVIN_PROVIDER,
    runtimeHarness: "Devin",
    capabilities: DevinProviderCapabilities,
    clientCapabilitiesMeta: DEVIN_ACP_CLIENT_CAPABILITIES_META,
    normalizeSessionUpdate: normalizeDevinSessionUpdate,
    normalizeToolCall: normalizeDevinToolCall,
    extractSubagentUpdate: extractDevinSubagentUpdate,
    makeRuntime:
      options.makeRuntime ??
      (({ runtimePolicy, processEnvironment, ...input }) =>
        makeDevinAcpRuntime({
          ...input,
          devinSettings: options.settings,
          environment:
            processEnvironment === undefined
              ? options.environment
              : { ...options.environment, ...processEnvironment },
          childProcessSpawner: options.childProcessSpawner,
          runtimeMode: runtimePolicy.runtimeMode,
        })),
    applyModelSelection: ({ runtime, modelSelection }) =>
      applyDevinAcpModelSelection({
        runtime,
        model: modelSelection.model,
        selections: modelSelection.options,
        mapError: (cause) => cause,
      }),
    // Plan turns keep the build mode; the shared adapter switches to `plan`
    // on top of it and restores the build mode afterwards.
    sessionModeForPolicy: (policy, modeState) =>
      policy.interactionMode === "plan"
        ? undefined
        : resolveDevinModeId({ runtimeMode: policy.runtimeMode, modeState }),
    transformPromptText: ({ text, cwd }) =>
      dispatchDevinSkills({ text, cwd, skillNames: options.skillNames }),
  };
}

export const makeDevinAdapter = Effect.fn("makeDevinAdapter")(function* (
  options: DevinAdapterOptions,
) {
  const adapter = yield* makeAcpAdapter({
    instanceId: options.instanceId,
    flavor: makeDevinAcpAdapterFlavor(options),
    selfInvocation: options.selfInvocation,
    // Same ownership as Devin through the ACP Registry: Devin runs commands
    // through client terminals, so T3 streams their output and owns the
    // process tree on interrupt, with the instance's environment.
    clientTerminals: {
      environment: options.environment,
      shellCommands: true,
    },
    ...(options.nativeLogging === undefined ? {} : { nativeLogging: options.nativeLogging }),
  });
  return {
    ...adapter,
    openSession: (input) =>
      adapter.openSession(input).pipe(
        Effect.map((session) => ({
          ...session,
          getModelContextWindow: devinModelContextWindow,
        })),
      ),
  } satisfies ProviderAdapter.ProviderAdapter["Service"];
});
