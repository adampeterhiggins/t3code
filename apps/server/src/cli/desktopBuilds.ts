import { WS_METHODS } from "@t3tools/contracts/rpc";
import { newestDesktopBuild, type DesktopBuild } from "@t3tools/shared/desktopBuilds";
import * as Clock from "effect/Clock";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as References from "effect/References";
import * as Argument from "effect/cli/Argument";
import * as CliError from "effect/cli/CliError";
import * as Command from "effect/cli/Command";
import * as GlobalFlag from "effect/cli/GlobalFlag";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as DesktopBuildStore from "../desktopBuilds/DesktopBuildStore.ts";
import * as MacSigning from "../desktopBuilds/MacSigning.ts";
import * as SigningCertificate from "../desktopBuilds/SigningCertificate.ts";
import * as StorageDevices from "../storageDevices/StorageDevices.ts";
import { expandHomePath } from "../os-jank.ts";
import * as ProcessRunner from "../processRunner.ts";
import { readPersistedServerRuntimeState } from "../serverRuntimeState.ts";
import { authLocationFlags, type CliAuthLocationFlags, resolveCliAuthConfig } from "./config.ts";
import { type LiveRpcClient, rpc, withLiveRpc } from "./liveRpc.ts";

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
      Layer.merge(DesktopBuildStore.layer, SigningCertificate.layer).pipe(
        Layer.provideMerge(StorageDevices.layer),
        Layer.provideMerge(MacSigning.layer),
        Layer.provide(ServerSecretStore.layer),
        Layer.provide(ProcessRunner.layer),
        Layer.provideMerge(ServerConfig.layer(config)),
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
        // Last, so a machine that looks now can take it from a storage device.
        yield* store.announce(build);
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

const names = (labels: ReadonlyArray<string>) => labels.join(", ");

const certificateCommand = Command.make("certificate", {
  ...authLocationFlags,
  job: Argument.Literals("job", ["builds", "releases"]).pipe(
    Argument.withDescription("What is being signed: your own builds, or public releases."),
  ),
}).pipe(
  Command.withDescription(
    "Print the fingerprint of the certificate all your Macs sign with. Prints nothing while they do not share one, and `undecided` when they have different ones for public releases.",
  ),
  Command.withHandler(({ job, ...flags }) =>
    run(
      flags,
      Effect.gen(function* () {
        const certificate = yield* SigningCertificate.SigningCertificate;
        if (job === "builds" && (yield* certificate.summary)?.sharing === "outdated") {
          // Someone is building here, so macOS can ask them for it now.
          yield* Console.error("--> Sharing this Mac's renewed certificate with your other Macs");
          yield* certificate.shareMissing.pipe(
            Effect.catch((error) => Console.error(`    Not shared: ${error.message}`)),
          );
        }
        const list = yield* certificate.list;
        if (list === null) return;
        if (job === "builds") return yield* Console.log(list.builds);
        if (list.releases === null) return;
        yield* Console.log(`${list.releases}${list.releasesChosen ? " chosen" : ""}`);
      }),
    ),
  ),
);

const releasedCommand = Command.make("released", {
  ...authLocationFlags,
  fingerprint: Argument.String("fingerprint").pipe(
    Argument.withDescription("SHA-1 of the certificate the release was signed with."),
  ),
}).pipe(
  Command.withDescription("Note which certificate signed a release that was just published."),
  Command.withHandler(({ fingerprint, ...flags }) =>
    run(
      flags,
      Effect.gen(function* () {
        const certificate = yield* SigningCertificate.SigningCertificate;
        yield* certificate.recordReleased(fingerprint, yield* Clock.currentTimeMillis);
      }),
    ),
  ),
);

/** Brings this Mac's certificates in line with the others'. False leaves it to `make`. */
const addCertificates = Effect.fn("desktopBuilds.addCertificates")(function* (
  client: LiveRpcClient,
  hasPublic: boolean,
) {
  const ask = rpc(client[WS_METHODS.desktopUpdatesAddCertificates]({}));
  let { certificates } = yield* ask.pipe(
    Effect.catch((error) =>
      // Nothing has to be made here, so a T3 Code from before this existed is no reason to stop.
      hasPublic
        ? Console.error(`Could not ask your other machines: ${error.message}`).pipe(
            Effect.as({ certificates: null }),
          )
        : Effect.fail(error),
    ),
  );
  if (certificates === null) return false;
  const { sharing, unreachable } = certificates;
  const mustNotCreate = unreachable.length > 0 && !hasPublic && certificates.releases === "none";
  if (mustNotCreate) {
    return yield* new CliError.UserError({
      cause: undefined,
      userMessage: `Could not ask ${names(unreachable)} whether your Macs already have a certificate for public releases, so none was made. Run this again when they answer.`,
    });
  }
  if (!sharing) return false;
  if (certificates.releases === "none") {
    yield* Console.error("--> Making a certificate for public releases");
    yield* rpc(client[WS_METHODS.desktopUpdatesSetPublicCertificate]({ fingerprint: null }));
    ({ certificates } = yield* ask);
  }
  const { builds, releases, problem } = certificates!;
  const problems = [
    ...(builds === "ready"
      ? []
      : ["The certificate for your own Macs is not on this one. Wake a Mac that has it."]),
    ...(releases === "ready"
      ? []
      : releases === "undecided"
        ? [
            "Your Macs have different certificates for public releases. Choose one in Settings > Environments > Updates on your Macs.",
          ]
        : releases === "missing"
          ? [
              "This Mac has no copy of the certificate for public releases. Run this on a Mac that has it, then here again.",
            ]
          : [problem ?? "The certificate for public releases could not be added."]),
  ];
  if (builds === "ready") yield* Console.error("  ok    certificate for your own Macs");
  if (releases === "ready") yield* Console.error("  ok    certificate for public releases");
  if (problems.length > 0) {
    return yield* new CliError.UserError({ cause: undefined, userMessage: problems.join("\n") });
  }
  return true;
});

const certificatesCommand = Command.make("certificates", { ...authLocationFlags }).pipe(
  Command.withDescription(
    "Add the certificates your Macs share to this one, asking the others first. Prints `done`, or `unlisted` when they share none.",
  ),
  Command.withHandler((flags) =>
    Effect.gen(function* () {
      const here = yield* run(
        flags,
        Effect.gen(function* () {
          const config = yield* ServerConfig.ServerConfig;
          const fs = yield* FileSystem.FileSystem;
          const signing = yield* MacSigning.MacSigning;
          const certificate = yield* SigningCertificate.SigningCertificate;
          return {
            running: Option.isSome(
              yield* readPersistedServerRuntimeState(config.serverRuntimeStatePath),
            ),
            used: yield* fs.exists(config.dbPath),
            sharing: (yield* certificate.list) !== null,
            hasPublic: (yield* signing.publicIdentities).length > 0,
          };
        }),
      );
      // A Mac T3 Code never ran on has nobody to ask.
      if (!here.running && (!here.used || (!here.sharing && here.hasPublic))) {
        return yield* Console.log("unlisted");
      }
      const done = yield* withLiveRpc(flags, "make update-cert", (client) =>
        addCertificates(client, here.hasPublic),
      );
      yield* Console.log(done ? "done" : "unlisted");
    }),
  ),
);

export const desktopBuildsCommand = Command.make("desktop-builds").pipe(
  Command.withDescription("Share desktop builds made on this machine with your other machines."),
  Command.withSubcommands([
    publishCommand,
    latestCommand,
    certificateCommand,
    certificatesCommand,
    releasedCommand,
  ]),
);
