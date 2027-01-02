// oxlint-disable effecttsgo/global-date -- backup ages default to the wall clock.
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ThreadBackupBehavior } from "@t3tools/contracts/orchestrationV2";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import type { ServerConfig } from "@t3tools/contracts/server";
import {
  DEFAULT_THREAD_BACKUP_DELETED_DAYS,
  type ThreadBackupDetail,
  type ThreadBackupHere,
  type ThreadBackupJob,
  type ThreadBackupStartInput,
  type ThreadBackupStatus,
  type ThreadBackupThread,
} from "@t3tools/contracts/threadBackup";
import { formatBytes } from "@t3tools/shared/formatBytes";
import * as Effect from "effect/Effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { mSource, msg, part, plural, select, type M } from "gt-i18n";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { type ElapsedUnit, formatRelativeTimeSentence } from "../relativeTime.ts";
import type { EnvironmentThreadShell } from "./models.ts";
import { transferProgressText } from "./historyTransfer.ts";
import { threadCanStartHandoff, threadHandoffClosesComposer } from "./peerLinks.ts";
import {
  atomCommandFailureMessage,
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
  isAtomCommandInterrupted,
  runAtomCommand,
} from "./runtime.ts";

export function createThreadBackupEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  /** What the device holds, a page at a time. */
  const library = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:thread-backups:library",
    tag: WS_METHODS.threadBackupsLibrary,
    staleTimeMs: 10_000,
  });
  /** One thread's versions. */
  const thread = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:thread-backups:thread",
    tag: WS_METHODS.threadBackupsThread,
    staleTimeMs: 10_000,
  });
  const command = <Tag extends Parameters<typeof createEnvironmentRpcCommand>[1]["tag"]>(
    name: string,
    tag: Tag,
  ) =>
    createEnvironmentRpcCommand(runtime, { label: `environment-data:thread-backups:${name}`, tag });
  return {
    /** Whether backups work here, and the one under way. */
    status: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:thread-backups:status",
      tag: WS_METHODS.threadBackupsSubscribe,
    }),
    library,
    thread,
    setUp: command("set-up", WS_METHODS.threadBackupsSetUp),
    recoveryCode: command("recovery-code", WS_METHODS.threadBackupsRecoveryCode),
    start: command("start", WS_METHODS.threadBackupsStart),
    cancel: command("cancel", WS_METHODS.threadBackupsCancel),
    previewRestore: command("preview-restore", WS_METHODS.threadBackupsPreviewRestore),
    restore: command("restore", WS_METHODS.threadBackupsRestore),
    catchUp: command("catch-up", WS_METHODS.threadBackupsCatchUp),
    store: command("store", WS_METHODS.threadBackupsStoreThreads),
    bringBack: command("bring-back", WS_METHODS.threadBackupsBringBackThreads),
    previewDelete: command("preview-delete", WS_METHODS.threadBackupsPreviewDelete),
    deleteMachine: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:thread-backups:delete-machine",
      tag: WS_METHODS.threadBackupsDeleteMachine,
      onSuccess: ({ environmentId }, registry: AtomRegistry.AtomRegistry) =>
        Effect.sync(() => registry.refresh(library({ environmentId, input: {} }))),
    }),
  };
}

type BackupConfig = Pick<ServerConfig, "environment" | "settings"> | null | undefined;

export const offersThreadBackups = (
  config: Pick<ServerConfig, "environment"> | null | undefined,
): boolean => config?.environment.capabilities.threadBackups === true;

/** Whether a machine was told where its backups go, so its threads can offer them. */
export const hasThreadBackupDevice = (config: BackupConfig): boolean =>
  offersThreadBackups(config) && config?.settings.threadBackups.deviceId != null;

