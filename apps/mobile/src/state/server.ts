import { createEnvironmentThemeAtoms } from "@t3tools/client-runtime/environment-themes";
import { createServerEnvironmentAtoms } from "@t3tools/client-runtime/state/server";
import {
  createOutdatedServerDescriptionCommand,
  createOutdatedServerUpdateCommand,
} from "@t3tools/client-runtime/state/outdatedServerUpdate";
import { createEnvironmentServerConfigsAtom } from "@t3tools/client-runtime/state/shell";

import { environmentCatalog } from "../connection/catalog";
import { connectionAtomRuntime } from "../connection/runtime";
import { environmentSession } from "./session";
import { startupListSettingsAtom } from "./startup-shells";

export const serverEnvironment = createServerEnvironmentAtoms(connectionAtomRuntime, {
  initialConfigValueAtom: environmentSession.initialConfigValueAtom,
  omitRefreshedProviders: true,
  startupListSettingsAtom,
});
export const describeOutdatedServer = createOutdatedServerDescriptionCommand(connectionAtomRuntime);
export const updateOutdatedServer = createOutdatedServerUpdateCommand(connectionAtomRuntime);
export const environmentServerConfigsAtom = createEnvironmentServerConfigsAtom({
  catalogValueAtom: environmentCatalog.catalogValueAtom,
  serverConfigValueAtom: serverEnvironment.configValueAtom,
});

/** Themes connected environments publish, and which environments let this device change them. */
export const environmentThemes = createEnvironmentThemeAtoms({
  serverConfigsAtom: environmentServerConfigsAtom,
  connectionStateAtom: environmentCatalog.stateAtom,
  publishPermissionAtom: serverEnvironment.publishEnvironmentTheme.permissionAtom,
});
