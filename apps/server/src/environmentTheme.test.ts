import { symlinksSupported } from "@t3tools/shared/testing/symlinks";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Deferred from "effect/Deferred";
import { type EnvironmentThemePublishInput, EnvironmentThemeFile } from "@t3tools/contracts/server";
import { ServerSettingsError } from "@t3tools/contracts/settings";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import * as ServerConfig from "./config.ts";
import * as EnvironmentTheme from "./environmentTheme.ts";
import { ServerSettingsService } from "./serverSettings.ts";

const encodeThemeFile = Schema.encodeSync(Schema.fromJsonString(EnvironmentThemeFile));

const NIGHTFALL_THEME: EnvironmentThemeFile = {
  name: "Nightfall",
  appearance: "dark",
  canvas: "#1a1b26",
  accent: "#7aa2f7",
};

const SHARED_THEME: EnvironmentThemeFile = {
  version: 1,
  name: "Shared Light",
  appearance: "light",
  colors: { canvas: "#eff1f5", accent: "#1e66f5" },
};

const withEnvironmentThemes = <A, E>(
  seeds: Readonly<Record<string, string>>,
  body: Effect.Effect<
    A,
    E,
    | EnvironmentTheme.EnvironmentThemeService
    | ServerConfig.ServerConfig
    | FileSystem.FileSystem
    | Path.Path
    | Scope.Scope
  >,
  options: {
    /** Receives each theme and appearance the service makes the environment default. */
    selected?: Array<{ readonly theme?: string; readonly appearance?: string }>;
    wrapFileSystem?: (fs: FileSystem.FileSystem) => FileSystem.FileSystem;
    linkedDirectory?: string;
    /** When returning true, `updateSettings` fails so `apply` exercises its rollback path. */
    failSelect?: () => boolean;
  } = {},
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3code-environment-theme-" });
    const themesDir = path.join(baseDir, "userdata", "themes");
    if (options.linkedDirectory === undefined) {
      yield* fs.makeDirectory(themesDir, { recursive: true });
      for (const [filename, contents] of Object.entries(seeds)) {
        yield* fs.writeFileString(path.join(themesDir, filename), contents);
      }
    } else {
      yield* fs.makeDirectory(path.dirname(themesDir), { recursive: true });
      yield* fs.symlink(options.linkedDirectory, themesDir);
    }

    const layerSettings =
      options.selected === undefined && options.failSelect === undefined
        ? ServerSettingsService.layerTest()
        : Layer.effect(
            ServerSettingsService,
            Effect.map(ServerSettingsService, (settings) =>
              ServerSettingsService.of({
                ...settings,
                updateSettings: (patch) =>
                  (options.failSelect?.()
                    ? Effect.fail(
                        new ServerSettingsError({
                          operation: "write-file",
                          settingsPath: path.join(baseDir, "settings.json"),
                        }),
                      )
                    : settings.updateSettings(patch)
                  ).pipe(
                    Effect.tap(() =>
                      Effect.sync(() => {
                        options.selected?.push({
                          ...(patch.defaultTheme === undefined
                            ? {}
                            : { theme: patch.defaultTheme }),
                          ...(patch.defaultAppearance === undefined
                            ? {}
                            : { appearance: patch.defaultAppearance }),
                        });
                      }),
                    ),
                  ),
              }),
            ),
          ).pipe(Layer.provide(ServerSettingsService.layerTest()));

    return yield* body.pipe(
      Effect.provide(
        EnvironmentTheme.layer.pipe(
          Layer.provideMerge(ServerConfig.layerTest(process.cwd(), baseDir)),
          Layer.provideMerge(layerSettings),
          Layer.provide(Layer.succeed(FileSystem.FileSystem, options.wrapFileSystem?.(fs) ?? fs)),
        ),
      ),
    );
  }).pipe(Effect.provide(NodeServices.layer));

const currentThemes = Effect.gen(function* () {
  const environmentTheme = yield* EnvironmentTheme.EnvironmentThemeService;
  return yield* environmentTheme.current;
});

type ReplaceWatchedDirectory = <E>(replace: Effect.Effect<void, E>) => Effect.Effect<void, E>;

