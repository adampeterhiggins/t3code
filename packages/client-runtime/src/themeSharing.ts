import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  EnvironmentTheme,
  EnvironmentThemePublishInput,
  EnvironmentThemeUnpublishInput,
} from "@t3tools/contracts/server";
import { getDefaultThemeColors, toCanonicalThemeColor } from "@t3tools/shared/themeColors";
import { environmentThemeFileFromDefinition } from "@t3tools/shared/themeFile";
import {
  THEME_COLOR_ROLES,
  type ThemeAppearance,
  type ThemeColors,
  type ThemeDefinition,
} from "@t3tools/shared/themePalettes";
import * as Hash from "effect/Hash";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";

import {
  environmentThemeDefinition,
  type EnvironmentThemeAtoms,
  type PublishedThemes,
  type SharedThemeBases,
} from "./environmentThemes.ts";
import {
  type AtomCommand,
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "./state/runtime.ts";

function storableColors(appearance: ThemeAppearance, colors: ThemeColors): ThemeColors {
  const defaults = getDefaultThemeColors(appearance);
  return Object.fromEntries(
    THEME_COLOR_ROLES.map((role) => [role, toCanonicalThemeColor(colors[role]) ?? defaults[role]]),
  ) as ThemeColors;
}

/** `theme` with its colors as a device saves them. A file written by hand can have unreadable ones. */
export function storableTheme(theme: ThemeDefinition): ThemeDefinition {
  const other = theme.appearance === "dark" ? "light" : "dark";
  const variant = theme.variants?.[other];
  return {
    ...theme,
    colors: storableColors(theme.appearance, theme.colors),
    ...(variant === undefined ? {} : { variants: { [other]: storableColors(other, variant) } }),
  };
}

/** Stands for a theme's name and palettes. Mobile keeps no custom CSS, so that is left out. */
function themeFingerprint(theme: ThemeDefinition): string {
  const { css: _css, ...file } = environmentThemeFileFromDefinition(storableTheme(theme));
  return String(Hash.string(JSON.stringify(file)));
}

const publishedFingerprints = new WeakMap<EnvironmentTheme, string>();

function publishedFingerprint(theme: EnvironmentTheme): string {
  let fingerprint = publishedFingerprints.get(theme);
  if (fingerprint === undefined) {
    fingerprint = themeFingerprint(environmentThemeDefinition(theme));
    publishedFingerprints.set(theme, fingerprint);
  }
  return fingerprint;
}

const findPublished = (published: PublishedThemes, environmentId: EnvironmentId, id: string) =>
  published.get(environmentId)?.find((theme) => theme.id === id);

/** What a theme's menu offers besides editing it. */
export interface ThemeSharingActions {
  /** "update" when an environment this device can change lacks it or has another version. */
  readonly share: "share" | "update" | null;
  readonly stopSharing: boolean;
  readonly remove: "here" | "everywhere" | null;
}

export function themeSharingActions(
  theme: ThemeDefinition,
  own: ReadonlyArray<ThemeDefinition>,
  published: PublishedThemes,
  editable: ReadonlyArray<EnvironmentId>,
): ThemeSharingActions {
  const publishers = [...published.keys()].filter((environmentId) =>
    findPublished(published, environmentId, theme.id),
  );
  const added = own.some(({ id }) => id === theme.id);
  const canStop = publishers.some((environmentId) => editable.includes(environmentId));
  const fingerprint = themeFingerprint(theme);
  const current = editable.every((environmentId) => {
    const match = findPublished(published, environmentId, theme.id);
    return match !== undefined && publishedFingerprint(match) === fingerprint;
  });
  return {
    share:
      !added || editable.length === 0 || (publishers.length > 0 && current)
        ? null
        : publishers.length === 0
          ? "share"
          : "update",
    stopSharing: added && canStop,
    // An environment this device cannot change would only bring the theme back.
    remove:
      !added && !publishers.every((environmentId) => editable.includes(environmentId))
        ? null
        : canStop
          ? "everywhere"
          : "here",
  };
}

/**
 * A shared theme follows edits made on other devices while it still matches the version this
 * device last saw that environment share (its base), as on web. Null when nothing changes.
 */
export function followSharedThemes(input: {
  readonly themes: ReadonlyArray<ThemeDefinition>;
  readonly published: PublishedThemes;
  readonly bases: SharedThemeBases;
}): { readonly themes: ReadonlyArray<ThemeDefinition>; readonly bases: SharedThemeBases } | null {
  const bases: Record<string, string> = {};
  for (const [key, base] of Object.entries(input.bases)) {
    const separator = key.lastIndexOf(":");
    const environmentId = key.slice(0, separator) as EnvironmentId;
    const id = key.slice(separator + 1);
    if (!input.themes.some((theme) => theme.id === id)) continue;
    if (input.published.has(environmentId) && !findPublished(input.published, environmentId, id)) {
      continue;
    }
    bases[key] = base;
  }
  let themesChanged = false;
  const themes = input.themes.map((saved) => {
    let theme = saved;
    for (const environmentId of input.published.keys()) {
      const match = findPublished(input.published, environmentId, saved.id);
      if (match === undefined) continue;
      const key = `${environmentId}:${saved.id}`;
      const shared = publishedFingerprint(match);
      const local = themeFingerprint(theme);
      if (local !== shared) {
        if (bases[key] !== local) continue;
        const { managed: _managed, ...followed } = environmentThemeDefinition(match);
        theme = storableTheme(followed);
        themesChanged = true;
      }
      bases[key] = shared;
    }
    return theme;
  });
  const keys = Object.keys(bases);
  const basesChanged =
    keys.length !== Object.keys(input.bases).length ||
    keys.some((key) => bases[key] !== input.bases[key]);
  if (!themesChanged && !basesChanged) return null;
  return { themes: themesChanged ? themes : input.themes, bases };
}

type ThemeCommand<Input> = AtomCommand<
  { readonly environmentId: EnvironmentId; readonly input: Input },
  unknown,
  unknown
>;

/** Shares themes with every environment this device can change, and takes them back. */
export function createThemeSharing(
  registry: AtomRegistry.AtomRegistry,
  atoms: EnvironmentThemeAtoms,
  commands: {
    readonly publishEnvironmentTheme: ThemeCommand<EnvironmentThemePublishInput>;
    readonly unpublishEnvironmentTheme: ThemeCommand<EnvironmentThemeUnpublishInput>;
  },
) {
  const runEach = async <Input>(
    command: ThemeCommand<Input>,
    targets: ReadonlyArray<{ readonly environmentId: EnvironmentId; readonly input: Input }>,
  ) => {
    const failures = await Promise.all(
      targets.map(async (target) => {
        const result = await runAtomCommand(registry, command, target, { reportFailure: false });
        return result._tag !== "Failure" || isAtomCommandInterrupted(result)
          ? []
          : [squashAtomCommandFailure(result)];
      }),
    );
    return failures.flat();
  };
  return {
    /** Resolves to what went wrong, one cause for each environment that did not take it. */
    share: (theme: ThemeDefinition): Promise<ReadonlyArray<unknown>> => {
      const published = registry.get(atoms.publishedByEnvironmentAtom);
      const fingerprint = themeFingerprint(theme);
      const { css: _css, ...file } = environmentThemeFileFromDefinition(storableTheme(theme));
      return runEach(
        commands.publishEnvironmentTheme,
        registry.get(atoms.editableEnvironmentIdsAtom).flatMap((environmentId) => {
          const match = findPublished(published, environmentId, theme.id);
          if (match !== undefined && publishedFingerprint(match) === fingerprint) return [];
          // Custom CSS applies on web and desktop, so this device must not drop it.
          const css = match?.css === undefined ? {} : { css: match.css };
          return [{ environmentId, input: { id: theme.id, theme: { ...file, ...css } } }];
        }),
      );
    },
    stopSharing: (themeId: string): Promise<ReadonlyArray<unknown>> => {
      const published = registry.get(atoms.publishedByEnvironmentAtom);
      return runEach(
        commands.unpublishEnvironmentTheme,
        registry
          .get(atoms.editableEnvironmentIdsAtom)
          .filter((environmentId) => findPublished(published, environmentId, themeId))
          .map((environmentId) => ({ environmentId, input: { id: themeId } })),
      );
    },
  };
}

export type ThemeSharing = ReturnType<typeof createThemeSharing>;
