import { createContext, startTransition, use, useMemo, type ReactNode } from "react";
import { AppState, Appearance, Platform, useColorScheme } from "react-native";

import { manufacturer } from "expo-device";
import {
  resolveAndroidNavigationStyle,
  type AndroidNavigationStyle,
} from "../../../lib/androidNavigationStyle";

import { useAtomValue } from "@effect/atom-react";
import {
  installedThemes,
  ownThemesPatch,
  retainEnvironmentThemeCopies,
} from "@t3tools/client-runtime/environment-themes";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { withMobileTheme } from "@t3tools/client-runtime/theme-editor";
import type { ThemeDefinition } from "@t3tools/shared/themePalettes";
import * as Atom from "effect/reactivity/Atom";
import * as AsyncResult from "effect/reactivity/AsyncResult";

import { ScopedTheme, ScopedVariables, Uniwind } from "uniwind";

import {
  resolveAppearance,
  resolveAppearancePreferences,
  type ResolvedAppearance,
} from "../../../lib/appearancePreferences";
import {
  DEFAULT_UNIFIED_SETTINGS,
  MAX_APPEARANCE_CONTRAST,
  MIN_APPEARANCE_CONTRAST,
} from "@t3tools/contracts/settings";
import {
  MOBILE_FONT_FAMILIES,
  MOBILE_MONO_FONT_FAMILIES,
  resolveMobileFontId,
  resolveMobileMonoFontId,
  type MobileFontFamilies,
  type MobileFontId,
  type MobileMonoFontId,
} from "../../../lib/fontFamilies";
import { appAtomRegistry } from "../../../state/atom-registry";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../../state/preferences";
import { environmentThemes } from "../../../state/server";
import { useAtomCommand } from "../../../state/use-atom-command";
import type { Preferences } from "../../../persistence/mobile-preferences";
import {
  isSystemColorsAvailable,
  readSystemColorPalettes,
  type MaterialYouPalettes,
} from "../../../lib/materialYouPalette";
import { materialYouPaletteToMobileThemeVariables } from "../../../lib/materialYouTheme";
import { getMobileThemeRuntimeVariables } from "../../../lib/mobileThemeVariables";
import type { MobileThemeVariables } from "../../../lib/mobileTheme";
import {
  applyMobileContrast,
  createMobileThemePairPatch,
  createMobileThemeSelectionPatch,
  normalizeMobileThemeMode,
  resolveMobileThemeIds,
  type MobileThemeAppearance,
  type MobileThemeId,
  type MobileThemeIds,
  type MobileThemeMode,
} from "../../../lib/mobileTheme";
import {
  createMobileThemeRuntimeOperations,
  getMobileUniwindThemeName,
  type MobileThemeRuntimeState,
} from "../../../lib/mobileThemeRuntime";

interface AppearancePreferencesContextValue {
  readonly appearance: ResolvedAppearance;
  readonly themeId: MobileThemeId;
  readonly themeIds: MobileThemeIds;
  /** Themes added on this device and ones from connected environments. */
  readonly customThemes: ReadonlyArray<ThemeDefinition>;
  /** The ones saved on this device. */
  readonly deviceThemes: ReadonlyArray<ThemeDefinition>;
  /** Adds or replaces a theme, and with `select` uses it where it has a palette. */
  /** Rejects when the theme could not be stored; the list is then as it was. */
  readonly saveCustomTheme: (
    theme: ThemeDefinition,
    options: { readonly select: boolean },
  ) => Promise<void>;
  readonly removeCustomTheme: (theme: ThemeDefinition) => void;
  readonly themeMode: MobileThemeMode;
  readonly androidNavigationStyle: AndroidNavigationStyle;
  readonly setAndroidNavigationStyle: (value: AndroidNavigationStyle) => void;
  readonly themeAppearance: MobileThemeAppearance;
  readonly systemColorsAvailable: boolean;
  readonly systemColorsActive: boolean;
  readonly themeVariables: MobileThemeVariables;
  readonly themeVariablesByAppearance: Readonly<
    Record<MobileThemeAppearance, MobileThemeVariables>
  >;
  readonly systemColorPalettes: ReturnType<typeof readSystemColorPalettes>;
  readonly isReady: boolean;
  readonly setThemeIdForAppearance: (
    appearance: MobileThemeAppearance,
    value: MobileThemeId,
  ) => void;
  readonly setThemeIdForBothAppearances: (value: MobileThemeId) => void;
  readonly setThemeMode: (value: MobileThemeMode) => void;
  readonly setBaseFontSize: (value: number) => void;
  readonly fontId: MobileFontId;
  readonly fontFamilies: MobileFontFamilies;
  readonly setFontId: (value: MobileFontId) => void;
  readonly monoFontId: MobileMonoFontId;
  readonly monoFontFamily: string;
  readonly setMonoFontId: (value: MobileMonoFontId) => void;
  readonly setTerminalFontSize: (value: number | null) => void;
  readonly setCodeFontSize: (value: number | null) => void;
  readonly setCodeWordBreak: (value: boolean) => void;
  readonly mathRenderingEnabled: boolean;
  readonly setMathRenderingEnabled: (value: boolean) => void;
  readonly appearanceContrast: number;
  readonly setAppearanceContrast: (value: number) => void;
}

