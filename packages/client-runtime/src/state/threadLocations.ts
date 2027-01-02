// oxlint-disable effecttsgo/global-timers -- plain promises: nothing here runs inside an Effect.
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { EnvironmentMachineKind, ScopedThreadRef } from "@t3tools/contracts/environment";
import type { OrchestrationV2ThreadProjection } from "@t3tools/contracts/orchestrationV2";
import type { ThreadHandoffOption } from "@t3tools/contracts/rpc";
import { resolveEnvironmentMachineKind, type ServerConfig } from "@t3tools/contracts/server";
import type { ThreadBackupRestoreInput } from "@t3tools/contracts/threadBackup";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { mSource, msg, type M } from "gt-i18n";

import { parseScopedThreadKey, scopedThreadKey, scopeThreadRef } from "../environment/scoped.ts";
import { offersLinkedEnvironments } from "../linkRequest.ts";
import { formatCompactRelativeTime } from "../relativeTime.ts";
import { enabledEnvironmentIds, type EnvironmentCatalogState } from "./connections.ts";
import type { EnvironmentThreadShell } from "./models.ts";
import { type createThreadHandoffEnvironmentAtoms, threadCanMoveNow } from "./peerLinks.ts";
import { atomCommandFailureMessage, isAtomCommandInterrupted, runAtomCommand } from "./runtime.ts";
import {
  followJob,
  hasThreadBackupDevice,
  offersThreadBackups,
  runThreadBackupJob,
  storedThreadMachines,
  type ThreadBackupEnvironment,
  type ThreadBackupNotice,
} from "./threadBackups.ts";
import { lastActivityAt, needsItsRow } from "./threadCopies.ts";

/** The key of the storage device among a thread's locations. Machines go by their id. */
export const STORAGE_LOCATION = "storage-device";

type ThreadHandoffEnvironment = ReturnType<typeof createThreadHandoffEnvironmentAtoms>;

/** Two copies that were both carried on: one has to give way, or both stay. */
export interface ThreadVersionChoice {
  readonly kind: "choose";
  readonly from: EnvironmentId;
  readonly to: EnvironmentId;
}

/** What can be done about one location. `from` and `to` say which copy is read and which changes. */
export type ThreadLocationAction =
  | {
      readonly kind: "catch-up" | "copy";
      readonly from: EnvironmentId;
      readonly to: EnvironmentId;
    }
  | ThreadVersionChoice
  | {
      readonly kind: "move";
      readonly to: EnvironmentId;
      /** Nobody can tell which project it goes to, so the user has to say. */
      readonly needsProject: boolean;
      readonly projectChoices?: ThreadHandoffOption["projectChoices"];
      /** What they said. */
      readonly projectId?: ProjectId;
    }
  | { readonly kind: "bring-back"; readonly to: EnvironmentId }
  | { readonly kind: "back-up" }
  | { readonly kind: "store" };

/** How the last thing done about a location went. */
export type ThreadLocationRun =
  | {
      readonly state: "running";
      readonly kind: ThreadLocationAction["kind"];
      readonly waiting: boolean;
    }
  | { readonly state: "done"; readonly kind: ThreadLocationAction["kind"] }
  | { readonly state: "failed"; readonly action: ThreadLocationAction; readonly reason: string }
  /** Both were carried on. Holds until either copy, as `standing` describes them, changes. */
  | { readonly state: "separate"; readonly standing: string };

export interface ThreadLocationEntry {
  /** An environment's id, or `STORAGE_LOCATION`. */
  readonly key: string;
  readonly label: string;
  readonly kind: EnvironmentMachineKind | "storage";
  /** The thread lives there. Otherwise it could. */
  readonly holds: boolean;
  /** The copy the menu was opened from. */
  readonly here: boolean;
  /** When the copy was last used, or for a storage device when the thread was last backed up. */
  readonly at: string | null;
  readonly status: "ready" | "offline" | "working" | "outdated" | "separate";
  readonly run: Exclude<ThreadLocationRun, { readonly state: "separate" }> | null;
  readonly actions: ReadonlyArray<ThreadLocationAction>;
}

