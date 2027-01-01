// oxlint-disable effecttsgo/node-builtin-import -- a hash, and a process that has to outlive this one.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";

import {
  DesktopUpdateSetupError,
  type AddSigningCertificatesResult,
  type DesktopBuildRequirement,
  type DesktopInstallLink,
  type DesktopUpdateSetup as Setup,
  type PublicCertificatesResult,
} from "@t3tools/contracts/desktopUpdateSetup";
import {
  DESKTOP_INSTALL_ROUTE,
  desktopBuildFile,
  isNewerDesktopBuild,
  parseDesktopBuild,
  releasedManifestUrl,
  type DesktopBuild,
} from "@t3tools/shared/desktopBuilds";
import { compareSemverVersions } from "@t3tools/shared/semver";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";

import * as ServerConfig from "../config.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import { BUILD_MIGRATION_HEAD } from "../persistence/Migrations.ts";
import * as ProcessRunner from "../processRunner.ts";
import { rawAsset } from "../rawAsset.ts";
import * as DesktopBuilds from "./DesktopBuilds.ts";
import * as DesktopBuildStore from "./DesktopBuildStore.ts";
import * as MacSigning from "./MacSigning.ts";
import * as SigningCertificate from "./SigningCertificate.ts";

/** How long the settings page waits for machines that may be asleep. */
const STATUS_TIMEOUT = Duration.seconds(5);
const RELEASE_TIMEOUT = Duration.seconds(8);
const INSTALL_LINK_LIFETIME = Duration.hours(1);
/** Only a T3 Code checkout that can release builds has it. */
const SOURCE_MARKER = "scripts/release-desktop-build.ts";

/** The installer for one build. Undefined when the manifest holds something a shell could run. */
const installerFor = (build: DesktopBuild): string | undefined => {
  const { version, path: zip } = build.manifest;
  const sha512 = desktopBuildFile(build, zip)?.sha512 ?? "";
  // The version and the file name are checked as the manifest is read.
  if (!/^[A-Za-z0-9+/]{86}==$/.test(sha512)) return undefined;
  return rawAsset("desktopBuilds/installApp.raw.sh")
    .replace("@VERSION@", version)
    .replace("@ZIP@", zip)
    .replace("@SHA512@", sha512)
    .replace("@MIGRATION@", String(BUILD_MIGRATION_HEAD));
};

/** Which of the user's Macs take part in updates from their own machines, and getting one to. */
export class DesktopUpdateSetup extends Context.Service<
  DesktopUpdateSetup,
  {
    /** Null on a server no installed Mac app started. */
    readonly status: Effect.Effect<Setup | null>;
    /** Replaces this Mac's app with the newest build. The app quits a moment after it succeeds. */
    readonly replaceApp: Effect.Effect<{ readonly version: string }, DesktopUpdateSetupError>;
    /**
     * Brings this Mac and the list of signing certificates up to date with each other, for when
     * someone is at the Mac: macOS may ask for the login password.
     */
    readonly addCertificates: Effect.Effect<AddSigningCertificatesResult>;
    /** What public releases can be signed with, after looking up what signed the latest one. */
    readonly publicCertificates: Effect.Effect<PublicCertificatesResult>;
    readonly createInstallLink: Effect.Effect<DesktopInstallLink, DesktopUpdateSetupError>;
    /** The installer behind a link, or undefined when its token is wrong or too old. */
    readonly installer: (token: string) => Effect.Effect<string | undefined>;
  }
