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
  parseDesktopBuild,
  PEER_LINK_DESKTOP_BUILD_ROUTE,
  releasedManifestUrl,
  releaseUpdatesFrom,
} from "@t3tools/shared/desktopBuilds";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Redacted from "effect/Redacted";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as Toolkit from "effect/ai/Toolkit";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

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
import * as DesktopTelemetryReceiver from "../resourceTelemetry/DesktopTelemetryReceiver.ts";
import * as DesktopBuilds from "./DesktopBuilds.ts";
import * as DesktopBuildStore from "./DesktopBuildStore.ts";
import * as DesktopUpdateSetup from "./DesktopUpdateSetup.ts";
import * as DesktopBuildsHttp from "./http.ts";
import * as MacSigning from "./MacSigning.ts";
import * as SigningCertificate from "./SigningCertificate.ts";
import * as StorageDevices from "../storageDevices/StorageDevices.ts";
import { layerSshTo } from "../storageDevices/StorageDevices.testkit.ts";
import { deriveVaultKeys } from "../threadBackups/recoveryCode.ts";
import { addRecoveryCodes, readRecoveryCodes } from "../threadBackups/recoveryCodes.ts";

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

const certificate = (fingerprint: string, team: string, year: number) => ({
  fingerprint: fingerprint.repeat(40),
  team,
  expiresAt: `${year}-10-21T00:00:00.000Z`,
});

const publicCertificate = (fingerprint: string, year: number, trusted = true) => ({
  fingerprint: fingerprint.repeat(40),
  madeAt: `${year}-01-01T00:00:00.000Z`,
  trusted,
});

/** The certificates for public releases on a Mac, and whether someone types its password. */
interface PublicKeychain {
  readonly held: ReadonlyArray<MacSigning.PublicIdentity>;
  readonly allowed: boolean;
}

/**
 * A Mac with the desktop app, whose keychain is a list. A build's contents name who signed it, and
 * an app takes the builds its own signer made.
 */