export interface ThreadLocations {
  /** Places the thread is on, this one first. */
  readonly on: ReadonlyArray<ThreadLocationEntry>;
  /** Places it could go. */
  readonly off: ReadonlyArray<ThreadLocationEntry>;
  /** Several copies that all hold the same. */
  readonly upToDate: boolean;
  /** Why nothing can be done right now. */
  readonly blocked: "working" | "waiting" | null;
  /** It lives on a storage device. */
  readonly stored: boolean;
}

export interface ThreadLocationMachine {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly connected: boolean;
  readonly config: ServerConfig | undefined;
  /** The thread as that machine has it, also what a move left behind there. */
  readonly thread: EnvironmentThreadShell | null;
  /** Lists show that machine's copy. */
  readonly holds: boolean;
  readonly mayBackUp: boolean;
  readonly mayRestore: boolean;
}

/** Names two copies as they are now, to notice when one of them has changed. */
const standingOf = (from: EnvironmentThreadShell, to: EnvironmentThreadShell) =>
  [from, to].map((copy) => `${copy.environmentId}@${lastActivityAt(copy)}`).join("|");

const backupDeviceOf = (machine: ThreadLocationMachine | undefined) =>
  hasThreadBackupDevice(machine?.config) ? machine!.config!.settings.threadBackups.deviceId : null;

/** Whether one machine can hand its copy to another: both have to use the same storage device. */
function sharesBackups(from: ThreadLocationMachine | undefined, to: ThreadLocationMachine) {
  const device = backupDeviceOf(from);
  return (
    from !== undefined &&
    device !== null &&
    device === backupDeviceOf(to) &&
    from.connected &&
    to.connected &&
    from.mayBackUp &&
    to.mayRestore
  );
}

