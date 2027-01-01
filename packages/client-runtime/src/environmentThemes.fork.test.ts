import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { EnvironmentTheme } from "@t3tools/contracts/server";
import { customMobileThemeId, resolveMobileThemeIds } from "@t3tools/shared/mobileTheme";
import { environmentThemeFileFromDefinition } from "@t3tools/shared/themeFile";
import {
  createVividThemeColors,
  getDefaultThemeColors,
  hexToThemeRgb,
} from "@t3tools/shared/themeGenerator";
import type { ThemeDefinition } from "@t3tools/shared/themePalettes";
import * as Effect from "effect/Effect";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { describe, expect, it } from "vite-plus/test";

import {
  environmentThemeDefinition,
  installedThemes,
  mobileThemeIdFromSynced,
  ownThemesPatch,
  type PublishedThemes,
  readSavedMobileThemeId,
  syncedThemeIdOf,
} from "./environmentThemes.ts";
import type { AtomCommand } from "./state/runtime.ts";
import {
  createThemeSharing,
  followSharedThemes,
  storableTheme,
  themeSharingActions,
} from "./themeSharing.ts";

const laptop = EnvironmentId.make("laptop");
const server = EnvironmentId.make("server");

const nightfall: EnvironmentTheme = {
  id: "nightfall",
  name: "Nightfall",
  appearance: "dark",
  colors: { canvas: "oklch(0.2 0.02 270)", notARole: "#ffffff" },
  variants: { light: { accent: "#1e66f5" } },
};

const rosewood = storableTheme(
  environmentThemeDefinition({
    id: "rosewood",
    name: "Rosewood",
    appearance: "dark",
    canvas: "#14161f",
    accent: "#e5484d",
  }),
);

const shared = (theme: ThemeDefinition, css?: string): EnvironmentTheme => ({
  id: theme.id,
  ...environmentThemeFileFromDefinition(theme),
  ...(css === undefined ? {} : { css }),
});

const withCanvas = (theme: ThemeDefinition, canvas: string) =>
  storableTheme({ ...theme, colors: { ...theme.colors, canvas } });

describe("environment themes", () => {
  it("resolves a published file to the palette web shows", () => {
    expect(environmentThemeDefinition(nightfall)).toEqual({
      id: "nightfall",
      label: "Nightfall",
      appearance: "dark",
      colors: { ...getDefaultThemeColors("dark"), canvas: "oklch(0.2 0.02 270)" },
      variants: { light: { ...getDefaultThemeColors("light"), accent: "#1e66f5" } },
    });
    const seeded = environmentThemeDefinition({
      id: "seeded",
      name: "Seeded",
      appearance: "light",
      canvas: "#eff1f5",
      accent: "#7aa2f7",
      colors: { warning: "#ff0000" },
    });
    expect(seeded.colors).toEqual({
      ...createVividThemeColors("light", hexToThemeRgb("#eff1f5"), hexToThemeRgb("#7aa2f7")),
      warning: "#ff0000",
    });
  });

  it("keeps a theme an earlier release saved as picked, offline included", () => {
    const saved = {
      lightThemeId: readSavedMobileThemeId("environment:nightfall"),
      darkThemeId: readSavedMobileThemeId("environment:nightfall"),
    };
    const picked = { light: "custom:nightfall", dark: "custom:nightfall" };
    const own = [rosewood];
    expect(
      resolveMobileThemeIds({ ...saved, customThemes: installedThemes(own, [], [nightfall]) }),
    ).toEqual(picked);
    expect(readSavedMobileThemeId("custom:rosewood")).toBe("custom:rosewood");
    expect(readSavedMobileThemeId("missing")).toBeUndefined();
  });

  it("keeps a picked environment theme while this device's own themes change", () => {
    const saved = {
      lightThemeId: customMobileThemeId(nightfall),
      darkThemeId: customMobileThemeId(rosewood),
      customThemes: [rosewood],
      environmentThemes: [nightfall],
    };
    const removed = ownThemesPatch(saved, [nightfall, shared(rosewood)], {
      themes: [],
      removed: "rosewood",
    });
    expect(removed).toEqual({
      customThemes: [],
      lightThemeId: "custom:nightfall",
      darkThemeId: "t3-code",
      environmentThemes: [nightfall],
    });
    // Its own copy replaces the saved one.
    const edited = storableTheme(environmentThemeDefinition(nightfall));
    expect(
      ownThemesPatch(saved, [nightfall], { themes: [rosewood, edited] }).environmentThemes,
    ).toEqual([]);
  });

  it("names synced themes the way web does", () => {
    expect(syncedThemeIdOf("custom:nightfall")).toBe("nightfall");
    expect(syncedThemeIdOf("custom:material-you")).toBe("custom:material-you");
    const installed = installedThemes([rosewood], [nightfall], []);
    expect(mobileThemeIdFromSynced("nightfall", "dark", installed, false)).toBe("custom:nightfall");
    expect(mobileThemeIdFromSynced("rosewood", "light", installed, false)).toBeNull();
    expect(mobileThemeIdFromSynced("material-you", "dark", installed, false)).toBeNull();
  });
});

