import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import {
  ThreadBackupJob,
  ThreadBackupLibrary,
  type ThreadBackupMachine,
  type ThreadBackupSettings,
  type ThreadBackupStatus,
} from "@t3tools/contracts/threadBackup";
import {
  type ThreadBackupBehaviorHere,
  ThreadBackupCatchUpResult,
  ThreadBackupCompareResult,
  type ThreadBackupComparison,
  type ThreadBackupDifference,
  ThreadBackupDeleteResult,
  ThreadBackupOverview,
  ThreadBackupRestoreResult,
  ThreadBackupSettingsResult,
  StorageDevicesReadResult,
} from "@t3tools/contracts/threadBackupTools";
import type { HistoryTransferJob } from "@t3tools/contracts/historyTransfer";
import type { TransferProgress, TransferStep } from "@t3tools/contracts/transferProgress";
import * as Clock from "effect/Clock";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type * as Redacted from "effect/Redacted";
import * as Argument from "effect/cli/Argument";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";

import {
  count,
  dryRunFlag,
  formatBehind,
  formatImported,
  formatPreview,
  makeProgress,
} from "./history.ts";
import {
  formatLocalMinute,
  jsonFlag,
  LiveRpcFailedError,
  LiveUsageError,
  liveLocationFlags,
  matchId,
  printJson,
  rpc,
  withLiveRpc,
} from "./liveRpc.ts";
import {
  machineFlag,
  type MachineTools,
  readTypedSecret,
  userIsHere,
  withMachineTools,
} from "./machineTools.ts";

const CLIENT = "t3 backup cli";
const CODE_PROMPT = "Paste the recovery code:";
const SIZE_UNITS = ["B", "KB", "MB", "GB", "TB"] as const;

const formatBytes = (bytes: number) => {
  const unit = Math.min(Math.floor(Math.log10(Math.max(bytes, 1)) / 3), SIZE_UNITS.length - 1);
  return `${(bytes / 1000 ** unit).toFixed(unit < 2 ? 0 : 1)} ${SIZE_UNITS[unit]}`;
};

const threadFlag = Flag.String("thread").pipe(
  Flag.withDescription("Only this thread and its subagents, by thread id. Repeatable."),
  Flag.atLeast(0),
);
const projectFlag = Flag.String("project").pipe(
  Flag.withDescription("Only this project's threads, by project id. Repeatable."),
  Flag.atLeast(0),
);
const selectionOf = (flags: {
  readonly thread: ReadonlyArray<string>;
  readonly project: ReadonlyArray<string>;
}) => ({
  ...(flags.thread.length === 0 ? {} : { threadIds: flags.thread.map((id) => ThreadId.make(id)) }),
  ...(flags.project.length === 0
    ? {}
    : { projectIds: flags.project.map((id) => ProjectId.make(id)) }),
});

const readOverview = (tools: MachineTools, args = {}) =>
  tools.call("t3_backup_status", args, ThreadBackupOverview);

/** Asks until what was started is over. Ctrl-C stops it too. */
const follow = Effect.fn("cli.backup.follow")(
  function* <J extends { readonly id: string; readonly status: string }>(
    tools: MachineTools,
    started: J,
    pick: (overview: ThreadBackupOverview) => J | null | undefined,
    show: (job: J) => Effect.Effect<void>,
  ) {
    let job = started;
    while (job.status === "running") {
      yield* show(job);
      yield* Effect.sleep("1 second");
      const next = pick(yield* readOverview(tools));
      if (next?.id !== started.id) {
        return yield* new LiveRpcFailedError({
          detail: "The server no longer knows how it went. It may have restarted.",
        });
      }
      job = next;
    }
    return job;
  },
  (effect, tools) =>
    effect.pipe(
      Effect.onInterrupt(() => readOverview(tools, { cancel: true }).pipe(Effect.ignore)),
    ),
);

const STEPS: Record<TransferStep, string> = {
  preparing: "Looking at what is saved",
  "saving-here": "Backing up what is here first",
  uploading: "Sending",
  downloading: "Downloading",
  importing: "Adding threads to the history",
  checking: "Checking what was saved",
  finishing: "Finishing",
};