/** Every place a thread is on or could go, with what can be done about each. */
export function resolveThreadLocations(input: {
  readonly thread: EnvironmentThreadShell;
  /** Every machine this client knows, in the order it lists them. */
  readonly machines: ReadonlyArray<ThreadLocationMachine>;
  /** The machines this one is linked to, and whether each can take the thread. */
  readonly moveOptions: ReadonlyArray<ThreadHandoffOption>;
  readonly mayMove: boolean;
  /** The storage device this machine backs up to, once it is ready. */
  readonly device: { readonly label: string; readonly lastBackupAt: string | null } | null;
  readonly runs: ReadonlyMap<string, ThreadLocationRun>;
}): ThreadLocations {
  const { thread, machines, moveOptions, device, runs } = input;
  const { storedOn = null, handoff } = thread;
  const here = machines.find(({ environmentId }) => environmentId === thread.environmentId);
  const blocked =
    thread.hasPendingApprovals ||
    thread.hasPendingUserInput ||
    thread.pendingSubagentRequest != null
      ? "waiting"
      : needsItsRow(thread) || thread.pendingBackgroundTasks.some(({ kind }) => kind === "subagent")
        ? "working"
        : null;
  const holding = machines.filter((machine) => machine.holds && machine.thread !== null);
  // A thread on a storage device moves off it first.
  const newest =
    storedOn !== null
      ? undefined
      : holding.reduce<ThreadLocationMachine | undefined>(
          (best, machine) =>
            best === undefined || lastActivityAt(machine.thread!) > lastActivityAt(best.thread!)
              ? machine
              : best,
          here,
        );
  const same = holding.every(
    (machine) => lastActivityAt(machine.thread!) === lastActivityAt(holding[0]!.thread!),
  );
  const mayMove =
    input.mayMove && storedOn === null && (blocked !== null || threadCanMoveNow(thread));

  const runOf = (key: string): ThreadLocationEntry["run"] => {
    const run = runs.get(key);
    if (run !== undefined) return run.state === "separate" ? null : run;
    // A move is the machine's own work, and any client sees how it goes.
    if (handoff == null || handoff.state === "departed" || handoff.environmentId !== key) {
      return null;
    }
    return handoff.state === "failed"
      ? {
          state: "failed",
          action: { kind: "move", to: handoff.environmentId, needsProject: true },
          reason: handoff.lastError,
        }
      : { state: "running", kind: "move", waiting: handoff.state === "pending" };
  };
  const entry = (
    place: Pick<ThreadLocationEntry, "key" | "label" | "kind"> & Partial<ThreadLocationEntry>,
  ): ThreadLocationEntry => {
    const run = runOf(place.key);
    return {
      holds: false,
      here: false,
      at: null,
      status: "ready",
      ...place,
      run,
      actions: run?.state === "running" ? [] : (place.actions ?? []),
    };
  };

  const onMachine = (machine: ThreadLocationMachine): ThreadLocationEntry => {
    const copy = machine.thread!;
    const isHere = machine === here;
    const behind =
      newest !== undefined &&
      newest !== machine &&
      lastActivityAt(copy) < lastActivityAt(newest.thread!);
    const separated = runs.get(machine.environmentId);
    const separate =
      behind &&
      separated?.state === "separate" &&
      separated.standing === standingOf(newest.thread!, copy);
    const busy = !isHere && needsItsRow(copy);
    const catches =
      behind &&
      !busy &&
      (newest === here || !needsItsRow(newest.thread!)) &&
      sharesBackups(newest, machine);
    return entry({
      key: machine.environmentId,
      label: machine.label,
      kind: resolveEnvironmentMachineKind(machine.config ?? null),
      holds: true,
      here: isHere,
      at: copy.latestUserMessageAt ?? copy.updatedAt,
      status: !machine.connected
        ? "offline"
        : busy
          ? "working"
          : separate
            ? "separate"
            : !same && machine.config !== undefined && !offersThreadBackups(machine.config)
              ? "outdated"
              : "ready",
      actions: catches
        ? [
            {
              kind: separate ? "choose" : "catch-up",
              from: newest.environmentId,
              to: machine.environmentId,
            },
          ]
        : [],
    });
  };

  const bringsBackTo =
    storedOn === null
      ? []
      : storedThreadMachines({
          thread: { environmentId: thread.environmentId, storedOn },
          environmentIds: machines
            .filter(({ connected }) => connected)
            .map((one) => one.environmentId),
          configs: new Map(
            machines.flatMap(({ environmentId, config }) =>
              config === undefined ? [] : [[environmentId, config]],
            ),
          ),
          canBackUp: (environmentId) =>
            machines.find((one) => one.environmentId === environmentId)?.mayBackUp === true,
        }).map(({ environmentId }) => environmentId);

  const optionOf = (environmentId: EnvironmentId) =>
    moveOptions.find((option) => option.environmentId === environmentId);
  const moveTo = (environmentId: EnvironmentId): ReadonlyArray<ThreadLocationAction> => {
    if (bringsBackTo.includes(environmentId)) return [{ kind: "bring-back", to: environmentId }];
    const option = optionOf(environmentId);
    const needsProject = option?.projectSelectionRequired === true;
    return mayMove && option !== undefined && (option.reason === null || needsProject)
      ? [
          {
            kind: "move",
            to: environmentId,
            needsProject,
            ...(option.projectChoices === undefined
              ? {}
              : { projectChoices: option.projectChoices }),
          },
        ]
      : [];
  };
  const offMachine = (machine: ThreadLocationMachine): ThreadLocationEntry => {
    const { environmentId, config } = machine;
    // A machine the thread left still has it under that id, and takes it back only by a move.
    const copies =
      storedOn === null &&
      here !== undefined &&
      machine.thread === null &&
      sharesBackups(here, machine);
    return entry({
      key: environmentId,
      label: machine.label,
      kind: resolveEnvironmentMachineKind(config ?? null),
      status: !machine.connected
        ? "offline"
        : config !== undefined && !offersThreadBackups(config) && !offersLinkedEnvironments(config)
          ? "outdated"
          : "ready",
      actions: [
        ...(copies ? [{ kind: "copy" as const, from: here.environmentId, to: environmentId }] : []),
        ...moveTo(environmentId),
      ],
    });
  };

  const known = new Set(machines.map(({ environmentId }) => environmentId));
  // Linked to this machine, without this client reaching them itself.
  const linked = moveOptions
    .filter(({ environmentId }) => !known.has(environmentId))
    .map((option) =>
      entry({
        key: option.environmentId,
        label: option.label,
        kind: "server",
        actions: moveTo(option.environmentId),
      }),
    );
  const mayStore = here?.connected === true && here.mayBackUp && thread.archivedAt === null;
  const storage =
    storedOn !== null
      ? entry({
          key: STORAGE_LOCATION,
          label: storedOn.label,
          kind: "storage",
          holds: true,
          here: true,
          at: storedOn.at,
        })
      : device === null
        ? null
        : entry({
            key: STORAGE_LOCATION,
            label: device.label,
            kind: "storage",
            at: device.lastBackupAt,
            actions: mayStore
              ? [
                  { kind: "back-up" },
                  ...(blocked !== null || threadCanMoveNow(thread)
                    ? [{ kind: "store" as const }]
                    : []),
                ]
              : [],
          });

  const held = [
    ...(here === undefined || storedOn !== null ? [] : [here]),
    ...holding.filter((machine) => machine !== here),
  ];
  const on = [...(storedOn !== null && storage !== null ? [storage] : []), ...held.map(onMachine)];
  const off = [
    ...machines.filter((machine) => !held.includes(machine)).map(offMachine),
    ...linked,
    ...(storedOn === null && storage !== null ? [storage] : []),
  ];
  return {
    on,
    off,
    upToDate: held.length > 1 && same,
    blocked,
    stored: storedOn !== null,
  };
}