const AppearancePreferencesContext = createContext<AppearancePreferencesContextValue | null>(null);

function storedPreferencesOf<E>(result: AsyncResult.AsyncResult<Preferences, E>) {
  return AsyncResult.isSuccess(result) ? result.value : null;
}

/**
 * Material You palettes follow the system wallpaper, which can change while the
 * app is in the background.
 */
const systemColorPalettesAtom = Atom.make((get): MaterialYouPalettes | null => {
  const initial = readSystemColorPalettes();
  if (!isSystemColorsAvailable) return initial;
  let current = initial;
  const refresh = () => {
    const next = readSystemColorPalettes();
    if (JSON.stringify(current) === JSON.stringify(next)) return;
    current = next;
    get.setSelf(next);
  };
  const subscription = AppState.addEventListener("change", (state) => {
    if (state === "active") refresh();
  });
  const focusSubscription = AppState.addEventListener("focus", refresh);
  get.addFinalizer(() => {
    subscription.remove();
    focusSubscription.remove();
  });
  return initial;
}).pipe(Atom.withLabel("mobile:system-color-palettes"));

const NO_CUSTOM_THEMES: ReadonlyArray<ThemeDefinition> = [];

function installedThemesOf(
  stored: Preferences | null,
  published = appAtomRegistry.get(environmentThemes.publishedAtom),
): ReadonlyArray<ThemeDefinition> {
  return installedThemes(
    stored?.customThemes ?? NO_CUSTOM_THEMES,
    published,
    stored?.environmentThemes ?? [],
  );
}

/** The picked themes this device can show, among its own and the environments'. */
export function resolveStoredThemeIds(stored: Preferences | null): MobileThemeIds {
  return resolveMobileThemeIds({ ...stored, customThemes: installedThemesOf(stored) });
}

// Every preference save reads the themes again. Keeping the same array when nothing in it changed
// keeps the palettes, and the whole app under them, from being rebuilt.
const customThemesAtom = Atom.make((get) =>
  installedThemesOf(
    storedPreferencesOf(get(mobilePreferencesAtom)),
    get(environmentThemes.publishedAtom),
  ),
).pipe(
  Atom.withEquality(
    (left: ReadonlyArray<ThemeDefinition>, right: ReadonlyArray<ThemeDefinition>) =>
      left === right ||
      (left.length === right.length && JSON.stringify(left) === JSON.stringify(right)),
  ),
);

function resolveThemeVariablesByAppearance(
  themeIds: MobileThemeIds,
  palettes: MaterialYouPalettes | null,
  customThemes: ReadonlyArray<ThemeDefinition>,
  contrast: number,
): Readonly<Record<MobileThemeAppearance, MobileThemeVariables>> {
  const resolve = (appearance: MobileThemeAppearance) => {
    const base = getMobileThemeRuntimeVariables(
      themeIds[appearance],
      appearance,
      Platform.OS,
      customThemes,
    );
    const variables =
      themeIds[appearance] === "material-you" && palettes
        ? materialYouPaletteToMobileThemeVariables(palettes[appearance], appearance, base)
        : base;
    return applyMobileContrast(variables, appearance, contrast);
  };
  return { light: resolve("light"), dark: resolve("dark") };
}

/** The appearance whose theme is on screen, read from the native scheme. */
export function resolveThemeAppearance(stored: Preferences | null): MobileThemeAppearance {
  const themeMode = normalizeMobileThemeMode(stored?.themeMode);
  if (themeMode !== "system") return themeMode;
  return Appearance.getColorScheme() === "dark" ? "dark" : "light";
}

