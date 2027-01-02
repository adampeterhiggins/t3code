import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import { describe, expect, it } from "@effect/vitest";
import { CommandId, MessageId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { TerminalSummary } from "@t3tools/contracts/terminal";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { parseDesktopBuild } from "@t3tools/shared/desktopBuilds";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Toolkit from "effect/ai/Toolkit";
import * as FetchHttpClient from "effect/http/FetchHttpClient";

import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import * as ServerSelfUpdate from "../cloud/selfUpdate.ts";
import * as DesktopBuilds from "../desktopBuilds/DesktopBuilds.ts";
import * as McpHttpServer from "../mcp/McpHttpServer.ts";
import * as McpToolAccess from "../mcp/McpToolAccess.ts";
import * as MachineUpdateHandlers from "../mcp/toolkits/machineUpdate/handlers.ts";
import { MachineUpdateToolkit } from "../mcp/toolkits/machineUpdate/tools.ts";
import { CodexProviderCapabilities } from "../orchestration-v2/Adapters/CodexAdapterSupport.ts";
import * as CommandReceiptStore from "../orchestration-v2/CommandReceiptStore.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import {
  descriptorOf,
  layerLinkingEnvironment,
  linkTo,
  servePeer,
} from "../peer/PeerLinks.testkit.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as DesktopTelemetryReceiver from "../resourceTelemetry/DesktopTelemetryReceiver.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as MachineUpdates from "./MachineUpdates.ts";

const OLD = "1.0.0-fork.20270101.9";
const NEW = "1.0.0-fork.20270101.10";

const instanceId = ProviderInstanceId.make("codex");
const layerThreads = ThreadManagementService.layer.pipe(
  Layer.provide(Layer.mergeAll(ServerSettings.layerTest(), CommandReceiptStore.layer)),
  Layer.provideMerge(
    ProviderReplayHarness.layerWithRegistry(
      { name: "machine-updates" },
      ProviderAdapterRegistry.layerFromAdapters([
        {
          instanceId,
          driver: ProviderDriverKind.make("codex"),
          getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
          planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
          openSession: () => Effect.die("Runs here never reach a provider"),
        } as ProviderAdapter.ProviderAdapter["Service"],
      ]),
      { databaseLayer: SqlitePersistence.layerMemory, runEffectWorker: false },
    ),
  ),
  Layer.provideMerge(SqlitePersistence.layerMemory),
  Layer.fresh,
);