/** The catch-ups that "Catch up all" stands for. One alone has its own button. */
export const threadLocationCatchUps = (
  locations: ThreadLocations,
): ReadonlyArray<ThreadLocationAction> => {
  const behind = locations.on.flatMap(({ actions }) =>
    actions.filter((action) => action.kind === "catch-up"),
  );
  return behind.length > 1 ? behind : [];
};

export function createThreadLocationsAtoms(input: {
  readonly catalogValueAtom: Atom.Atom<EnvironmentCatalogState>;
  readonly connectedEnvironmentIdsAtom: Atom.Atom<ReadonlyArray<EnvironmentId>>;
  readonly configsAtom: Atom.Atom<ReadonlyMap<EnvironmentId, ServerConfig>>;
  readonly threadShellAtom: (ref: ScopedThreadRef) => Atom.Atom<EnvironmentThreadShell | null>;
  readonly threadCopyEnvironmentIdsAtom: (
    ref: ScopedThreadRef,
  ) => Atom.Atom<ReadonlyArray<EnvironmentId>>;
  readonly backups: ThreadBackupEnvironment;
  readonly handoffs: ThreadHandoffEnvironment;
}) {
  const { backups, handoffs } = input;
  /** By thread id, then by location. Outlives the menu: the work does not stop when it closes. */
  const runsAtom = Atom.make<ReadonlyMap<string, ReadonlyMap<string, ThreadLocationRun>>>(
    new Map(),
  ).pipe(Atom.keepAlive, Atom.withLabel("thread-locations:runs"));
  const NO_RUNS: ReadonlyMap<string, ThreadLocationRun> = new Map();

  const family = Atom.family((key: string) =>
    Atom.make((get): ThreadLocations | null => {
      const ref = parseScopedThreadKey(key);
      const thread = ref === null ? null : get(input.threadShellAtom(ref));
      if (ref === null || thread === null) return null;
      const { environmentId, threadId } = ref;
      const catalog = get(input.catalogValueAtom);
      const connected = new Set(get(input.connectedEnvironmentIdsAtom));
      const configs = get(input.configsAtom);
      const copies = new Set(get(input.threadCopyEnvironmentIdsAtom(ref)));
      const config = configs.get(environmentId);
      const reachable = connected.has(environmentId);
      const mayMove =
        reachable &&
        thread.storedOn == null &&
        offersLinkedEnvironments(config) &&
        get(handoffs.start.permissionAtom(environmentId));
      const deviceStatus =
        reachable && thread.storedOn == null && hasThreadBackupDevice(config)
          ? AsyncResult.getOrElse(get(backups.status({ environmentId, input: {} })), () => null)
          : null;
      const device = deviceStatus?.state === "ready" ? deviceStatus.device : null;
      return resolveThreadLocations({
        thread,
        machines: [...enabledEnvironmentIds(catalog)].map((id) => ({
          environmentId: id,
          label: catalog.entries.get(id)?.target.label ?? id,
          connected: connected.has(id),
          config: configs.get(id),
          thread:
            id === environmentId
              ? thread
              : get(input.threadShellAtom(scopeThreadRef(id, threadId))),
          holds: id === environmentId || copies.has(id),
          mayBackUp: get(backups.start.permissionAtom(id)),
          mayRestore: get(backups.restore.permissionAtom(id)),
        })),
        mayMove,
        moveOptions: mayMove
          ? (AsyncResult.getOrElse(
              get(handoffs.options({ environmentId, input: { threadId } })),
              () => null,
            )?.options ?? [])
          : [],
        device:
          device === null
            ? null
            : {
                label: device.label,
                lastBackupAt:
                  AsyncResult.getOrElse(
                    get(backups.thread({ environmentId, input: { threadId } })),
                    () => null,
                  )?.versions[0]?.savedAt ?? null,
              },
        runs: get(runsAtom).get(threadId) ?? NO_RUNS,
      });
    }).pipe(Atom.setIdleTTL(0), Atom.withLabel(`thread-locations:${key}`)),
  );
  return {
    runsAtom,
    /** Asks linked machines and the storage device, so read it only while it is on screen. */
    locationsAtom: (ref: ScopedThreadRef) => family(scopedThreadKey(ref)),
  };
}