const formatProgress = (progress: TransferProgress) => {
  const { step, bytesDone, bytesTotal, bytesPerSecond, state, reconnect } = progress;
  const moved =
    bytesTotal !== null
      ? `: ${formatBytes(bytesDone)} of ${formatBytes(bytesTotal)}`
      : bytesDone > 0
        ? `: ${formatBytes(bytesDone)}`
        : "";
  const line = `${STEPS[step]}${moved}`;
  switch (state) {
    case "moving":
      return bytesPerSecond === 0 ? line : `${line}, ${formatBytes(bytesPerSecond)}/s`;
    case "quiet":
      return `${line}. Connected, but nothing has moved for ${count(Math.floor((progress.secondsSinceMoved ?? 60) / 60), "minute")}.`;
    case "reconnecting":
      return `${line}. The connection dropped. Trying again until ${formatLocalMinute(reconnect?.givesUpAt ?? progress.lastMovedAt)}, and carrying on from here.`;
  }
};

const SAY_EVERY_MS = 10_000;
/** Says what a job does each time that changes, and now and then how far it is. */
const showProgress = () => {
  let said = "";
  let saidAt = 0;
  return Effect.fnUntraced(function* (progress: TransferProgress) {
    const now = yield* Clock.currentTimeMillis;
    const kind = `${progress.step} ${progress.state}`;
    if (kind === said && now - saidAt < SAY_EVERY_MS) return;
    said = kind;
    saidAt = now;
    yield* Console.error(formatProgress(progress));
  });
};

const showBackup = () => {
  const show = showProgress();
  let shown = 0;
  return (job: ThreadBackupJob) => {
    if (job.progress !== undefined) return show(job.progress);
    if (job.threadsDone < shown + 100) return Effect.void;
    shown = job.threadsDone;
    return Console.error(
      `${job.threadsDone}/${job.threadsTotal} threads, ${formatBytes(job.bytesSent)} sent`,
    );
  };
};

const stopped = (error: string | null) =>
  new LiveRpcFailedError({ detail: error ?? "It was stopped before it finished." });

const followTransfer = Effect.fn("cli.backup.followTransfer")(function* (
  tools: MachineTools,
  started: HistoryTransferJob,
) {
  const show = showProgress();
  const showThreads = makeProgress();
  const job = yield* follow(
    tools,
    started,
    ({ transfer }) => transfer,
    (current) =>
      current.progress === undefined
        ? showThreads(
            current.phase,
            current.threadsDone + current.failedThreadCount,
            current.threadsTotal,
          )
        : show(current.progress),
  );
  return job.status === "completed" ? job : yield* stopped(job.error);
});

const JOBS: Record<ThreadBackupJob["kind"], string> = {
  backup: "A backup",
  store: "A move to the storage device",
  "bring-back": "A move off the storage device",
};

const formatRunning = ({ status, transfer }: ThreadBackupOverview) => {
  const { job } = status;
  return [
    ...(job?.status === "running"
      ? [
          `${JOBS[job.kind]} is running, ${job.threadsDone} of ${count(job.threadsTotal, "thread")} done.`,
          ...(job.progress === undefined ? [] : [formatProgress(job.progress)]),
        ]
      : []),
    ...(transfer?.status === "running"
      ? [
          `${transfer.purpose === "catch-up" ? "A catch-up" : "A restore"} is running, ${transfer.threadsDone} of ${count(transfer.threadsTotal, "thread")} done.`,
          ...(transfer.progress === undefined ? [] : [formatProgress(transfer.progress)]),
        ]
      : transfer?.status === "failed"
        ? [
            `The last ${transfer.purpose === "catch-up" ? "catch-up" : "restore"} failed: ${transfer.error ?? "the server log says why."}`,
          ]
        : []),
  ];
};

const formatStatus = (status: ThreadBackupStatus) => {
  if (status.device === null) {
    return ["Thread backups are off. Run `t3 backup setup` to choose a storage device."];
  }
  const { label } = status.device;
  return [
    status.state === "device-missing"
      ? "The storage device these backups are on was removed from this machine."
      : status.state === "needs-code"
        ? `Waiting for the recovery code of the backups on ${label}.`
        : `Backing up to ${label}.`,
    status.lastBackupAt === null
      ? "No full backup yet."
      : `Last backup: ${formatLocalMinute(status.lastBackupAt)}${status.overdue ? ", which is too long ago" : ""}.`,
    `${count(status.threads, "thread")} there, ${formatBytes(status.bytes)}. ${status.storedThreads} live there.`,
    ...(status.behindThreads === 0
      ? []
      : [`${count(status.behindThreads, "thread")} here went further on another machine.`]),
    ...(status.error === null ? [] : [`The last attempt failed: ${status.error}`]),
  ];
};

