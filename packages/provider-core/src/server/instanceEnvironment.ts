import {
  defaultInstanceIdForDriver,
  type ProviderDriverKind,
  type ProviderInstanceEnvironment,
  type ResolvedProviderInstanceEnvironment,
  type ProviderInstanceId,
} from "@t3tools/contracts/providerInstance";
import { stripAppImageRuntimeEnv } from "@t3tools/shared/appImageRuntimeEnv";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { vendorCliInstallDirectories } from "@t3tools/shared/vendorCliInstall";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { expandHomePath, expandHomeVariable } from "./pathExpansion.ts";

/**
 * Appends the vendor CLI install folders after PATH's own entries, so a CLI T3 Code just installed
 * resolves by name without a restart and never shadows the user's copy. A PATH-less env stays so.
 * Only for envs that run those CLIs. `installEnv` locates the folders when `env` is an overlay.
 */
export const withVendorCliInstallPath = Effect.fnUntraced(function* (
  env: NodeJS.ProcessEnv,
  installEnv: NodeJS.ProcessEnv = env,
) {
  const platform = yield* HostProcess.Platform;
  const windows = platform === "win32";
  const key = windows
    ? Object.keys(env).findLast((name) => name.toUpperCase() === "PATH")
    : "PATH" in env
      ? "PATH"
      : undefined;
  const current = key === undefined ? undefined : env[key];
  if (key === undefined || current === undefined) return env;
  const delimiter = windows ? ";" : ":";
  const normalize = (entry: string) => {
    const trimmed = entry.replace(/[\\/]+$/u, "");
    return windows ? trimmed.toLowerCase() : trimmed;
  };
  const present = new Set(current.split(delimiter).map(normalize));
  const missing = vendorCliInstallDirectories({
    platform,
    home: yield* HostProcess.HomeDirectory,
    env: installEnv,
  }).filter((directory) => !present.has(normalize(directory)));
  if (missing.length === 0) return env;
  return { ...env, [key]: [current, ...missing].join(delimiter) };
});

export const mergeProviderInstanceEnvironment = Effect.fn(function* (
  environment: ProviderInstanceEnvironment | undefined,
  baseEnv: NodeJS.ProcessEnv = process.env,
) {
  // Commands the agent runs inherit this env; the AppImage mount's libraries would shadow the system's.
  const hostEnv = stripAppImageRuntimeEnv(baseEnv);
  if (!environment || environment.length === 0) {
    return hostEnv;
  }

  const home = yield* HostProcess.HomeDirectory;
  const windows = (yield* HostProcess.Platform) === "win32";
  const next: NodeJS.ProcessEnv = { ...hostEnv };
  for (const variable of environment) {
    // Windows reads names without regard to case, and a child gets the first spelling in sort
    // order. Upper case sorts first, so the configured value wins even where a spawn merges the
    // parent environment back in.
    const name = windows ? variable.name.toUpperCase() : variable.name;
    if (windows) {
      for (const inherited of Object.keys(next)) {
        if (inherited.toUpperCase() === name) delete next[inherited];
      }
    }
    // An unresolved secret reference carries no value (the registry resolves it for the
    // provider), and an inherited value of the same name must not stand in for it.
    if (typeof variable.value !== "string") delete next[name];
    else next[name] = expandHomeVariable(name, variable.value, home);
  }
  // Drivers keep this copy for the instance's lifetime, while the server re-reads its own PATH
  // when a CLI is installed. An inherited PATH stays live so the instance finds that CLI too.
  if (windows && !environment.some((variable) => variable.name.toUpperCase() === "PATH")) {
    const key = Object.keys(next).find((name) => name.toUpperCase() === "PATH");
    if (key !== undefined) {
      Object.defineProperty(next, key, {
        configurable: true,
        enumerable: true,
        get: () => hostEnv.PATH ?? hostEnv[key],
      });
    }
  }
  return next;
});

/**
 * Resolve an instance `homePath` to an absolute directory, or `undefined`
 * when the instance uses the CLI's default location.
 */
