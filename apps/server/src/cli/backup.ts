import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import type { ThreadBackupJob, ThreadBackupStatus } from "@t3tools/contracts/threadBackup";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";
import * as Argument from "effect/cli/Argument";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";

import {
  count,
  dryRunFlag,
  followImport,
  formatImported,
  formatPreview,
  IMPORT_SESSION_TTL,
} from "./history.ts";
import {
  formatLocalMinute,
  jsonFlag,
  type LiveRpcClient,
  LiveRpcFailedError,
  LiveUsageError,
  liveLocationFlags,
  matchId,
  printJson,
  rpc,
  withLiveRpc,
} from "./liveRpc.ts";
import { readSecretFlag } from "./stdinSecret.ts";

const CLIENT = "t3 backup cli";
const LONG = { ttl: IMPORT_SESSION_TTL };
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

const readStatus = (client: LiveRpcClient) =>
  rpc(client[WS_METHODS.threadBackupsSubscribe]({}).pipe(Stream.runHead)).pipe(
    Effect.flatMap(
      Option.match({
        onNone: () =>
          Effect.fail(
            new LiveRpcFailedError({ detail: "The server did not say how backups are." }),
          ),
        onSome: Effect.succeed,
      }),
    ),
  );

/** Shows how a backup or a move gets on until it is over. Ctrl-C stops it too. */
const followJob = Effect.fn("cli.backup.followJob")(function* (
  client: LiveRpcClient,
  started: ThreadBackupJob,
) {
  let shown = 0;
  const last = yield* rpc(
    client[WS_METHODS.threadBackupsSubscribe]({}).pipe(
      Stream.map(({ job }) => job),
      Stream.filter((job) => job?.id === started.id),
      Stream.tap((job) => {
        if (job?.status !== "running" || job.threadsDone < shown + 100) return Effect.void;
        shown = job.threadsDone;
        return Console.error(
          `${job.threadsDone}/${job.threadsTotal} threads, ${formatBytes(job.bytesSent)} sent`,
        );
      }),
      Stream.filter((job) => job?.status !== "running"),
      Stream.runHead,
    ),
  ).pipe(Effect.onInterrupt(() => client[WS_METHODS.threadBackupsCancel]({}).pipe(Effect.ignore)));
  const job = Option.getOrUndefined(last);
  if (job?.status === "completed") return job;
  return yield* new LiveRpcFailedError({
    detail: job?.error ?? "It was stopped before it finished.",
  });
});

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
    ...(status.job?.status === "running"
      ? [`Running now: ${status.job.threadsDone}/${status.job.threadsTotal} threads.`]
      : []),
  ];
};

const statusCommand = Command.make("status", { ...liveLocationFlags, json: jsonFlag }).pipe(
  Command.withDescription("Say when threads were last backed up, and what went wrong."),
  Command.withHandler((flags) =>
    withLiveRpc(
      flags,
      CLIENT,
      Effect.fn("cli.backup.status")(function* (client) {
        const status = yield* readStatus(client);
        if (flags.json) return yield* printJson(status);
        for (const line of formatStatus(status)) yield* Console.log(line);
      }),
    ),
  ),
);

const setupCommand = Command.make("setup", {
  ...liveLocationFlags,
  device: Argument.String("device").pipe(
    Argument.withDescription("The storage device, by name or id. Add one in Settings first."),
  ),
  recoveryCode: Flag.String("recovery-code").pipe(
    Flag.withDescription(
      "The code saved when backups there were first set up. Use - to read it from stdin.",
    ),
    Flag.optional,
  ),
}).pipe(
  Command.withDescription(
    "Back this machine's threads up to a storage device, or use the backups already there.",
  ),
  Command.withHandler((flags) =>
    withLiveRpc(
      flags,
      CLIENT,
      Effect.fn("cli.backup.setup")(function* (client) {
        const { devices } = yield* rpc(client[WS_METHODS.storageDevicesList]({}));
        const named = devices.filter(({ label }) => label === flags.device);
        const found =
          named.length === 1
            ? { type: "found" as const, item: named[0]! }
            : matchId(devices, ({ id }) => id, flags.device);
        if (found.type !== "found") {
          return yield* new LiveUsageError({
            detail:
              devices.length === 0
                ? "There are no storage devices yet. Add one in Settings → Connections."
                : `No single storage device matches '${flags.device}'. There are: ${devices.map(({ label, id }) => `${label} (${id})`).join(", ")}.`,
          });
        }
        const code = Option.isNone(flags.recoveryCode)
          ? undefined
          : yield* readSecretFlag(flags.recoveryCode.value, "Paste the recovery code:");
        const { newRecoveryCode } = yield* rpc(
          client[WS_METHODS.threadBackupsSetUp]({
            deviceId: found.item.id,
            ...(code === undefined ? {} : { recoveryCode: Redacted.make(code) }),
          }),
        );
        yield* Console.log(
          `Threads are backed up to ${found.item.label} from now on. The first backup starts by itself in a few minutes, or with \`t3 backup now\`.`,
        );
        if (newRecoveryCode === null) return;
        yield* Console.log(
          `\nRecovery code: ${newRecoveryCode}\n\nKeep it in your password manager. Backups are encrypted, and a new machine cannot read them without it.`,
        );
      }),
    ),
  ),
);