const commonFlags = { ...liveLocationFlags, machine: machineFlag, json: jsonFlag };

const statusCommand = Command.make("status", commonFlags).pipe(
  Command.withDescription(
    "Say when threads were last backed up, what went wrong, and how far a running backup, move, restore or catch-up is.",
  ),
  Command.withHandler((flags) =>
    withMachineTools(
      flags,
      CLIENT,
      Effect.fn("cli.backup.status")(function* (tools) {
        const overview = yield* readOverview(tools);
        const { status, transfer = null } = overview;
        if (flags.json) return yield* printJson({ ...status, transfer });
        for (const line of [...formatStatus(status), ...formatRunning(overview)]) {
          yield* Console.log(line);
        }
      }),
    ),
  ),
);

/** Takes a name or an id, in whatever a machine has of them. */
const findDevice = Effect.fn("cli.backup.findDevice")(function* (
  devices: (typeof StorageDevicesReadResult.Type)["devices"],
  wanted: string,
) {
  const named = devices.filter(({ label }) => label === wanted);
  const found =
    named.length === 1
      ? { type: "found" as const, item: named[0]! }
      : matchId(devices, ({ id }) => id, wanted);
  if (found.type === "found") return found.item;
  return yield* new LiveUsageError({
    detail:
      devices.length === 0
        ? "There are no storage devices yet. Add one with `t3 storage-devices add`."
        : `No single storage device matches '${wanted}'. There are: ${devices.map(({ label, id }) => `${label} (${id})`).join(", ")}.`,
  });
});

const setupCommand = Command.make("setup", {
  ...liveLocationFlags,
  machine: machineFlag,
  device: Argument.String("device").pipe(
    Argument.withDescription(
      "The storage device, by name or id. Add one with `t3 storage-devices add`.",
    ),
  ),
  recoveryCode: Flag.String("recovery-code").pipe(
    Flag.withDescription(
      "The code saved when backups there were first set up. Only takes -, which reads it from stdin.",
    ),
    Flag.optional,
  ),
}).pipe(
  Command.withDescription(
    "Back this machine's threads up to a storage device, or use the backups already there.",
  ),
  Command.withHandler(
    Effect.fn("cli.backup.setup")(function* (flags) {
      const { madeRecoveryCode } = yield* withMachineTools(
        { ...flags, json: false },
        CLIENT,
        Effect.fn("cli.backup.setup.withTools")(function* (tools) {
          const { devices } = yield* tools.call(
            "t3_storage_devices_read",
            {},
            StorageDevicesReadResult,
          );
          const device = yield* findDevice(devices, flags.device);
          const { needsRecoveryCode } = yield* tools.call(
            "t3_backup_settings_update",
            { deviceId: device.id, dryRun: true },
            ThreadBackupSettingsResult,
          );
          const code =
            needsRecoveryCode || Option.isSome(flags.recoveryCode)
              ? yield* readTypedSecret("recovery-code", flags.recoveryCode, CODE_PROMPT)
              : undefined;
          const result = yield* changeSettings(
            tools,
            { deviceId: device.id },
            code === undefined ? undefined : { recoveryCodeRef: code },
          );
          yield* Console.log(`Threads are backed up to ${device.label} from now on.`);
          return result;
        }),
      );
      // Anyone else reads what is printed here, such as an agent.
      if (!madeRecoveryCode || Option.isSome(flags.machine) || !(yield* userIsHere)) return;
      const { recoveryCode } = yield* withLiveRpc(flags, CLIENT, (client) =>
        rpc(client[WS_METHODS.threadBackupsRecoveryCode]({})),
      );
      yield* Console.log(
        `\nRecovery code: ${recoveryCode}\n\nKeep it in your password manager. Backups are encrypted, and a new machine cannot read them without it.`,
      );
    }),
  ),
);

/** Plans, asks when something is lost, then changes. */
const changeSettings = Effect.fn("cli.backup.changeSettings")(function* (
  tools: MachineTools,
  change: Readonly<Record<string, unknown>>,
  /** Handed over only once the rest is agreed, as each stands for one call. */
  secrets: Readonly<Record<string, Redacted.Redacted<string>>> = {},
) {
  const call = (args: Readonly<Record<string, unknown>>) =>
    tools.call("t3_backup_settings_update", args, ThreadBackupSettingsResult);
  const { confirmation } = yield* call({ ...change, dryRun: true });
  yield* tools.confirm(confirmation);
  const refs: Record<string, string> = {};
  for (const [name, secret] of Object.entries(secrets)) refs[name] = yield* tools.handOver(secret);
  const result = yield* call({ ...change, ...refs });
  for (const effect of result.effects) yield* Console.error(effect);
  return result;
});

