// oxlint-disable effecttsgo/node-builtin-import -- hashes a script, and stands in for codesign.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";

import * as NodeCryptoLayer from "@effect/platform-node/NodeCrypto";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { currentDesktopBootstrapToken } from "@t3tools/shared/desktopBootstrapToken";
import {
  DESKTOP_BUILD_MANIFEST,
  DESKTOP_INSTALL_SCRIPT,
  DESKTOP_UPDATE_FEED_ROUTE,
  DESKTOP_UPDATE_FEED_TOKEN_HEADER,
  PEER_LINK_DESKTOP_BUILD_ROUTE,
} from "@t3tools/shared/desktopBuilds";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as Toolkit from "effect/ai/Toolkit";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ServerConfig from "../config.ts";
import * as McpHttpServer from "../mcp/McpHttpServer.ts";
import * as McpToolAccess from "../mcp/McpToolAccess.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import {
  descriptorOf,
  layerLinkingEnvironment,
  linkTo,
  servePeer,
} from "../peer/PeerLinks.testkit.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as DesktopBuilds from "./DesktopBuilds.ts";
import * as DesktopBuildStore from "./DesktopBuildStore.ts";
import * as DesktopUpdateSetup from "./DesktopUpdateSetup.ts";
import * as DesktopBuildsHttp from "./http.ts";
import * as MacSigning from "./MacSigning.ts";
import * as SigningCertificate from "./SigningCertificate.ts";
import * as StorageDevices from "./StorageDevices.ts";

const DESKTOP_SECRET = "desktop-secret";
const NoTools = Toolkit.make();
const noTools = McpHttpServer.toolkitRegistration(NoTools, McpToolAccess.toLayer(NoTools, {}));

/** Files a build the way `make update-build-*` leaves one. */
const writeBuild = Effect.fn("test.writeBuild")(function* (version: string, contents: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directory = yield* fs.makeTempDirectoryScoped({ prefix: "t3-build-" });
  const zip = `T3-Code-${version}-arm64.zip`;
  yield* fs.writeFileString(path.join(directory, zip), contents);
  yield* fs.writeFileString(
    path.join(directory, DESKTOP_BUILD_MANIFEST),
    `version: ${version}\nfiles:\n  - url: ${zip}\n    sha512: sha-${contents}\n    size: ${contents.length}\npath: ${zip}\nsha512: sha-${contents}\nreleaseDate: '2027-01-01T00:00:00.000Z'\n`,
  );
  yield* fs.writeFileString(
    path.join(directory, ".source-fingerprint"),
    `${"a".repeat(40)}\n${"b".repeat(40)}\n`,
  );
  return { directory, zip };
});

/**
 * A storage device whose login shell is a real one, in a home folder of its own. Only the network
 * and sshd are stood in for: a key is let in when `authorized_keys` there names it.
 */
const layerSshTo = (home: string, password: string) =>
  Layer.effect(
    ChildProcessSpawner.ChildProcessSpawner,
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const fs = yield* FileSystem.FileSystem;
      const denied = "echo 'adam@nas: Permission denied (publickey,password).' >&2; exit 255";
      return ChildProcessSpawner.make((command) =>
        Effect.gen(function* () {
          if (command._tag !== "StandardCommand" || command.command !== "ssh") {
            return yield* spawner.spawn(command);
          }
          const { args } = command;
          const key = args[args.indexOf("-i") + 1]!;
          const admitted = args.includes("PubkeyAuthentication=no")
            ? command.options.env?.T3_SSH_AUTH_SECRET === password
            : (yield* fs
                .readFileString(`${home}/.ssh/authorized_keys`)
                .pipe(Effect.orElseSucceed(() => ""))).includes(
                (yield* fs.readFileString(`${key}.pub`)).split(" ")[1]!,
              );
          return yield* spawner.spawn(
            ChildProcess.make("sh", ["-c", admitted ? args.at(-1)! : denied], {
              ...command.options,
              cwd: home,
              env: { HOME: home },
              extendEnv: true,
            }),
          );
        }),
      );
    }),
  ).pipe(Layer.provide(NodeServices.layer));

