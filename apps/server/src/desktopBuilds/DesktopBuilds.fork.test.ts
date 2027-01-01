import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { currentDesktopBootstrapToken } from "@t3tools/shared/desktopBootstrapToken";
import {
  DESKTOP_BUILD_MANIFEST,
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
import * as DesktopBuilds from "./DesktopBuilds.ts";
import * as DesktopBuildStore from "./DesktopBuildStore.ts";
import * as DesktopBuildsHttp from "./http.ts";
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

/** One of the user's machines, with a build folder and storage devices of its own. */
const layerMachine = (ssh: ReturnType<typeof layerSshTo>) =>
  Layer.merge(DesktopBuildStore.layer, StorageDevices.layer).pipe(
    Layer.provide(ssh),
    Layer.provideMerge(
      Layer.effect(
        ServerConfig.ServerConfig,
        Effect.map(ServerConfig.ServerConfig, (config) => ({
          ...config,
          desktopBootstrapSecret: DESKTOP_SECRET,
        })),
      ).pipe(Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-builds-" }))),
    ),
    Layer.provideMerge(Layer.merge(NodeServices.layer, NodeCrypto.layer)),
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
    const built = yield* DesktopBuilds.layer.pipe(
      Layer.provideMerge(layerMachine(ssh)),
      Layer.provide(Layer.succeedContext(linking)),
      Layer.provide(FetchHttpClient.layer),
      Layer.build,
    );
    return { links: Context.get(linking, PeerLinks.PeerLinks), built };
  });
  const { built: airServices } = yield* machine("environment-air", "Air");
  const { built: mini, links } = yield* machine("environment-mini", "Mini");
  const air = yield* servePeer(
    descriptorOf("environment-air", "Air", { desktopBuilds: true }),
    noTools,
    DesktopBuildsHttp.layer.pipe(Layer.provide(Layer.succeedContext(airServices))),
  );
  return {
    home,
    air,
    links,
    airStore: Context.get(airServices, DesktopBuildStore.DesktopBuildStore),
    airDevices: Context.get(airServices, StorageDevices.StorageDevices),
    miniStore: Context.get(mini, DesktopBuildStore.DesktopBuildStore),
    miniDevices: Context.get(mini, StorageDevices.StorageDevices),
    builds: Context.get(mini, DesktopBuilds.DesktopBuilds),
  };
});

const contentsOf = Effect.fn("test.contentsOf")(function* (
  builds: DesktopBuilds.DesktopBuilds["Service"],
  name: string,
) {
  const file = yield* builds.file(name);
  if (Option.isNone(file)) return undefined;
  const text = yield* file.value.stream.pipe(Stream.decodeText(), Stream.mkString);
  expect(text.length).toBe(file.value.size);
  return text;
});

const versionOf = (build: Option.Option<{ readonly manifest: { readonly version: string } }>) =>
  Option.getOrUndefined(build)?.manifest.version;

const services = Layer.mergeAll(NodeHttpServer.layerTest, NodeServices.layer, NodeCrypto.layer);

describe("desktop builds across machines", () => {
  it.live("offers the newest build a linked machine holds and sends it over the link", () =>
    Effect.gen(function* () {
      const fleet = yield* makeFleet;
      const older = yield* writeBuild("1.0.0-fork.20270101.9", "older");
      const newer = yield* writeBuild("1.0.0-fork.20270101.10", "newer");
      yield* fleet.miniStore.publish(older.directory);
      expect(versionOf(yield* fleet.builds.newest)).toBe("1.0.0-fork.20270101.9");

      // Access is about what agents may do there; a build is for any machine linked to it.
      yield* linkTo(fleet.links, fleet.air, "read-only");
      yield* fleet.airStore.publish(newer.directory);
      const offered = yield* fleet.builds.newest;
      expect(versionOf(offered)).toBe("1.0.0-fork.20270101.10");
      expect(Option.getOrThrow(offered).manifest).toMatchObject({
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
      expect(versionOf(yield* fleet.builds.newest)).toBe("1.0.0");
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
      expect(versionOf(yield* fleet.builds.newest)).toBe("2.0.0");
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
    }).pipe(Effect.provide(services)),
  );
});
