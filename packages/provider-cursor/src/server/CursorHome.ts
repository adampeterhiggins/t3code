import type { CursorSettings } from "../settings.ts";
import { resolveProviderHomePath } from "@t3tools/provider-core/server/instanceEnvironment";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as PlatformError from "effect/PlatformError";

/**
 * Cursor resolves `auth.json` from `homedir()` (macOS) or `$XDG_CONFIG_HOME`
 * (Linux), never `CURSOR_CONFIG_DIR`, so logins are isolated with a shadow HOME
 * whose other entries symlink back to the real home for git, ssh and shells.
 */

// `.cursor` holds auth.json, cli-config.json, and session history on every
// platform; `.config/cursor` is the Linux auth.json location. Both must stay
// real (private) inside the shadow home.
const PRIVATE_ENTRY_NAMES = new Set([".cursor", ".config"]);
const PRIVATE_CONFIG_ENTRY_NAMES = new Set(["cursor"]);

export class CursorShadowHomeError extends Schema.TaggedError<CursorShadowHomeError>()(
  "CursorShadowHomeError",
  {
    homePath: Schema.String,
    detail: Schema.String,
  },
) {
  override get message(): string {
    return `Cursor instance home '${this.homePath}': ${this.detail}`;
  }
}

type LinkState = "missing" | "not-symlink" | { readonly target: string };

const isNotSymlinkError = (error: PlatformError.PlatformError): boolean => {
  const cause = error.reason.cause;
  return (
    error.reason._tag === "Unknown" &&
    typeof cause === "object" &&
    cause !== null &&
    "code" in cause &&
    cause.code === "EINVAL"
  );
};

const readLinkState = (
  fileSystem: FileSystem.FileSystem,
  linkPath: string,
): Effect.Effect<LinkState, never> =>
  fileSystem.readLink(linkPath).pipe(
    Effect.map((target): LinkState => ({ target })),
    Effect.catchTags({
      PlatformError: (cause) =>
        Effect.succeed<LinkState>(isNotSymlinkError(cause) ? "not-symlink" : "missing"),
    }),
  );

/** Symlink `link` -> `target`, fixing stale links and leaving real entries alone. */
const ensureSymlink = Effect.fn("CursorHome.ensureSymlink")(function* (
  fileSystem: FileSystem.FileSystem,
  target: string,
  link: string,
) {
  const state = yield* readLinkState(fileSystem, link);
  if (state === "not-symlink") return;
  if (state !== "missing" && state.target === target) return;
  if (state !== "missing") {
    yield* fileSystem.remove(link).pipe(Effect.ignore);
  }
  yield* fileSystem.symlink(target, link).pipe(Effect.ignore);
});

/** Ensure `dirPath` exists as a real directory, never a symlink. */
const ensureRealDirectory = Effect.fn("CursorHome.ensureRealDirectory")(function* (
  fileSystem: FileSystem.FileSystem,
  dirPath: string,
) {
  const state = yield* readLinkState(fileSystem, dirPath);
  if (state !== "not-symlink" && state !== "missing") {
    yield* fileSystem.remove(dirPath).pipe(Effect.ignore);
  }
  yield* fileSystem.makeDirectory(dirPath, { recursive: true }).pipe(Effect.ignore);
});

/**
 * Materialize the instance's `homePath` as a shadow home directory and keep
 * its symlinks in sync with the real home. Re-runs on every instance start so
 * entries added to the real home later still resolve.
 */
export const materializeCursorShadowHome = Effect.fn("materializeCursorShadowHome")(function* (
  config: Pick<CursorSettings, "homePath">,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const shadowHome = yield* resolveProviderHomePath(config.homePath);
  if (shadowHome === undefined) return;
  const realHome = yield* HostProcess.HomeDirectory;
  if (shadowHome === realHome) {
    return yield* new CursorShadowHomeError({
      homePath: shadowHome,
      detail: "must differ from the real home directory",
    });
  }

  yield* ensureRealDirectory(fileSystem, shadowHome);
  const privateDirs = [
    path.join(shadowHome, ".cursor"),
    path.join(shadowHome, ".config"),
    path.join(shadowHome, ".config", "cursor"),
  ];
  yield* Effect.forEach(privateDirs, (dir) => ensureRealDirectory(fileSystem, dir), {
    discard: true,
  });
  // A private dir that still resolves through a symlink would share the real
  // account's credentials — fail rather than present broken isolation.
  yield* Effect.forEach(
    privateDirs,
    (dir) =>
      Effect.flatMap(readLinkState(fileSystem, dir), (state) =>
        state === "missing" || state === "not-symlink"
          ? Effect.void
          : new CursorShadowHomeError({
              homePath: shadowHome,
              detail: `'${dir}' must be a real directory, not a symlink`,
            }),
      ),
    { discard: true },
  );

  const linkMissing = (entries: ReadonlyArray<string>, targetDir: string, linkDir: string) =>
    Effect.forEach(
      entries,
      (entryName) =>
        ensureSymlink(fileSystem, path.join(targetDir, entryName), path.join(linkDir, entryName)),
      { discard: true },
    );

  const homeEntries = yield* fileSystem
    .readDirectory(realHome)
    .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<string>));
  yield* linkMissing(
    homeEntries.filter(
      (entryName) =>
        !PRIVATE_ENTRY_NAMES.has(entryName) &&
        path.join(realHome, entryName) !== shadowHome &&
        !shadowHome.startsWith(path.join(realHome, entryName) + path.sep),
    ),
    realHome,
    shadowHome,
  );

  const configEntries = yield* fileSystem
    .readDirectory(path.join(realHome, ".config"))
    .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<string>));
  yield* linkMissing(
    configEntries.filter((entryName) => !PRIVATE_CONFIG_ENTRY_NAMES.has(entryName)),
    path.join(realHome, ".config"),
    path.join(shadowHome, ".config"),
  );
});

/**
 * `XDG_CONFIG_HOME` follows the shadow HOME or Linux would share the host login.
 * `AGENT_CLI_CREDENTIAL_STORE=file` defaults on because the macOS keychain entry
 * stays reachable through the symlinked `~/Library`; an explicit store wins.
 */
export const makeCursorEnvironment = Effect.fn("makeCursorEnvironment")(function* (
  config: Pick<CursorSettings, "homePath">,
  baseEnv?: NodeJS.ProcessEnv,
) {
  const resolvedBaseEnv = baseEnv ?? (yield* HostProcess.Environment);
  const shadowHome = yield* resolveProviderHomePath(config.homePath);
  if (shadowHome === undefined) return resolvedBaseEnv;
  const path = yield* Path.Path;
  return {
    AGENT_CLI_CREDENTIAL_STORE: "file",
    ...resolvedBaseEnv,
    HOME: shadowHome,
    USERPROFILE: shadowHome,
    XDG_CONFIG_HOME: path.join(shadowHome, ".config"),
  };
});
