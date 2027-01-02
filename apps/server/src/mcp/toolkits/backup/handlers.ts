import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import type { ThreadBackupError, ThreadBackupRestoreInput } from "@t3tools/contracts/threadBackup";
import type {
  ThreadBackupDeletePreview,
  ThreadBackupOverview,
  ThreadBackupSettingsInput,
  ThreadBackupSettingsResult,
  ThreadBackupStatusInput,
} from "@t3tools/contracts/threadBackupTools";
import type { HistoryTransferError } from "@t3tools/contracts/historyTransfer";
import type { TransferProgress } from "@t3tools/contracts/transferProgress";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";

import * as HistoryTransfer from "../../../historyTransfer/HistoryTransfer.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ThreadBackups from "../../../threadBackups/ThreadBackups.ts";
import * as BackupNotices from "../../BackupNotices.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as UserConfirmations from "../../UserConfirmations.ts";
import { dispatchFailure, newCommandId } from "../../threadAccess.ts";
import * as userSecrets from "../../userSecrets.ts";
import { BackupToolkit } from "./tools.ts";

const CODE_PARAM = "recoveryCodeRef";

const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });

const codeNeeded = invalid(
  "Backups there were started with a recovery code. Call `request_secret` for it, without `delivery`, and pass its `secretRef` as `recoveryCodeRef`. Never ask for the code in chat.",
);

const refused = (error: ThreadBackupError | HistoryTransferError) => {
  if (error._tag === "HistoryTransferError") return invalid(error.detail);
  if (error.reason === "needs-code") return codeNeeded;
  if (error.reason === "wrong-code") return invalid("That code doesn't open these backups.");
  return new OrchestratorMcpFailure({
    code:
      error.reason === "failed" || error.reason === "device"
        ? "orchestration_error"
        : "invalid_request",
    message: error.detail,
  });
};

const settingsNow = Effect.flatMap(ThreadBackups.ThreadBackups, (backups) =>
  backups.settings.pipe(Effect.mapError(refused)),
);

/** Counted by the machine that runs the job, whose clock the time is from. */
const withAge = <Job extends { readonly status: string; readonly progress?: TransferProgress }>(
  job: Job | null,
  nowMs: number,
): Job | null =>
  job?.progress === undefined || job.status !== "running"
    ? job
    : {
        ...job,
        progress: {
          ...job.progress,
          secondsSinceMoved: Math.max(
            0,
            Math.round((nowMs - Date.parse(job.progress.lastMovedAt)) / 1000),
          ),
        },
      };

/** What runs for backups now: a backup or a move, and a restore or a catch-up. */
const readRunning = Effect.gen(function* () {
  const backups = yield* ThreadBackups.ThreadBackups;
  const now = yield* Clock.currentTimeMillis;
  const current = yield* backups.status;
  const status = { ...current, job: withAge(current.job, now) };
  const transfer = withAge(yield* backups.transfer, now);
  return {
    status,
    transfer,
    isBackingUp: status.job?.status === "running",
    isTransferring: transfer?.status === "running",
  };
});

const WAIT = Duration.seconds(30);
const waitUntilDone = readRunning.pipe(
  Effect.repeat({
    until: ({ isBackingUp, isTransferring }) => !isBackingUp && !isTransferring,
    schedule: Schedule.spaced("500 millis"),
  }),
  Effect.timeoutOption(WAIT),
);

const requireIdle = Effect.flatMap(readRunning, ({ isBackingUp, isTransferring }) =>
  isBackingUp || isTransferring
    ? Effect.fail(
        invalid(
          `${isBackingUp ? "A backup or a move" : "A restore or a catch-up"} is running. Try again once it is done.`,
        ),
      )
    : Effect.void,
);

const counted = (count: number, one: string, many = `${one}s`) =>
  `${count} ${count === 1 ? one : many}`;

const NAMED_IN_QUESTION = 5;
/** On one line, so a title cannot pass for another part of the question. */
const quoted = (title: string) => {
  const line = title.replace(/[\s\p{Cc}]+/gu, " ").trim();
  return `“${line.length > 80 ? `${line.slice(0, 79)}…` : line}”`;
};

const onlyCopyWarning = ({ onlyCopies, onlyCopyCount }: ThreadBackupDeletePreview) => {
  const names = onlyCopies.slice(0, NAMED_IN_QUESTION).map(({ title }) => quoted(title));
  const more = onlyCopyCount - names.length;
  return [
    `WARNING: no other copy was found of ${counted(onlyCopyCount, "thread")}. Unless another machine still has ${onlyCopyCount === 1 ? "it, it is" : "them, they are"} gone for good. To keep ${onlyCopyCount === 1 ? "it" : "them"}, restore first.`,
    ...names.map((name) => `- ${name}`),
    ...(more > 0 ? [`- and ${more} more`] : []),
  ];
};