const FINISHED_SHOWS_MS = 4_000;
const STATUS_WAIT_MS = 5_000;

/** A machine's status once it has said one. Null when it does not, which leaves it to refuse. */
function firstStatus<A, Failure>(
  registry: AtomRegistry.AtomRegistry,
  statusAtom: Atom.Atom<AsyncResult.AsyncResult<A, Failure>>,
): Promise<A | null> {
  return new Promise((resolve) => {
    let stop: (() => void) | undefined;
    const end = (value: A | null) => {
      clearTimeout(timer);
      stop?.();
      stop = undefined;
      resolve(value);
    };
    const timer = setTimeout(() => end(null), STATUS_WAIT_MS);
    let ended = false;
    stop = registry.subscribe(
      statusAtom,
      (result) => {
        if (ended || result._tag === "Initial") return;
        ended = true;
        end(AsyncResult.getOrElse(result, () => null));
      },
      { immediate: true },
    );
    if (ended) stop();
  });
}

/** Runs what a location's menu offers, and keeps how it goes for every menu that shows it. */
export function createThreadLocationRunner(input: {
  readonly registry: AtomRegistry.AtomRegistry;
  readonly runsAtom: ReturnType<typeof createThreadLocationsAtoms>["runsAtom"];
  readonly threadShellAtom: (ref: ScopedThreadRef) => Atom.Atom<EnvironmentThreadShell | null>;
  readonly labelOf: (environmentId: EnvironmentId) => string;
  readonly backups: ThreadBackupEnvironment;
  readonly handoffs: ThreadHandoffEnvironment;
}) {
  const { registry, runsAtom, backups, handoffs } = input;
  const quiet = { label: "thread location", reportFailure: false } as const;

  const setRun = (threadId: string, key: string, run: ThreadLocationRun | null) =>
    registry.update(runsAtom, (all) => {
      const runs = new Map(all.get(threadId));
      if (run === null) runs.delete(key);
      else runs.set(key, run);
      const next = new Map(all);
      if (runs.size === 0) next.delete(threadId);
      else next.set(threadId, runs);
      return next;
    });
  const runOf = (threadId: string, key: string) => registry.get(runsAtom).get(threadId)?.get(key);

  // A machine does one backup and one restore at a time, and refuses another meanwhile.
  const turns = new Map<string, Promise<unknown>>();
  const inTurn = async <A, Failure>(
    target: { readonly lane: "save" | "restore"; readonly environmentId: EnvironmentId },
    statusAtom: Atom.Atom<
      AsyncResult.AsyncResult<
        { readonly job: { readonly id: string; readonly status: string } | null },
        Failure
      >
    >,
    setWaiting: (waiting: boolean) => void,
    work: () => Promise<A>,
  ): Promise<A> => {
    const lane = `${target.lane}:${target.environmentId}`;
    const before = turns.get(lane);
    if (before !== undefined) setWaiting(true);
    const turn = (before ?? Promise.resolve()).then(async () => {
      const current = (await firstStatus(registry, statusAtom))?.job;
      if (current?.status === "running") {
        setWaiting(true);
        await followJob(registry, statusAtom, current.id);
      }
      setWaiting(false);
      return work();
    });
    const settled = turn.catch(() => undefined);
    turns.set(lane, settled);
    try {
      return await turn;
    } finally {
      if (turns.get(lane) === settled) turns.delete(lane);
    }
  };

  /** Saves the newest messages of a copy to the storage device. */
  const save = (ref: ScopedThreadRef, key: string, kind: ThreadLocationAction["kind"], m: M) => {
    const { environmentId, threadId } = ref;
    return inTurn(
      { lane: "save", environmentId },
      backups.status({ environmentId, input: {} }),
      (waiting) => setRun(threadId, key, { state: "running", kind, waiting }),
      () =>
        runThreadBackupJob(
          registry,
          backups,
          { kind: "backup", environmentId, input: { threadIds: [threadId] } },
          m,
        ),
    );
  };

  /** Brings the copy `from` has to `to`. Null once it is there, and otherwise why it is not. */
  const transfer = async (
    threadId: ScopedThreadRef["threadId"],
    action: { readonly from: EnvironmentId; readonly to: EnvironmentId },
    kind: ThreadLocationAction["kind"],
    mode: ThreadBackupRestoreInput["mode"],
    m: M,
  ): Promise<{ readonly reason: string } | "separate" | null> => {
    const unknown = { reason: m(msg("Could not tell whether it finished. Try again.")) };
    const saved = await save(scopeThreadRef(action.from, threadId), action.to, kind, m);
    if (saved === null) return unknown;
    if (saved.type === "error") return { reason: saved.detail ?? saved.title };
    const statusAtom = backups.transfer({ environmentId: action.to, input: {} });
    const job = await inTurn(
      { lane: "restore", environmentId: action.to },
      statusAtom,
      (waiting) => setRun(threadId, action.to, { state: "running", kind, waiting }),
      async () => {
        const started = await runAtomCommand(
          registry,
          backups.restore,
          {
            environmentId: action.to,
            // Both copies are on the device by now. A merge takes whichever went further, and the
            // rest has to name the one that was picked.
            input: {
              threadIds: [threadId],
              mode,
              ...(mode === "merge" ? {} : { environmentId: action.from }),
            },
          },
          quiet,
        );
        if (started._tag === "Success") return followJob(registry, statusAtom, started.value.id);
        return isAtomCommandInterrupted(started)
          ? null
          : { reason: atomCommandFailureMessage(started, m) };
      },
    );
    if (job === null) return unknown;
    if ("reason" in job) return job;
    if (job.status === "cancelled") return { reason: m(msg("It was stopped there.")) };
    const reason = job.error ?? job.failedThreads[0]?.reason ?? null;
    if (job.status === "failed" || reason !== null) {
      return { reason: reason ?? m(msg("It did not work. Nothing was changed.")) };
    }
    const left = job.behindThreads.find((thread) => thread.threadId === threadId)?.reason;
    if (left === "running") {
      return { reason: m(msg("An agent is working there. Nothing was changed.")) };
    }
    return left === undefined ? null : "separate";
  };

  const finish = (
    threadId: string,
    key: string,
    action: ThreadLocationAction,
    notice: ThreadBackupNotice,
  ): ThreadBackupNotice => {
    if (notice.type === "error") {
      setRun(threadId, key, {
        state: "failed",
        action,
        reason: notice.detail ?? notice.title,
      });
      return notice;
    }
    const done: ThreadLocationRun = { state: "done", kind: action.kind };
    setRun(threadId, key, done);
    setTimeout(() => {
      if (runOf(threadId, key) === done) setRun(threadId, key, null);
    }, FINISHED_SHOWS_MS);
    return notice;
  };

  /**
   * Does one of a location's actions. Resolves with what to tell the user, or null when there is
   * nothing to say. `choose` needs to know what was chosen.
   */
  const run = async (
    ref: ScopedThreadRef,
    action: ThreadLocationAction,
    m: M = mSource,
    chosen: "replace" | "copy" = "copy",
  ): Promise<ThreadBackupNotice | null> => {
    const { environmentId, threadId } = ref;
    const key = "to" in action ? action.to : STORAGE_LOCATION;
    if (runOf(threadId, key)?.state === "running") return null;
    setRun(threadId, key, { state: "running", kind: action.kind, waiting: false });
    const machine = "to" in action ? input.labelOf(action.to) : "";
    switch (action.kind) {
      case "catch-up":
      case "choose":
      case "copy": {
        const mode = action.kind === "choose" ? chosen : "merge";
        const outcome = await transfer(threadId, action, action.kind, mode, m);
        if (outcome === "separate") {
          const [from, to] = [action.from, action.to].map((id) =>
            registry.get(input.threadShellAtom(scopeThreadRef(id, threadId))),
          );
          setRun(
            threadId,
            key,
            from && to ? { state: "separate", standing: standingOf(from, to) } : null,
          );
          return {
            type: "error",
            title: m(msg("This thread was carried on in two places")),
            detail: m(
              msg`Nothing was changed. Choose a version for ${{ machine }} under Locations.`,
            ),
          };
        }
        if (outcome !== null) {
          return finish(threadId, key, action, {
            type: "error",
            title:
              action.kind === "copy"
                ? m(msg`Could not copy to ${{ machine }}`)
                : m(msg`Could not catch up ${{ machine }}`),
            detail: outcome.reason,
          });
        }
        return finish(threadId, key, action, {
          type: "success",
          title:
            action.kind === "copy" || mode === "copy"
              ? m(msg`Copied to ${{ machine }}`)
              : m(msg`${{ machine }} is up to date`),
        });
      }
      case "move": {
        const moved = await runAtomCommand(
          registry,
          handoffs.start,
          {
            environmentId,
            input: {
              threadId,
              environmentId: action.to,
              ...(action.projectId === undefined ? {} : { projectId: action.projectId }),
            },
          },
          quiet,
        );
        // The thread itself says how the move goes from here.
        setRun(threadId, key, null);
        if (moved._tag === "Success" || isAtomCommandInterrupted(moved)) return null;
        return finish(threadId, key, action, {
          type: "error",
          title: m(msg`Could not move the thread to ${{ machine }}`),
          detail: atomCommandFailureMessage(moved, m),
        });
      }
      case "back-up":
      case "store":
      case "bring-back": {
        const notice =
          action.kind === "back-up"
            ? await save(ref, key, action.kind, m)
            : await runThreadBackupJob(
                registry,
                backups,
                {
                  kind: action.kind,
                  environmentId: action.kind === "bring-back" ? action.to : environmentId,
                  input: { threadIds: [threadId] },
                },
                m,
              );
        if (notice === null) setRun(threadId, key, null);
        return notice === null ? null : finish(threadId, key, action, notice);
      }
    }
  };
  return {
    run,
    /** Failures the user has seen give way to what can be done now. */
    dismissFailures: (threadId: string) => {
      for (const [key, { state }] of registry.get(runsAtom).get(threadId) ?? []) {
        if (state === "failed") setRun(threadId, key, null);
      }
    },
  };
}

