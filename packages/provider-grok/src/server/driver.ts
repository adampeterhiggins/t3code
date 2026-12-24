import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { type ServerProvider } from "@t3tools/contracts/server";
import { GrokSettings } from "../settings.ts";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ProviderLatestVersions from "@t3tools/provider-core/server/ProviderLatestVersions";
import * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import * as ProviderEventLoggers from "@t3tools/provider-core/server/ProviderEventLoggers";
import { makeGrokTextGeneration } from "./textGeneration.ts";
import { GrokAdapterDriver, type GrokAdapterDriverEnv } from "./adapter.ts";
import { ProviderDriverError } from "@t3tools/provider-core/server/errors";
import {
  buildInitialGrokProviderSnapshot,
  checkGrokProviderStatus,
  enrichGrokSnapshot,
} from "./status.ts";
import { grokUsageReader } from "./usage.ts";
import { needsUsageAccessLimits } from "@t3tools/provider-core/server/usageLimits";
import { readGrokAccount } from "./usageLimits.ts";
import { makeManagedServerProvider } from "@t3tools/provider-core/server/managedProvider";
import {
  authMethodDescriptors,
  type CliAuthMethodSpec,
  makeCliProviderAuth,
  providerAuthMethodPersistence,
  providerEnvVarCredential,
} from "@t3tools/provider-core/server/cliAuth";
import {
  defaultProviderContinuationIdentity,
  type ProviderDriver,
  type ProviderInstance,
} from "@t3tools/provider-core/server/driver";
import { withInstanceIdentity } from "@t3tools/provider-core/server/instanceIdentity";
import {
  mergeProviderInstanceEnvironment,
  resolveInstanceHomePath,
  withProviderHomePathVariables,
} from "@t3tools/provider-core/server/instanceEnvironment";
import { discoverGrokSkills } from "./skills.ts";
import {
  homebrewOwnershipFromCommandPath,
  isNixStoreCommandPath,
  makeCachedProviderMaintenanceResolution,
  makeManualOnlyProviderMaintenanceCapabilities,
  makeProviderMaintenanceCapabilities,
  type ProviderMaintenanceCapabilitiesResolver,
  resolveHomebrewProviderMaintenance,
  resolveMiseProviderMaintenance,
  resolveProviderMaintenanceCapabilitiesEffect,
} from "@t3tools/provider-core/server/maintenanceResolver";
import {
  haveProviderSnapshotSettingsChanged,
  makeProviderSnapshotSettingsSource,
  type ProviderSnapshotSettings,
} from "@t3tools/provider-core/server/snapshotSettings";
const decodeGrokSettings = Schema.decodeSync(GrokSettings);

