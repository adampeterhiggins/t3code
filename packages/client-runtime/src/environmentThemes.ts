import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { EnvironmentTheme, ServerConfig } from "@t3tools/contracts/server";
import {
  customMobileThemeId,
  customThemesPatch,
  isMobileThemeId,
  MOBILE_THEME_IDS,
  type MobileThemeAppearance,
  mobileThemeAppearances,
  type MobileThemeId,
} from "@t3tools/shared/mobileTheme";
import {
  createVividThemeColors,
  getDefaultThemeColors,
  hexToThemeRgb,
} from "@t3tools/shared/themeGenerator";
import {
  RESERVED_THEME_IDS,
  type ThemeAppearance,
  type ThemeColors,
  type ThemeDefinition,
} from "@t3tools/shared/themePalettes";
import * as Equal from "effect/Equal";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import type { SupervisorConnectionState } from "./connection/model.ts";

// Mobile reads this at launch, so it stays clear of the CSS color parser in `theme-sharing`.

const NO_THEMES: ReadonlyArray<EnvironmentTheme> = [];

/** Resolves a published file the way web clients do, so every surface shows one palette. */
function publishedColors(
  theme: EnvironmentTheme,
  appearance: ThemeAppearance,
  overrides: Readonly<Record<string, string>> | undefined,
): ThemeColors {
  // A variant builds on stock defaults: seeds describe the base appearance only.
  const base =
    appearance === theme.appearance && theme.canvas !== undefined && theme.accent !== undefined
      ? createVividThemeColors(appearance, hexToThemeRgb(theme.canvas), hexToThemeRgb(theme.accent))
      : getDefaultThemeColors(appearance);
  const known = Object.entries(overrides ?? {}).filter(([role]) => Object.hasOwn(base, role));
  return { ...base, ...Object.fromEntries(known) };
}

// Palettes built from a definition are kept by its identity.
const definitions = new WeakMap<EnvironmentTheme, ThemeDefinition>();

/** A published theme as one of this device's own. */
export function environmentThemeDefinition(theme: EnvironmentTheme): ThemeDefinition {
  const known = definitions.get(theme);
  if (known !== undefined) return known;
  const other = theme.appearance === "dark" ? "light" : "dark";
  const variant = theme.variants?.[other];
  const seedsOnly =
    theme.canvas !== undefined &&
    theme.accent !== undefined &&
    theme.colors === undefined &&
    theme.variants === undefined;
  const definition: ThemeDefinition = {
    id: theme.id,
    label: theme.name,
    appearance: theme.appearance,
    colors: publishedColors(theme, theme.appearance, theme.colors),
    ...(variant === undefined
      ? {}
      : { variants: { [other]: publishedColors(theme, other, variant) } }),
    // The two-color editor would discard any color set by hand.
    ...(seedsOnly ? { managed: true } : {}),
  };
  definitions.set(theme, definition);
  return definition;
}

/**
 * Every theme this device can show: its own, then published ones, then saved copies of picked ones
 * no environment publishes now. Its own copy of a theme wins, as on web.
 */
export function installedThemes(
  own: ReadonlyArray<ThemeDefinition>,
  published: ReadonlyArray<EnvironmentTheme>,
  copies: ReadonlyArray<EnvironmentTheme>,
): ReadonlyArray<ThemeDefinition> {
  const ids = new Set(own.map(({ id }) => id));
  const themes = [...own];
  for (const theme of [...published, ...copies]) {
    if (ids.has(theme.id) || RESERVED_THEME_IDS.has(theme.id)) continue;
    ids.add(theme.id);
    themes.push(environmentThemeDefinition(theme));
  }
  return themes.length === own.length ? own : themes;
}

/**
 * Keeps a copy of each picked environment theme, so it still applies offline or after the
 * environment stops publishing it. Copies of themes no longer picked drop.
 */
export function retainEnvironmentThemeCopies(
  selected: Readonly<Record<MobileThemeAppearance, MobileThemeId>>,
  own: ReadonlyArray<ThemeDefinition>,
  published: ReadonlyArray<EnvironmentTheme>,
  copies: ReadonlyArray<EnvironmentTheme>,
): ReadonlyArray<EnvironmentTheme> {
  const retained = new Map<string, EnvironmentTheme>();
  for (const theme of [...published, ...copies]) {
    const id = customMobileThemeId(theme);
    if (id !== selected.light && id !== selected.dark) continue;
    if (retained.has(theme.id) || own.some((existing) => existing.id === theme.id)) continue;
    retained.set(theme.id, theme);
  }
  const next = [...retained.values()];
  return Equal.equals(next, copies) ? copies : next;
}

/**
 * What to save when this device's own themes change: the list, the picked themes, and the copies
 * of picked environment themes. `removed` is no longer shown, even while it is still published.
 */
