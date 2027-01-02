import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ServerSelfUpdateCapability } from "@t3tools/contracts/environment";
import {
  MachineUpdateError,
  MachineUpdateStatus,
  type MachineUpdateProgress,
  type MachineUpdateRunningWork,
} from "@t3tools/contracts/machineUpdate";
import { cliReleaseChannelOf } from "@t3tools/shared/cliRelease";
import { compareSemverVersions } from "@t3tools/shared/semver";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as HttpClient from "effect/http/HttpClient";

import { resolveMirrorVersion, resolveNewestVersion } from "../cli/update.ts";
import * as ServerSelfUpdate from "../cloud/selfUpdate.ts";
import * as DesktopBuilds from "../desktopBuilds/DesktopBuilds.ts";
import * as MacSigning from "../desktopBuilds/MacSigning.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as PeerMcpClient from "../peer/PeerMcpClient.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import { managedUpdateMirror, managedUpdateRefusal } from "../policy/managedUpdates.ts";
import * as DesktopTelemetryReceiver from "../resourceTelemetry/DesktopTelemetryReceiver.ts";
import * as TerminalManager from "../terminal/Manager.ts";

const WAIT_FOR_CHANGE = Duration.seconds(30);
/** The agent that asked may be running here, and the restart would cut off the answer to it. */
const INSTALL_DELAY = Duration.seconds(2);

/** What a linked machine is asked with: an owner asked here, so only the link's access limits it. */
const OWNER_LIMITS = { runtimeMode: "full-access", interactionMode: "default" } as const;

interface Newest {
  readonly version: string | null;
  readonly problem: string | null;
}

/**
 * Updates T3 Code on this machine or a linked one, for agents and the command line. It uses the
 * same update as the button in the app; linked machines run their own half of it.
 */
export class MachineUpdates extends Context.Service<
  MachineUpdates,
  {
    readonly status: (input?: {
      readonly wait?: boolean | undefined;
    }) => Effect.Effect<MachineUpdateStatus>;
    /** Returns once the update started. T3 Code here restarts on its own when it is ready. */
    readonly start: (input: {
      readonly stopRunningWork?: boolean | undefined;
      /** The thread that asked. Its own turn does not count as work to protect. */
      readonly askedBy?: ThreadId | undefined;
    }) => Effect.Effect<MachineUpdateStatus, MachineUpdateError>;
    readonly linkedStatus: (input: {
      readonly environmentId: EnvironmentId;
      readonly wait?: boolean | undefined;
    }) => Effect.Effect<MachineUpdateStatus, MachineUpdateError>;
    readonly startLinked: (input: {
      readonly environmentId: EnvironmentId;
      readonly stopRunningWork?: boolean | undefined;
    }) => Effect.Effect<MachineUpdateStatus, MachineUpdateError>;
  }
>()("t3/desktopUpdate/MachineUpdates") {}

const refuse = (message: string) => new MachineUpdateError({ message });

const runningWorkMessage = (running: ReadonlyArray<MachineUpdateRunningWork>) =>
  `Updating restarts T3 Code there and stops ${running.length === 1 ? "this" : `these ${running.length}`}: ${running
    .slice(0, 5)
    .map(({ kind, title }) => `"${title}" (${kind})`)
    .join(
      ", ",
    )}${running.length > 5 ? ", …" : ""}. Wait for it to finish, or update anyway if the user agrees.`;

/** The two things it reads from this machine itself. */
export interface Machine {
  readonly app: MacSigning.MacSigning["Service"]["app"];
  readonly terminals: TerminalManager.TerminalManager["Service"]["listMetadata"];
}