const DRIVER_KIND = ProviderDriverKind.make("grok");
// npm latest matches the stable channel installed by grok update.
const GROK_NPM_PACKAGE = "@xai-official/grok";
// npm 12 blocks the postinstall that moves the new binary in, yet exits 0, so allow it by env.
// Mise and Homebrew casks upgrade through their manager; `grok update` would install a second
// copy, so a cask its brew cannot vouch for stays manual, as does a Nix store install.
const UPDATE: ProviderMaintenanceCapabilitiesResolver = {
  resolve: Effect.fn("resolveGrokMaintenance")(function* (context) {
    if (!context) {
      return makeManualOnlyProviderMaintenanceCapabilities({
        provider: DRIVER_KIND,
        packageName: GROK_NPM_PACKAGE,
      });
    }
    const mise = yield* resolveMiseProviderMaintenance(
      { provider: DRIVER_KIND, packageName: GROK_NPM_PACKAGE },
      { tool: "grok" },
      context,
    );
    if (mise) return mise;
    if ([context.resolvedCommandPath, context.realCommandPath].some(isNixStoreCommandPath)) {
      return makeManualOnlyProviderMaintenanceCapabilities({
        provider: DRIVER_KIND,
        packageName: GROK_NPM_PACKAGE,
        installPath: context.realCommandPath,
      });
    }
    const homebrew = homebrewOwnershipFromCommandPath(context.realCommandPath);
    // Only a cask is Grok's: a formula keg such as `node` holding an npm global is not.
    if (homebrew?.kind === "cask") {
      return (
        (yield* resolveHomebrewProviderMaintenance(
          { provider: DRIVER_KIND, packageName: GROK_NPM_PACKAGE },
          homebrew,
          context,
        )) ??
        makeManualOnlyProviderMaintenanceCapabilities({
          provider: DRIVER_KIND,
          packageName: GROK_NPM_PACKAGE,
          installPath: context.realCommandPath,
        })
      );
    }
    const path = yield* Path.Path;
    const fileSystem = yield* FileSystem.FileSystem;
    const name = path.basename(context.realCommandPath).toLowerCase();
    const installDir = path.dirname(context.realCommandPath);
    const installDirName = path.basename(installDir).toLowerCase();
    const home = path.dirname(installDir);
    // `grok update` installs under `$GROK_HOME`, so a script install keeps its own home even if the
    // instance sets another: `<home>/bin/grok` links into `<home>/downloads`, or on Windows is a copy
    // beside it. Only an install script creates `downloads`, so a bare `bin/grok` elsewhere is not one.
    const isScriptInstall =
      (installDirName === "downloads" && name.startsWith("grok-")) ||
      (installDirName === "bin" &&
        (/^grok-\d/.test(name) ||
          ((name === "grok" || name === "grok.exe") &&
            (yield* fileSystem
              .exists(path.join(home, "downloads"))
              .pipe(Effect.orElseSucceed(() => false))))));
    const scriptHome = isScriptInstall ? { GROK_HOME: home } : {};
    return makeProviderMaintenanceCapabilities({
      provider: DRIVER_KIND,
      packageName: GROK_NPM_PACKAGE,
      updateExecutable: context.resolvedCommandPath,
      updateArgs: ["update"],
      updateLockKey: "grok",
      platform: context.platform,
      env: {
        ...context.env,
        ...scriptHome,
        npm_config_allow_scripts: GROK_NPM_PACKAGE,
        // An npx-launched server's npm_config_user_agent outranks Grok's `[cli] installer`, steering
        // a script install to npm. The runner extends process.env; only undefined removes a key.
        npm_config_user_agent: undefined,
      },
    });
  }),
};

export type GrokDriverEnv =
  | GrokAdapterDriverEnv
  | ProviderHost.ProviderHost
  | ChildProcessSpawner.ChildProcessSpawner
  | SecureRandom.SecureRandom
  | FileSystem.FileSystem
  | HttpClient.HttpClient
  | ProviderLatestVersions.ProviderLatestVersions
  | Path.Path
  | ProviderEventLoggers.ProviderEventLoggers;