const certificate = (fingerprint: string, team: string, year: number) => ({
  fingerprint: fingerprint.repeat(40),
  team,
  expiresAt: `${year}-10-21T00:00:00.000Z`,
});

/**
 * A Mac with the desktop app, whose keychain is a list. A build's contents name who signed it, and
 * an app takes the builds its own signer made.
 */
const layerMac = (keychain: Ref.Ref<ReadonlyArray<MacSigning.SigningIdentity>>) =>
  Layer.succeed(MacSigning.MacSigning, {
    app: Effect.succeed({
      path: "/Applications/T3 Code.app",
      version: "1.0.0",
      followsOwnBuilds: true,
      signer: { requirement: "mine", team: "TEAM", expiresAt: undefined },
    }),
    signerOfBuild: (zip) =>
      Effect.sync(() => {
        const requirement = /signed by (\w+)/.exec(NodeFS.readFileSync(zip, "utf8"))?.[1];
        return requirement === undefined
          ? undefined
          : { requirement, team: "TEAM", expiresAt: "2027-10-21T00:00:00.000Z" };
      }),
    identities: Ref.get(keychain),
    exportIdentity: (fingerprint) =>
      Ref.get(keychain).pipe(
        Effect.map((held) => ({
          p12: JSON.stringify(held.find((identity) => identity.fingerprint === fingerprint)),
          password: "one-time",
        })),
      ),
    importIdentity: ({ p12 }) => Ref.update(keychain, (held) => [JSON.parse(p12), ...held]),
    hasDeveloperTools: Effect.succeed(true),
  });

/** One of the user's machines, with a build folder and storage devices of its own. */
const layerMachine = (ssh: ReturnType<typeof layerSshTo>, mac: ReturnType<typeof layerMac>) =>
  Layer.merge(DesktopBuildStore.layer, SigningCertificate.layer).pipe(
    Layer.provideMerge(StorageDevices.layer),
    Layer.provide(ssh),
    Layer.provideMerge(mac),
    Layer.provideMerge(ServerSecretStore.layer),
    Layer.provideMerge(
      Layer.effect(
        ServerConfig.ServerConfig,
        Effect.map(ServerConfig.ServerConfig, (config) => ({
          ...config,
          desktopBootstrapSecret: DESKTOP_SECRET,
        })),
      ).pipe(Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-builds-" }))),
    ),
    Layer.provideMerge(Layer.merge(NodeServices.layer, NodeCryptoLayer.layer)),
    Layer.fresh,
  );

const nas = {
  label: "nas",
  host: "nas.local",
  port: null,
  username: "adam",
  folder: "it's builds",
};

const makeFleet = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const home = yield* fs.makeTempDirectoryScoped({ prefix: "t3-nas-" });
  const ssh = layerSshTo(home, "hunter2");

  const machine = Effect.fn("test.machine")(function* (id: string, label: string) {
    const linking = yield* Layer.build(layerLinkingEnvironment(descriptorOf(id, label)));
    const keychain = yield* Ref.make<ReadonlyArray<MacSigning.SigningIdentity>>([]);
    const built = yield* DesktopUpdateSetup.layer.pipe(
      Layer.provideMerge(DesktopBuilds.layer),
      Layer.provideMerge(layerMachine(ssh, layerMac(keychain))),
      Layer.provide(ProjectStore.layer.pipe(Layer.provide(Sqlite.layerMemory))),
      Layer.provide(ProcessRunner.layer.pipe(Layer.provide(NodeServices.layer))),
      Layer.provide(Layer.succeedContext(linking)),
      Layer.provide(FetchHttpClient.layer),
      Layer.build,
    );
    return { links: Context.get(linking, PeerLinks.PeerLinks), built, keychain };
  });
  const { built: airServices, keychain: airKeychain } = yield* machine("environment-air", "Air");
  const { built: mini, links, keychain } = yield* machine("environment-mini", "Mini");
  const air = yield* servePeer(
    descriptorOf("environment-air", "Air", { desktopBuilds: true, desktopUpdateSetup: true }),
    noTools,
    DesktopBuildsHttp.layer.pipe(Layer.provide(Layer.succeedContext(airServices))),
  );
  return {
    home,
    air,
    links,
    keychain,
    airKeychain,
    airCertificate: Context.get(airServices, SigningCertificate.SigningCertificate),
    certificate: Context.get(mini, SigningCertificate.SigningCertificate),
    airSetup: Context.get(airServices, DesktopUpdateSetup.DesktopUpdateSetup),
    setup: Context.get(mini, DesktopUpdateSetup.DesktopUpdateSetup),
    airStore: Context.get(airServices, DesktopBuildStore.DesktopBuildStore),
    airDevices: Context.get(airServices, StorageDevices.StorageDevices),
    miniStore: Context.get(mini, DesktopBuildStore.DesktopBuildStore),
    miniDevices: Context.get(mini, StorageDevices.StorageDevices),
    builds: Context.get(mini, DesktopBuilds.DesktopBuilds),
    airBuilds: Context.get(airServices, DesktopBuilds.DesktopBuilds),
  };
});