export const make = Effect.fn("MachineUpdates.make")(function* (machine: Machine) {
  const selfUpdate = yield* ServerSelfUpdate.ServerSelfUpdate;
  const builds = yield* DesktopBuilds.DesktopBuilds;
  const environment = yield* ServerEnvironment.ServerEnvironment;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const desktop = yield* DesktopTelemetryReceiver.DesktopTelemetryReceiver;
  const policy = yield* ManagedPolicy.ManagedPolicy;
  const peers = yield* PeerMcpClient.PeerMcpClient;
  const httpClient = yield* HttpClient.HttpClient;
  const progress = yield* SubscriptionRef.make<MachineUpdateProgress | null>(null);

  /** Why the one-click update cannot run on this machine at all. */
  const cannotUpdate = (
    capability: ServerSelfUpdateCapability | undefined,
    desktopInstalls: boolean,
  ) =>
    capability === undefined
      ? "T3 Code there runs neither as the desktop app nor as the background service, so it cannot update itself. Update it where it was started."
      : capability === "desktop-managed" && !desktopInstalls
        ? "The desktop app there cannot install updates on its own. Update the app on that machine."
        : (managedUpdateRefusal(policy.document) ?? null);

  const newestBuild = Effect.fn("MachineUpdates.newestBuild")(function* (
    app: MacSigning.InstalledApp,
  ) {
    const { offered, newest } = yield* builds.check;
    const isNewer = (version: string | undefined) =>
      version !== undefined && compareSemverVersions(version, app.version) > 0;
    if (isNewer(offered?.manifest.version)) {
      return { version: offered!.manifest.version, problem: null };
    }
    return {
      version: null,
      problem: isNewer(newest?.manifest.version)
        ? `${newest!.manifest.version} is signed with another certificate, so the app there cannot move to it. Select Set up updates for that Mac in Settings → Environments.`
        : null,
    };
  });

  const newestRelease = Effect.fn("MachineUpdates.newestRelease")(
    function* (version: string) {
      const channel = cliReleaseChannelOf(version);
      const mirror = managedUpdateMirror(policy.document);
      if (channel === "preview") return { version: null, problem: null };
      const found = yield* mirror === undefined
        ? resolveNewestVersion(channel)
        : resolveMirrorVersion(mirror, channel);
      return { version: compareSemverVersions(found, version) > 0 ? found : null, problem: null };
    },
    Effect.provideService(HttpClient.HttpClient, httpClient),
    Effect.catch((error) =>
      Effect.succeed({ version: null, problem: `Could not look for updates: ${error.message}` }),
    ),
  );

  /** The desktop app looks for itself, so this is what it last found. */
  const newestDesktopRelease = Effect.scoped(desktop.desktopUpdates).pipe(
    Effect.map(({ latest }): Newest => {
      const state = Option.getOrUndefined(latest)?.state;
      return {
        version: state?.downloadedVersion ?? state?.availableVersion ?? null,
        problem: null,
      };
    }),
  );

  const look = Effect.gen(function* () {
    const { serverVersion, capabilities } = yield* environment.getDescriptor;
    const capability = capabilities.serverSelfUpdate;
    const problem = cannotUpdate(capability, capabilities.desktopAppUpdate === true);
    if (problem !== null) return { version: null, problem, certain: true };
    if (capability === "boot-service") {
      return { ...(yield* newestRelease(serverVersion)), certain: true };
    }
    const app = yield* machine.app;
    return app?.followsOwnBuilds === true
      ? { ...(yield* newestBuild(app)), certain: true }
      : // Finding nothing may only mean the app has not looked lately; it does when asked.
        { ...(yield* newestDesktopRelease), certain: false };
  });

  const runningWork = Effect.fn("MachineUpdates.runningWork")(function* (askedBy?: ThreadId) {
    const [shell, open] = yield* Effect.all([
      threads.getShellSnapshot().pipe(Effect.orDie),
      machine.terminals,
    ]);
    return [
      ...shell.threads.flatMap((thread): ReadonlyArray<MachineUpdateRunningWork> =>
        thread.activeRunId !== null
          ? thread.id === askedBy
            ? []
            : [{ kind: "thread", title: thread.title }]
          : (thread.pendingBackgroundTasks?.length ?? 0) > 0
            ? [{ kind: "background", title: thread.title }]
            : [],
      ),
      ...open.flatMap((terminal): ReadonlyArray<MachineUpdateRunningWork> =>
        terminal.hasRunningSubprocess ? [{ kind: "terminal", title: terminal.label }] : [],
      ),
    ];
  });

  /** The app says how far it is in steps of ten; a build sent through this server is known exactly. */
  const withDownload = Effect.fn("MachineUpdates.withDownload")(function* (
    update: MachineUpdateProgress | null,
  ) {
    if (update?.state !== "downloading") return update;
    const build = yield* builds.download;
    if (build?.version !== update.targetVersion) return update;
    const now = yield* Clock.currentTimeMillis;
    return {
      ...update,
      download: {
        percent: Math.floor((build.receivedBytes / build.size) * 100),
        from: build.from,
        secondsSinceData: Math.max(0, Math.floor((now - build.movedAt) / 1000)),
      },
    };
  });

  const read = Effect.fn("MachineUpdates.read")(function* (newest: Newest) {
    const { environmentId, label, serverVersion } = yield* environment.getDescriptor;
    return {
      environmentId,
      label,
      version: serverVersion,
      newestVersion: newest.version,
      problem: newest.problem,
      running: yield* runningWork(),
      update: yield* withDownload(yield* SubscriptionRef.get(progress)),
    } satisfies MachineUpdateStatus;
  });

  const isOver = (update: MachineUpdateProgress | null) =>
    update === null || update.state === "failed";

  const status: MachineUpdates["Service"]["status"] = Effect.fn("MachineUpdates.status")(
    function* (input) {
      const current = yield* SubscriptionRef.get(progress);
      if (input?.wait === true && !isOver(current)) {
        yield* SubscriptionRef.changes(progress).pipe(
          Stream.filter((update) => update?.state !== current?.state),
          Stream.runHead,
          Effect.timeoutOption(WAIT_FOR_CHANGE),
        );
      }
      return yield* read(yield* look);
    },
  );

  const run = Effect.fn("MachineUpdates.run")(function* (
    targetVersion: string,
    input: Parameters<MachineUpdates["Service"]["start"]>[0],
    isService: boolean,
  ) {
    const report = (state: "downloading" | "installing" | "restarting", version: string) =>
      SubscriptionRef.set(progress, { state, targetVersion: version, error: null });
    // A background service downloads first, so what is running can be checked before it installs.
    const ready = yield* selfUpdate.update(
      { targetVersion, ...(isService ? { stageOnly: true } : {}) },
      (_stage, percent) =>
        percent === undefined
          ? Effect.void
          : SubscriptionRef.update(progress, (current) =>
              current?.state === "downloading" ? { ...current, download: { percent } } : current,
            ),
    );
    yield* report("installing", ready.targetVersion);
    yield* Effect.sleep(INSTALL_DELAY);
    const running = input.stopRunningWork === true ? [] : yield* runningWork(input.askedBy);
    if (running.length > 0) {
      return yield* refuse(
        `The update is downloaded, but work started in the meantime. ${runningWorkMessage(running)}`,
      );
    }
    yield* report("restarting", ready.targetVersion);
    if (isService) {
      yield* selfUpdate.update({ targetVersion });
    } else if (ready.desktopUpdateToken !== undefined) {
      return yield* selfUpdate.commitDesktopUpdate(ready.desktopUpdateToken);
    }
  }, Effect.withSpan("MachineUpdates.run"));

  const start: MachineUpdates["Service"]["start"] = Effect.fn("MachineUpdates.start")(
    function* (input) {
      const { serverVersion, capabilities } = yield* environment.getDescriptor;
      const newest = yield* look;
      if (newest.version === null && newest.certain) {
        return yield* refuse(
          newest.problem ?? `T3 Code there is already up to date on ${serverVersion}.`,
        );
      }
      const running = input.stopRunningWork === true ? [] : yield* runningWork(input.askedBy);
      if (running.length > 0) return yield* refuse(runningWorkMessage(running));

      const targetVersion = newest.version ?? serverVersion;
      const started = yield* SubscriptionRef.modify(progress, (current) =>
        isOver(current)
          ? [true, { state: "downloading" as const, targetVersion, error: null }]
          : [false, current],
      );
      if (!started) return yield* refuse("An update is already running there.");
      yield* run(targetVersion, input, capabilities.serverSelfUpdate === "boot-service").pipe(
        Effect.catch((error) =>
          SubscriptionRef.update(progress, (current) => ({
            state: "failed" as const,
            targetVersion: current?.targetVersion ?? targetVersion,
            error: error._tag === "ServerSelfUpdateError" ? error.reason : error.message,
          })),
        ),
        // It outlives the request that asked for it, as one started in the app does.
        Effect.forkDetach,
      );
      return yield* read(newest);
    },
  );

  const askLinked = (environmentId: EnvironmentId, tool: string, input: Record<string, unknown>) =>
    peers
      .call({
        environmentId,
        tool,
        arguments: input,
        limits: OWNER_LIMITS,
        success: MachineUpdateStatus,
      })
      .pipe(Effect.mapError((error) => refuse(error.message)));

  return MachineUpdates.of({
    status,
    start,
    linkedStatus: Effect.fn("MachineUpdates.linkedStatus")(({ environmentId, wait }) =>
      askLinked(environmentId, "t3_environment_update_status", wait === true ? { wait } : {}),
    ),
    startLinked: Effect.fn("MachineUpdates.startLinked")(({ environmentId, stopRunningWork }) =>
      askLinked(
        environmentId,
        "t3_environment_update",
        stopRunningWork === true ? { stopRunningWork } : {},
      ),
    ),
  });
});

export const layer = Layer.effect(
  MachineUpdates,
  Effect.gen(function* () {
    const signing = yield* MacSigning.MacSigning;
    const terminals = yield* TerminalManager.TerminalManager;
    return yield* make({ app: signing.app, terminals: terminals.listMetadata });
  }),
);
