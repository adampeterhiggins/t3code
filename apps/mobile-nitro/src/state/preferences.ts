import { installedThemes } from "@t3tools/client-runtime/environment-themes";
import type { EnvironmentTheme } from "@t3tools/contracts/server";
import type { ThemeDefinition } from "@t3tools/shared/themePalettes";
import { T3Voice } from "app-t3voice";
import * as Atom from "effect/reactivity/Atom";
import { Appearance } from "nitro-ui-renderer";

import { applyLanguage } from "../i18n/messages.ts";
import { t3Platform } from "../platform/native.ts";
import { applyLoadedConnectionTraces, setConnectionTracesEnabled } from "./connectionTraces.ts";
import {
  decodePreferences,
  DEFAULT_PREFERENCES,
  encodePreferences,
  type Preferences,
} from "./preferences.logic.ts";
import { PREFERENCES_FILE, readPreferencesFile } from "./preferencesFile.ts";
import { appAtomRegistry } from "./registry.ts";

export const preferencesAtom = Atom.make<Preferences>(DEFAULT_PREFERENCES).pipe(
  Atom.keepAlive,
  Atom.withLabel("nitro:preferences"),
);

/** Themes connected environments publish. `installEnvironmentThemes` keeps it current. */
export const publishedThemesAtom = Atom.make<ReadonlyArray<EnvironmentTheme>>([]).pipe(
  Atom.keepAlive,
  Atom.withLabel("nitro:published-themes"),
);

/** Every theme this device can show besides the built-in ones. */
export const installedThemesAtom = Atom.make((get) => {
  const { customThemes, environmentThemes } = get(preferencesAtom);
  return installedThemes(customThemes, get(publishedThemesAtom), environmentThemes);
}).pipe(
  // Every preference save runs this, and every view reads its theme from it.
  Atom.withEquality(
    (left: ReadonlyArray<ThemeDefinition>, right: ReadonlyArray<ThemeDefinition>) =>
      left.length === right.length && left.every((theme, index) => theme === right[index]),
  ),
  Atom.keepAlive,
  Atom.withLabel("nitro:installed-themes"),
);

export const preferencesLoadedAtom = Atom.make(false).pipe(
  Atom.keepAlive,
  Atom.withLabel("nitro:preferences-loaded"),
);

/** The device's languages in preference order, for the "system" language setting. */
function systemLocales(): ReadonlyArray<string> {
  const locales: string[] = [];
  try {
    locales.push(...new T3Voice().preferredLocales());
  } catch {}
  // Android's T3Voice lists none; Hermes reports the device locale.
  try {
    locales.push(Intl.DateTimeFormat().resolvedOptions().locale);
  } catch {}
  return locales;
}

let loading: Promise<void> | undefined;
let writes: Promise<void> = Promise.resolve();

/**
 * Reads and applies the saved preferences, once. Launch waits for it before the app module loads, so
 * the first render already has the saved shelves, filters and theme, and nothing can save a
 * preference before they are read.
 */
export function loadPreferences(): Promise<void> {
  return (loading ??= readPreferencesFile().then(applyPreferences));
}

function applyPreferences(raw: string | undefined): void {
  const preferences = raw === undefined ? DEFAULT_PREFERENCES : decodePreferences(raw);
  if (preferences !== DEFAULT_PREFERENCES) appAtomRegistry.set(preferencesAtom, preferences);
  Appearance.setColorScheme(preferences.theme);
  applyLoadedConnectionTraces(preferences.connectionTracesEnabled);
  void applyLanguage(preferences.language, systemLocales());
  appAtomRegistry.set(preferencesLoadedAtom, true);
}

export function readPreferences(): Preferences {
  return appAtomRegistry.get(preferencesAtom);
}

/** Applies `patch` now and writes the file after any earlier save. */
export function savePreferences(patch: Partial<Preferences>): Promise<void> {
  const next = { ...readPreferences(), ...patch };
  appAtomRegistry.set(preferencesAtom, next);
  if (patch.theme !== undefined) Appearance.setColorScheme(patch.theme);
  if (patch.language !== undefined) void applyLanguage(patch.language, systemLocales());
  if (patch.connectionTracesEnabled !== undefined) {
    setConnectionTracesEnabled(patch.connectionTracesEnabled);
  }
  writes = writes
    .catch(() => undefined)
    .then(() => t3Platform().writeDocumentFile(PREFERENCES_FILE, encodePreferences(next)));
  return writes;
}