describe("theme sharing", () => {
  it("follows another device's edit without undoing one made here", () => {
    const published = (laptopTheme: ThemeDefinition, serverTheme: ThemeDefinition) =>
      new Map([
        [laptop, [shared(laptopTheme)]],
        [server, [shared(serverTheme)]],
      ]);
    const first = followSharedThemes({
      themes: [rosewood],
      published: published(rosewood, rosewood),
      bases: {},
    });
    expect(first?.themes).toEqual([rosewood]);
    const bases = first!.bases;

    // The server still has the old version; it must not win the theme back.
    const elsewhere = withCanvas(rosewood, "#202020");
    const followed = followSharedThemes({
      themes: [rosewood],
      published: published(elsewhere, rosewood),
      bases,
    });
    expect(followed?.themes[0]?.colors.canvas).toBe(elsewhere.colors.canvas);
    expect(
      followSharedThemes({
        themes: followed!.themes,
        published: published(elsewhere, rosewood),
        bases: followed!.bases,
      }),
    ).toBeNull();

    const here = withCanvas(rosewood, "#303030");
    expect(
      followSharedThemes({ themes: [here], published: published(elsewhere, rosewood), bases }),
    ).toBeNull();
  });

  it("offers only what the environments allow", () => {
    const own = [rosewood];
    const on = (...ids: ReadonlyArray<EnvironmentId>): PublishedThemes =>
      new Map([laptop, server].map((id) => [id, ids.includes(id) ? [shared(rosewood)] : []]));
    expect(themeSharingActions(rosewood, own, on(), [])).toEqual({
      share: null,
      stopSharing: false,
      remove: "here",
    });
    expect(themeSharingActions(rosewood, own, on(), [laptop]).share).toBe("share");
    expect(themeSharingActions(rosewood, own, on(laptop), [laptop])).toEqual({
      share: null,
      stopSharing: true,
      remove: "everywhere",
    });
    expect(themeSharingActions(rosewood, own, on(laptop), [laptop, server]).share).toBe("update");
    expect(themeSharingActions(rosewood, [], on(laptop, server), [laptop]).remove).toBeNull();
  });

  it("keeps an environment's custom CSS when it updates a shared theme", async () => {
    const published: PublishedThemes = new Map([
      [laptop, [shared(withCanvas(rosewood, "#202020"), ".app { color: red }")]],
      [server, [shared(rosewood)]],
    ]);
    const sent: Array<unknown> = [];
    const record = <Input>() =>
      ({
        label: "record",
        run: (_registry: unknown, input: unknown) =>
          Effect.sync(() => {
            sent.push(input);
          }),
      }) as unknown as AtomCommand<Input, unknown, unknown>;
    const failures = await createThemeSharing(
      AtomRegistry.make(),
      {
        publishedByEnvironmentAtom: Atom.make(published),
        publishedAtom: Atom.make([]),
        editableEnvironmentIdsAtom: Atom.make([laptop, server]),
      },
      { publishEnvironmentTheme: record(), unpublishEnvironmentTheme: record() },
    ).share(rosewood);
    expect(failures).toEqual([]);
    expect(sent).toEqual([
      {
        environmentId: laptop,
        input: {
          id: "rosewood",
          theme: { ...environmentThemeFileFromDefinition(rosewood), css: ".app { color: red }" },
        },
      },
    ]);
  });
});