const contentsOf = Effect.fn("test.contentsOf")(function* (
  builds: DesktopBuilds.DesktopBuilds["Service"],
  name: string,
) {
  const file = yield* builds.file("offered", name);
  if (Option.isNone(file)) return undefined;
  const text = yield* file.value.stream.pipe(Stream.decodeText(), Stream.mkString);
  expect(text.length).toBe(file.value.size);
  return text;
});

const versionOf = (build: Option.Option<{ readonly manifest: { readonly version: string } }>) =>
  Option.getOrUndefined(build)?.manifest.version;

const services = Layer.mergeAll(
  NodeHttpServer.layerTest,
  NodeServices.layer,
  NodeCryptoLayer.layer,
);

describe("desktop builds across machines", () => {
  it.live("offers the newest build a linked machine holds and sends it over the link", () =>
    Effect.gen(function* () {
      const fleet = yield* makeFleet;
      const older = yield* writeBuild("1.0.0-fork.20270101.9", "older");
      const newer = yield* writeBuild("1.0.0-fork.20270101.10", "newer");
      yield* fleet.miniStore.publish(older.directory);
      expect((yield* fleet.builds.check).offered?.manifest.version).toBe("1.0.0-fork.20270101.9");

      // Access is about what agents may do there; a build is for any machine linked to it.
      yield* linkTo(fleet.links, fleet.air, "read-only");
      yield* fleet.airStore.publish(newer.directory);
      const { offered } = yield* fleet.builds.check;
      expect(offered?.manifest).toMatchObject({
        version: "1.0.0-fork.20270101.10",
        sourceFingerprint: "a".repeat(40),
        sourceCommit: "b".repeat(40),
      });
      expect(yield* contentsOf(fleet.builds, newer.zip)).toBe("newer");
      expect(yield* contentsOf(fleet.builds, "../statev2.sqlite")).toBeUndefined();
      // What a release here must number past, without opening the database that holds links.
      expect(versionOf(yield* fleet.miniStore.fleetNewest)).toBe("1.0.0-fork.20270101.10");
    }).pipe(Effect.provide(services)),
  );

  it.live("keeps offering what it can reach while a linked machine is asleep", () =>
    Effect.gen(function* () {
      const fleet = yield* makeFleet;
      const here = yield* writeBuild("1.0.0", "here");
      yield* fleet.miniStore.publish(here.directory);
      yield* linkTo(fleet.links, fleet.air);
      yield* Ref.set(fleet.air.asleep, true);
      expect((yield* fleet.builds.check).offered?.manifest.version).toBe("1.0.0");
    }).pipe(Effect.provide(services)),
  );

  it.live("adds a device with a password once, then uses only its own key", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const fleet = yield* makeFleet;
      const keys = `${fleet.home}/.ssh/authorized_keys`;
      yield* fs.makeDirectory(`${fleet.home}/.ssh`);
      // Another tool's key, left without a final line break.
      yield* fs.writeFileString(keys, "ssh-ed25519 OTHER someone");

      const refused = yield* fleet.miniDevices.add(nas).pipe(Effect.flip);
      expect(refused.reason).toBe("password_required");
      const wrong = yield* fleet.miniDevices
        .add({ ...nas, password: Redacted.make("nope") })
        .pipe(Effect.flip);
      expect(wrong.reason).toBe("password_rejected");
      expect(yield* fleet.miniDevices.all).toEqual([]);

      const added = yield* fleet.miniDevices.add({ ...nas, password: Redacted.make("hunter2") });
      expect(added).toMatchObject({ label: "nas", status: "reachable", buildVersion: null });
      const lines = (yield* fs.readFileString(keys)).trim().split("\n");
      expect(lines).toHaveLength(2);
      expect(lines[0]).toBe("ssh-ed25519 OTHER someone");
      expect(lines[1]).toMatch(/^restrict ssh-ed25519 /);

      const removed = yield* fleet.miniDevices.remove(added.id);
      expect(removed).toEqual({ removed: true, keysRemain: false });
      expect(yield* fs.readFileString(keys)).toBe("ssh-ed25519 OTHER someone\n");
    }).pipe(Effect.provide(services)),
  );

  it.live("updates from a device the linked machine shared while that machine has no build", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const fleet = yield* makeFleet;
      const build = yield* writeBuild("2.0.0", "on the nas");
      const device = yield* fleet.airDevices.add({ ...nas, password: Redacted.make("hunter2") });
      const published = yield* writeBuild("2.0.0", "on the nas").pipe(
        Effect.flatMap(({ directory }) => fleet.airStore.publish(directory)),
      );
      expect(yield* fleet.airDevices.saveBuild(device, published, fleet.airStore.filePath)).toBe(
        "saved",
      );
      expect(yield* fleet.airDevices.saveBuild(device, published, fleet.airStore.filePath)).toBe(
        "already_there",
      );

      // A lower link would be handed a login its agents do not have.
      yield* linkTo(fleet.links, fleet.air, "auto");
      expect(yield* fleet.builds.storageDevices).toEqual([]);
      yield* linkTo(fleet.links, fleet.air, "full-access");
      expect(yield* fleet.builds.storageDevices).toMatchObject([
        { label: "nas", sharedBy: { label: "Air" }, status: "reachable", buildVersion: "2.0.0" },
      ]);

      yield* fs.remove(fleet.airStore.filePath(DESKTOP_BUILD_MANIFEST));
      expect((yield* fleet.builds.check).offered?.manifest.version).toBe("2.0.0");
      expect(yield* contentsOf(fleet.builds, build.zip)).toBe("on the nas");

      // Taken off the machine it was added on, it goes from the others too.
      yield* fleet.airDevices.remove(device.id);
      expect(yield* fleet.builds.storageDevices).toEqual([]);
    }).pipe(Effect.provide(services)),
  );

  it.live("sends a build only to a link, and the feed only to the desktop app", () =>
    Effect.gen(function* () {
      const fleet = yield* makeFleet;
      const build = yield* writeBuild("3.0.0", "private");
      yield* fleet.airStore.publish(build.directory);
      const ask = (route: string, headers: Record<string, string>) =>
        HttpClient.execute(
          HttpClientRequest.get(`${fleet.air.url}${route}`).pipe(
            HttpClientRequest.setHeaders(headers),
          ),
        ).pipe(
          Effect.map((response) => response.status),
          Effect.provide(FetchHttpClient.layer),
        );
      const agent = yield* fleet.air.auth.issueMcpClientSession({
        label: "Agent",
        access: "full-access",
        peerLink: false,
        client: { deviceType: "bot" },
      });
      expect(yield* ask(PEER_LINK_DESKTOP_BUILD_ROUTE, {})).toBe(401);
      expect(
        yield* ask(PEER_LINK_DESKTOP_BUILD_ROUTE, { authorization: `Bearer ${agent.token}` }),
      ).toBe(403);

      const feed = `${DESKTOP_UPDATE_FEED_ROUTE}/${DESKTOP_BUILD_MANIFEST}`;
      expect(yield* ask(feed, {})).toBe(401);
      expect(yield* ask(feed, { [DESKTOP_UPDATE_FEED_TOKEN_HEADER]: "guess" })).toBe(401);
      const token = yield* currentDesktopBootstrapToken(
        DESKTOP_SECRET,
        yield* Clock.currentTimeMillis,
      );
      expect(yield* ask(feed, { [DESKTOP_UPDATE_FEED_TOKEN_HEADER]: token })).toBe(200);

      // The app reads this answer as a build it cannot install, not as no build.
      const theirs = yield* writeBuild("3.0.1", "signed by someone");
      yield* fleet.airStore.publish(theirs.directory);
      expect(yield* ask(feed, { [DESKTOP_UPDATE_FEED_TOKEN_HEADER]: token })).toBe(409);
    }).pipe(Effect.provide(services)),
  );

  it.live("offers only builds this Mac's app can take, and says when a newer one needs more", () =>
    Effect.gen(function* () {
      const fleet = yield* makeFleet;
      yield* linkTo(fleet.links, fleet.air);
      const older = yield* writeBuild("0.9.0", "signed by someone");
      yield* fleet.airStore.publish(older.directory);
      yield* fleet.builds.check;
      expect(yield* fleet.setup.status).toMatchObject({ updates: "ready", newestVersion: "0.9.0" });

      // Already having the build this Mac runs must not pass for being up to date.
      const running = yield* writeBuild("1.0.0", "signed by mine");
      yield* fleet.miniStore.publish(running.directory);
      const first = yield* writeBuild("1.0.1", "signed by someone");
      yield* fleet.airStore.publish(first.directory);
      expect(yield* fleet.builds.check).toMatchObject({
        offered: undefined,
        newest: { manifest: { version: "1.0.1" } },
      });

      const mine = yield* writeBuild("1.0.2", "signed by mine");
      yield* fleet.miniStore.publish(mine.directory);
      expect(yield* fleet.builds.check).toMatchObject({
        offered: {
          manifest: {
            version: "1.0.2",
            signingRequirement: "mine",
            signingTeam: "TEAM",
            signingExpires: "2027-10-21T00:00:00.000Z",
          },
        },
      });
      expect(yield* fleet.setup.status).toMatchObject({ updates: "ready", newestVersion: "1.0.2" });

      const theirs = yield* writeBuild("1.0.3", "signed by someone");
      yield* fleet.airStore.publish(theirs.directory);
      expect(yield* fleet.builds.check).toMatchObject({
        offered: { manifest: { version: "1.0.2" } },
        newest: { manifest: { version: "1.0.3" } },
      });
      expect(yield* fleet.setup.status).toMatchObject({
        updates: "different_certificate",
        newestVersion: "1.0.3",
        buildingNeeds: ["certificate", "source"],
      });
      expect(versionOf(yield* fleet.miniStore.fleetNewest)).toBe("1.0.3");

      // Builds from before signatures were noted are still offered.
      const unmarked = yield* writeBuild("1.0.4", "unmarked");
      yield* fleet.airStore.publish(unmarked.directory);
      expect((yield* fleet.builds.check).offered?.manifest.version).toBe("1.0.4");
    }).pipe(Effect.provide(services)),
  );

  it.live("gives the signing certificate to full-access links only while sharing is on", () =>
    Effect.gen(function* () {
      const fleet = yield* makeFleet;
      const first = certificate("A", "TEAM", 2027);
      const held = Ref.get(fleet.keychain);
      yield* Ref.set(fleet.airKeychain, [first]);

      yield* linkTo(fleet.links, fleet.air, "full-access");
      yield* fleet.builds.learnCertificate;
      expect(yield* held).toEqual([]);

      yield* fleet.airCertificate.setSharing(true);
      yield* linkTo(fleet.links, fleet.air, "auto");
      yield* fleet.builds.learnCertificate;
      expect(yield* held).toEqual([]);

      yield* linkTo(fleet.links, fleet.air, "full-access");
      yield* fleet.builds.learnCertificate;
      expect(yield* held).toEqual([first]);
      expect(yield* fleet.airCertificate.summary).toMatchObject({
        sharing: "on",
        sharedWith: ["Mini"],
      });
      expect(yield* fleet.certificate.staysAfterUnlink(EnvironmentId.make("environment-air"))).toBe(
        "here",
      );
      expect(
        yield* fleet.airCertificate.staysAfterUnlink(EnvironmentId.make("environment-mini")),
      ).toBe("there");

      // A renewed one goes out once it is shared again.
      const renewed = certificate("B", "TEAM", 2028);
      yield* Ref.set(fleet.airKeychain, [renewed, first]);
      expect((yield* fleet.airCertificate.summary)?.sharing).toBe("outdated");
      yield* fleet.airCertificate.setSharing(true);
      yield* fleet.builds.learnCertificate;
      expect(yield* held).toEqual([renewed, first]);

      // A Mac that signs as another team keeps to its own.
      const other = certificate("C", "OTHER", 2026);
      yield* Ref.set(fleet.keychain, [other]);
      yield* fleet.builds.learnCertificate;
      expect(yield* held).toEqual([other]);

      yield* fleet.airCertificate.setSharing(false);
      yield* Ref.set(fleet.keychain, []);
      yield* fleet.builds.learnCertificate;
      expect(yield* held).toEqual([]);
    }).pipe(Effect.provide(services)),
  );

  it.live("has each Mac pass the certificate on, and follow the latest sharing decision", () =>
    Effect.gen(function* () {
      const fleet = yield* makeFleet;
      const held = certificate("A", "TEAM", 2027);
      // Both have it, as Macs set up by hand do, so nothing has to be added to a keychain.
      yield* Ref.set(fleet.keychain, [held]);
      yield* Ref.set(fleet.airKeychain, [held]);
      yield* linkTo(fleet.links, fleet.air, "full-access");
      const third = {
        environmentId: EnvironmentId.make("environment-third"),
        label: "Third",
        fingerprints: [],
        sharingChangedAt: -1,
      };
      const given = fleet.certificate
        .giveTo(third)
        .pipe(Effect.map((answer) => answer.certificate?.fingerprint));
      const learned = fleet.builds.learnCertificate.pipe(
        Effect.andThen(fleet.certificate.summary),
        Effect.map((summary) => summary?.sharing),
      );
      expect(yield* learned).toBe("off");
      expect(yield* given).toBeUndefined();

      yield* fleet.airCertificate.setSharing(true);
      expect(yield* learned).toBe("on");
      expect(yield* given).toBe(held.fingerprint);

      // A Mac that has not heard it was turned off does not turn it back on.
      yield* fleet.certificate.setSharing(false);
      expect(yield* learned).toBe("off");
      expect(yield* given).toBeUndefined();

      yield* fleet.airCertificate.setSharing(true);
      expect(yield* learned).toBe("on");
      yield* fleet.airCertificate.setSharing(false);
      expect(yield* learned).toBe("off");

      // Another team's key is never replaced, nor shared because someone else's is.
      const other = certificate("C", "OTHER", 2026);
      yield* Ref.set(fleet.keychain, [other]);
      yield* fleet.airCertificate.setSharing(true);
      expect(yield* learned).toBe("off");
      expect(yield* Ref.get(fleet.keychain)).toEqual([other]);
    }).pipe(Effect.provide(services)),
  );

  it.live("leaves the certificate on a storage device for Macs that are never awake together", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const fleet = yield* makeFleet;
      const shared = certificate("A", "TEAM", 2027);
      yield* Ref.set(fleet.airKeychain, [shared]);
      const device = yield* fleet.airDevices.add({ ...nas, password: Redacted.make("hunter2") });
      yield* linkTo(fleet.links, fleet.air, "full-access");
      yield* fleet.builds.storageDevices;
      yield* Ref.set(fleet.air.asleep, true);

      const file = `${fleet.home}/${nas.folder}/.t3code-secret-${device.id}`;
      yield* fleet.airBuilds.learnCertificate;
      expect(yield* fs.exists(file)).toBe(false);
      yield* fleet.airCertificate.setSharing(true);
      yield* fleet.airBuilds.learnCertificate;
      expect((yield* fleet.airCertificate.summary)?.sharedWith).toEqual(["nas"]);
      const sealed = yield* fs.readFileString(file);
      expect(Buffer.from(sealed, "base64").toString("latin1")).not.toMatch(/TEAM|AAAA|one-time/);
      expect(Number((yield* fs.stat(file)).mode) & 0o077).toBe(0);

      yield* fleet.builds.learnCertificate;
      expect(yield* Ref.get(fleet.keychain)).toEqual([shared]);
      expect((yield* fleet.certificate.summary)?.sharing).toBe("on");

      // Tampering reads as nothing there, and is put right.
      const bytes = Buffer.from(sealed, "base64");
      bytes[40]! ^= 1;
      yield* fs.writeFileString(file, bytes.toString("base64"));
      yield* fleet.builds.learnCertificate;
      expect((yield* fleet.certificate.summary)?.sharing).toBe("on");

      // Turned off on one, the device drops its copy and the other hears of it there.
      yield* fleet.certificate.setSharing(false);
      yield* fleet.builds.learnCertificate;
      expect((yield* fs.readFileString(file)).length).toBeLessThan(200);
      yield* fleet.airBuilds.learnCertificate;
      expect((yield* fleet.airCertificate.summary)?.sharing).toBe("off");

      yield* fleet.airDevices.remove(device.id);
      expect(yield* fs.exists(file)).toBe(false);
    }).pipe(Effect.provide(services)),
  );

  it.live("serves the installer and its build to whoever holds the link's token", () =>
    Effect.gen(function* () {
      const fleet = yield* makeFleet;
      const refused = yield* fleet.airSetup.createInstallLink.pipe(Effect.flip);
      expect(refused.message).toContain("Build one first");
      // What a manifest says ends up in a script, so a hash that is not one is turned away.
      const odd = yield* writeBuild("1.0.0", "odd");
      yield* fleet.airStore.publish(odd.directory);
      expect((yield* fleet.airSetup.createInstallLink.pipe(Effect.flip)).message).toContain(
        "Build one first",
      );

      const fs = yield* FileSystem.FileSystem;
      const build = yield* writeBuild("1.0.1", "app");
      const manifest = `${build.directory}/${DESKTOP_BUILD_MANIFEST}`;
      const sha512 = `${"A".repeat(86)}==`;
      yield* fs.writeFileString(
        manifest,
        (yield* fs.readFileString(manifest)).replaceAll("sha-app", sha512),
      );
      yield* fleet.airStore.publish(build.directory);
      const link = yield* fleet.airSetup.createInstallLink;
      const get = (route: string) =>
        HttpClient.get(`${fleet.air.url}${route}`).pipe(
          Effect.flatMap((response) =>
            Effect.map(response.text, (text) => ({ status: response.status, text })),
          ),
          Effect.provide(FetchHttpClient.layer),
        );
      const script = yield* get(`${link.path}/${DESKTOP_INSTALL_SCRIPT}`);
      expect(script.status).toBe(200);
      expect(NodeCrypto.createHash("sha256").update(script.text).digest("hex")).toBe(link.sha256);
      expect(script.text).toContain(`SHA512='${sha512}'`);
      expect(script.text).not.toMatch(/'@[A-Z0-9]+@'/);
      expect(yield* get(`${link.path}/${build.zip}`)).toEqual({ status: 200, text: "app" });
      expect((yield* get(`${link.path.slice(0, -1)}x/${build.zip}`)).status).toBe(404);
    }).pipe(Effect.provide(services)),
  );
});