/** Starts a turn that stays running. */
const startThread = Effect.fn("test.startThread")(function* (title: string) {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const threadId = ThreadId.make(`thread:${title}`);
  yield* orchestrator.dispatch({
    type: "thread.create",
    commandId: CommandId.make(`create:${title}`),
    threadId,
    projectId: ProjectId.make("project:updates"),
    title,
    modelSelection: { instanceId, model: "gpt-5.1-codex" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    createdBy: "user",
    creationSource: "web",
  });
  yield* orchestrator.dispatch({
    type: "message.dispatch",
    commandId: CommandId.make(`send:${title}`),
    threadId,
    messageId: MessageId.make(`message:${title}`),
    text: "keep going",
    attachments: [],
    dispatchMode: { type: "start_immediately" },
    createdBy: "user",
    creationSource: "web",
  });
  return threadId;
});

const build = (version: string) =>
  Option.getOrThrow(
    parseDesktopBuild(
      `version: ${version}\nfiles:\n  - url: app.zip\n    sha512: sha\n    size: 3\npath: app.zip\nsha512: sha\nreleaseDate: '2027-01-01T00:00:00.000Z'\n`,
    ),
  );

const devServer: TerminalSummary = {
  threadId: "thread:asking",
  terminalId: "terminal",
  cwd: "/home/user/app",
  worktreePath: null,
  status: "running",
  pid: 1,
  exitCode: null,
  exitSignal: null,
  hasRunningSubprocess: true,
  label: "dev server",
  updatedAt: "2027-01-01T00:00:00.000Z",
};

/** A Mac whose desktop app takes updates from the user's machines. Installing is only recorded. */
const makeMac = Effect.fn("test.makeMac")(function* (id: string, label: string) {
  const downloaded = yield* Deferred.make<void>();
  yield* Deferred.succeed(downloaded, undefined);
  const download = yield* Ref.make(downloaded);
  const received = yield* Ref.make<DesktopBuilds.DesktopBuildDownload | undefined>(undefined);
  const calls = yield* Ref.make<ReadonlyArray<string>>([]);
  const installed = yield* Deferred.make<void>();
  const descriptor = {
    ...descriptorOf(id, label, { serverSelfUpdate: "desktop-managed", desktopAppUpdate: true }),
    serverVersion: OLD,
  };
  const linking = yield* Layer.build(layerLinkingEnvironment(descriptor));
  const terminals = yield* Ref.make<ReadonlyArray<TerminalSummary>>([]);
  const threads = yield* Layer.build(layerThreads);
  const layerUpdates = Layer.effect(
    MachineUpdates.MachineUpdates,
    MachineUpdates.make({
      app: Effect.succeed({
        path: "/Applications/T3 Code.app",
        version: OLD,
        followsOwnBuilds: true,
        signer: undefined,
      }),
      terminals: Ref.get(terminals),
    }),
  ).pipe(
    Layer.provide(
      Layer.mergeAll(
        // What it does to the app and the Mac is the boundary; the rest is real.
        Layer.succeed(ServerSelfUpdate.ServerSelfUpdate, {
          update: ({ targetVersion }, reportProgress = () => Effect.void) =>
            Ref.update(calls, (made) => [...made, `download ${targetVersion}`]).pipe(
              Effect.andThen(reportProgress("downloading", 40)),
              Effect.andThen(Ref.get(download)),
              Effect.flatMap(Deferred.await),
              Effect.as({ targetVersion, method: "desktop-app", desktopUpdateToken: "token" }),
            ),
          commitDesktopUpdate: (token) =>
            Ref.update(calls, (made) => [...made, `install ${token}`]).pipe(
              Effect.andThen(Deferred.succeed(installed, undefined)),
              Effect.andThen(Effect.never),
            ),
        }),
        Layer.succeed(DesktopBuilds.DesktopBuilds, {
          check: Effect.succeed({ offered: build(NEW), newest: build(NEW) }),
          file: () => Effect.succeedNone,
          download: Ref.get(received),
          storageDevices: Effect.succeed([]),
          learnCertificate: Effect.succeed([]),
          lookNow: Effect.void,
        }),
        DesktopTelemetryReceiver.layerTest(),
        ManagedPolicy.layerTest(),
        FetchHttpClient.layer,
        Layer.succeedContext(threads),
        Layer.succeedContext(linking),
      ),
    ),
  );
  const services = yield* Layer.build(Layer.merge(layerUpdates, Layer.succeedContext(threads)));
  return {
    descriptor,
    services,
    updates: Context.get(services, MachineUpdates.MachineUpdates),
    links: Context.get(linking, PeerLinks.PeerLinks),
    startThread: (title: string) => startThread(title).pipe(Effect.provideContext(threads)),
    terminals,
    download,
    received,
    calls,
    installed,
  };
});

const layerTools = McpHttpServer.toolkitRegistration(
  MachineUpdateToolkit,
  MachineUpdateHandlers.layer,
);

describe("updating T3 Code on the user's machines", () => {
  it.live("updates a linked machine, and only over a link with full access", () =>
    Effect.gen(function* () {
      const here = yield* makeMac("environment-here", "Here");
      const there = yield* makeMac("environment-there", "There");
      const { environmentId } = there.descriptor;
      const peer = yield* servePeer(
        there.descriptor,
        layerTools.pipe(Layer.provide(Layer.succeedContext(there.services))),
      );

      yield* linkTo(here.links, peer, "auto");
      const status = { label: "There", version: OLD, newestVersion: NEW, update: null };
      expect(yield* here.updates.linkedStatus({ environmentId })).toMatchObject(status);
      yield* here.updates.startLinked({ environmentId }).pipe(Effect.flip);
      expect(yield* Ref.get(there.calls)).toEqual([]);

      yield* linkTo(here.links, peer, "full-access");
      expect(yield* here.updates.startLinked({ environmentId })).toMatchObject({
        update: { state: "downloading", targetVersion: NEW },
      });
      yield* Deferred.await(there.installed);
      expect(yield* Ref.get(there.calls)).toEqual([`download ${NEW}`, "install token"]);
      expect(yield* here.updates.linkedStatus({ environmentId })).toMatchObject({
        update: { state: "restarting" },
      });
      expect(yield* Ref.get(here.calls)).toEqual([]);
    }).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest)),
  );

  it.live("says how far a linked machine's download is, and where it comes from", () =>
    Effect.gen(function* () {
      const here = yield* makeMac("environment-here", "Here");
      const there = yield* makeMac("environment-there", "There");
      const { environmentId } = there.descriptor;
      const peer = yield* servePeer(
        there.descriptor,
        layerTools.pipe(Layer.provide(Layer.succeedContext(there.services))),
      );
      yield* linkTo(here.links, peer, "full-access");
      const slow = yield* Deferred.make<void>();
      yield* Ref.set(there.download, slow);
      const download = here.updates
        .linkedStatus({ environmentId })
        .pipe(Effect.map(({ update }) => update?.download));
      // Left from an earlier update, so it says nothing about this one.
      const movedAt = yield* Clock.currentTimeMillis;
      const earlier = { version: OLD, from: "nas", size: 200, receivedBytes: 200, movedAt };
      yield* Ref.set(there.received, earlier);

      yield* here.updates.startLinked({ environmentId });
      expect(yield* download).toEqual({ percent: 40 });

      yield* Ref.set(there.received, {
        ...earlier,
        version: NEW,
        receivedBytes: 177,
        movedAt: movedAt - 90_000,
      });
      const stalled = yield* download;
      expect(stalled).toMatchObject({ percent: 88, from: "nas" });
      expect(stalled?.secondsSinceData).toBeGreaterThanOrEqual(90);
    }).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest)),
  );

  it.live("says an older linked machine has to be updated by hand", () =>
    Effect.gen(function* () {
      const here = yield* makeMac("environment-here", "Here");
      const there = descriptorOf("environment-there", "There");
      const NoTools = Toolkit.make();
      const peer = yield* servePeer(
        there,
        McpHttpServer.toolkitRegistration(NoTools, McpToolAccess.toLayer(NoTools, {})),
      );
      yield* linkTo(here.links, peer, "full-access");
      const refused = yield* here.updates
        .startLinked({ environmentId: there.environmentId })
        .pipe(Effect.flip);
      expect(refused.message).toContain("too old");
    }).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest)),
  );

  it.live("never stops work nobody agreed to stop, even when it starts during the download", () =>
    Effect.gen(function* () {
      const mac = yield* makeMac("environment-mac", "Mac");
      const askedBy = yield* mac.startThread("asking");
      const refused = yield* mac.updates.start({}).pipe(Effect.flip);
      expect(refused.message).toContain('"asking" (thread)');
      yield* Ref.set(mac.terminals, [devServer]);
      const busy = yield* mac.updates.start({ askedBy }).pipe(Effect.flip);
      expect(busy.message).toContain('"dev server" (terminal)');
      expect(busy.message).not.toContain('"asking"');
      expect(yield* Ref.get(mac.calls)).toEqual([]);
      yield* Ref.set(mac.terminals, []);

      const slow = yield* Deferred.make<void>();
      yield* Ref.set(mac.download, slow);
      yield* mac.updates.start({ askedBy });
      const again = yield* mac.updates.start({ askedBy }).pipe(Effect.flip);
      expect(again.message).toContain("already running");
      yield* mac.startThread("started late");
      yield* Deferred.succeed(slow, undefined);
      yield* mac.updates.status({ wait: true });
      const { update } = yield* mac.updates.status({ wait: true });
      expect(update).toMatchObject({ state: "failed" });
      expect(update?.error).toContain("started late");
      expect(yield* Ref.get(mac.calls)).toEqual([`download ${NEW}`]);

      yield* mac.updates.start({ stopRunningWork: true });
      yield* Deferred.await(mac.installed);
    }).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest)),
  );
});