/** Whether a machine's threads can be backed up and stored, and this client may ask for it. */
export const createCanBackUpThreadsAtom = (input: {
  readonly configsAtom: Atom.Atom<ReadonlyMap<EnvironmentId, ServerConfig>>;
  readonly environment: Pick<ThreadBackupEnvironment, "start">;
}) =>
  Atom.family((environmentId: EnvironmentId) =>
    Atom.make(
      (get) =>
        hasThreadBackupDevice(get(input.configsAtom).get(environmentId)) &&
        get(input.environment.start.permissionAtom(environmentId)),
    ).pipe(Atom.withLabel(`thread-backups:available:${environmentId}`)),
  );

/** The machines a thread on a storage device can move to: its own, and any that use the device. */
export const storedThreadMachines = (input: {
  readonly thread: Pick<EnvironmentThreadShell, "environmentId"> & {
    readonly storedOn: NonNullable<EnvironmentThreadShell["storedOn"]>;
  };
  readonly environmentIds: ReadonlyArray<EnvironmentId>;
  readonly configs: ReadonlyMap<EnvironmentId, ServerConfig>;
  readonly canBackUp: (environmentId: EnvironmentId) => boolean;
}): ReadonlyArray<{ readonly environmentId: EnvironmentId; readonly label: string }> =>
  input.environmentIds.flatMap((environmentId) => {
    const config = input.configs.get(environmentId);
    return config !== undefined &&
      input.canBackUp(environmentId) &&
      (environmentId === input.thread.environmentId ||
        config.settings.threadBackups.deviceId === input.thread.storedOn.deviceId)
      ? [{ environmentId, label: config.environment.label }]
      : [];
  });

/** A thread that goes on somewhere else, or is on its way, only reads here. */
export const threadLivesElsewhere = (
  thread: Pick<EnvironmentThreadShell, "handoff" | "storedOn">,
): boolean => threadHandoffClosesComposer(thread.handoff) || thread.storedOn != null;

/** Whether a thread's menu offers another location: a linked machine, or a storage device. */
export const threadCanMoveLocation = (
  thread: Pick<EnvironmentThreadShell, "handoff" | "storedOn">,
  may: { readonly moveThreads: boolean; readonly backUp: boolean },
): boolean =>
  threadCanStartHandoff(thread.handoff) &&
  (may.backUp || (thread.storedOn == null && may.moveThreads));

export const THREAD_BACKUP_VERSION_CHOICES = [3, 5, 10, 20, 50];
export const THREAD_BACKUP_DAY_CHOICES = [7, 30, 90, 365];

/** The numbers to pick from, and the one in use when it was set to another elsewhere. */
export const threadBackupChoices = (choices: ReadonlyArray<number>, current: number) =>
  [...new Set([...choices, current])].sort((left, right) => left - right);

/** The choices of a thread's "Backup behavior" menu. Null follows settings. */
export const threadBackupBehaviorOptions = (
  current: ThreadBackupBehavior | null | undefined,
  resolve: M = mSource,
) =>
  [
    { value: null, label: resolve(msg("Follow settings")) },
    { value: "on" as const, label: resolve(msg({ context: "backup behavior" })`Enabled`) },
    { value: "off" as const, label: resolve(msg({ context: "backup behavior" })`Disabled`) },
  ].map((option) => ({ ...option, checked: option.value === (current ?? null) }));

const backedUpAgo = ({ unit, count }: ElapsedUnit) =>
  msg`Backed up ${select(
    { unit },
    {
      now: "just now",
      minutes: part`${{ count }}m ago`,
      hours: part`${{ count }}h ago`,
      other: part`${{ count }}d ago`,
    },
  )}`;

const lastBackedUpAgo = ({ unit, count }: ElapsedUnit) =>
  msg`Last good backup ${select(
    { unit },
    {
      now: "just now",
      minutes: part`${{ count }}m ago`,
      hours: part`${{ count }}h ago`,
      other: part`${{ count }}d ago`,
    },
  )}`;

const threadCount = (count: number, resolve: M) =>
  resolve(
    msg`${plural({ count }, { one: part`${{ count }} thread`, other: part`${{ count }} threads` })}`,
  );