/** What one of two copies has that the other does not, newest last. */
export interface ThreadCopyExtra {
  readonly messages: ReadonlyArray<{
    readonly id: string;
    readonly by: "user" | "agent";
    readonly text: string;
  }>;
  /** False when what both have lies further back than was read, so there can be more. */
  readonly complete: boolean;
}

/** The messages a copy gained since the last one both hold. An import keeps every message's id. */
export function messagesOnlyIn(
  copy: Pick<OrchestrationV2ThreadProjection, "visibleTurnItems">,
  other: Pick<OrchestrationV2ThreadProjection, "visibleTurnItems">,
): ThreadCopyExtra {
  const messagesOf = ({ visibleTurnItems }: typeof copy) =>
    visibleTurnItems.flatMap(({ item }) =>
      item.type === "user_message" || item.type === "assistant_message"
        ? [
            {
              id: item.messageId as string,
              by: item.type === "user_message" ? ("user" as const) : ("agent" as const),
              text: item.text,
            },
          ]
        : [],
    );
  const shared = new Set(messagesOf(other).map(({ id }) => id));
  const mine = messagesOf(copy);
  const last = mine.findLastIndex(({ id }) => shared.has(id));
  return { messages: mine.slice(last + 1), complete: last >= 0 };
}

const ACTION_LABELS = {
  "catch-up": { short: msg("Catch up"), full: msg("Catch up") },
  choose: { short: msg("Choose…"), full: msg("Choose a version…") },
  copy: { short: msg({ context: "verb" })`Copy`, full: msg("Copy the chat") },
  move: { short: msg({ context: "verb" })`Move`, full: msg("Move the chat and code") },
  "bring-back": { short: msg({ context: "verb" })`Move`, full: msg("Move the thread back") },
  "back-up": { short: msg({ context: "verb" })`Back up`, full: msg("Back up now") },
  store: { short: msg({ context: "verb" })`Move`, full: msg("Move, to free space here") },
} satisfies Record<ThreadLocationAction["kind"], object>;