export const resolveProviderHomePath = Effect.fn("resolveProviderHomePath")(function* (
  homePath: string,
): Effect.fn.Return<string | undefined, never, Path.Path> {
  const path = yield* Path.Path;
  const trimmed = homePath.trim();
  if (trimmed.length === 0) return undefined;
  return path.resolve(expandHomePath(trimmed, yield* HostProcess.HomeDirectory));
});

/**
 * Private home an added instance uses when its `homePath` is blank, so a
 * second account never signs in over the first. The default instance keeps
 * the CLI's own location (the user's existing login) and gets `""`.
 */
function defaultInstanceHomePath(
  path: Path.Path,
  stateDir: string,
  driver: ProviderDriverKind,
  instanceId: ProviderInstanceId,
): string {
  return instanceId === defaultInstanceIdForDriver(driver)
    ? ""
    : path.join(stateDir, "provider-homes", driver, instanceId);
}

/**
 * The instance's configured `homePath`, or its private default home (created
 * on demand) when blank. An instance environment variable that already picks
 * the home (`homeVariables`, e.g. `XDG_DATA_HOME`) keeps working, so no default
 * is applied then. Drivers pass the result wherever they read `homePath`.
 */
export const resolveInstanceHomePath = Effect.fn("resolveInstanceHomePath")(function* (input: {
  readonly homePath: string;
  readonly stateDir: string;
  readonly driver: ProviderDriverKind;
  readonly instanceId: ProviderInstanceId;
  readonly environment: ProviderInstanceEnvironment | undefined;
  readonly homeVariables: ReadonlyArray<string>;
}): Effect.fn.Return<string, never, FileSystem.FileSystem | Path.Path> {
  if (input.homePath.trim()) return input.homePath;
  if (input.environment?.some((variable) => input.homeVariables.includes(variable.name))) return "";
  const path = yield* Path.Path;
  const home = defaultInstanceHomePath(path, input.stateDir, input.driver, input.instanceId);
  if (home) {
    const fileSystem = yield* FileSystem.FileSystem;
    // A home that cannot be created surfaces as the CLI's own error on first use.
    yield* fileSystem.makeDirectory(home, { recursive: true }).pipe(Effect.ignore);
  }
  return home;
});

/**
 * Point each of `variableNames` at the instance's `homePath` so logins and
 * CLI state live in a per-instance directory (e.g. `GROK_HOME` for Grok,
 * `XDG_DATA_HOME` for Devin and OpenCode). The configured `homePath` wins
 * over an instance environment variable of the same name.
 */
export const mergeProviderHomePathEnvironment = Effect.fn("mergeProviderHomePathEnvironment")(
  function* (
    homePath: string,
    variableNames: ReadonlyArray<string>,
    baseEnv?: NodeJS.ProcessEnv,
  ): Effect.fn.Return<NodeJS.ProcessEnv, never, Path.Path> {
    const resolvedBaseEnv = baseEnv ?? process.env;
    const resolvedHomePath = yield* resolveProviderHomePath(homePath);
    if (resolvedHomePath === undefined) return resolvedBaseEnv;
    return {
      ...resolvedBaseEnv,
      ...Object.fromEntries(variableNames.map((name) => [name, resolvedHomePath])),
    };
  },
);

/**
 * The instance environment with each of `variableNames` pointed at `homePath`.
 * Orchestration adapters build their own process env from the instance
 * environment, so per-instance homes must travel in it to reach them.
 */
export const withProviderHomePathVariables = Effect.fn("withProviderHomePathVariables")(function* (
  homePath: string,
  variableNames: ReadonlyArray<string>,
  environment: ResolvedProviderInstanceEnvironment,
): Effect.fn.Return<ResolvedProviderInstanceEnvironment, never, Path.Path> {
  const resolvedHomePath = yield* resolveProviderHomePath(homePath);
  if (resolvedHomePath === undefined) return environment;
  const names = new Set(variableNames);
  return [
    ...environment.filter((variable) => !names.has(variable.name)),
    ...variableNames.map((name) => ({ name, value: resolvedHomePath, sensitive: false })),
  ];
});