const deleteQuestion = (preview: ThreadBackupDeletePreview) =>
  [
    `Delete all backups of ${preview.label} from ${preview.device}?`,
    ...(preview.onlyCopyCount === 0 ? [] : onlyCopyWarning(preview)),
    `This deletes ${counted(preview.threads, "thread")} in ${counted(preview.versions, "saved version")}, and cannot be undone.`,
    ...(preview.deletedThreads === 0
      ? []
      : [
          `${counted(preview.deletedThreads, "thread")} deleted on ${preview.label} can no longer be restored.`,
        ]),
    ...(preview.unmatchedCount === 0
      ? []
      : [
          `${counted(preview.unmatchedCount, "thread")} may have messages here that no other copy has.`,
        ]),
    ...preview.reliedOnBy.map(
      ({ label, threads }) =>
        `${label} has no backup of ${counted(threads, "thread")} until its next one.`,
    ),
    "What agents did in older threads, such as commands and edits, may be kept only here.",
  ].join("\n");

/** The "Backup behavior" of a thread's menu. It deletes nothing saved, so the user is not asked. */
const changeThread = Effect.fn("mcp.backup.changeThread")(function* <E, R>(
  { threadId, behavior }: NonNullable<ThreadBackupSettingsInput["thread"]>,
  dryRun: boolean,
  check: Effect.Effect<unknown, E, R>,
) {
  const backups = yield* ThreadBackups.ThreadBackups;
  const backup = behavior === "follow" ? null : behavior;
  const planned = yield* backups.behavior(threadId, backup).pipe(Effect.mapError(refused));
  if (!dryRun) {
    yield* check;
    const threads = yield* ThreadManagementService.ThreadManagementService;
    yield* threads
      .dispatch({ type: "thread.backup.set", commandId: yield* newCommandId(), threadId, backup })
      .pipe(Effect.mapError(dispatchFailure));
  }
  const settings = yield* settingsNow;
  return {
    settings,
    thread: dryRun ? planned : yield* backups.behavior(threadId).pipe(Effect.mapError(refused)),
    effects: [
      ...(planned.applies === "off"
        ? [
            "It is left out of backups from now on, unless this thread itself is chosen to be backed up. The versions already saved stay.",
          ]
        : []),
      ...(settings.deviceId === null
        ? [
            "Thread backups are off on the machine this thread is on, so nothing is backed up until they are on.",
          ]
        : []),
    ],
    confirmation: null,
    needsRecoveryCode: false,
    madeRecoveryCode: false,
    changed: !dryRun,
  } satisfies ThreadBackupSettingsResult;
});

const readStatus = Effect.fn("mcp.backup.readStatus")(function* ({
  cancel,
  threadId,
  wait,
}: Omit<typeof ThreadBackupStatusInput.Type, "notifyOnCompletion" | "environmentId">) {
  const backups = yield* ThreadBackups.ThreadBackups;
  if (cancel === true) {
    yield* backups.cancel;
    const transfers = yield* HistoryTransfer.HistoryTransfer;
    if ((yield* readRunning).isTransferring) yield* transfers.cancel;
  }
  if (wait === true) yield* waitUntilDone;
  const { status, transfer } = yield* readRunning;
  const overview = { status, settings: yield* settingsNow, transfer };
  if (threadId === undefined) return overview;
  const thread = yield* backups.thread(threadId, true).pipe(
    Effect.catchIf(
      (error) => error.reason === "device",
      () => backups.thread(threadId, false),
    ),
    Effect.mapError(refused),
  );
  const behavior = yield* backups.behavior(threadId).pipe(
    Effect.catchIf(
      (error) => error.reason === "selection",
      () => Effect.succeed(null),
    ),
    Effect.mapError(refused),
  );
  return { ...overview, thread: { ...thread, behavior } };
});

/** Has the calling thread told once what runs now has ended. */
const notifyAfter = Effect.fn("mcp.backup.notifyAfter")(function* (
  asked: boolean | undefined,
  overview: ThreadBackupOverview,
  environmentId: EnvironmentId | null,
) {
  if (asked !== true) return overview;
  const { thread } = yield* McpInvocationContext.McpInvocationContext;
  const jobs = thread === undefined ? [] : BackupNotices.runningJobs(overview);
  if (thread !== undefined) {
    const notices = yield* BackupNotices.BackupNotices;
    yield* notices.watch(
      jobs.map((jobId) => ({ callerId: thread.threadId, environmentId, jobId })),
    );
  }
  return { ...overview, willNotify: jobs.length > 0 };
});