>()("t3/desktopBuilds/DesktopUpdateSetup") {}

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const config = yield* ServerConfig.ServerConfig;
  const runner = yield* ProcessRunner.ProcessRunner;
  const random = yield* SecureRandom.SecureRandom;
  const projects = yield* ProjectStore.ProjectStoreV2;
  const store = yield* DesktopBuildStore.DesktopBuildStore;
  const builds = yield* DesktopBuilds.DesktopBuilds;
  const signing = yield* MacSigning.MacSigning;
  const certificate = yield* SigningCertificate.SigningCertificate;
  const httpClient = yield* HttpClient.HttpClient;
  const layerScope = yield* Scope.Scope;
  const installers = yield* Ref.make<
    ReadonlyMap<string, { readonly script: string; readonly expiresAt: number }>
  >(new Map());
  const replacing = yield* Ref.make(false);
  const problemFile = store.filePath("set-up-problem.txt");

  /** The projects here that are T3 Code itself. */
  const checkouts = projects.list().pipe(
    Effect.flatMap((rows) =>
      Effect.filter(
        rows.map(({ workspaceRoot }) => workspaceRoot),
        (root) => fs.exists(path.join(root, SOURCE_MARKER)).pipe(Effect.orElseSucceed(() => false)),
        { concurrency: 8 },
      ),
    ),
    Effect.orElseSucceed(() => []),
  );

  const buildingNeeds = Effect.gen(function* () {
    const [identities, list, tools, source] = yield* Effect.all(
      [
        signing.identities,
        certificate.list,
        signing.hasDeveloperTools,
        checkouts.pipe(Effect.map((found) => found.length > 0)),
      ],
      { concurrency: "unbounded" },
    );
    const canSign =
      list === null
        ? identities.length > 0
        : identities.some(({ fingerprint }) => fingerprint === list.builds);
    const needs: ReadonlyArray<DesktopBuildRequirement> = [
      ...(canSign ? [] : (["certificate"] as const)),
      ...(tools ? [] : (["tools"] as const)),
      ...(source ? [] : (["source"] as const)),
    ];
    return needs;
  });

  /** The app's hourly check notes the newest build. One that looks elsewhere never runs it. */
  const newestKnown = Effect.gen(function* () {
    const noted = Option.getOrUndefined(yield* store.fleetNewest);
    const own = Option.getOrUndefined(yield* store.newest);
    const known = own !== undefined && isNewerDesktopBuild(own, noted) ? own : noted;
    const check = yield* builds.check.pipe(Effect.forkIn(layerScope));
    if (known !== undefined) return known;
    return yield* Fiber.join(check).pipe(
      Effect.timeoutOption(STATUS_TIMEOUT),
      Effect.map((checked) => Option.getOrUndefined(checked)?.newest),
    );
  });

  const status = Effect.gen(function* () {
    const app = yield* signing.app;
    if (app === undefined) return null;
    const [newest, needs, held, standing, problem] = yield* Effect.all(
      [
        newestKnown,
        buildingNeeds,
        certificate.summary,
        certificate.publicStanding,
        fs.readFileString(problemFile).pipe(
          Effect.map((text) => text.trim() || null),
          Effect.orElseSucceed(() => null),
        ),
      ],
      { concurrency: "unbounded" },
    );
    return {
      version: app.version,
      updates: !app.followsOwnBuilds
        ? ("other_source" as const)
        : newest === undefined ||
            compareSemverVersions(newest.manifest.version, app.version) <= 0 ||
            DesktopBuilds.canUpdateTo(newest, app.signer)
          ? ("ready" as const)
          : ("different_certificate" as const),
      newestVersion: newest?.manifest.version ?? null,
      setUpProblem: problem,
      buildingNeeds: needs,
      certificate: held,
      ...(standing === undefined ? {} : { publicCertificate: standing }),
    };
  }).pipe(Effect.withSpan("DesktopUpdateSetup.status"));

  /** Notes which certificate signed the latest release, which its manifest says. */
  const checkRelease = Effect.gen(function* () {
    const [checkout] = yield* checkouts;
    if (checkout === undefined) return "unknown" as const;
    const remote = yield* runner.run({
      command: "git",
      args: ["-C", checkout, "remote", "get-url", "origin"],
      timeout: RELEASE_TIMEOUT,
    });
    const url = releasedManifestUrl(remote.stdout);
    if (url === undefined) return "unknown" as const;
    const response = yield* httpClient.get(url);
    if (response.status === 404) return "no" as const;
    const release = Option.getOrUndefined(parseDesktopBuild(yield* response.text));
    if (response.status !== 200 || release === undefined) return "unknown" as const;
    const { publicCertificate: fingerprint, releaseDate = "" } = release.manifest;
    const releasedAt = Date.parse(releaseDate);
    if (fingerprint !== undefined && Number.isFinite(releasedAt)) {
      yield* certificate.recordReleased(fingerprint, releasedAt);
    }
    return "yes" as const;
  }).pipe(
    Effect.timeout(RELEASE_TIMEOUT),
    Effect.orElseSucceed(() => "unknown" as const),
    Effect.withSpan("DesktopUpdateSetup.checkRelease"),
  );

  const addCertificates = Effect.gen(function* () {
    if ((yield* signing.app) === undefined) return { certificates: null };
    const unreachable = yield* builds.learnCertificate;
    if ((yield* certificate.list)?.releases === "undecided") yield* checkRelease;
    const added = yield* certificate.addHere;
    // So a copy is on the storage devices before this Mac goes to sleep.
    yield* certificate.syncDevices;
    return { certificates: { ...added, unreachable } };
  }).pipe(Effect.withSpan("DesktopUpdateSetup.addCertificates"));

  const publicCertificates = Effect.gen(function* () {
    if ((yield* signing.app) === undefined) {
      return { certificates: [], chosenAt: null, published: "unknown" as const };
    }
    const checked = yield* checkRelease;
    const known = yield* certificate.publicCertificates;
    const released = known.certificates.some(({ releasedAt }) => releasedAt !== null);
    return { ...known, published: released ? ("yes" as const) : checked };
  }).pipe(Effect.withSpan("DesktopUpdateSetup.publicCertificates"));

  const newestBuild = Effect.gen(function* () {
    const { newest } = yield* builds.check;
    const script = newest === undefined ? undefined : installerFor(newest);
    if (newest === undefined || script === undefined) {
      return yield* new DesktopUpdateSetupError({
        message:
          "None of your machines has a build to install. Build one first, or wake the machine that has it.",
      });
    }
    return { build: newest, script };
  });

  const replaceApp = Effect.gen(function* () {
    const app = yield* signing.app;
    if (app === undefined) {
      return yield* new DesktopUpdateSetupError({
        message: "This server was not started by the T3 Code app on a Mac.",
      });
    }
    if (app.path.includes("/AppTranslocation/")) {
      return yield* new DesktopUpdateSetupError({
        message:
          "Move T3 Code to the Applications folder on that Mac and open it from there first.",
      });
    }
    const { build, script } = yield* newestBuild;
    const { version, path: zip } = build.manifest;
    // An older build cannot read threads a newer one has saved.
    if (compareSemverVersions(version, app.version) < 0) {
      return yield* new DesktopUpdateSetupError({
        message: `The newest build is ${version}, which is older than the ${app.version} on that Mac. Build a new one first.`,
      });
    }
    const file = yield* builds.file("newest", zip);
    if (Option.isNone(file)) {
      return yield* new DesktopUpdateSetupError({
        message: `The machine that has ${version} stopped answering. Try again.`,
      });
    }

    const folder = store.filePath("set-up");
    const installer = path.join(folder, "install.sh");
    yield* fs.remove(folder, { recursive: true, force: true });
    yield* fs.remove(problemFile, { force: true });
    yield* fs.makeDirectory(folder, { recursive: true });
    yield* file.value.stream.pipe(Stream.run(fs.sink(path.join(folder, zip))));
    yield* fs.writeFileString(installer, script);
    const prepared = yield* runner.run({
      command: "/bin/bash",
      args: [installer, "--prepare", folder],
      env: { ...process.env, T3CODE_HOME: config.baseDir },
      timeout: Duration.minutes(5),
    });
    if (Number(prepared.code) !== 0) {
      yield* fs.remove(folder, { recursive: true, force: true });
      return yield* new DesktopUpdateSetupError({
        message: prepared.stderr.trim() || "Could not prepare the build.",
      });
    }
    // In a session of its own, since the app stops everything in this server's as it quits.
    yield* Effect.try({
      try: () =>
        NodeChildProcess.spawn(
          "/bin/bash",
          [installer, "--replace", folder, app.path, String(process.ppid), problemFile],
          { detached: true, stdio: "ignore" },
        ).unref(),
      catch: (cause) =>
        new DesktopUpdateSetupError({ message: "Could not start the installer.", cause }),
    });
    yield* Effect.logInfo("Replacing the desktop app with a build from the user's machines.", {
      from: app.version,
      to: version,
    });
    return { version };
  }).pipe(
    Effect.mapError((cause) =>
      cause._tag === "DesktopUpdateSetupError"
        ? cause
        : new DesktopUpdateSetupError({ message: "Could not prepare the build.", cause }),
    ),
    (run) =>
      Ref.getAndSet(replacing, true).pipe(
        Effect.flatMap((already) =>
          already
            ? Effect.fail(
                new DesktopUpdateSetupError({ message: "That Mac is already being set up." }),
              )
            : run.pipe(Effect.onError(() => Ref.set(replacing, false))),
        ),
      ),
    Effect.withSpan("DesktopUpdateSetup.replaceApp"),
  );

  const createInstallLink = Effect.gen(function* () {
    const { build, script } = yield* newestBuild;
    const token = `${yield* random.uuidV4()}${yield* random.uuidV4()}`.replaceAll("-", "");
    const now = yield* Clock.currentTimeMillis;
    yield* Ref.update(
      installers,
      (known) =>
        new Map([
          ...[...known].filter(([, { expiresAt }]) => expiresAt > now),
          [token, { script, expiresAt: now + Duration.toMillis(INSTALL_LINK_LIFETIME) }],
        ]),
    );
    return {
      version: build.manifest.version,
      path: `${DESKTOP_INSTALL_ROUTE}/${token}`,
      sha256: NodeCrypto.createHash("sha256").update(script).digest("hex"),
    };
  }).pipe(
    Effect.mapError((cause) =>
      cause._tag === "DesktopUpdateSetupError"
        ? cause
        : new DesktopUpdateSetupError({ message: "Could not create the command.", cause }),
    ),
    Effect.withSpan("DesktopUpdateSetup.createInstallLink"),
  );

  const installer: DesktopUpdateSetup["Service"]["installer"] = Effect.fn(
    "DesktopUpdateSetup.installer",
  )(function* (token) {
    const known = (yield* Ref.get(installers)).get(token);
    return known !== undefined && known.expiresAt > (yield* Clock.currentTimeMillis)
      ? known.script
      : undefined;
  });

  return DesktopUpdateSetup.of({
    status,
    replaceApp,
    addCertificates,
    publicCertificates,
    createInstallLink,
    installer,
  });
});

export const layer = Layer.effect(DesktopUpdateSetup, make);