export function ownThemesPatch(
  saved: Parameters<typeof customThemesPatch>[0] & {
    readonly environmentThemes?: ReadonlyArray<EnvironmentTheme>;
  },
  published: ReadonlyArray<EnvironmentTheme>,
  change: {
    readonly themes: ReadonlyArray<ThemeDefinition>;
    readonly selected?: ThemeDefinition | undefined;
    readonly removed?: string;
  },
) {
  const kept = (themes: ReadonlyArray<EnvironmentTheme>) =>
    themes.filter(({ id }) => id !== change.removed);
  const stillPublished = kept(published);
  const copies = kept(saved.environmentThemes ?? []);
  const patch = customThemesPatch(
    saved,
    change.themes,
    change.selected,
    installedThemes(change.themes, stillPublished, copies),
  );
  return {
    ...patch,
    environmentThemes: retainEnvironmentThemeCopies(
      { light: patch.lightThemeId, dark: patch.darkThemeId },
      change.themes,
      stillPublished,
      copies,
    ),
  };
}

const LEGACY_ENVIRONMENT_PREFIX = "environment:";

/** A saved theme id. Earlier fork releases kept picked environment themes as `environment:<id>`. */
export function readSavedMobileThemeId(value: unknown): MobileThemeId | undefined {
  const id =
    typeof value === "string" && value.startsWith(LEGACY_ENVIRONMENT_PREFIX)
      ? customMobileThemeId({ id: value.slice(LEGACY_ENVIRONMENT_PREFIX.length) })
      : value;
  return isMobileThemeId(id) ? id : undefined;
}

/** By `<environment id>:<theme id>`, see `followSharedThemes`. */
export type SharedThemeBases = Readonly<Record<string, string>>;

/** Saved bases, without unreadable ones. */
export function readSharedThemeBases(value: unknown): SharedThemeBases {
  return typeof value !== "object" || value === null
    ? {}
    : Object.fromEntries(
        Object.entries(value).filter(
          (entry): entry is [string, string] => typeof entry[1] === "string",
        ),
      );
}

/** Theme sync ids: built-in ids as they are, added themes by their bare id, as web stores them. */
export function syncedThemeIdOf(themeId: MobileThemeId): string {
  if (!themeId.startsWith("custom:")) return themeId;
  const id = themeId.slice("custom:".length);
  return (MOBILE_THEME_IDS as readonly string[]).includes(id) ? themeId : id;
}

/** Null when this device cannot show the synced theme in that appearance. */
export function mobileThemeIdFromSynced(
  id: string,
  appearance: MobileThemeAppearance,
  installed: ReadonlyArray<ThemeDefinition>,
  systemColorsAvailable: boolean,
): MobileThemeId | null {
  if ((MOBILE_THEME_IDS as readonly string[]).includes(id)) {
    return id === "material-you" && !systemColorsAvailable ? null : (id as MobileThemeId);
  }
  const theme = installed.find(
    (candidate) => candidate.id === id || customMobileThemeId(candidate) === id,
  );
  return theme !== undefined && mobileThemeAppearances(theme).includes(appearance)
    ? customMobileThemeId(theme)
    : null;
}

export type PublishedThemes = ReadonlyMap<EnvironmentId, ReadonlyArray<EnvironmentTheme>>;

/** What connected environments publish, and which of them let this device change it. */
export function createEnvironmentThemeAtoms<E>(input: {
  readonly serverConfigsAtom: Atom.Atom<ReadonlyMap<EnvironmentId, ServerConfig>>;
  readonly connectionStateAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<AsyncResult.AsyncResult<SupervisorConnectionState, E>>;
  readonly publishPermissionAtom: (environmentId: EnvironmentId) => Atom.Atom<boolean>;
}) {
  // Every reconnect delivers a fresh but usually identical list; keeping the previous one keeps
  // the palettes built from it.
  const publishedByEnvironmentAtom = Atom.make((get): PublishedThemes => {
    const next = new Map<EnvironmentId, ReadonlyArray<EnvironmentTheme>>();
    for (const [environmentId, { environmentThemes }] of get(input.serverConfigsAtom)) {
      // A server from before shared themes sends none at all.
      if (environmentThemes !== undefined) next.set(environmentId, environmentThemes);
    }
    const previous = Option.getOrNull(get.self<PublishedThemes>());
    return previous !== null && Equal.equals(previous, next) ? previous : next;
  }).pipe(Atom.withLabel("environment-themes-by-environment"));

  /** The first environment wins a shared id. */
  const publishedAtom = Atom.make((get): ReadonlyArray<EnvironmentTheme> => {
    const themes = new Map<string, EnvironmentTheme>();
    for (const published of get(publishedByEnvironmentAtom).values()) {
      for (const theme of published) if (!themes.has(theme.id)) themes.set(theme.id, theme);
    }
    return themes.size === 0 ? NO_THEMES : [...themes.values()];
  }).pipe(Atom.withLabel("environment-themes"));

  const editableEnvironmentIdsAtom = Atom.make((get): ReadonlyArray<EnvironmentId> =>
    [...get(publishedByEnvironmentAtom).keys()].filter((environmentId) => {
      const connection = AsyncResult.getOrElse(
        get(input.connectionStateAtom(environmentId)),
        () => null,
      );
      return connection?.phase === "connected" && get(input.publishPermissionAtom(environmentId));
    }),
  ).pipe(Atom.withLabel("environment-theme-editable-environments"));

  return { publishedByEnvironmentAtom, publishedAtom, editableEnvironmentIdsAtom };
}

export type EnvironmentThemeAtoms = ReturnType<typeof createEnvironmentThemeAtoms>;