/** What a running job has done so far. */
function threadBackupJobText(job: ThreadBackupJob, resolve: M = mSource): string {
  const { progress } = job;
  if (
    progress !== undefined &&
    (progress.state !== "moving" ||
      !["preparing", "uploading", "finishing"].includes(progress.step))
  ) {
    return transferProgressText(progress, resolve);
  }
  if (job.phase === "preparing") return resolve(msg("Looking for what changed…"));
  if (job.phase === "finishing") return resolve(msg("Finishing…"));
  const threads = resolve(
    msg`${{ done: job.threadsDone }} of ${{ total: job.threadsTotal }} threads`,
  );
  const speed = progress?.bytesPerSecond ?? 0;
  return [
    threads,
    job.bytesSent === 0 ? null : formatBytes(job.bytesSent),
    speed === 0 ? null : resolve(msg`${{ size: formatBytes(speed) }}/s`),
  ]
    .filter((text) => text !== null)
    .join(" · ");
}

/** What a running job is called. */
function threadBackupJobTitle(job: Pick<ThreadBackupJob, "kind">, resolve: M = mSource): string {
  switch (job.kind) {
    case "backup":
      return resolve(msg("Backing up threads"));
    case "store":
      return resolve(msg("Moving threads to the storage device"));
    case "bring-back":
      return resolve(msg("Moving threads off the storage device"));
  }
}

export interface ThreadBackupSummary {
  readonly tone: "ok" | "busy" | "warning";
  readonly title: string;
  readonly detail: string;
  /** What went wrong, or what to do. Null when all is well. */
  readonly problem: string | null;
}

/** When a thread was last backed up, for the places that describe it. */
export function threadBackedUpLabel(
  detail: ThreadBackupDetail,
  resolve: M = mSource,
  nowMs: number = Date.now(),
): string {
  const [latest] = detail.versions;
  return latest === undefined
    ? resolve(msg("Not backed up yet"))
    : formatRelativeTimeSentence(latest.savedAt, backedUpAgo, resolve, nowMs);
}

/** How a machine's backups stand, in the words every client shows. */
export function threadBackupSummary(
  status: ThreadBackupStatus,
  resolve: M = mSource,
  nowMs: number = Date.now(),
): ThreadBackupSummary {
  const kept =
    status.threads === 0
      ? null
      : `${threadCount(status.threads, resolve)} · ${formatBytes(status.bytes)}`;
  const lines = (...parts: ReadonlyArray<string | null>) => parts.filter(Boolean).join(" · ");
  switch (status.state) {
    case "off":
      return {
        tone: "ok",
        title: resolve(msg("Back up threads")),
        detail: resolve(
          msg(
            "Keep an encrypted copy of every thread on a storage device, to get threads back or open them on another machine.",
          ),
        ),
        problem: null,
      };
    case "device-missing":
      return {
        tone: "warning",
        title: resolve(msg("Backups have stopped")),
        detail: resolve(msg("The storage device they went to was removed.")),
        problem: resolve(msg("Choose a storage device again, or turn backups off.")),
      };
    case "needs-code":
      return {
        tone: "warning",
        title: resolve(msg("Waiting for the recovery code")),
        detail: resolve(msg("Another machine already backs up to this storage device.")),
        problem: resolve(msg("Enter the recovery code to start backing up this machine.")),
      };
    case "ready":
      break;
  }
  if (status.job?.status === "running") {
    return {
      tone: "busy",
      title: threadBackupJobTitle(status.job, resolve),
      detail: threadBackupJobText(status.job, resolve),
      problem: null,
    };
  }
  const last =
    status.lastBackupAt === null
      ? null
      : formatRelativeTimeSentence(
          status.lastBackupAt,
          status.overdue ? lastBackedUpAgo : backedUpAgo,
          resolve,
          nowMs,
        );
  return {
    tone: status.error !== null || status.overdue ? "warning" : "ok",
    title: resolve(msg("Backups are on")),
    detail: lines(last ?? resolve(msg("No backup yet.")), kept),
    problem:
      status.error ??
      (status.overdue
        ? resolve(msg("Check that the device is on and reachable, then back up now."))
        : null),
  };
}

