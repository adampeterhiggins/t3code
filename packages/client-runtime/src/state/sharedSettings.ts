import type { ExecutionEnvironmentCapabilities, ServerSettingsPatch } from "@t3tools/contracts";
import * as Struct from "effect/Struct";
import type { EnvironmentConnectionPhase } from "../connection/presentation.ts";

export function supportsSharedSettingsSync(environment: {
  readonly connection: { readonly phase: EnvironmentConnectionPhase };
  readonly serverConfig: object | null;
}): boolean {
  return environment.connection.phase === "connected" && environment.serverConfig !== null;
}

/**
 * One map-valued shared setting, merged across environments. The first environment to hold
 * an entry wins, so drift between servers never flips how that entry looks.
 */
export function mergeSharedSettingMaps<Value>(
  perEnvironment: Iterable<Readonly<Record<string, Value>>>,
): Readonly<Record<string, Value>> {
  const merged = new Map<string, Value>();
  for (const own of perEnvironment) {
    for (const [key, value] of Object.entries(own)) {
      if (!merged.has(key)) merged.set(key, value);
    }
  }
  return Object.fromEntries(merged);
}

const SHARED_SERVER_SETTING_KEYS = [
  "threadGroups",
  "automationsShowSettled",
  "organisations",
  "stopAtSubscriptionLimit",
] as const satisfies ReadonlyArray<keyof ServerSettingsPatch>;

export function splitSharedServerPatch(patch: ServerSettingsPatch) {
  return {
    sharedPatch: Struct.pick(patch, SHARED_SERVER_SETTING_KEYS),
    localPatch: Struct.omit(patch, SHARED_SERVER_SETTING_KEYS),
  };
}
export function filterSharedServerPatch(
  patch: ServerSettingsPatch,
  capabilities:
    | Pick<ExecutionEnvironmentCapabilities, "threadGroups" | "organisationStyles">
    | undefined,
): ServerSettingsPatch {
  if (capabilities?.threadGroups !== true) patch = Struct.omit(patch, ["threadGroups"]);
  if (capabilities?.organisationStyles !== true) patch = Struct.omit(patch, ["organisations"]);
  return patch;
}