/** An action in a word, for touch, and in full, for an icon. */
export const threadLocationActionLabel = (
  kind: ThreadLocationAction["kind"],
  length: "short" | "full",
  resolve: M = mSource,
): string => resolve(ACTION_LABELS[kind][length]);

const RUNNING = {
  "catch-up": msg("Catching up…"),
  choose: msg("Replacing…"),
  copy: msg("Copying…"),
  move: msg("Moving…"),
  "bring-back": msg("Moving…"),
  "back-up": msg("Backing up…"),
  store: msg("Moving…"),
} satisfies Record<ThreadLocationAction["kind"], unknown>;

/** What a location says while something runs there, and for a moment after. */
export function threadLocationRunLabel(
  entry: Pick<ThreadLocationEntry, "run" | "status">,
  resolve: M = mSource,
): string | null {
  const { run, status } = entry;
  if (run?.state === "running") {
    if (status === "offline") return resolve(msg("Reconnecting…"));
    return resolve(run.waiting ? msg("Waiting…") : RUNNING[run.kind]);
  }
  if (run?.state !== "done") return null;
  return resolve(
    run.kind === "back-up"
      ? msg("Backed up")
      : run.kind === "move" || run.kind === "store" || run.kind === "bring-back"
        ? msg("Moved")
        : msg("Up to date"),
  );
}