const offCommand = Command.make("off", commonFlags).pipe(
  Command.withDescription("Stop backing threads up. What is saved stays on the storage device."),
  Command.withHandler((flags) =>
    withMachineTools(
      flags,
      CLIENT,
      Effect.fn("cli.backup.off")(function* (tools) {
        const { settings } = yield* changeSettings(tools, { deviceId: null });
        if (flags.json) return yield* printJson(settings);
        yield* Console.log("Thread backups are off.");
      }),
    ),
  ),
);

const formatFailed = (job: HistoryTransferJob) => [
  ...(job.failedThreadCount === 0
    ? []
    : [`Could not update ${count(job.failedThreadCount, "thread")}:`]),
  ...job.failedThreads.map(({ title, threadId, reason }) => `  ${title} (${threadId}): ${reason}`),
];

const onOffFlag = (name: string, description: string) =>
  Flag.Literals(name, ["on", "off"]).pipe(Flag.withDescription(description), Flag.optional);

const formatSettings = (settings: ThreadBackupSettings, status: ThreadBackupStatus | undefined) => [
  `Storage device: ${settings.deviceId === null ? "none, so nothing is backed up" : (status?.device?.label ?? settings.deviceId)}`,
  `Back up automatically: ${settings.automatic ? "on" : "off"}`,
  `Catch up from other machines: ${settings.catchUp ? "on" : "off"}`,
  `Versions to keep: ${settings.keepVersions}`,
  `Keep deleted threads for: ${count(settings.keepDeletedDays, "day")}`,
];

const BEHAVIOR_NAMES = { follow: "follow settings", on: "enabled", off: "disabled" };

const formatBehavior = ({ behavior, applies, decidedBy, daily }: ThreadBackupBehaviorHere) => [
  `Backup behavior: ${BEHAVIOR_NAMES[behavior]}`,
  ...(decidedBy === null
    ? []
    : [`Does as thread ${decidedBy}, which is set to: ${BEHAVIOR_NAMES[applies]}`]),
  `Backed up every day: ${daily ? "yes" : "no"}`,
];

const settingsCommand = Command.make("settings", {
  ...commonFlags,
  automatic: onOffFlag("automatic", "Back up once a day."),
  catchUp: onOffFlag("catch-up", "Catch up from other machines after each automatic backup."),
  keepVersions: Flag.Int("keep-versions").pipe(
    Flag.withDescription("How many versions of each thread to keep."),
    Flag.optional,
  ),
  keepDeletedDays: Flag.Int("keep-deleted-days").pipe(
    Flag.withDescription("How many days a thread can be restored after it is deleted."),
    Flag.optional,
  ),
  thread: Flag.String("thread").pipe(
    Flag.withDescription("Show this thread's own backup behavior instead, by thread id."),
    Flag.optional,
  ),
  behavior: Flag.Literals("behavior", ["follow", "on", "off"]).pipe(
    Flag.withDescription(
      "With --thread: back it up as the settings say, every day even when automatic backups are off, or not at all.",
    ),
    Flag.optional,
  ),
}).pipe(
  Command.withDescription("Show how threads are backed up, or one of them, or change it."),
  Command.withHandler((flags) =>
    withMachineTools(
      flags,
      CLIENT,
      Effect.fn("cli.backup.settings")(function* (tools) {
        const change = {
          ...Option.match(flags.automatic, {
            onNone: () => ({}),
            onSome: (value) => ({ automatic: value === "on" }),
          }),
          ...Option.match(flags.catchUp, {
            onNone: () => ({}),
            onSome: (value) => ({ catchUp: value === "on" }),
          }),
          ...Option.match(flags.keepVersions, {
            onNone: () => ({}),
            onSome: (keepVersions) => ({ keepVersions }),
          }),
          ...Option.match(flags.keepDeletedDays, {
            onNone: () => ({}),
            onSome: (keepDeletedDays) => ({ keepDeletedDays }),
          }),
        };
        if (Option.isSome(flags.thread)) {
          if (Object.keys(change).length > 0) {
            return yield* new LiveUsageError({
              detail: "With --thread, only --behavior can be changed. The rest is for all threads.",
            });
          }
          const threadId = flags.thread.value;
          const behavior = Option.isSome(flags.behavior)
            ? (yield* changeSettings(tools, {
                thread: { threadId, behavior: flags.behavior.value },
              })).thread
            : (yield* readOverview(tools, { threadId })).thread?.behavior;
          if (behavior == null) {
            return yield* new LiveRpcFailedError({
              detail:
                behavior === null
                  ? `There is no thread ${threadId} there.`
                  : "T3 Code there is too old to say how it backs this thread up. Update it first.",
            });
          }
          if (flags.json) return yield* printJson(behavior);
          for (const line of formatBehavior(behavior)) yield* Console.log(line);
          return;
        }
        if (Option.isSome(flags.behavior)) {
          return yield* new LiveUsageError({ detail: "--behavior needs --thread." });
        }
        if (Object.keys(change).length > 0) yield* changeSettings(tools, change);
        const { settings, status } = yield* readOverview(tools);
        if (settings === undefined) {
          return yield* new LiveRpcFailedError({
            detail: "T3 Code there is too old to say how it backs up. Update it first.",
          });
        }
        if (flags.json) return yield* printJson(settings);
        for (const line of formatSettings(settings, status)) yield* Console.log(line);
      }),
    ),
  ),
);