const layerMac = (
  keychain: Ref.Ref<ReadonlyArray<MacSigning.SigningIdentity>>,
  publicKeychain: Ref.Ref<PublicKeychain>,
) =>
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
      Effect.all([Ref.get(keychain), Ref.get(publicKeychain)]).pipe(
        Effect.map(([own, { held }]) => ({
          p12: JSON.stringify(
            [...own, ...held].find((identity) => identity.fingerprint === fingerprint),
          ),
          password: "one-time",
        })),
      ),
    publicIdentities: Ref.get(publicKeychain).pipe(Effect.map(({ held }) => held)),
    trustPublicIdentity: (fingerprint, file) =>
      Effect.gen(function* () {
        const { held, allowed } = yield* Ref.get(publicKeychain);
        const known = held.find((identity) => identity.fingerprint === fingerprint);
        if (known?.trusted === true) return;
        if (!allowed) return yield* new MacSigning.MacSigningError({ message: "Cancelled." });
        const added: MacSigning.PublicIdentity = known ?? JSON.parse(file!.p12);
        yield* Ref.set(publicKeychain, {
          allowed,
          held: [
            ...held.filter((identity) => identity.fingerprint !== fingerprint),
            { ...added, trusted: true },
          ],
        });
      }),
    createPublicIdentity: Effect.gen(function* () {
      const made = publicCertificate("E", 2030, false);
      yield* Ref.update(publicKeychain, (state) => ({ ...state, held: [...state.held, made] }));
      return { ...made, p12: JSON.stringify(made), password: "one-time" };
    }),
    discardPublicIdentity: (fingerprint) =>
      Ref.update(publicKeychain, (state) => ({
        ...state,
        held: state.held.filter((identity) => identity.fingerprint !== fingerprint),
      })),
    trySigning: () => Effect.void,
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
    const publicKeychain = yield* Ref.make<PublicKeychain>({ held: [], allowed: true });
    const looks = yield* Queue.unbounded<void>();
    const built = yield* DesktopUpdateSetup.layer.pipe(
      Layer.provideMerge(DesktopBuilds.layer),
      Layer.provide(
        DesktopTelemetryReceiver.layerTest({
          checkDesktopUpdate: Queue.offer(looks, undefined).pipe(Effect.asVoid),
        }),
      ),
      Layer.provideMerge(layerMachine(ssh, layerMac(keychain, publicKeychain))),
      Layer.provide(ProjectStore.layer.pipe(Layer.provide(Sqlite.layerMemory))),
      Layer.provide(ProcessRunner.layer.pipe(Layer.provide(NodeServices.layer))),
      Layer.provide(Layer.succeedContext(linking)),
      Layer.provide(FetchHttpClient.layer),
      Layer.build,
    );
    return {
      links: Context.get(linking, PeerLinks.PeerLinks),
      built,
      keychain,
      publicKeychain,
      looks,
    };
  });
  const {
    built: airServices,
    keychain: airKeychain,
    publicKeychain: airPublicKeychain,
    looks: airLooks,
  } = yield* machine("environment-air", "Air");
  const {
    built: mini,
    links,
    keychain,
    publicKeychain,
    looks,
  } = yield* machine("environment-mini", "Mini");
  const air = yield* servePeer(
    descriptorOf("environment-air", "Air", { desktopBuilds: true, desktopUpdateSetup: true }),
    noTools,
    DesktopBuildsHttp.layer.pipe(Layer.provide(Layer.succeedContext(airServices))),
  );
  return {
    home,
    air,
    looks,
    airLooks,
    machine,
    publicKeychain,
    airPublicKeychain,
    links,
    keychain,
    airKeychain,
    airCertificate: Context.get(airServices, SigningCertificate.SigningCertificate),
    certificate: Context.get(mini, SigningCertificate.SigningCertificate),
    airSecrets: Effect.provideContext(airServices),
    secrets: Effect.provideContext(mini),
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
      expect(yield* fleet.builds.download).toMatchObject({
        version: "1.0.0-fork.20270101.10",
        from: "Air",
        size: 5,
        receivedBytes: 5,
      });
      expect(yield* contentsOf(fleet.builds, "../statev2.sqlite")).toBeUndefined();
      // What a release here must number past, without opening the database that holds links.
      expect(versionOf(yield* fleet.miniStore.fleetNewest)).toBe("1.0.0-fork.20270101.10");
    }).pipe(Effect.provide(services)),
  );

  it.live("knows how far a download is while it runs, and forgets one that was cut off", () =>
    Effect.gen(function* () {
      const fleet = yield* makeFleet;
      const build = yield* writeBuild("1.0.1", "x".repeat(300_000));
      yield* fleet.miniStore.publish(build.directory);
      yield* fleet.builds.check;
      const file = Option.getOrThrow(yield* fleet.builds.file("offered", build.zip));
      const during = yield* file.stream.pipe(
        Stream.mapEffect(() => fleet.builds.download),
        Stream.take(1),
        Stream.runHead,
        Effect.map(Option.getOrUndefined),
      );
      expect(during).toMatchObject({ version: "1.0.1", from: "this machine", size: 300_000 });
      expect(during?.receivedBytes).toBeGreaterThan(0);
      expect(during?.receivedBytes).toBeLessThan(300_000);
      expect(yield* fleet.builds.download).toBeUndefined();
    }).pipe(Effect.provide(services)),
  );

  it.live("has linked machines and its own app look as soon as a build is announced", () =>
    Effect.gen(function* () {
      const fleet = yield* makeFleet;
      yield* linkTo(fleet.links, fleet.air, "read-only");
      const build = yield* writeBuild("1.0.0", "new");
      const published = yield* fleet.miniStore.publish(build.directory);
      yield* fleet.miniStore.announce(published);
      yield* Queue.take(fleet.airLooks);
      yield* Queue.take(fleet.looks);

      // Asleep, it is skipped, and the app here still looks.
      yield* Ref.set(fleet.air.asleep, true);
      yield* fleet.miniStore.announce(published);
      yield* Queue.take(fleet.looks);
      expect(yield* Queue.size(fleet.airLooks)).toBe(0);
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

      // A lower link would be handed a login its agents do not have, or what opens the backups there.
      yield* addRecoveryCodes({ vault: "the code" }).pipe(fleet.airSecrets);
      yield* linkTo(fleet.links, fleet.air, "auto");
      expect(yield* fleet.builds.storageDevices).toEqual([]);
      expect(yield* readRecoveryCodes().pipe(fleet.secrets)).toEqual({});
      yield* linkTo(fleet.links, fleet.air, "full-access");
      expect(yield* fleet.builds.storageDevices).toMatchObject([
        { label: "nas", sharedBy: { label: "Air" }, status: "reachable", buildVersion: "2.0.0" },
      ]);
      expect(yield* readRecoveryCodes().pipe(fleet.secrets)).toEqual({ vault: "the code" });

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

      const announce = (headers: Record<string, string>) =>
        HttpClient.execute(
          HttpClientRequest.post(`${fleet.air.url}${PEER_LINK_DESKTOP_BUILD_ROUTE}`).pipe(
            HttpClientRequest.setHeaders(headers),
          ),
        ).pipe(
          Effect.map((response) => response.status),
          Effect.provide(FetchHttpClient.layer),
        );
      expect(yield* announce({})).toBe(401);
      expect(yield* announce({ authorization: `Bearer ${agent.token}` })).toBe(403);
      expect(yield* Queue.size(fleet.airLooks)).toBe(0);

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

      // Another team's stays where it is, and the shared one is what builds are signed with.
      const other = certificate("C", "OTHER", 2029);
      yield* Ref.set(fleet.keychain, [other]);
      yield* fleet.builds.learnCertificate;
      expect(yield* held).toEqual([renewed, other]);
      expect((yield* fleet.certificate.list)?.builds).toBe(renewed.fingerprint);
      yield* fleet.certificate.setSharing(true);
      expect((yield* fleet.certificate.list)?.builds).toBe(renewed.fingerprint);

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

  it.live("agrees on one certificate for public releases, and changes it only when asked", () =>
    Effect.gen(function* () {
      const fleet = yield* makeFleet;
      const own = certificate("A", "TEAM", 2027);
      const [old, other] = [publicCertificate("C", 2026), publicCertificate("D", 2026)];
      yield* Ref.set(fleet.keychain, [own]);
      yield* Ref.set(fleet.airKeychain, [own]);
      yield* Ref.set(fleet.publicKeychain, { held: [old], allowed: true });
      yield* Ref.set(fleet.airPublicKeychain, { held: [other], allowed: true });
      yield* linkTo(fleet.links, fleet.air, "full-access");
      const learn = fleet.builds.learnCertificate;
      const releases = (mac: typeof fleet.certificate) =>
        mac.list.pipe(Effect.map((list) => list?.releases));

      // Two that differ settle nothing until something says which is right.
      yield* fleet.airCertificate.setSharing(true);
      yield* learn;
      expect(yield* releases(fleet.certificate)).toBe("undecided");
      expect(yield* fleet.certificate.publicStanding).toBe("undecided");
      yield* fleet.certificate.recordReleased(old.fingerprint, 1_000);
      expect(yield* releases(fleet.certificate)).toBe(old.fingerprint);
      yield* fleet.certificate.setSharing(true);
      expect(yield* fleet.certificate.publicStanding).toBe("ready");

      // The linked Mac only answers, so it hears of this by asking in turn.
      const tell = Effect.gen(function* () {
        const held = yield* fleet.airCertificate.held;
        yield* fleet.airCertificate.receive(
          EnvironmentId.make("environment-mini"),
          yield* fleet.certificate.giveTo({
            environmentId: EnvironmentId.make("environment-air"),
            label: "Air",
            ...held,
          }),
        );
      });
      yield* tell;
      expect(yield* releases(fleet.airCertificate)).toBe(old.fingerprint);
      expect(yield* fleet.airCertificate.publicStanding).toBe("different");
      expect((yield* Ref.get(fleet.airPublicKeychain)).held).toEqual([other]);

      // Turned away, nothing changes and the one just made is gone again.
      yield* Ref.update(fleet.publicKeychain, (state) => ({ ...state, allowed: false }));
      expect((yield* fleet.certificate.setPublic(null).pipe(Effect.flip)).message).toBe(
        "Cancelled.",
      );
      expect((yield* Ref.get(fleet.publicKeychain)).held).toEqual([old]);
      expect(yield* releases(fleet.certificate)).toBe(old.fingerprint);

      yield* Ref.update(fleet.publicKeychain, (state) => ({ ...state, allowed: true }));
      const before = yield* fleet.airCertificate.giveTo({
        environmentId: EnvironmentId.make("environment-mini"),
        label: "Mini",
        fingerprints: [],
        publicFiles: [],
      });
      yield* fleet.certificate.setPublic(null);
      const made = publicCertificate("E", 2030).fingerprint;
      // A release with the old one, and what another Mac still says, change nothing any more.
      yield* fleet.certificate.recordReleased(old.fingerprint, 2_000);
      yield* fleet.certificate.receive(EnvironmentId.make("environment-air"), before);
      yield* learn;
      expect(yield* fleet.certificate.list).toMatchObject({ releases: made, releasesChosen: true });
      yield* tell;
      expect(yield* releases(fleet.airCertificate)).toBe(made);

      // The one it replaced can be gone back to, from a Mac that only ever had a copy of it.
      const { certificates: known } = yield* fleet.airCertificate.publicCertificates;
      expect(known.find(({ fingerprint }) => fingerprint === old.fingerprint)).toMatchObject({
        onThisMac: false,
        hasCopy: true,
        inUse: false,
        releasedAt: 2_000,
      });
      yield* fleet.airCertificate.setPublic(old.fingerprint);
      yield* learn;
      expect(yield* releases(fleet.certificate)).toBe(old.fingerprint);
      expect((yield* Ref.get(fleet.publicKeychain)).held).toHaveLength(2);

      yield* fleet.certificate.setSharing(false);
      expect((yield* fleet.certificate.setPublic(null).pipe(Effect.flip)).message).toContain(
        "certificate sharing",
      );
    }).pipe(Effect.provide(services)),
  );

  it("stops a release people could not update to unless someone picked its certificate", () => {
    const [old, made] = ["C".repeat(40), "E".repeat(40)];
    const latest = Option.getOrNull(
      parseDesktopBuild(
        `version: 1.0.0\nfiles:\n  - url: a.zip\n    sha512: a\n    size: 1\npath: a.zip\nsha512: a\npublicCertificate: ${old}\n`,
      ),
    );
    expect(latest).not.toBeNull();
    expect(releaseUpdatesFrom(latest, old, false)).toBe("itself");
    expect(releaseUpdatesFrom(latest, made, false)).toBe("refused");
    expect(releaseUpdatesFrom(latest, made, true)).toBe("by_hand");
    expect(releaseUpdatesFrom(null, made, false)).toBe("itself");
    expect(releasedManifestUrl("git@github.com:someone/app.git\n")).toBe(
      "https://github.com/someone/app/releases/latest/download/latest-mac.yml",
    );
    expect(releasedManifestUrl("https://example.com/someone/app")).toBeUndefined();
  });

  it.live("gives a new Mac every certificate for the recovery code once all others are lost", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const fleet = yield* makeFleet;
      const own = certificate("A", "TEAM", 2027);
      const released = publicCertificate("C", 2026);
      yield* Ref.set(fleet.keychain, [own]);
      yield* Ref.set(fleet.publicKeychain, { held: [released], allowed: true });
      const device = yield* fleet.miniDevices.add({ ...nas, password: Redacted.make("hunter2") });
      const folder = `${fleet.home}/${nas.folder}`;
      const byLink = `${folder}/.t3code-secret-${device.id}`;
      const byCode = `${folder}/thread-backups/signing-certificates`;
      yield* fleet.certificate.setSharing(true);
      yield* fleet.builds.learnCertificate;
      expect((yield* fleet.certificate.summary)?.notRecoverableFrom).toEqual(["nas"]);
      const full = (yield* fs.readFileString(byLink)).length;

      // Backups start there, so the certificates move to where the code opens them.
      const code = "000000-000000-000000-000000-000000-000000";
      const { check } = deriveVaultKeys(code, "vault");
      yield* fs.makeDirectory(`${folder}/thread-backups`);
      yield* fs.writeFileString(
        `${folder}/thread-backups/vault.json`,
        `{"format":"t3-thread-backups","version":1,"vaultId":"vault","check":"${check}"}`,
      );
      yield* addRecoveryCodes({ vault: code }).pipe(fleet.secrets);
      yield* fleet.certificate.setPublic(null);
      yield* fleet.builds.learnCertificate;
      expect((yield* fleet.certificate.summary)?.notRecoverableFrom).toEqual([]);
      const sealed = yield* fs.readFileString(byCode);
      expect(Buffer.from(sealed, "base64").toString("latin1")).not.toMatch(/TEAM|AAAA|one-time/);
      expect(Number((yield* fs.stat(byCode)).mode) & 0o077).toBe(0);
      expect((yield* fs.readFileString(byLink)).length).toBeLessThan(full);

      // Nothing new to say, so nothing is written again.
      yield* fleet.builds.learnCertificate;
      expect(yield* fs.readFileString(byCode)).toBe(sealed);

      const fresh = yield* fleet.machine("environment-new", "New");
      const inFresh = Effect.provideContext(fresh.built);
      const newCertificate = Context.get(fresh.built, SigningCertificate.SigningCertificate);
      const restore = Context.get(
        fresh.built,
        DesktopUpdateSetup.DesktopUpdateSetup,
      ).addCertificates;
      yield* StorageDevices.StorageDevices.use((devices) =>
        devices.add({ ...nas, password: Redacted.make("hunter2") }),
      ).pipe(inFresh);
      expect((yield* restore).certificates).toMatchObject({ sharing: false, builds: "none" });
      yield* addRecoveryCodes({ vault: "000000-000000-000000-000000-000000-000001" }).pipe(inFresh);
      expect((yield* restore).certificates).toMatchObject({ sharing: false, builds: "none" });
      expect(yield* fs.readFileString(byCode)).toBe(sealed);
      yield* ServerSecretStore.ServerSecretStore.use((secrets) =>
        secrets.remove("thread-backup-codes"),
      ).pipe(inFresh);
      yield* addRecoveryCodes({ vault: code }).pipe(inFresh);

      // The password is refused at first: the copy stays, and the next try adds it.
      yield* Ref.set(fresh.publicKeychain, { held: [], allowed: false });
      expect((yield* restore).certificates).toMatchObject({
        sharing: true,
        builds: "ready",
        releases: "not_added",
        problem: "Cancelled.",
      });
      yield* Ref.set(fresh.publicKeychain, { held: [], allowed: true });
      expect((yield* restore).certificates).toEqual({
        sharing: true,
        builds: "ready",
        releases: "ready",
        problem: null,
        unreachable: [],
      });
      expect(yield* Ref.get(fresh.keychain)).toEqual([own]);
      expect((yield* newCertificate.publicCertificates).certificates).toMatchObject([
        { fingerprint: released.fingerprint, hasCopy: true, inUse: false },
        { fingerprint: "E".repeat(40), onThisMac: true, inUse: true },
      ]);

      // Off takes every certificate off the device, and a Mac yet to hear does not put them back.
      yield* newCertificate.setSharing(false);
      yield* newCertificate.syncDevices;
      const emptied = (yield* fs.readFileString(byCode)).length;
      expect(emptied).toBeLessThan(sealed.length);
      yield* fleet.builds.learnCertificate;
      expect((yield* fs.readFileString(byCode)).length).toBe(emptied);
      expect((yield* fleet.certificate.summary)?.sharing).toBe("off");
      yield* fleet.miniDevices.remove(device.id);
      expect(yield* fs.exists(byCode)).toBe(false);
    }).pipe(Effect.provide(services)),
  );

  it.live("keeps the public certificate when a Mac that knows nothing of it shares its own", () =>
    Effect.gen(function* () {
      const fleet = yield* makeFleet;
      const own = certificate("A", "TEAM", 2027);
      const released = publicCertificate("C", 2026);
      yield* Ref.set(fleet.keychain, [own]);
      yield* Ref.set(fleet.publicKeychain, { held: [released], allowed: true });
      const device = yield* fleet.miniDevices.add({ ...nas, password: Redacted.make("hunter2") });
      yield* fleet.certificate.setSharing(true);
      yield* fleet.builds.learnCertificate;
      const older = {
        environmentId: EnvironmentId.make("environment-older"),
        label: "Older",
        fingerprints: [],
        sharingChangedAt: -1,
      };
      const given = yield* fleet.certificate.giveTo(older);
      expect(given.certificate?.fingerprint).toBe(own.fingerprint);
      expect(given.publicCertificates).toBeUndefined();

      // What such a Mac writes after deciding again holds only what it knows.
      const known = (yield* fleet.miniDevices.all)[0]!;
      const secrets = yield* fleet.miniDevices.readSecrets(known, {});
      const { certificate: shared, sharing } = given;
      const decision = { enabled: true, changedAt: sharing!.changedAt + 1 };
      yield* fleet.miniDevices.writeSecret(
        device,
        secrets.byLink!,
        JSON.stringify({ certificate: shared, sharing: decision }),
      );
      yield* fleet.builds.learnCertificate;
      const rewritten = yield* fleet.miniDevices.readSecrets(known, {});
      expect(JSON.parse(Option.getOrThrow(rewritten.byLink!.contents))).toMatchObject({
        sharing: decision,
        publicCertificates: [{ fingerprint: released.fingerprint, file: {} }],
      });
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
