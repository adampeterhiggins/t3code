import { newestDesktopBuild, type DesktopBuild } from "@t3tools/shared/desktopBuilds";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as References from "effect/References";
import * as Argument from "effect/cli/Argument";
import * as CliError from "effect/cli/CliError";
import * as Command from "effect/cli/Command";
import * as GlobalFlag from "effect/cli/GlobalFlag";

import * as ServerConfig from "../config.ts";
import * as DesktopBuildStore from "../desktopBuilds/DesktopBuildStore.ts";
import * as MacSigning from "../desktopBuilds/MacSigning.ts";
import * as StorageDevices from "../storageDevices/StorageDevices.ts";
import { expandHomePath } from "../os-jank.ts";
import * as ProcessRunner from "../processRunner.ts";
import { authLocationFlags, type CliAuthLocationFlags, resolveCliAuthConfig } from "./config.ts";

/**
 * Reads files only. A release runs this from a checkout newer than the installed app, whose
 * database it must not migrate, so links are left to the running server.
 */
const run = Effect.fn("desktopBuilds.run")(function* <A, E, R>(
  flags: CliAuthLocationFlags,
  effect: Effect.Effect<A, E, R>,
) {
  const config = yield* resolveCliAuthConfig(flags, yield* GlobalFlag.LogLevel, {
    quietLogs: true,
  });
  return yield* effect.pipe(
    Effect.provide(
      Layer.merge(DesktopBuildStore.layer, StorageDevices.layer).pipe(
        Layer.provide(MacSigning.layer),
        Layer.provide(ProcessRunner.layer),
        Layer.provide(ServerConfig.layer(config)),
      ),
    ),
    Effect.provideService(References.MinimumLogLevel, "Error"),
  );
});

const publishCommand = Command.make("publish", {
  ...authLocationFlags,
  directory: Argument.String("directory").pipe(
    Argument.withDescription("The folder holding the build and its latest-mac.yml."),
  ),
}).pipe(
  Command.withDescription(
    "Offer a desktop build to the machines linked to this one, and copy it to every storage device.",
  ),
  Command.withHandler(({ directory, ...flags }) =>
    run(
      flags,
      Effect.gen(function* () {
        const store = yield* DesktopBuildStore.DesktopBuildStore;
        const devices = yield* StorageDevices.StorageDevices;
        const build = yield* store.publish(yield* expandHomePath(directory)).pipe(
          Effect.catchTags({
            DesktopBuildPublishError: (error) =>
              Effect.fail(new CliError.UserError({ cause: error, userMessage: error.message })),
          }),
        );
        const { version } = build.manifest;
        yield* Console.log(`Offering ${version} to linked environments.`);
        yield* Effect.forEach(
          yield* devices.all,
          ({ device }) =>
            devices.saveBuild(device, build, store.filePath).pipe(
              Effect.map(
                (outcome) =>
                  ({
                    saved: `Saved ${version} to ${device.label}.`,
                    already_there: `${device.label} already has ${version}.`,
                    newer_there: `${device.label} has a newer build. Left as it is.`,
                  })[outcome],
              ),
              Effect.catchTags({
                StorageDeviceError: (error) =>
                  Effect.succeed(
                    `Not saved to ${device.label}: ${error.message} Run this again when it answers.`,
                  ),
              }),
              Effect.flatMap((line) => Console.log(line)),
            ),
          { concurrency: 4, discard: true },
        );
      }),
    ),
  ),
);

const latestCommand = Command.make("latest", { ...authLocationFlags }).pipe(
  Command.withDescription(
    "Print the newest desktop build's manifest, from this machine, its storage devices, and what its server last saw on linked environments. Prints nothing when there is none.",
  ),
  Command.withHandler((flags) =>
    run(
      flags,
      Effect.gen(function* () {
        const store = yield* DesktopBuildStore.DesktopBuildStore;
        const devices = yield* StorageDevices.StorageDevices;
        const onDevices = (yield* devices.all).map(({ device }) =>
          devices.newestBuild(device).pipe(Effect.orElseSucceed(() => Option.none<DesktopBuild>())),
        );
        const found = yield* Effect.all([store.newest, store.fleetNewest, ...onDevices], {
          concurrency: "unbounded",
        });
        const newest = newestDesktopBuild(
          found.flatMap(Option.toArray).map((build) => ({ build })),
        );
        if (newest !== undefined) yield* Console.log(newest.build.text.trimEnd());
      }),
    ),
  ),
);

export const desktopBuildsCommand = Command.make("desktop-builds").pipe(
  Command.withDescription("Share desktop builds made on this machine with your other machines."),
  Command.withSubcommands([publishCommand, latestCommand]),
);