const catchUpCommand = Command.make("catch-up", {
  ...commonFlags,
  thread: threadFlag,
  dryRun: dryRunFlag,
}).pipe(
  Command.withDescription(
    "Add what other machines did to threads that are on this one too. Threads carried on in both places are left alone.",
  ),
  Command.withHandler((flags) =>
    withMachineTools(
      flags,
      CLIENT,
      Effect.fn("cli.backup.catchUp")(function* (tools) {
        const { behind, job: started } = yield* tools.call(
          "t3_backup_catch_up",
          {
            ...(flags.thread.length === 0 ? {} : { threadIds: flags.thread }),
            ...(flags.dryRun ? { dryRun: true } : {}),
          },
          ThreadBackupCatchUpResult,
        );
        if (behind !== undefined) {
          if (flags.json) return yield* printJson(behind);
          const updated = behind.threads.filter(({ leftAlone }) => leftAlone === null);
          yield* Console.log(
            `${count(behind.updated, "thread")} would be updated, ${behind.leftAlone} left alone.`,
          );
          for (const { title, threadId, machineLabel } of updated) {
            yield* Console.log(`  ${title} (${threadId}): newer on ${machineLabel}`);
          }
          const lines = formatBehind({
            behindThreadCount: behind.leftAlone,
            behindThreads: behind.threads.flatMap(({ title, threadId, leftAlone: reason }) =>
              reason === null ? [] : [{ title, threadId, reason }],
            ),
          });
          for (const line of lines) yield* Console.log(line);
          for (const { title, threadId, because } of behind.notBehind ?? []) {
            yield* Console.log(`  ${title ?? "Unknown thread"} (${threadId}): ${because}`);
          }
          if (behind.updated > 0) {
            yield* Console.log(
              "Any of them that were carried on here as well are left alone when it runs.",
            );
          }
          return;
        }
        const job = yield* followTransfer(tools, started!);
        if (flags.json) return yield* printJson(job);
        yield* Console.log(
          job.caughtUpThreads === 0
            ? "No threads needed updating."
            : `Updated ${count(job.caughtUpThreads, "thread")}.`,
        );
        for (const line of [...formatBehind(job), ...formatFailed(job)]) yield* Console.log(line);
      }),
    ),
  ),
);

const nowCommand = Command.make("now", {
  ...commonFlags,
  thread: threadFlag,
  project: projectFlag,
}).pipe(
  Command.withDescription("Back up what changed since the last backup."),
  Command.withHandler((flags) =>
    withMachineTools(
      flags,
      CLIENT,
      Effect.fn("cli.backup.now")(function* (tools) {
        const started = yield* tools.call("t3_backup_start", selectionOf(flags), ThreadBackupJob);
        const job = yield* follow(tools, started, ({ status }) => status.job, showBackup());
        if (job.status !== "completed") return yield* stopped(job.error);
        if (flags.json) return yield* printJson(job);
        yield* Console.log(
          `Backed up ${count(job.threadsDone, "changed thread")}, ${formatBytes(job.bytesSent)} sent.`,
        );
      }),
    ),
  ),
);

