import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { SyncedTheme } from "@t3tools/contracts/settings";
import {
  installedThemes,
  mobileThemeIdFromSynced,
  retainEnvironmentThemeCopies,
  syncedThemeIdOf,
} from "@t3tools/client-runtime/environment-themes";
import {
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  nextThemeSyncAction,
  rememberThemeSyncSetAt,
  type ThemePair,
} from "@t3tools/client-runtime/theme-sync";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { getMessages, msg } from "gt-react-native";

import * as Dialog from "../../../components/ui/Dialog";
import { isSystemColorsAvailable } from "../../../lib/materialYouPalette";
import { customMobileThemeId } from "../../../lib/mobileTheme";
import type { Preferences } from "../../../persistence/mobile-preferences";
import { appAtomRegistry } from "../../../state/atom-registry";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../../state/preferences";
import {
  environmentServerConfigsAtom,
  environmentThemes,
  serverEnvironment,
} from "../../../state/server";
import { resolveStoredThemeIds, resolveThemeAppearance } from "./AppearancePreferencesProvider";
import { shareTheme } from "./themeSharing";

function readPreferences(): Preferences | null {
  const result = appAtomRegistry.get(mobilePreferencesAtom);
  return AsyncResult.isSuccess(result) ? result.value : null;
}

function localPair(preferences: Preferences): ThemePair {
  const ids = resolveStoredThemeIds(preferences);
  return { light: syncedThemeIdOf(ids.light), dark: syncedThemeIdOf(ids.dark) };
}

/** The newest change any connected environment holds. */
function newestSyncedTheme(): {
  readonly theme: SyncedTheme | null;
  readonly environmentIds: ReadonlyArray<EnvironmentId>;
} {
  let theme: SyncedTheme | null = null;
  const environmentIds: EnvironmentId[] = [];
  for (const [environmentId, config] of appAtomRegistry.get(environmentServerConfigsAtom)) {
    environmentIds.push(environmentId);
    const candidate = config.settings.syncedTheme;
    if (candidate !== null && (theme === null || candidate.setAt > theme.setAt)) theme = candidate;
  }
  return { theme, environmentIds };
}

function adoptPatch(preferences: Preferences, theme: SyncedTheme): Partial<Preferences> {
  const own = preferences.customThemes ?? [];
  const published = appAtomRegistry.get(environmentThemes.publishedAtom);
  const copies = preferences.environmentThemes ?? [];
  const available = installedThemes(own, published, copies);
  const current = resolveStoredThemeIds(preferences);
  const light =
    mobileThemeIdFromSynced(theme.light, "light", available, isSystemColorsAvailable) ??
    current.light;
  const dark =
    mobileThemeIdFromSynced(theme.dark, "dark", available, isSystemColorsAvailable) ?? current.dark;
  return {
    lightThemeId: light,
    darkThemeId: dark,
    themeId: resolveThemeAppearance(preferences) === "dark" ? dark : light,
    environmentThemes: retainEnvironmentThemeCopies({ light, dark }, own, published, copies),
  };
}

async function push(
  preferences: Preferences,
  environmentIds: ReadonlyArray<EnvironmentId>,
  theme: SyncedTheme,
) {
  // Other devices can only show a theme added here once it is shared, and current.
  const picked = Object.values(resolveStoredThemeIds(preferences));
  for (const own of preferences.customThemes ?? []) {
    if (!picked.includes(customMobileThemeId(own))) continue;
    await shareTheme(own);
  }
  const failures = await Promise.all(
    environmentIds.map(async (environmentId) => {
      const result = await runAtomCommand(
        appAtomRegistry,
        serverEnvironment.updateSettings,
        { environmentId, input: { patch: { syncedTheme: theme } } },
        { label: "theme sync", reportFailure: true, reportDefect: true },
      );
      if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return null;
      const error = squashAtomCommandFailure(result);
      return error instanceof Error ? error.message : String(error);
    }),
  );
  // Any environment that took it carries the change to the other devices.
  if (failures.every((failure) => failure !== null) && failures.length > 0) {
    Dialog.alert((await getMessages())(msg("Could not sync theme")), failures.join("\n\n"));
  }
}

let baseline: ThemePair | null = null;

function evaluate(): void {
  const preferences = readPreferences();
  if (preferences === null || preferences.themeSyncEnabled !== true) return;
  const { theme: synced, environmentIds } = newestSyncedTheme();
  if (environmentIds.length === 0) return;
  const local = localPair(preferences);
  baseline ??= local;
  const seenSetAts = preferences.themeSyncSeenSetAts ?? [];
  const action = nextThemeSyncAction({
    local,
    baseline,
    synced,
    seenSetAts,
    now: new Date().toISOString(),
  });
  if (action === null) return;

  const seen = { themeSyncSeenSetAts: rememberThemeSyncSetAt(seenSetAts, action.theme.setAt) };
  if (action.type === "push") {
    baseline = local;
    void runAtomCommand(appAtomRegistry, saveMobilePreferences, seen);
    void push(preferences, environmentIds, action.theme);
    return;
  }
  const patch = { ...adoptPatch(preferences, action.theme), ...seen };
  baseline = localPair({ ...preferences, ...patch });
  void runAtomCommand(appAtomRegistry, saveMobilePreferences, patch);
}

/** Turning sync on adopts the environments' synced theme, or starts it from this device. */
export function setThemeSyncEnabled(enabled: boolean): void {
  baseline = null;
  void runAtomCommand(appAtomRegistry, saveMobilePreferences, {
    themeSyncEnabled: enabled,
    themeSyncSeenSetAts: [],
  });
}

/** App-lifetime: follows and publishes the theme pair while theme sync is on. */
export function installThemeSync(): () => void {
  const unsubscribes = [
    appAtomRegistry.subscribe(mobilePreferencesAtom, evaluate),
    appAtomRegistry.subscribe(environmentServerConfigsAtom, evaluate),
    appAtomRegistry.subscribe(environmentThemes.publishedAtom, evaluate),
  ];
  evaluate();
  return () => {
    for (const unsubscribe of unsubscribes) unsubscribe();
  };
}