function runtimeStateFor(stored: Preferences | null): MobileThemeRuntimeState {
  return {
    baseFontSize: resolveAppearancePreferences(stored).baseFontSize,
    fontId: resolveMobileFontId(stored?.fontId),
    monoFontId: resolveMobileMonoFontId(stored?.monoFontId),
    themeMode: normalizeMobileThemeMode(stored?.themeMode),
    themeAppearance: resolveThemeAppearance(stored),
  };
}

const themeRuntimeStateAtom = Atom.make((get) =>
  runtimeStateFor(storedPreferencesOf(get(mobilePreferencesAtom))),
).pipe(
  Atom.withEquality(
    (left: MobileThemeRuntimeState, right: MobileThemeRuntimeState) =>
      left.baseFontSize === right.baseFontSize &&
      left.fontId === right.fontId &&
      left.monoFontId === right.monoFontId &&
      left.themeMode === right.themeMode &&
      left.themeAppearance === right.themeAppearance,
  ),
);

// Native appearance and Uniwind text variables are process-global, so the
// last applied state is too. Setters apply ahead of the preference write so the
// first frame after a change already uses it; the atom subscription then sees
// no difference.
let appliedRuntimeState: MobileThemeRuntimeState | null = null;

function applyThemeRuntime(next: MobileThemeRuntimeState) {
  for (const operation of createMobileThemeRuntimeOperations(appliedRuntimeState, next)) {
    if (operation.kind === "update-text-variables") {
      Uniwind.updateCSSVariables(operation.themeName, operation.variables);
      continue;
    }
    if (operation.kind === "set-appearance-mode") {
      Appearance.setColorScheme(
        operation.themeMode === "system" ? "unspecified" : operation.appearance,
      );
    }
  }
  appliedRuntimeState = next;
}

function currentRuntimeState() {
  return appliedRuntimeState ?? appAtomRegistry.get(themeRuntimeStateAtom);
}

/**
 * App-lifetime: applies theme preferences to the native runtime and holds the
 * system palette listeners. Holding them here instead of `keepAlive` lets the
 * fast-refresh disposer release the replaced module's AppState listeners.
 */
export function installAppearanceRuntime(): () => void {
  const unsubscribeRuntime = appAtomRegistry.subscribe(themeRuntimeStateAtom, applyThemeRuntime, {
    immediate: true,
  });
  const releasePalettes = appAtomRegistry.mount(systemColorPalettesAtom);
  return () => {
    unsubscribeRuntime();
    releasePalettes();
  };
}