/** Where a thread lives, for the places that name its machine: a storage device counts as one. */
export const threadLocation = <Kind, Label extends string | null | undefined>(
  thread: Pick<Partial<EnvironmentThreadShell>, "storedOn">,
  machine: { readonly label: Label; readonly kind: Kind },
): { readonly label: Label | string; readonly kind: Kind | "storage" } =>
  thread.storedOn == null ? machine : { label: thread.storedOn.label, kind: "storage" };

/** What a thread on a storage device says, and the way to carry on with it. */
export function storedThreadNotice(
  storedOn: NonNullable<EnvironmentThreadShell["storedOn"]>,
  machine: string,
  resolve: M = mSource,
) {
  return {
    title: resolve(msg`This thread is on ${{ device: storedOn.label }}`),
    description: resolve(msg("Read it here, or move it to carry on.")),
    action: resolve(msg`Move to ${{ machine }}`),
  };
}

/** What a delete confirmation adds for threads that live on a storage device. */
export function deletedStoredThreadLines(
  threads: ReadonlyArray<Pick<EnvironmentThreadShell, "environmentId" | "storedOn">>,
  configs: ReadonlyMap<EnvironmentId, ServerConfig>,
  resolve: M = mSource,
): string[] {
  const stored = threads.find(({ storedOn }) => storedOn != null);
  if (stored === undefined) return [];
  const keepDeletedDays =
    configs.get(stored.environmentId)?.settings.threadBackups.keepDeletedDays ??
    DEFAULT_THREAD_BACKUP_DELETED_DAYS;
  return [
    threads.length === 1
      ? resolve(
          msg`It is on a storage device, and goes from there ${plural(
            { count: keepDeletedDays },
            {
              one: part`${{ count: keepDeletedDays }} day`,
              other: part`${{ count: keepDeletedDays }} days`,
            },
          )} from now.`,
        )
      : resolve(
          msg`Some are on a storage device, and go from there ${plural(
            { count: keepDeletedDays },
            {
              one: part`${{ count: keepDeletedDays }} day`,
              other: part`${{ count: keepDeletedDays }} days`,
            },
          )} from now.`,
        ),
  ];
}

const HERE_LABELS = {
  stored: msg("Only on the storage device"),
  absent: msg("Not on this machine"),
  same: msg("Same as here"),
  older: msg("Newer than here"),
  newer: msg("You have carried on here since"),
  different: msg("Carried on here and elsewhere"),
  deleted: msg("Deleted here"),
} satisfies Record<ThreadBackupHere, string>;

/** How a saved thread compares with the one here. */
export const threadBackupHereLabel = (here: ThreadBackupHere, resolve: M = mSource): string =>
  resolve(HERE_LABELS[here]);

/** What getting a saved thread back does: nothing here is ever lost without being asked. */
export type ThreadRestoreChoice = "add" | "bring-back" | "catch-up" | "choose";
export const threadRestoreChoice = (
  thread: Pick<ThreadBackupThread, "here" | "stored">,
): ThreadRestoreChoice =>
  thread.here === "stored"
    ? "bring-back"
    : thread.here === "absent" || thread.here === "deleted"
      ? "add"
      : thread.here === "older"
        ? "catch-up"
        : "choose";

/** Machines whose automatic backups have stopped working, for one warning outside settings. */
export function overdueThreadBackupTitle(
  machines: ReadonlyArray<string>,
  resolve: M = mSource,
): string {
  const [machine] = machines;
  return machines.length === 1 && machine !== undefined
    ? resolve(msg`Threads on ${{ machine }} are not being backed up`)
    : resolve(msg("Threads on some machines are not being backed up"));
}

export const isThreadBackupRunning = (status: ThreadBackupStatus | null | undefined): boolean =>
  status?.job?.status === "running";