const nowCommand = Command.make("now", {
  ...liveLocationFlags,
  thread: threadFlag,
  project: projectFlag,
  json: jsonFlag,
}).pipe(
  Command.withDescription("Back up what changed since the last backup."),
  Command.withHandler((flags) =>
    withLiveRpc(
      flags,
      CLIENT,
      Effect.fn("cli.backup.now")(function* (client) {
        const started = yield* rpc(client[WS_METHODS.threadBackupsStart](selectionOf(flags)));
        const job = yield* followJob(client, started);
        if (flags.json) return yield* printJson(job);
        yield* Console.log(
          `Backed up ${count(job.threadsDone, "changed thread")}, ${formatBytes(job.bytesSent)} sent.`,
        );
      }),
      LONG,
    ),
  ),
);

const restoreCommand = Command.make("restore", {
  ...liveLocationFlags,
  from: Flag.String("from").pipe(
    Flag.withDescription(
      "Only what this machine saved, by its name or environment id. Otherwise the newest copy from any.",
    ),
    Flag.optional,
  ),
  thread: threadFlag,
  project: projectFlag,
  dryRun: dryRunFlag,
  json: jsonFlag,
}).pipe(
  Command.withDescription(
    "Add backed-up threads that are missing here, and bring the others up to date. Threads carried on here are left alone, so it is safe to run again.",
  ),
  Command.withHandler((flags) =>
    withLiveRpc(
      flags,
      CLIENT,
      Effect.fn("cli.backup.restore")(function* (client) {
        const input: Parameters<
          (typeof client)[typeof WS_METHODS.threadBackupsPreviewRestore]
        >[0] & {} = { ...selectionOf(flags) };
        if (Option.isSome(flags.from)) {
          const wanted = flags.from.value;
          const { machines } = yield* rpc(
            client[WS_METHODS.threadBackupsLibrary]({ limit: 1, refresh: true }),
          );
          const matching = machines.filter(
            ({ label, environmentId }) => label === wanted || environmentId === wanted,
          );
          if (matching.length !== 1) {
            return yield* new LiveUsageError({
              detail: `No single machine matches '${wanted}'. There are backups from: ${machines.map(({ label, environmentId }) => `${label} (${environmentId})`).join(", ")}.`,
            });
          }
          Object.assign(input, { environmentId: matching[0]!.environmentId });
        }
        if (flags.dryRun) {
          const preview = yield* rpc(client[WS_METHODS.threadBackupsPreviewRestore](input));
          if (flags.json) return yield* printJson(preview);
          for (const line of formatPreview(preview)) yield* Console.log(line);
          return;
        }
        const job = yield* followImport(
          client,
          yield* rpc(client[WS_METHODS.threadBackupsRestore]({ ...input, mode: "merge" })),
        );
        if (flags.json) return yield* printJson(job);
        for (const line of formatImported(job)) yield* Console.log(line);
      }),
      LONG,
    ),
  ),
);

const threadsArgument = Argument.String("thread").pipe(
  Argument.withDescription("A thread id. Repeatable."),
  Argument.atLeast(1),
);

const storeCommand = Command.make("store", {
  ...liveLocationFlags,
  threads: threadsArgument,
}).pipe(
  Command.withDescription(
    "Move threads to the storage device. Their conversation stays readable here; the steps agents took move there.",
  ),
  Command.withHandler((flags) =>
    withLiveRpc(
      flags,
      CLIENT,
      Effect.fn("cli.backup.store")(function* (client) {
        const threadIds = flags.threads.map((id) => ThreadId.make(id));
        const started = yield* rpc(client[WS_METHODS.threadBackupsStoreThreads]({ threadIds }));
        yield* followJob(client, started);
        yield* Console.log(`Moved ${count(threadIds.length, "thread")} to the storage device.`);
      }),
      LONG,
    ),
  ),
);

const bringBackCommand = Command.make("bring-back", {
  ...liveLocationFlags,
  threads: threadsArgument,
}).pipe(
  Command.withDescription("Move threads from the storage device to this machine."),
  Command.withHandler((flags) =>
    withLiveRpc(
      flags,
      CLIENT,
      Effect.fn("cli.backup.bringBack")(function* (client) {
        const threadIds = flags.threads.map((id) => ThreadId.make(id));
        const started = yield* rpc(client[WS_METHODS.threadBackupsBringBackThreads]({ threadIds }));
        yield* followJob(client, started);
        yield* Console.log(`Moved ${count(threadIds.length, "thread")} to this machine.`);
      }),
      LONG,
    ),
  ),
);

export const backupCommand = Command.make("backup").pipe(
  Command.withDescription("Back threads up to a storage device, and restore or move them."),
  Command.withSubcommands([
    setupCommand,
    statusCommand,
    nowCommand,
    restoreCommand,
    storeCommand,
    bringBackCommand,
  ]),
);