export function AppearancePreferencesProvider(props: { readonly children: ReactNode }) {
  const preferencesResult = useAtomValue(mobilePreferencesAtom);
  const savePreferences = useAtomCommand(saveMobilePreferences);
  const systemColorScheme = useColorScheme() === "dark" ? "dark" : "light";
  const storedPreferences = AsyncResult.isSuccess(preferencesResult)
    ? preferencesResult.value
    : null;
  const preferences = useMemo(
    () => resolveAppearancePreferences(storedPreferences),
    [storedPreferences],
  );
  const androidNavigationStyle = resolveAndroidNavigationStyle(
    storedPreferences?.androidNavigationStyle,
    manufacturer,
    process.env.EXPO_PUBLIC_T3_FLOATING_TABS === "1",
  );
  const themeMode = normalizeMobileThemeMode(storedPreferences?.themeMode);
  const themeAppearance = themeMode === "system" ? systemColorScheme : themeMode;
  const customThemes = useAtomValue(customThemesAtom);
  const resolvedThemeIds = resolveMobileThemeIds({ ...storedPreferences, customThemes });
  const themeIds = useMemo<MobileThemeIds>(
    () => ({ light: resolvedThemeIds.light, dark: resolvedThemeIds.dark }),
    [resolvedThemeIds.dark, resolvedThemeIds.light],
  );
  const deviceThemes = storedPreferences?.customThemes ?? NO_CUSTOM_THEMES;
  const themeId = themeIds[themeAppearance];
  const systemColorsActive = themeId === "material-you" && isSystemColorsAvailable;
  const systemColorPalettes = useAtomValue(systemColorPalettesAtom);
  const appearanceContrast = Math.min(
    MAX_APPEARANCE_CONTRAST,
    Math.max(
      MIN_APPEARANCE_CONTRAST,
      storedPreferences?.appearanceContrast ?? DEFAULT_UNIFIED_SETTINGS.appearanceContrast,
    ),
  );
  const themeVariablesByAppearance = resolveThemeVariablesByAppearance(
    themeIds,
    systemColorPalettes,
    customThemes,
    appearanceContrast,
  );
  const themeVariables = themeVariablesByAppearance[themeAppearance];
  const activeThemeName = getMobileUniwindThemeName(themeId, themeAppearance);
  const { baseFontSize, codeFontSize, codeWordBreak, terminalFontSize } = preferences;
  const appearance = useMemo(
    () => resolveAppearance({ baseFontSize, codeFontSize, codeWordBreak, terminalFontSize }),
    [baseFontSize, codeFontSize, codeWordBreak, terminalFontSize],
  );
  const isReady = AsyncResult.isSuccess(preferencesResult);
  const updatePreferences = (patch: Partial<Preferences>) => {
    startTransition(() => {
      void savePreferences(patch);
    });
  };

  const updateThemePreferences = (patch: {
    readonly lightThemeId?: MobileThemeId;
    readonly darkThemeId?: MobileThemeId;
    readonly themeId?: MobileThemeId;
    readonly themeMode?: MobileThemeMode;
  }) => {
    const { lightThemeId, darkThemeId } = patch;
    if (lightThemeId === undefined || darkThemeId === undefined) {
      void savePreferences(patch);
      return;
    }
    const current = storedPreferencesOf(appAtomRegistry.get(mobilePreferencesAtom));
    void savePreferences({
      ...patch,
      environmentThemes: retainEnvironmentThemeCopies(
        { light: lightThemeId, dark: darkThemeId },
        current?.customThemes ?? NO_CUSTOM_THEMES,
        appAtomRegistry.get(environmentThemes.publishedAtom),
        current?.environmentThemes ?? [],
      ),
    });
  };

  const setThemeIdForAppearance = (appearance: MobileThemeAppearance, value: MobileThemeId) => {
    // Read at call time: a second pick before the next render must build on
    // the first one's optimistic write.
    const selected = resolveStoredThemeIds(
      storedPreferencesOf(appAtomRegistry.get(mobilePreferencesAtom)),
    );
    updateThemePreferences(
      createMobileThemeSelectionPatch(selected, themeAppearance, appearance, value),
    );
  };

  const setThemeIdForBothAppearances = (value: MobileThemeId) => {
    updateThemePreferences(createMobileThemePairPatch(value));
  };

  const updateCustomThemes = (
    change: (themes: ReadonlyArray<ThemeDefinition>) => ReadonlyArray<ThemeDefinition>,
    options: { readonly selected?: ThemeDefinition | undefined; readonly removed?: string },
  ) => {
    const current = storedPreferencesOf(appAtomRegistry.get(mobilePreferencesAtom)) ?? {};
    const patch = ownThemesPatch(current, appAtomRegistry.get(environmentThemes.publishedAtom), {
      themes: change(current.customThemes ?? NO_CUSTOM_THEMES),
      ...options,
    });
    return savePreferences({
      ...patch,
      themeId: themeAppearance === "dark" ? patch.darkThemeId : patch.lightThemeId,
    });
  };
  const saveCustomTheme = async (theme: ThemeDefinition, options: { readonly select: boolean }) => {
    const result = await updateCustomThemes((themes) => withMobileTheme(themes, theme), {
      selected: options.select ? theme : undefined,
    });
    if (result._tag === "Failure") throw squashAtomCommandFailure(result);
  };
  const removeCustomTheme = (theme: ThemeDefinition) =>
    void updateCustomThemes((themes) => themes.filter(({ id }) => id !== theme.id), {
      removed: theme.id,
    });

  const setThemeMode = (value: MobileThemeMode) => {
    const current = currentRuntimeState();

    // Clear forced appearance before publishing System so useColorScheme batches the system palette into the preference commit.
    if (value === "system") {
      Appearance.setColorScheme("unspecified");
    }
    const nextAppearance =
      value === "system" ? (Appearance.getColorScheme() === "dark" ? "dark" : "light") : value;
    const next = {
      ...current,
      themeAppearance: nextAppearance,
      themeMode: value,
    };

    if (value === "system") {
      appliedRuntimeState = next;
    } else {
      applyThemeRuntime(next);
    }
    updateThemePreferences({ themeMode: value });
  };

  const setAndroidNavigationStyle = (value: AndroidNavigationStyle) =>
    updatePreferences({ androidNavigationStyle: value });

  const setBaseFontSize = (value: number) => {
    applyThemeRuntime({ ...currentRuntimeState(), baseFontSize: value });
    updatePreferences({ baseFontSize: value });
  };

  const fontId = resolveMobileFontId(storedPreferences?.fontId);
  const setFontId = (value: MobileFontId) => {
    applyThemeRuntime({ ...currentRuntimeState(), fontId: value });
    updatePreferences({ fontId: value });
  };

  const monoFontId = resolveMobileMonoFontId(storedPreferences?.monoFontId);
  const setMonoFontId = (value: MobileMonoFontId) => {
    applyThemeRuntime({ ...currentRuntimeState(), monoFontId: value });
    updatePreferences({ monoFontId: value });
  };

  const setTerminalFontSize = (value: number | null) => {
    updatePreferences({ terminalFontSize: value });
  };

  const setCodeFontSize = (value: number | null) => {
    updatePreferences({ codeFontSize: value });
  };

  const setCodeWordBreak = (value: boolean) => {
    updatePreferences({ codeWordBreak: value });
  };

  const mathRenderingEnabled = storedPreferences?.mathRenderingEnabled === true;
  const setMathRenderingEnabled = (value: boolean) =>
    updatePreferences({ mathRenderingEnabled: value });
  const setAppearanceContrast = (value: number) => updatePreferences({ appearanceContrast: value });

  const value = useMemo(
    (): AppearancePreferencesContextValue => ({
      appearance,
      themeId,
      themeIds,
      customThemes,
      deviceThemes,
      saveCustomTheme,
      removeCustomTheme,
      themeMode,
      androidNavigationStyle,
      setAndroidNavigationStyle,
      themeAppearance,
      systemColorsAvailable: isSystemColorsAvailable,
      systemColorsActive,
      themeVariables,
      themeVariablesByAppearance,
      systemColorPalettes,
      isReady,
      setThemeIdForAppearance,
      setThemeIdForBothAppearances,
      setThemeMode,
      setBaseFontSize,
      fontId,
      fontFamilies: MOBILE_FONT_FAMILIES[fontId],
      setFontId,
      monoFontId,
      monoFontFamily: MOBILE_MONO_FONT_FAMILIES[monoFontId],
      setMonoFontId,
      setTerminalFontSize,
      setCodeFontSize,
      setCodeWordBreak,
      mathRenderingEnabled,
      setMathRenderingEnabled,
      appearanceContrast,
      setAppearanceContrast,
    }),
    [
      appearance,
      themeId,
      themeIds,
      customThemes,
      deviceThemes,
      saveCustomTheme,
      removeCustomTheme,
      themeMode,
      androidNavigationStyle,
      setAndroidNavigationStyle,
      themeAppearance,
      systemColorsActive,
      themeVariables,
      themeVariablesByAppearance,
      systemColorPalettes,
      isReady,
      setThemeIdForAppearance,
      setThemeIdForBothAppearances,
      setThemeMode,
      setBaseFontSize,
      fontId,
      setFontId,
      monoFontId,
      setMonoFontId,
      setTerminalFontSize,
      setCodeFontSize,
      setCodeWordBreak,
      mathRenderingEnabled,
      setMathRenderingEnabled,
      appearanceContrast,
      setAppearanceContrast,
    ],
  );

  return (
    <AppearancePreferencesContext.Provider value={value}>
      <ScopedTheme theme={activeThemeName}>
        <ScopedVariables variables={themeVariables}>{props.children}</ScopedVariables>
      </ScopedTheme>
    </AppearancePreferencesContext.Provider>
  );
}

export function useAppearancePreferences(): AppearancePreferencesContextValue {
  const context = use(AppearancePreferencesContext);
  if (!context) {
    throw new Error("useAppearancePreferences must be used within AppearancePreferencesProvider");
  }
  return context;
}

export function useAndroidFloatingTabs() {
  const { androidNavigationStyle } = useAppearancePreferences();
  return Platform.OS === "android" && androidNavigationStyle === "one-ui";
}