const readLibrary = (tools: MachineTools, args: Readonly<Record<string, unknown>>) =>
  tools.call("t3_backup_library", args, ThreadBackupLibrary);

/** One machine with backups on the device, by name or environment id. */
const findSaved = Effect.fn("cli.backup.findSaved")(function* (
  tools: MachineTools,
  wanted: string,
) {
  const { machines } = yield* readLibrary(tools, { limit: 1 });
  const matching = machines.filter(
    ({ label, environmentId }) => label === wanted || environmentId === wanted,
  );
  if (matching.length === 1) return matching[0]!;
  return yield* new LiveUsageError({
    detail: `No single machine matches '${wanted}'. There are backups from: ${machines.map(({ label, environmentId }) => `${label} (${environmentId})`).join(", ")}.`,
  });
});
const fromFlag = Flag.String("from").pipe(
  Flag.withDescription(
    "Only what this machine saved, by its name or environment id. Otherwise the newest copy from any.",
  ),
  Flag.optional,
);

const RELATIONS: Record<ThreadBackupDifference["relation"], string> = {
  same: "Both have the same.",
  "here-ahead": "This machine has more.",
  "there-ahead": "The saved copy has more.",
  diverged: "Each has something the other does not.",
};
const formatOnly = (
  where: string,
  { runs, messages, firstAt, lastAt }: ThreadBackupDifference["onlyHere"],
) =>
  firstAt === null || lastAt === null
    ? `Only ${where}: nothing`
    : `Only ${where}: ${count(runs, "turn")} and ${count(messages, "message")}, ${formatLocalMinute(firstAt)} to ${formatLocalMinute(lastAt)}`;

const FORK_STARTS: Record<ThreadBackupDifference["forks"][number]["startsFrom"], string> = {
  both: "",
  "only-here": ", from a turn only this machine has",
  "only-there": ", from a turn only the saved copy has",
  unknown: "",
};

const formatComparison = ({
  title,
  threadId,
  here,
  copies,
  comparedWith,
  difference,
}: ThreadBackupComparison) => [
  `${title} (${threadId})`,
  here === null
    ? "  Not on this machine"
    : `  Here: ${count(here.messages, "message")}${here.lastActivityAt === null ? "" : `, last active ${formatLocalMinute(here.lastActivityAt)}`}`,
  ...copies.map(
    (copy) =>
      `  Saved by ${copy.machineLabel} (${copy.machineId}): ${count(copy.messages, "message")}, as of ${formatLocalMinute(copy.savedAt)}${copy.sameAsHere ? ", same as here" : ""}${copy.deletedThere ? ", deleted there since" : ""}`,
  ),
  ...(difference === null
    ? []
    : [
        `Compared with the copy ${comparedWith.machineLabel} saved on ${formatLocalMinute(comparedWith.savedAt)}: ${RELATIONS[difference.relation]}`,
        difference.shared === null
          ? "  They have no turn in common."
          : `  Last in both: the turn of ${formatLocalMinute(difference.shared.lastRunAt)}`,
        `  ${formatOnly("here", difference.onlyHere)}`,
        `  ${formatOnly("there", difference.onlyThere)}`,
        ...difference.forks.map(
          (fork) =>
            `  Fork ${fork.on === "here" ? "here" : `on ${comparedWith.machineLabel}`}: ${fork.title} (${fork.threadId})${FORK_STARTS[fork.startsFrom]}`,
        ),
      ]),
];

const compareCommand = Command.make("compare", {
  ...commonFlags,
  thread: Argument.String("thread").pipe(Argument.withDescription("The thread, by id.")),
  from: Flag.String("from").pipe(
    Flag.withDescription(
      "The copy this machine saved, by its name or environment id. Otherwise the one that went furthest on another machine.",
    ),
    Flag.optional,
  ),
  version: Flag.String("version").pipe(
    Flag.withDescription("An earlier version, from `t3 backup list --thread`."),
    Flag.optional,
  ),
}).pipe(
  Command.withDescription(
    "Compare a thread here with a saved copy of it: what both have, and what only one of them has. Changes nothing.",
  ),
  Command.withHandler((flags) =>
    withMachineTools(
      flags,
      CLIENT,
      Effect.fn("cli.backup.compare")(function* (tools) {
        const args = {
          threadId: flags.thread,
          ...(Option.isSome(flags.from)
            ? { machineId: (yield* findSaved(tools, flags.from.value)).environmentId }
            : {}),
          ...(Option.isSome(flags.version) ? { versionId: flags.version.value } : {}),
        };
        const show = showProgress();
        // Each call waits for the download for a while, however slow it is.
        while (true) {
          const { comparison, stillDownloading } = yield* tools.call(
            "t3_backup_compare",
            args,
            ThreadBackupCompareResult,
          );
          if (comparison === undefined) {
            if (stillDownloading !== undefined) yield* show(stillDownloading);
            continue;
          }
          if (flags.json) return yield* printJson(comparison);
          for (const line of formatComparison(comparison)) yield* Console.log(line);
          return;
        }
      }),
    ),
  ),
);