const withWatchedEnvironmentThemes = <A, E>(
  seeds: Readonly<Record<string, string>>,
  body: (
    awaitWatch: Effect.Effect<void>,
    replaceWatchedDirectory: ReplaceWatchedDirectory,
  ) => Parameters<typeof withEnvironmentThemes<A, E>>[1],
  linkedDirectory?: string,
) =>
  Effect.gen(function* () {
    const watchReady = yield* Queue.sliding<void>(1);
    const awaitWatch = Queue.take(watchReady);
    const replaceWatchedDirectory = <E>(replace: Effect.Effect<void, E>) =>
      Queue.clear(watchReady).pipe(Effect.andThen(replace), Effect.andThen(awaitWatch));
    yield* withEnvironmentThemes(seeds, body(awaitWatch, replaceWatchedDirectory), {
      ...(linkedDirectory === undefined ? {} : { linkedDirectory }),
      wrapFileSystem: (fs) =>
        FileSystem.FileSystem.of({
          ...fs,
          watch: (directory, options) =>
            fs.watch(directory, {
              ...options,
              onReady: () => {
                options?.onReady?.();
                Queue.offerUnsafe(watchReady, undefined);
              },
            }),
        }),
    });
  });

describe("environment theme", () => {
  it.effect("follows the directory rather than the set read at start", () =>
    withEnvironmentThemes(
      { "nightfall.json": encodeThemeFile(NIGHTFALL_THEME) },
      Effect.gen(function* () {
        const { environmentThemesDir } = yield* ServerConfig.ServerConfig;
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;

        yield* fs.writeFileString(
          path.join(environmentThemesDir, "shared-light.json"),
          encodeThemeFile(SHARED_THEME),
        );
        assert.equal((yield* currentThemes).length, 2);

        yield* fs.remove(path.join(environmentThemesDir, "nightfall.json"));
        assert.deepEqual(
          (yield* currentThemes).map((theme) => theme.id),
          ["shared-light"],
        );
      }),
    ),
  );

  it.effect("never replays a set older than the snapshot it started from", () =>
    withEnvironmentThemes(
      { "nightfall.json": encodeThemeFile(NIGHTFALL_THEME) },
      Effect.gen(function* () {
        const environmentTheme = yield* EnvironmentTheme.EnvironmentThemeService;
        const { environmentThemesDir } = yield* ServerConfig.ServerConfig;
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;

        yield* fs.writeFileString(
          path.join(environmentThemesDir, "shared-light.json"),
          encodeThemeFile(SHARED_THEME),
        );
        const seen = yield* Queue.unbounded<ReadonlyArray<{ readonly id: string }>>();
        yield* Stream.runForEach(environmentTheme.streamChanges, (themes) =>
          Queue.offer(seen, themes),
        ).pipe(Effect.forkScoped);
        assert.deepEqual(
          (yield* Queue.take(seen)).map((theme) => theme.id),
          ["nightfall", "shared-light"],
        );
        yield* fs.remove(path.join(environmentThemesDir, "nightfall.json"));
        yield* currentThemes;
        assert.deepEqual(
          (yield* Queue.take(seen)).map((theme) => theme.id),
          ["shared-light"],
        );
      }),
    ),
  );

  it.live.skipIf(!symlinksSupported)(
    "publishes edits after the target of a symlinked themes directory is restored",
    () =>
      withWatchedEnvironmentThemes(
        { "nightfall.json": encodeThemeFile(NIGHTFALL_THEME) },
        Effect.fnUntraced(function* (
          awaitWatch: Effect.Effect<void>,
          replaceWatchedDirectory: ReplaceWatchedDirectory,
        ) {
          const service = yield* EnvironmentTheme.EnvironmentThemeService;
          const { environmentThemesDir } = yield* ServerConfig.ServerConfig;
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const outside = yield* fs.makeTempDirectoryScoped({ prefix: "t3code-linked-themes-" });
          const targetParent = path.join(outside, "active-parent");
          const target = path.join(targetParent, "active");
          const restored = path.join(outside, "restored");
          yield* fs.makeDirectory(target, { recursive: true });
          yield* fs.makeDirectory(restored);
          let linkTarget = target;
          if ((yield* HostProcess.Platform) !== "win32") {
            const userdata = path.dirname(environmentThemesDir);
            const anchor = path.join(targetParent, "anchor");
            yield* fs.makeDirectory(anchor);
            yield* fs.makeDirectory(path.join(userdata, "active"));
            yield* fs.symlink(anchor, path.join(userdata, "alias"));
            linkTarget = "alias/../active";
          }
          yield* fs.writeFileString(
            path.join(target, "shared-light.json"),
            encodeThemeFile(SHARED_THEME),
          );
          yield* fs.writeFileString(
            path.join(restored, "nightfall.json"),
            encodeThemeFile(NIGHTFALL_THEME),
          );

          const snapshots = yield* service.streamChanges.pipe(
            Stream.map((themes) => themes.map((theme) => theme.name)),
            Stream.toQueue({ capacity: "unbounded" }),
          );
          assert.deepEqual(yield* Queue.take(snapshots), ["Nightfall"]);

          yield* awaitWatch;
          yield* replaceWatchedDirectory(
            fs
              .rename(environmentThemesDir, path.join(outside, "original"))
              .pipe(Effect.andThen(fs.symlink(linkTarget, environmentThemesDir))),
          );
          assert.deepEqual(
            yield* Stream.fromQueue(snapshots).pipe(
              Stream.filter((names) => names.length > 0),
              Stream.runHead,
              Effect.map((names) => names.valueOrUndefined),
            ),
            ["Shared Light"],
          );

          yield* fs.writeFileString(
            path.join(target, "nightfall.json"),
            encodeThemeFile(NIGHTFALL_THEME),
          );
          assert.deepEqual(yield* Queue.take(snapshots), ["Nightfall", "Shared Light"]);

          yield* fs.rename(target, path.join(outside, "previous"));
          assert.deepEqual(yield* service.current, []);
          assert.deepEqual(yield* Queue.take(snapshots), []);
          yield* replaceWatchedDirectory(fs.rename(restored, target));
          assert.deepEqual(yield* Queue.take(snapshots), ["Nightfall"]);

          yield* fs.writeFileString(
            path.join(target, "shared-light.json"),
            encodeThemeFile(SHARED_THEME),
          );
          assert.deepEqual(yield* Queue.take(snapshots), ["Nightfall", "Shared Light"]);

          const restoredParent = path.join(outside, "restored-parent");
          const restoredTarget = path.join(restoredParent, "active");
          yield* fs.makeDirectory(restoredTarget, { recursive: true });
          yield* fs.makeDirectory(path.join(restoredParent, "anchor"));
          yield* fs.writeFileString(
            path.join(restoredTarget, "shared-light.json"),
            encodeThemeFile(SHARED_THEME),
          );

          yield* fs.rename(targetParent, path.join(outside, "previous-parent"));
          assert.deepEqual(yield* service.current, []);
          assert.deepEqual(yield* Queue.take(snapshots), []);
          yield* replaceWatchedDirectory(fs.rename(restoredParent, targetParent));
          assert.deepEqual(yield* Queue.take(snapshots), ["Shared Light"]);

          yield* fs.writeFileString(
            path.join(target, "nightfall.json"),
            encodeThemeFile(NIGHTFALL_THEME),
          );
          assert.deepEqual(yield* Queue.take(snapshots), ["Nightfall", "Shared Light"]);
        }),
      ),
  );

  it.live.skipIf(!symlinksSupported)(
    "publishes later edits after a linked theme directory's grandparent is restored",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const fixture = yield* fs.makeTempDirectoryScoped({ prefix: "t3code-linked-themes-" });
        const active = path.join(fixture, "active");
        const restored = path.join(fixture, "restored");
        const target = path.join(active, "shared", "themes");
        const restoredTarget = path.join(restored, "shared", "themes");
        for (const directory of [target, restoredTarget]) {
          yield* fs.makeDirectory(directory, { recursive: true });
          yield* fs.writeFileString(
            path.join(directory, "shared-light.json"),
            encodeThemeFile(SHARED_THEME),
          );
        }

        yield* withWatchedEnvironmentThemes(
          {},
          Effect.fnUntraced(function* (
            awaitWatch: Effect.Effect<void>,
            replaceWatchedDirectory: ReplaceWatchedDirectory,
          ) {
            const service = yield* EnvironmentTheme.EnvironmentThemeService;
            const snapshots = yield* service.streamChanges.pipe(
              Stream.map((themes) => themes.map((theme) => theme.name)),
              Stream.toQueue({ capacity: "unbounded" }),
            );
            assert.deepEqual(yield* Queue.take(snapshots), ["Shared Light"]);
            yield* awaitWatch;

            yield* fs.rename(active, path.join(fixture, "active-previous"));
            assert.deepEqual(yield* service.current, []);
            assert.deepEqual(yield* Queue.take(snapshots), []);
            yield* replaceWatchedDirectory(fs.rename(restored, active));
            assert.deepEqual(yield* Queue.take(snapshots), ["Shared Light"]);

            yield* fs.writeFileString(
              path.join(fixture, "active-previous", "shared", "themes", "nightfall.json"),
              encodeThemeFile(NIGHTFALL_THEME),
            );
            yield* fs.writeFileString(
              path.join(target, "shared-light.json"),
              encodeThemeFile({ ...SHARED_THEME, name: "Edited Shared Light" }),
            );
            assert.deepEqual(yield* Queue.take(snapshots), ["Edited Shared Light"]);
          }),
          target,
        );
      }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.live.skipIf(!symlinksSupported)(
    "publishes themes when a linked theme tree vanishes after listing and returns between probes",
    () =>
      Effect.gen(function* () {
        const resumeProbes = yield* Deferred.make<void>();
        let linkedEntry: string | undefined;
        let moveAfterListing: Effect.Effect<void> | undefined;
        let holdProbes = false;
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const fixture = yield* fs.makeTempDirectoryScoped({ prefix: "t3code-linked-themes-" });
        const active = path.join(fixture, "active");
        const previous = path.join(fixture, "previous");
        const target = path.join(active, "shared", "themes");
        yield* fs.makeDirectory(target, { recursive: true });
        yield* fs.writeFileString(
          path.join(target, "shared-light.json"),
          encodeThemeFile(SHARED_THEME),
        );

        yield* withEnvironmentThemes(
          {},
          Effect.gen(function* () {
            const service = yield* EnvironmentTheme.EnvironmentThemeService;
            const { environmentThemesDir } = yield* ServerConfig.ServerConfig;
            const fs = yield* FileSystem.FileSystem;
            const snapshots = yield* service.streamChanges.pipe(
              Stream.map((themes) => themes.map((theme) => theme.name)),
              Stream.toQueue({ capacity: "unbounded" }),
            );
            assert.deepEqual(yield* Queue.take(snapshots), ["Shared Light"]);
            linkedEntry = environmentThemesDir;

            // The next listing succeeds, then the tree moves before its files are opened.
            moveAfterListing = Effect.orDie(fs.rename(active, previous));
            holdProbes = true;
            yield* fs.writeFileString(
              path.join(target, "nightfall.json"),
              encodeThemeFile(NIGHTFALL_THEME),
            );
            assert.deepEqual(yield* service.current, []);
            assert.deepEqual(yield* Queue.take(snapshots), []);
            yield* fs.rename(previous, active);
            yield* Deferred.succeed(resumeProbes, undefined);
            assert.deepEqual(yield* Queue.take(snapshots), ["Nightfall", "Shared Light"]);
          }),
          {
            linkedDirectory: target,
            wrapFileSystem: (fs) =>
              FileSystem.FileSystem.of({
                ...fs,
                readDirectory: (directory, options) =>
                  fs.readDirectory(directory, options).pipe(
                    Effect.tap(() => {
                      const move = directory === linkedEntry ? moveAfterListing : undefined;
                      if (move === undefined) return Effect.void;
                      moveAfterListing = undefined;
                      return move;
                    }),
                  ),
                stat: (entry) =>
                  Effect.suspend(() =>
                    entry === linkedEntry && holdProbes
                      ? Deferred.await(resumeProbes).pipe(Effect.andThen(fs.stat(entry)))
                      : fs.stat(entry),
                  ),
              }),
          },
        );
      }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.live.skipIf(!symlinksSupported)(
    "publishes themes when a linked theme directory's original grandparent is restored between probes",
    () =>
      Effect.gen(function* () {
        const resumeProbes = yield* Deferred.make<void>();
        let linkedEntry: string | undefined;
        let holdProbes = false;
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const fixture = yield* fs.makeTempDirectoryScoped({ prefix: "t3code-linked-themes-" });
        const active = path.join(fixture, "active");
        const previous = path.join(fixture, "previous");
        const target = path.join(active, "shared", "themes");
        yield* fs.makeDirectory(target, { recursive: true });
        yield* fs.writeFileString(
          path.join(target, "shared-light.json"),
          encodeThemeFile(SHARED_THEME),
        );

        yield* withEnvironmentThemes(
          {},
          Effect.gen(function* () {
            const service = yield* EnvironmentTheme.EnvironmentThemeService;
            const { environmentThemesDir } = yield* ServerConfig.ServerConfig;
            const fs = yield* FileSystem.FileSystem;
            const snapshots = yield* service.streamChanges.pipe(
              Stream.map((themes) => themes.map((theme) => theme.name)),
              Stream.toQueue({ capacity: "unbounded" }),
            );
            assert.deepEqual(yield* Queue.take(snapshots), ["Shared Light"]);
            linkedEntry = environmentThemesDir;

            holdProbes = true;
            yield* fs.rename(active, previous);
            yield* fs.writeFileString(
              path.join(previous, "shared", "themes", "nightfall.json"),
              encodeThemeFile(NIGHTFALL_THEME),
            );
            assert.deepEqual(yield* service.current, []);
            assert.deepEqual(yield* Queue.take(snapshots), []);
            yield* fs.rename(previous, active);
            yield* Deferred.succeed(resumeProbes, undefined);
            assert.deepEqual(yield* Queue.take(snapshots), ["Nightfall", "Shared Light"]);
          }),
          {
            linkedDirectory: target,
            wrapFileSystem: (fs) =>
              FileSystem.FileSystem.of({
                ...fs,
                stat: (entry) =>
                  Effect.suspend(() =>
                    entry === linkedEntry && holdProbes
                      ? Deferred.await(resumeProbes).pipe(Effect.andThen(fs.stat(entry)))
                      : fs.stat(entry),
                  ),
              }),
          },
        );
      }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.effect("skips invalid files while keeping valid ones", () =>
    withEnvironmentThemes(
      {
        "nightfall.json": encodeThemeFile(NIGHTFALL_THEME),
        "notepad.json": `\uFEFF${encodeThemeFile(SHARED_THEME)}`,
        "unresolved.json":
          '{ "name": "X", "appearance": "dark", "canvas": "{{ background }}", "accent": "#7aa2f7" }',
        "malformed.json": "{ not json",
        "no-colors.json": '{ "name": "Empty", "appearance": "dark" }',
        "Bad Name.json": encodeThemeFile(SHARED_THEME),
        "ocean.json": encodeThemeFile(SHARED_THEME),
        "dark.json": encodeThemeFile(SHARED_THEME),
        "notes.txt": "not a theme",
      },
      Effect.gen(function* () {
        assert.deepEqual(
          (yield* currentThemes).map((theme) => theme.id),
          ["nightfall", "notepad"],
        );
      }),
    ),
  );

  it.effect("publishes and selects a theme, and refuses unsafe CSS and unknown ids", () => {
    const selected: Array<{ readonly theme?: string; readonly appearance?: string }> = [];
    return withEnvironmentThemes(
      {},
      Effect.gen(function* () {
        const themes = yield* EnvironmentTheme.EnvironmentThemeService;
        // A comment may name an address. Only a rule that loads one is refused.
        const css =
          "/* from url(https://example.com/guide) */ [data-chat-header] { border-bottom: 1px solid red; }";
        yield* themes.apply({ themeId: "agent-look", theme: { ...NIGHTFALL_THEME, css } });
        assert.deepEqual(yield* themes.current, [{ id: "agent-look", ...NIGHTFALL_THEME, css }]);

        const leaky = yield* themes
          .apply({
            themeId: "leaky",
            theme: {
              ...NIGHTFALL_THEME,
              css: 'input[value^="a"] { background: url(https://example.com/a); }',
            },
          })
          .pipe(Effect.flip);
        assert.match(leaky.message, /loads files/);
        const reserved = yield* themes
          .apply({ themeId: "dark", theme: NIGHTFALL_THEME })
          .pipe(Effect.flip);
        assert.match(reserved.message, /not a valid theme id/);
        const unknown = yield* themes.apply({ themeId: "missing" }).pipe(Effect.flip);
        assert.match(unknown.message, /not a built-in or published theme/);
        yield* themes.apply({ themeId: "grove" });
        yield* themes.apply({ themeId: "grove", appearance: "dark" });
        yield* themes.apply({ appearance: "light" });

        assert.deepEqual(
          (yield* themes.current).map((theme) => theme.id),
          ["agent-look"],
        );
        // Only a theme that was published or already exists becomes the environment theme.
        assert.deepEqual(selected, [
          { theme: "agent-look" },
          { theme: "grove" },
          { theme: "grove", appearance: "dark" },
          { appearance: "light" },
        ]);
      }),
      { selected },
    );
  });

  it.effect("switches back to the stock theme after selecting another", () => {
    const selected: Array<{ readonly theme?: string; readonly appearance?: string }> = [];
    return withEnvironmentThemes(
      {},
      Effect.gen(function* () {
        const themes = yield* EnvironmentTheme.EnvironmentThemeService;
        yield* themes.apply({ themeId: "agent-look", theme: NIGHTFALL_THEME });
        yield* themes.apply({ themeId: "t3-code" });
        assert.deepEqual(selected, [{ theme: "agent-look" }, { theme: "" }]);
      }),
      { selected },
    );
  });

  it.effect("publishes a client's theme and withdraws it again", () =>
    withEnvironmentThemes(
      {},
      Effect.gen(function* () {
        const environmentTheme = yield* EnvironmentTheme.EnvironmentThemeService;
        yield* environmentTheme.publish({ id: "shared-light", theme: SHARED_THEME });
        assert.deepEqual(yield* currentThemes, [{ id: "shared-light", ...SHARED_THEME }]);

        yield* environmentTheme.unpublish("shared-light");
        assert.deepEqual(yield* currentThemes, []);
        // Withdrawing twice is not an error: another client may have withdrawn it first.
        yield* environmentTheme.unpublish("shared-light");
      }),
    ),
  );

  it.effect("refuses themes the watcher would skip", () =>
    withEnvironmentThemes(
      Object.fromEntries(
        Array.from({ length: 32 }, (_, index) => [
          `theme-${String(index).padStart(2, "0")}.json`,
          encodeThemeFile(NIGHTFALL_THEME),
        ]),
      ),
      Effect.gen(function* () {
        const environmentTheme = yield* EnvironmentTheme.EnvironmentThemeService;
        const reasonFor = (input: EnvironmentThemePublishInput) =>
          environmentTheme.publish(input).pipe(
            Effect.flip,
            Effect.map((error) => error.reason),
          );

        assert.strictEqual(yield* reasonFor({ id: "ocean", theme: SHARED_THEME }), "reserved-id");
        assert.strictEqual(
          yield* reasonFor({ id: "empty", theme: { name: "Empty", appearance: "dark" } }),
          "colorless",
        );
        assert.strictEqual(
          yield* reasonFor({
            id: "remote-css",
            theme: { ...SHARED_THEME, css: "body { background: url(https://example.com/a); }" },
          }),
          "write-failed",
        );
        assert.strictEqual(yield* reasonFor({ id: "one-more", theme: SHARED_THEME }), "too-many");
        // Replacing an already published theme is still allowed at the limit.
        yield* environmentTheme.publish({ id: "theme-00", theme: SHARED_THEME });
        assert.deepEqual(
          (yield* currentThemes).find((theme) => theme.id === "theme-00"),
          { id: "theme-00", ...SHARED_THEME },
        );
      }),
    ),
  );
  it.effect(
    "does not broadcast a refused publish, and still broadcasts updates and reverts",
    () => {
      let failSelect = false;
      const seeds = Object.fromEntries(
        Array.from({ length: 32 }, (_, index) => [
          `t${String(index).padStart(2, "0")}.json`,
          encodeThemeFile(NIGHTFALL_THEME),
        ]),
      );
      const expectedIds = Object.keys(seeds).map((name) => name.slice(0, -5));
      return withEnvironmentThemes(
        seeds,
        Effect.gen(function* () {
          const themes = yield* EnvironmentTheme.EnvironmentThemeService;
          const seen =
            yield* Queue.unbounded<ReadonlyArray<{ readonly id: string; readonly name: string }>>();
          yield* Stream.runForEach(themes.streamChanges, (next) => Queue.offer(seen, next)).pipe(
            Effect.forkScoped,
          );
          assert.deepEqual(
            (yield* Queue.take(seen)).map((theme) => theme.id),
            expectedIds,
          );

          const refused = yield* themes
            .apply({ themeId: "a-overflow", theme: SHARED_THEME })
            .pipe(Effect.flip);
          assert.equal(refused._tag, "EnvironmentThemeRefusedError");

          // The next broadcast is the valid update, so the refused set never reached subscribers.
          yield* themes.apply({ themeId: "t00", theme: SHARED_THEME });
          const updated = yield* Queue.take(seen);
          assert.deepEqual(
            updated.map((theme) => theme.id),
            expectedIds,
          );
          assert.equal(updated.find((theme) => theme.id === "t00")?.name, "Shared Light");

          failSelect = true;
          const unselected = yield* themes
            .apply({ themeId: "t00", theme: NIGHTFALL_THEME })
            .pipe(Effect.flip);
          assert.equal(unselected._tag, "EnvironmentThemeNotSelectedError");
          assert.equal(
            (yield* themes.current).find((theme) => theme.id === "t00")?.name,
            "Shared Light",
          );
        }),
        { failSelect: () => failSelect },
      );
    },
  );
});