export type ThreadBackupEnvironment = ReturnType<typeof createThreadBackupEnvironmentAtoms>;
export type ThreadBackupTarget = { readonly environmentId: EnvironmentId };

/**
 * Resolves with a job once it ends, so a client can say how it went. Null when another job took
 * its place first, as when the connection was away at the time.
 */
export function followJob<Job extends { readonly id: string; readonly status: string }, Failure>(
  registry: AtomRegistry.AtomRegistry,
  statusAtom: Atom.Atom<AsyncResult.AsyncResult<{ readonly job: Job | null }, Failure>>,
  jobId: string,
): Promise<Job | null> {
  return new Promise((resolve) => {
    let seen = false;
    let stop: (() => void) | undefined;
    let ended = false;
    const end = (job: Job | null) => {
      if (ended) return;
      ended = true;
      stop?.();
      resolve(job);
    };
    stop = registry.subscribe(
      statusAtom,
      (result) => {
        const job = AsyncResult.getOrElse(result, () => null)?.job ?? null;
        if (job?.id === jobId) {
          seen = true;
          if (job.status !== "running") end(job);
        } else if (seen) {
          end(null);
        }
      },
      { immediate: true },
    );
    if (ended) stop();
  });
}

/** What a finished job comes to, for a notice. Null when there is nothing to say. */
function threadBackupJobOutcome(
  job: ThreadBackupJob | null,
  resolve: M = mSource,
): ThreadBackupNotice | null {
  if (job === null || job.status === "running" || job.status === "cancelled") return null;
  if (job.status === "failed") {
    const title = {
      backup: msg("Could not back up"),
      store: msg("Could not move to the storage device"),
      "bring-back": msg("Could not move off the storage device"),
    }[job.kind];
    return {
      type: "error",
      title: resolve(title),
      ...(job.error === null ? {} : { detail: job.error }),
    };
  }
  const title = {
    backup: msg("Backed up"),
    store: msg("Moved to the storage device"),
    "bring-back": msg("Moved off the storage device"),
  }[job.kind];
  return { type: "success", title: resolve(title) };
}

export interface ThreadBackupNotice {
  readonly type: "success" | "error";
  readonly title: string;
  readonly detail?: string;
}

/**
 * Backs threads up, moves them to the storage device, or moves them back, and resolves with what
 * to tell the user once it is done. Null when there is nothing to say. The work goes on at the
 * machine, so nothing has to wait for it.
 */
export async function runThreadBackupJob(
  registry: AtomRegistry.AtomRegistry,
  environment: Pick<ThreadBackupEnvironment, "status" | "thread" | "start" | "store" | "bringBack">,
  request: {
    readonly kind: ThreadBackupJob["kind"];
    readonly environmentId: EnvironmentId;
    readonly input: ThreadBackupStartInput;
  },
  resolve: M = mSource,
): Promise<ThreadBackupNotice | null> {
  const { kind, environmentId, input } = request;
  const threadIds: ReadonlyArray<ThreadId> = input.threadIds ?? [];
  const options = { label: `thread backup: ${kind}`, reportFailure: false };
  const result =
    kind === "backup"
      ? await runAtomCommand(registry, environment.start, { environmentId, input }, options)
      : await runAtomCommand(
          registry,
          kind === "store" ? environment.store : environment.bringBack,
          { environmentId, input: { threadIds } },
          options,
        );
  if (result._tag === "Failure") {
    if (isAtomCommandInterrupted(result)) return null;
    return {
      type: "error",
      title:
        kind === "backup"
          ? resolve(msg("Could not back up"))
          : resolve(msg("Could not move the thread")),
      detail: atomCommandFailureMessage(result, resolve),
    };
  }
  const statusAtom = environment.status({ environmentId, input: {} });
  const job = await followJob(registry, statusAtom, result.value.id);
  for (const threadId of threadIds) {
    registry.refresh(environment.thread({ environmentId, input: { threadId } }));
  }
  return threadBackupJobOutcome(job, resolve);
}
