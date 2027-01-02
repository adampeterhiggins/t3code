import type { ServerConfig } from "@t3tools/contracts/server";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import type * as Atom from "effect/reactivity/Atom";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./runtime.ts";

/** Whether a machine can keep its settings the same as the ones linked to it. */
export const offersSettingsSync = (
  config: Pick<ServerConfig, "environment"> | null | undefined,
): boolean => config?.environment.capabilities.settingsSync === true;

export function createSettingsSyncEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return {
    /** How a machine and the ones linked to it stand. Only for one that can sync settings. */
    overview: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:settings-sync:overview",
      tag: WS_METHODS.settingsSyncSubscribe,
    }),
    preview: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:settings-sync:preview",
      tag: WS_METHODS.settingsSyncPreview,
    }),
    update: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:settings-sync:update",
      tag: WS_METHODS.settingsSyncUpdate,
    }),
  };
}