const formatMachine = (machine: ThreadBackupMachine) =>
  `${machine.label}${machine.own ? " (this machine)" : ""}  ${machine.environmentId}  ${count(machine.threads, "thread")}, ${formatBytes(machine.bytes)}, last ${formatLocalMinute(machine.lastBackupAt)}`;

const LISTED = 50;

const listCommand = Command.make("list", {
  ...commonFlags,
  from: fromFlag,
  search: Flag.String("search").pipe(
    Flag.withDescription("Only threads with this in their title or project."),
    Flag.optional,
  ),
  thread: Flag.String("thread").pipe(
    Flag.withDescription("The saved versions of this thread, by thread id."),
    Flag.optional,
  ),
}).pipe(
  Command.withDescription(
    "List what is backed up: machines and threads, or one thread's versions.",
  ),
  Command.withHandler((flags) =>
    withMachineTools(
      flags,
      CLIENT,
      Effect.fn("cli.backup.list")(function* (tools) {
        if (Option.isSome(flags.thread)) {
          const { thread } = yield* readOverview(tools, { threadId: flags.thread.value });
          if (flags.json) return yield* printJson(thread);
          if (thread === undefined || thread.versions.length === 0) {
            return yield* Console.log("This thread has no backup.");
          }
          yield* Console.log(thread.title ?? flags.thread.value);
          for (const version of thread.versions) {
            yield* Console.log(
              `  ${formatLocalMinute(version.updatedAt)}  ${count(version.messages, "message")}  ${version.machineLabel}  ${version.id}`,
            );
          }
          return;
        }
        const library = yield* readLibrary(tools, {
          limit: LISTED,
          ...(Option.isNone(flags.from)
            ? {}
            : { machineId: (yield* findSaved(tools, flags.from.value)).environmentId }),
          ...(Option.isNone(flags.search) ? {} : { search: flags.search.value }),
        });
        if (flags.json) return yield* printJson(library);
        for (const machine of library.machines) yield* Console.log(formatMachine(machine));
        yield* Console.log("");
        for (const thread of library.threads) {
          yield* Console.log(
            `${thread.threadId}  ${formatLocalMinute(thread.updatedAt)}  ${thread.title}`,
          );
        }
        if (library.total > library.threads.length) {
          yield* Console.log(
            `and ${library.total - library.threads.length} more. Narrow it with --search or --from.`,
          );
        }
      }),
    ),
  ),
);

const restoreCommand = Command.make("restore", {
  ...commonFlags,
  from: fromFlag,
  thread: threadFlag,
  project: projectFlag,
  version: Flag.String("version").pipe(
    Flag.withDescription(
      "An earlier version, by its id from `t3 backup list --thread`. With --as-new or --replace.",
    ),
    Flag.optional,
  ),
  asNew: Flag.Boolean("as-new").pipe(
    Flag.withDescription("Add the threads as new ones, next to those that are here."),
    Flag.withDefault(false),
  ),
  replace: Flag.Boolean("replace").pipe(
    Flag.withDescription(
      "Put one thread back as it was saved, over the one here. That one is backed up first.",
    ),
    Flag.withDefault(false),
  ),
  dryRun: dryRunFlag,
}).pipe(
  Command.withDescription(
    "Add backed-up threads that are missing here, and bring the others up to date. Threads carried on here are left alone, so it is safe to run again.",
  ),
  Command.withHandler((flags) =>
    withMachineTools(
      flags,
      CLIENT,
      Effect.fn("cli.backup.restore")(function* (tools) {
        if (flags.asNew && flags.replace) {
          return yield* new LiveUsageError({ detail: "Choose --as-new or --replace, not both." });
        }
        if (Option.isSome(flags.version) && !flags.asNew && !flags.replace) {
          return yield* new LiveUsageError({
            detail:
              "Add --as-new to restore it as a new thread, or --replace to put it over this one.",
          });
        }
        const { preview, exact, effects, job } = yield* tools.call(
          "t3_backup_restore",
          {
            ...selectionOf(flags),
            dryRun: flags.dryRun,
            mode: flags.asNew ? "copy" : flags.replace ? "replace" : "merge",
            ...(Option.isNone(flags.version) ? {} : { versionId: flags.version.value }),
            ...(Option.isNone(flags.from)
              ? {}
              : { machineId: (yield* findSaved(tools, flags.from.value)).environmentId }),
          },
          ThreadBackupRestoreResult,
        );
        if (job === undefined) {
          if (flags.json) return yield* printJson(preview ?? { ...exact, effects });
          for (const line of preview === undefined ? [] : formatPreview(preview)) {
            yield* Console.log(line);
          }
          for (const { title, version } of exact?.threads ?? []) {
            yield* Console.log(
              `${title}: as on ${version.machineLabel}, ${formatLocalMinute(version.updatedAt)}, ${count(version.messages, "message")}`,
            );
          }
          for (const line of effects ?? []) yield* Console.log(line);
          return;
        }
        const done = yield* followTransfer(tools, job);
        if (flags.json) return yield* printJson(done);
        for (const line of formatImported(done)) yield* Console.log(line);
      }),
    ),
  ),
);