const newCodeNotice =
  "New backups were started, with a new recovery code. Without it nobody can open them if this machine is lost, so the user has to save it now. It is in Settings → Maintenance → Thread backups → Recovery code → Show… Agents cannot read it.";

export const layer = McpToolAccess.toLayer(BackupToolkit, {
  t3_backup_start: McpToolAccess.writesEnvironment(({ environmentId: _, ...input }) =>
    Effect.gen(function* () {
      const backups = yield* ThreadBackups.ThreadBackups;
      return yield* backups.start(input).pipe(Effect.mapError(refused));
    }),
  ),
  t3_backup_status: McpToolAccess.afterForwarding(
    McpToolAccess.beforeForwarding(
      McpToolAccess.writesEnvironment(({ notifyOnCompletion, ...input }) =>
        Effect.flatMap(readStatus(input), (overview) =>
          notifyAfter(notifyOnCompletion, overview, null),
        ),
      ),
      // The machine that asks is the one that tells, and an older one refuses what it does not know.
      () => Effect.succeed({ notifyOnCompletion: undefined }),
    ),
    ({ notifyOnCompletion }, environmentId, overview) =>
      notifyAfter(notifyOnCompletion, overview, environmentId),
  ),
  t3_backup_catch_up: McpToolAccess.writesEnvironment(({ dryRun, threadIds }) =>
    Effect.gen(function* () {
      const backups = yield* ThreadBackups.ThreadBackups;
      if (dryRun === true) {
        return { behind: yield* backups.behind(threadIds).pipe(Effect.mapError(refused)) };
      }
      yield* requireIdle;
      return { job: yield* backups.catchUp(threadIds).pipe(Effect.mapError(refused)) };
    }),
  ),
  t3_backup_compare: McpToolAccess.writesEnvironment(({ environmentId: _, ...input }) =>
    Effect.flatMap(ThreadBackups.ThreadBackups, (backups) =>
      backups.compare(input).pipe(Effect.mapError(refused)),
    ),
  ),
  t3_backup_settings_update: McpToolAccess.beforeForwarding(
    McpToolAccess.writesEnvironment(
      (
        {
          environmentId: _,
          dryRun,
          recoveryCodeRef,
          recoveryCode: sentCode,
          approved,
          deviceId,
          thread,
          ...fields
        },
        check,
      ) =>
        Effect.gen(function* () {
          if (thread !== undefined) {
            const others = [deviceId, recoveryCodeRef, sentCode, ...Object.values(fields)];
            if (others.some((value) => value !== undefined)) {
              return yield* invalid(
                "`thread` changes one thread, and the rest the whole machine. Nothing was changed. Make two calls.",
              );
            }
            return yield* changeThread(thread, dryRun === true, check);
          }
          const backups = yield* ThreadBackups.ThreadBackups;
          yield* userSecrets.check(CODE_PARAM, recoveryCodeRef, sentCode);
          const withCode = recoveryCodeRef !== undefined || sentCode !== undefined;
          // A code alone is for the device that is waiting for it.
          const device =
            deviceId === undefined && withCode ? (yield* settingsNow).deviceId : deviceId;
          if (device === null && withCode) {
            return yield* invalid("Name the `deviceId` whose backups the recovery code opens.");
          }
          const patch = { ...fields, ...(device === undefined ? {} : { deviceId: device }) };
          const makePlan = backups.planSettings(patch).pipe(
            Effect.mapError(refused),
            Effect.map((plan) => ({
              ...plan,
              needsCode: plan.needsCode && !withCode,
              confirmation:
                plan.question === null
                  ? null
                  : UserConfirmations.makeConfirmation(plan.question, patch),
            })),
          );
          const plan = yield* makePlan;
          const planned: ThreadBackupSettingsResult = {
            settings: plan.settings,
            effects: plan.effects,
            confirmation: plan.confirmation,
            needsRecoveryCode: plan.needsCode,
            madeRecoveryCode: false,
            changed: false,
          };
          if (dryRun === true) return planned;
          if (plan.needsCode) return yield* codeNeeded;
          yield* UserConfirmations.require(
            "backup-settings",
            plan.confirmation,
            approved,
            Effect.map(makePlan, ({ confirmation }) => confirmation),
          );
          yield* check;
          const recoveryCode = yield* userSecrets.read(CODE_PARAM, recoveryCodeRef, sentCode);
          const { settings, madeRecoveryCode } = yield* backups
            .changeSettings({ ...patch, ...(recoveryCode === undefined ? {} : { recoveryCode }) })
            .pipe(Effect.mapError(refused));
          return {
            settings,
            effects: madeRecoveryCode ? [newCodeNotice, ...plan.effects] : plan.effects,
            confirmation: null,
            needsRecoveryCode: false,
            madeRecoveryCode,
            changed: true,
          };
        }),
    ),
    (params, ask) =>
      Effect.gen(function* () {
        yield* userSecrets.check(CODE_PARAM, params.recoveryCodeRef, params.recoveryCode);
        if (params.dryRun === true) return {};
        const { confirmation, needsRecoveryCode } = yield* ask({ ...params, dryRun: true });
        if (needsRecoveryCode && params.recoveryCodeRef === undefined) return yield* codeNeeded;
        if (confirmation !== null) yield* UserConfirmations.ask("backup-settings", confirmation);
        return {
          approved: confirmation?.id,
          recoveryCode: yield* userSecrets.read(CODE_PARAM, params.recoveryCodeRef),
        };
      }),
  ),
  t3_backup_library: McpToolAccess.writesEnvironment(
    ({ environmentId: _, machineId, cursor, ...page }) =>
      Effect.gen(function* () {
        const backups = yield* ThreadBackups.ThreadBackups;
        return yield* backups
          .library({
            ...page,
            ...(machineId === undefined ? {} : { environmentId: machineId }),
            ...(cursor === undefined ? {} : { cursor }),
            // Later pages are of the same list.
            refresh: (cursor ?? 0) === 0,
          })
          .pipe(Effect.mapError(refused));
      }),
  ),
  t3_backup_restore: McpToolAccess.writesEnvironment(
    ({ environmentId: _, dryRun, machineId, mode, ...selection }) =>
      Effect.gen(function* () {
        const backups = yield* ThreadBackups.ThreadBackups;
        if (selection.versionId !== undefined && (mode ?? "merge") === "merge") {
          return yield* invalid(
            'A version is restored as a new thread or over the one here. Ask the user which, and pass `mode: "copy"` or `"replace"`.',
          );
        }
        const input: ThreadBackupRestoreInput = {
          ...selection,
          mode: mode ?? "merge",
          ...(machineId === undefined ? {} : { environmentId: machineId }),
        };
        if (!dryRun) {
          yield* requireIdle;
          return { job: yield* backups.restore(input).pipe(Effect.mapError(refused)) };
        }
        if (input.mode === "merge") {
          return { preview: yield* backups.previewRestore(input).pipe(Effect.mapError(refused)) };
        }
        const exact = yield* backups.previewExact(input).pipe(Effect.mapError(refused));
        if (input.mode === "copy") return { exact };
        const [thread] = exact.threads;
        const { keepVersions } = yield* settingsNow;
        const effects =
          thread === undefined || thread.here === "absent" || thread.here === "deleted"
            ? ["The thread is not here now, so nothing is replaced."]
            : [
                "The thread as it is here now is backed up first. If that fails, it is not replaced.",
                ...(keepVersions === 1
                  ? [
                      "Only one version of each thread is kept, so the next backup removes that copy.",
                    ]
                  : []),
              ];
        return { exact, effects };
      }),
  ),
  t3_backup_delete: McpToolAccess.beforeForwarding(
    McpToolAccess.writesEnvironment(({ machineId, dryRun, approved }, check) =>
      Effect.gen(function* () {
        const backups = yield* ThreadBackups.ThreadBackups;
        const preview = yield* backups.previewDelete(machineId).pipe(Effect.mapError(refused));
        const confirmation =
          preview.refusal === null ? { id: preview.id, question: deleteQuestion(preview) } : null;
        if (dryRun) return { preview, confirmation, deleted: false };
        if (confirmation === null) {
          return yield* invalid(`Nothing was deleted. ${preview.refusal}`);
        }
        yield* UserConfirmations.require("backup-delete", confirmation, approved);
        yield* check;
        yield* backups.deleteMachine(machineId, preview.id).pipe(Effect.mapError(refused));
        return { preview, confirmation: null, deleted: true };
      }),
    ),
    (params, ask) =>
      Effect.gen(function* () {
        if (params.dryRun) return {};
        const { confirmation, preview } = yield* ask({ ...params, dryRun: true });
        if (confirmation === null) {
          return yield* invalid(`Nothing was deleted. ${preview.refusal ?? ""}`);
        }
        yield* UserConfirmations.ask("backup-delete", confirmation);
        return { approved: confirmation.id };
      }),
  ),
  t3_thread_store: McpToolAccess.writesEnvironment(({ threadIds, to }) =>
    Effect.gen(function* () {
      const backups = yield* ThreadBackups.ThreadBackups;
      const move = to === "here" ? backups.bringBackThreads : backups.storeThreads;
      return yield* move(threadIds).pipe(Effect.mapError(refused));
    }),
  ),
});
