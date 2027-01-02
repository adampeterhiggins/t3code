import {
  OrchestratorMcpEnvironmentTarget,
  OrchestratorMcpFailure,
} from "@t3tools/contracts/orchestratorMcp";
import {
  ThreadBackupJob,
  ThreadBackupLibrary,
  ThreadBackupMoveInput,
} from "@t3tools/contracts/threadBackup";
import {
  ThreadBackupBrowseInput,
  ThreadBackupCatchUpInput,
  ThreadBackupCatchUpResult,
  ThreadBackupCompareInput,
  ThreadBackupCompareResult,
  ThreadBackupDeleteInput,
  ThreadBackupDeleteResult,
  ThreadBackupOverview,
  ThreadBackupRestoreResult,
  ThreadBackupRestoreToolInput,
  ThreadBackupSettingsInput,
  ThreadBackupSettingsResult,
  ThreadBackupStatusInput,
  ThreadBackupToolStartInput,
} from "@t3tools/contracts/threadBackupTools";
import * as Schema from "effect/Schema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";
import * as SecureRandom from "effect/crypto/SecureRandom";

import * as HistoryTransfer from "../../../historyTransfer/HistoryTransfer.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as SecretRequests from "../../../secrets/SecretRequests.ts";
import * as ThreadBackups from "../../../threadBackups/ThreadBackups.ts";
import * as BackupNotices from "../../BackupNotices.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    ThreadBackups.ThreadBackups,
    BackupNotices.BackupNotices,
    HistoryTransfer.HistoryTransfer,
    SecretRequests.SecretRequests,
    SecureRandom.SecureRandom,
  ],
};

const BackupStartTool = Tool.make("t3_backup_start", {
  ...shared,
  description:
    "Back up T3 Code threads to the storage device (such as a NAS) chosen for it. Only when the user asks. Omit `threadIds` and `projectIds` for everything that changed. Runs in the background; check `t3_backup_status`. Live full-access or default caller thread only.",
  parameters: ThreadBackupToolStartInput,
  success: ThreadBackupJob,
}).annotate(Tool.Destructive, false);

const BackupStatusTool = Tool.make("t3_backup_status", {
  ...shared,
  description:
    "Read the backup settings, when threads were last backed up, where to, and the running or last backup, move (`status.job`), restore or catch-up (`transfer`). Its `progress` says the step, the amount done, `secondsSinceMoved` and the `state`: `moving`, however slowly; `quiet`, connected but nothing moved for a minute; or `reconnecting`, which carries on by itself until `givesUpAt`. Only a `failed` status is a failure. Use this instead of looking at processes, connections or files. `threadId` adds that thread's saved versions and backup behavior. `wait: true` answers once nothing runs, or after 30 seconds. For longer, `notifyOnCompletion: true` and end your turn: you get one message when it ends or fails, unless `willNotify` is false, as nothing runs anymore. `cancel: true` stops what is running; what is finished stays.",
  parameters: ThreadBackupStatusInput,
  success: ThreadBackupOverview,
}).annotate(Tool.Destructive, false);

const BackupCatchUpTool = Tool.make("t3_backup_catch_up", {
  ...shared,
  description:
    "Add what other machines did to threads that are on this one too, from the storage device. Only when the user asks. `threadIds` for only the ones they named. `dryRun: true` lists the threads that are behind, and in `notBehind` why a named one has nothing to add. Threads carried on in both places stay as they are, and often only the run itself can tell. Runs in the background: report `transfer` from `t3_backup_status` with `wait: true`, as `caughtUpThreads` updated and `behindThreads` left alone.",
  parameters: ThreadBackupCatchUpInput,
  success: ThreadBackupCatchUpResult,
}).annotate(Tool.Destructive, false);

const BackupCompareTool = Tool.make("t3_backup_compare", {
  ...shared,
  description:
    "Compare a thread's copy on this machine with the one another machine saved to the storage device: the last run both have, what only `onlyHere` or only `onlyThere` has, and forks of it. Changes nothing. `copies` lists every machine's newest copy; `savedAt` says how old it is, and later work there is not in it. `machineId` or `versionId` picks another copy. `stillDownloading`: call it again the same way to keep waiting, which a slow connection can need.",
  parameters: ThreadBackupCompareInput,
  success: ThreadBackupCompareResult,
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

const BackupSettingsTool = Tool.make("t3_backup_settings_update", {
  ...shared,
  description:
    "Change how a machine backs up its threads, only as the user asked. `deviceId` from `t3_storage_devices_read` turns backups on or switches device; null turns them off. Backups another machine started there need their recovery code: call `request_secret` and pass its `secretRef` as `recoveryCodeRef`, never the code. `thread` changes only that thread: `off` leaves it out, `on` backs it up daily even when `automatic` is off. T3 Code asks the user itself before anything is lost. Tell them every entry of `effects`.",
  parameters: ThreadBackupSettingsInput,
  success: ThreadBackupSettingsResult,
}).annotate(Tool.Destructive, true);

const BackupLibraryTool = Tool.make("t3_backup_library", {
  ...shared,
  description:
    "Browse the backups on the storage device: every machine with backups there, and their threads, newest first. Earlier versions of one thread: `t3_backup_status` with `threadId`.",
  parameters: ThreadBackupBrowseInput,
  success: ThreadBackupLibrary,
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

const BackupRestoreTool = Tool.make("t3_backup_restore", {
  ...shared,
  description:
    "Restore threads from the storage device. Only when the user asks for that restore. Show them `dryRun: true` first. `mode`: `merge` (default) adds missing threads and updates ones not carried on here; `copy` adds the named threads as new ones; `replace` puts one thread back as it was saved, over the one here. An earlier version: one `threadIds` entry, its `versionId`, and `copy` or `replace`. Runs in the background; check `t3_backup_status`.",
  parameters: ThreadBackupRestoreToolInput,
  success: ThreadBackupRestoreResult,
}).annotate(Tool.Destructive, true);

const BackupDeleteTool = Tool.make("t3_backup_delete", {
  ...shared,
  description:
    "Delete everything one machine has backed up. Cannot be undone. Only when the user asks for exactly this, never to clean up. Tell them what `dryRun: true` returns first, above all which threads are in `onlyCopies`: those are lost for good. T3 Code then asks them to confirm.",
  parameters: ThreadBackupDeleteInput,
  success: ThreadBackupDeleteResult,
}).annotate(Tool.Destructive, true);

const ThreadStoreTool = Tool.make("t3_thread_store", {
  ...shared,
  description:
    'Move threads from this machine to the backup storage device, such as a NAS, to free space here, or with `to: "here"` from there to this machine. With `environmentId`, "here" is that machine. Only when the user asks. A stored thread stays readable but cannot run until it is moved back. For another computer, use `t3_thread_handoff`. Runs in the background; check `t3_backup_status`. Live full-access or default caller thread only.',
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    threadIds: ThreadBackupMoveInput.fields.threadIds,
    to: Schema.Literals(["device", "here"]),
  }),
  success: ThreadBackupJob,
}).annotate(Tool.Destructive, false);

export const BackupToolkit = Toolkit.make(
  BackupStartTool,
  BackupStatusTool,
  BackupCatchUpTool,
  BackupCompareTool,
  BackupSettingsTool,
  BackupLibraryTool,
  BackupRestoreTool,
  BackupDeleteTool,
  ThreadStoreTool,
);