export const GrokDriver: ProviderDriver<GrokSettings, GrokDriverEnv, Path.Path> = {
  driverKind: DRIVER_KIND,
  metadata: {
    displayName: "Grok",
    supportsMultipleInstances: true,
  },
  configSchema: GrokSettings,
  defaultConfig: (): GrokSettings => decodeGrokSettings({}),
  usage: grokUsageReader,
  create: Effect.fn("GrokDriver.create")(function* ({
    instanceId,
    displayName,
    accentColor,
    environment,
    enabled,
    usageAccess = Effect.succeed(false),
    config: configured,
  }) {
    const config = {
      ...configured,
      homePath: yield* resolveInstanceHomePath({
        homePath: configured.homePath,
        stateDir: (yield* ProviderHost.ProviderHost).paths.stateDir,
        driver: DRIVER_KIND,
        instanceId,
        environment,
        homeVariables: ["GROK_HOME"],
      }),
    };
    const random = yield* SecureRandom.SecureRandom;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const httpClient = yield* HttpClient.HttpClient;
    const latestVersions = yield* ProviderLatestVersions.ProviderLatestVersions;
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const host = yield* ProviderHost.ProviderHost;
    const { cwd } = host.paths;
    const instanceEnvironment = yield* withProviderHomePathVariables(
      config.homePath,
      ["GROK_HOME"],
      environment,
    );
    const processEnv = yield* mergeProviderInstanceEnvironment(instanceEnvironment);
    const continuationIdentity = defaultProviderContinuationIdentity({
      driverKind: DRIVER_KIND,
      instanceId,
    });
    const stampIdentity = withInstanceIdentity({
      instanceId,
      driverKind: DRIVER_KIND,
      displayName,
      accentColor,
      continuationGroupKey: continuationIdentity.continuationKey,
    });
    const effectiveConfig = { ...config, enabled } satisfies GrokSettings;
    const resolveMaintenance = yield* makeCachedProviderMaintenanceResolution(
      resolveProviderMaintenanceCapabilitiesEffect(UPDATE, {
        binaryPath: effectiveConfig.binaryPath,
        env: processEnv,
        npmCacheDir: path.join(host.paths.providerStatusCacheDir, "npm"),
      }).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.provideService(FileSystem.FileSystem, fileSystem),
        Effect.provideService(Path.Path, path),
      ),
    );
    const orchestrationAdapter = yield* GrokAdapterDriver.create({
      instanceId,
      displayName,
      accentColor,
      environment: instanceEnvironment,
      enabled,
      config,
    }).pipe(
      Effect.mapError(
        (cause) =>
          new ProviderDriverError({
            driver: DRIVER_KIND,
            instanceId,
            detail: "Failed to build Grok orchestration adapter.",
            cause,
          }),
      ),
    );
    const textGeneration = yield* makeGrokTextGeneration(effectiveConfig, processEnv);

    const apiKeyCredential = providerEnvVarCredential({
      serverSettings: host.settings,
      instanceId,
      driverKind: DRIVER_KIND,
      envName: "XAI_API_KEY",
    });
    const authMethods: ReadonlyArray<CliAuthMethodSpec> = [
      {
        kind: "cli",
        id: "oauth",
        label: "Sign in with browser",
        description:
          "Runs `grok login --oauth` and shows a Grok sign-in URL to open in your browser.",
        args: ["login", "--oauth"],
        env: { NO_OPEN_BROWSER: "1" },
        urlPattern: /https:\/\/\S*\.?x\.ai\/\S+/,
        waitingMessage: "Open the Grok sign-in URL in your browser to finish signing in.",
      },
      {
        kind: "cli",
        id: "device",
        label: "Sign in with device code",
        description:
          "Runs `grok login --device-auth`: sign in at the shown URL with a one-time code. Works on remote and headless environments.",
        args: ["login", "--device-auth"],
        urlPattern: /https:\/\/\S*\.?x\.ai\/\S+/,
        codePattern: /code[^A-Z0-9]*([A-Z0-9]{4}-[A-Z0-9]{4})/i,
        waitingMessage: "Open the URL and enter the device code to finish signing in.",
      },
      {
        kind: "saved-credentials",
        id: "saved",
        label: "Use saved Grok login",
        description: "Reuses the credentials `grok login` stored on this environment.",
        missingMessage: "No Grok login found on this environment. Sign in or paste an API key.",
      },
      {
        kind: "paste-credential",
        id: "api-key",
        label: "Paste an API key",
        description: "Stored as a sensitive XAI_API_KEY variable on this instance.",
        credentialLabel: "xAI API key",
        credentialPlaceholder: "xai-…",
        probeAfterApply: false,
        appliedMessage: "xAI API key saved.",
        apply: apiKeyCredential.apply,
      },
    ];
    const providerSetup: ServerProvider["setup"] = {
      canAuthenticate: true,
      canInstall: false,
      authMethods: authMethodDescriptors(authMethods),
    };
    const authMethodPersistence = providerAuthMethodPersistence({
      serverSettings: host.settings,
      instanceId,
      methods: authMethods,
    });
    const stampSetup = <T extends { setup?: ServerProvider["setup"] }>(draft: T) => ({
      ...draft,
      setup: providerSetup,
    });

    const checkProvider = checkGrokProviderStatus(effectiveConfig, processEnv, cwd).pipe(
      Effect.filterOrElse(
        (snapshot) =>
          !(
            effectiveConfig.enabled &&
            snapshot.installed &&
            snapshot.auth.status === "authenticated"
          ),
        // readGrokAccount opens Grok's auth.json, so it waits for usage access.
        (snapshot) =>
          Effect.flatMap(usageAccess, (allowed) =>
            allowed
              ? readGrokAccount(processEnv).pipe(
                  Effect.map(({ email, usageLimits }) => ({
                    ...snapshot,
                    auth: email ? { ...snapshot.auth, email } : snapshot.auth,
                    usageLimits,
                  })),
                )
              : Effect.map(needsUsageAccessLimits, (usageLimits) => ({ ...snapshot, usageLimits })),
          ),
      ),
      Effect.map(stampSetup),
      Effect.map(stampIdentity),
      Effect.flatMap(authMethodPersistence.stamp),
      Effect.provideService(HttpClient.HttpClient, httpClient),
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
      Effect.provideService(SecureRandom.SecureRandom, random),
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
    );

    // The limits-only check opens Grok's auth.json too, so it waits for usage access the same way.
    const checkUsageLimits = Effect.flatMap(usageAccess, (allowed) =>
      allowed
        ? readGrokAccount(processEnv).pipe(
            Effect.map(({ email, usageLimits }) => ({
              usageLimits,
              ...(email ? { auth: { email } } : {}),
            })),
          )
        : Effect.map(needsUsageAccessLimits, (usageLimits) => ({ usageLimits })),
    ).pipe(
      Effect.provideService(HttpClient.HttpClient, httpClient),
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
    );

    const snapshotSettings = yield* makeProviderSnapshotSettingsSource(effectiveConfig);
    const snapshot = yield* makeManagedServerProvider<ProviderSnapshotSettings<GrokSettings>>({
      resolveMaintenance,
      getSettings: snapshotSettings.getSettings,
      streamSettings: snapshotSettings.streamSettings,
      haveSettingsChanged: haveProviderSnapshotSettingsChanged,
      // Each check starts the Grok CLI four times. A ready instance is rechecked on refresh or a
      // settings change; only an unhealthy one keeps polling until it recovers.
      refreshOnInterval: (snapshot) => snapshot.status !== "ready",
      initialSnapshot: (settings) =>
        buildInitialGrokProviderSnapshot(settings.provider).pipe(
          Effect.map(stampSetup),
          Effect.map(stampIdentity),
        ),
      checkProvider,
      checkUsageLimits,
      enrichSnapshot: ({ settings, snapshot: currentSnapshot, publishSnapshot }) =>
        resolveMaintenance().pipe(
          Effect.flatMap((maintenanceCapabilities) =>
            enrichGrokSnapshot({
              snapshot: currentSnapshot,
              maintenanceCapabilities,
              enableProviderUpdateChecks: settings.enableProviderUpdateChecks,
              publishSnapshot,
            }),
          ),
          Effect.provideService(HttpClient.HttpClient, httpClient),
          Effect.provideService(ProviderLatestVersions.ProviderLatestVersions, latestVersions),
        ),
    }).pipe(
      Effect.mapError(
        (cause) =>
          new ProviderDriverError({
            driver: DRIVER_KIND,
            instanceId,
            detail: "Failed to build Grok snapshot.",
            cause,
          }),
      ),
    );
    const snapshotForCwd = (workspaceCwd: string) =>
      !effectiveConfig.enabled
        ? snapshot.getSnapshot
        : Effect.all([
            snapshot.getSnapshot,
            discoverGrokSkills(effectiveConfig, processEnv, workspaceCwd).pipe(
              Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
              Effect.mapError(
                (cause) =>
                  new ProviderDriverError({
                    driver: DRIVER_KIND,
                    instanceId,
                    detail: `Failed to discover Grok skills for '${workspaceCwd}'`,
                    cause,
                  }),
              ),
            ),
          ]).pipe(Effect.map(([machineSnapshot, skills]) => ({ ...machineSnapshot, skills })));

    return {
      instanceId,
      driverKind: DRIVER_KIND,
      continuationIdentity,
      displayName,
      accentColor,
      enabled,
      snapshot,
      snapshotForCwd,
      orchestrationAdapter,
      textGeneration,
      auth: yield* makeCliProviderAuth({
        instanceId,
        providerLabel: "Grok",
        command: effectiveConfig.binaryPath || "grok",
        processEnv,
        methods: authMethods,
        probeAuth: snapshot.refresh.pipe(Effect.map((provider) => provider.auth)),
        recordAuthMethod: authMethodPersistence.record,
        logoutCommand: ["logout"],
        onLogout: apiKeyCredential.remove,
      }),
    } satisfies ProviderInstance;
  }),
};