const deleteCommand = Command.make("delete", {
  ...commonFlags,
  saved: Argument.String("saved-machine").pipe(
    Argument.withDescription("Whose backups, by name or environment id from `t3 backup list`."),
  ),
  dryRun: dryRunFlag,
}).pipe(
  Command.withDescription(
    "Delete everything one machine has backed up, after asking you. It cannot be undone.",
  ),
  Command.withHandler((flags) =>
    withMachineTools(
      flags,
      CLIENT,
      Effect.fn("cli.backup.delete")(function* (tools) {
        const { environmentId: machineId } = yield* findSaved(tools, flags.saved);
        const call = (dryRun: boolean) =>
          tools.call("t3_backup_delete", { machineId, dryRun }, ThreadBackupDeleteResult);
        const { preview, confirmation } = yield* call(true);
        if (flags.dryRun) {
          if (flags.json) return yield* printJson(preview);
          return yield* Console.log(preview.refusal ?? confirmation?.question ?? "");
        }
        yield* tools.confirm(confirmation);
        yield* call(false);
        if (flags.json) return yield* printJson(preview);
        yield* Console.log(`Deleted the backups of ${preview.label}.`);
      }),
    ),
  ),
);

const threadsArgument = Argument.String("thread").pipe(
  Argument.withDescription("A thread id. Repeatable."),
  Argument.atLeast(1),
);

const makeMoveCommand = <const Name extends string>(
  name: Name,
  to: "device" | "here",
  description: string,
) =>
  Command.make(name, { ...commonFlags, threads: threadsArgument }).pipe(
    Command.withDescription(description),
    Command.withHandler((flags) =>
      withMachineTools(
        flags,
        CLIENT,
        Effect.fn(`cli.backup.${name}`)(function* (tools) {
          const threadIds = flags.threads.map((id) => ThreadId.make(id));
          const started = yield* tools.call("t3_thread_store", { threadIds, to }, ThreadBackupJob);
          const job = yield* follow(tools, started, ({ status }) => status.job, showBackup());
          if (job.status !== "completed") return yield* stopped(job.error);
          if (flags.json) return yield* printJson(job);
          const destination =
            to === "device"
              ? "the storage device"
              : Option.getOrElse(flags.machine, () => "this machine");
          yield* Console.log(`Moved ${count(threadIds.length, "thread")} to ${destination}.`);
        }),
      ),
    ),
  );

const storeCommand = makeMoveCommand(
  "store",
  "device",
  "Move threads to the storage device. Their conversation stays readable; the steps agents took move there.",
);

const bringBackCommand = makeMoveCommand(
  "bring-back",
  "here",
  "Move threads from the storage device to this machine, or to the one in --machine.",
);

export const backupCommand = Command.make("backup").pipe(
  Command.withDescription("Back threads up to a storage device, and restore or move them."),
  Command.withSubcommands([
    setupCommand,
    statusCommand,
    nowCommand,
    settingsCommand,
    catchUpCommand,
    compareCommand,
    listCommand,
    restoreCommand,
    deleteCommand,
    offCommand,
    storeCommand,
    bringBackCommand,
  ]),
);
