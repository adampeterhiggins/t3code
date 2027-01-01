import {
  createEnvironmentThemeAtoms,
  retainEnvironmentThemeCopies,
} from "@t3tools/client-runtime/environment-themes";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  createThemeSharing,
  followSharedThemes,
  type ThemeSharing,
} from "@t3tools/client-runtime/theme-sharing";
import type { ThemeDefinition } from "@t3tools/shared/themePalettes";
import { msg, type Msg } from "gt-i18n";

import { m } from "../i18n/messages.ts";
import { showAlert } from "../ui/uikit.ts";
import { environmentCatalog } from "./environmentCatalog.ts";
import {
  preferencesAtom,
  publishedThemesAtom,
  readPreferences,
  savePreferences,
} from "./preferences.ts";
import { appAtomRegistry } from "./registry.ts";
import { serverEnvironment } from "./server.ts";
import { environmentServerConfigsAtom } from "./threadList.ts";

/** Themes connected environments publish, and which environments let this device change them. */
export const environmentThemes = createEnvironmentThemeAtoms({
  serverConfigsAtom: environmentServerConfigsAtom,
  connectionStateAtom: environmentCatalog.stateAtom,
  publishPermissionAtom: serverEnvironment.publishEnvironmentTheme.permissionAtom,
});

let sharing: ThemeSharing | undefined;
const themeSharing = () =>
  (sharing ??= createThemeSharing(appAtomRegistry, environmentThemes, serverEnvironment));

async function settle(
  title: string | Msg,
  pending: Promise<ReadonlyArray<unknown>>,
): Promise<boolean> {
  const failures = await pending;
  if (failures.length === 0) return true;
  const reasons = failures.map((cause) => errorDisplayMessage(cause, m) ?? m(msg("Try again.")));
  void showAlert(m(title), [...new Set(reasons)].join("\n\n"));
  return false;
}

/** Shares a theme with the connected environments, and says so when one did not take it. */
export const shareTheme = (theme: ThemeDefinition) =>
  settle(msg("Couldn’t share theme"), themeSharing().share(theme));

/** Resolves to whether every environment took it back. */
export const stopSharingTheme = (theme: ThemeDefinition) =>
  settle(msg("Couldn’t stop sharing theme"), themeSharing().stopSharing(theme.id));

function update(): void {
  const published = appAtomRegistry.get(environmentThemes.publishedAtom);
  appAtomRegistry.set(publishedThemesAtom, published);
  const saved = readPreferences();
  const copies = retainEnvironmentThemeCopies(
    { light: saved.lightThemeId, dark: saved.darkThemeId },
    saved.customThemes,
    published,
    saved.environmentThemes,
  );
  // Comparing palettes parses their colors, which most launches have no reason to do.
  const followed = saved.customThemes.some(
    ({ id }) =>
      published.some((theme) => theme.id === id) ||
      Object.keys(saved.sharedThemeBases).some((key) => key.endsWith(`:${id}`)),
  )
    ? followSharedThemes({
        themes: saved.customThemes,
        published: appAtomRegistry.get(environmentThemes.publishedByEnvironmentAtom),
        bases: saved.sharedThemeBases,
      })
    : null;
  if (copies === saved.environmentThemes && followed === null) return;
  void savePreferences({
    environmentThemes: copies,
    ...(followed === null
      ? {}
      : { customThemes: followed.themes, sharedThemeBases: followed.bases }),
  }).catch(() => undefined);
}

/**
 * Shows the themes environments publish, keeps copies of picked ones for offline, and keeps this
 * device's shared themes in step with edits made on other devices.
 */
export function installEnvironmentThemes(): () => void {
  const unsubscribes = [
    appAtomRegistry.subscribe(preferencesAtom, update),
    appAtomRegistry.subscribe(environmentThemes.publishedByEnvironmentAtom, update),
  ];
  update();
  return () => {
    for (const unsubscribe of unsubscribes) unsubscribe();
  };
}