/** How a location stands, in a word or a time. */
export function threadLocationStatusLabel(
  entry: Pick<ThreadLocationEntry, "run" | "status" | "at">,
  resolve: M = mSource,
): string {
  const time = entry.at === null ? null : formatCompactRelativeTime(entry.at, resolve);
  const running = threadLocationRunLabel(entry, resolve);
  if (running !== null) return running;
  if (entry.status === "working") return resolve(msg("Working"));
  return entry.status === "offline"
    ? [resolve(msg("Offline")), time].filter(Boolean).join(" · ")
    : (time ?? "-");
}

/** The second line of a location that needs one. */
export function threadLocationNote(
  entry: Pick<ThreadLocationEntry, "run" | "status">,
  resolve: M = mSource,
): string | null {
  if (entry.run?.state === "failed") return entry.run.reason;
  if (entry.status === "separate") return resolve(msg("Carried on separately"));
  return entry.status === "outdated" ? resolve(msg("Update T3 Code there first")) : null;
}

/** What the list says below it: why it is waiting, or how to go on. */
export function threadLocationsFootnote(
  { blocked, stored }: Pick<ThreadLocations, "blocked" | "stored">,
  resolve: M = mSource,
): string | null {
  if (blocked === "working") {
    return resolve(msg("You can copy, move or catch up when the agent finishes."));
  }
  if (blocked === "waiting") {
    return resolve(msg("You can copy, move or catch up once you’ve answered."));
  }
  return stored ? resolve(msg("Move it to a machine to carry on.")) : null;
}

/** What a move says before it starts. Null for one that ends nothing. */
export function threadLocationMoveWarning(
  action: ThreadLocationAction,
  resolve: M = mSource,
): string | null {
  switch (action.kind) {
    case "move":
      return resolve(
        msg(
          "The thread and its code carry on there, including uncommitted changes. The copy here stays readable, but you can’t send to it.",
        ),
      );
    case "store":
      return resolve(
        msg(
          "This frees the space it takes here. Its code stays. You can still read the chat, but the agent can’t run until you move it back.",
        ),
      );
    default:
      return null;
  }
}
