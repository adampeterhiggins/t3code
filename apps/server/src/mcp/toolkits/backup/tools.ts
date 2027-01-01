import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import {
  ThreadBackupDetail,
  ThreadBackupJob,
  ThreadBackupMoveInput,
  ThreadBackupStartInput,
  ThreadBackupStatus,
} from "@t3tools/contracts/threadBackup";
import * as Schema from "effect/Schema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ThreadBackups from "../../../threadBackups/ThreadBackups.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    ThreadBackups.ThreadBackups,
  ],
};

const BackupStartTool = Tool.make("t3_backup_start", {
  ...shared,
  description:
    "Back up T3 Code threads to the storage device (such as a NAS) chosen for it. Only when the user asks. Omit `threadIds` and `projectIds` for everything that changed. Runs in the background; check `t3_backup_status`. Live full-access or default caller thread only.",
  parameters: ThreadBackupStartInput,
  success: ThreadBackupJob,
}).annotate(Tool.Destructive, false);

const BackupStatusTool = Tool.make("t3_backup_status", {
  ...shared,
  description:
    "Read when threads were last backed up, where to, and the running or last backup or move. `threadId` adds that thread's saved versions. `cancel: true` stops what is running; the last finished backup stays.",
  parameters: Schema.Struct({
    threadId: Schema.optionalKey(ThreadId),
    cancel: Schema.optionalKey(Schema.Boolean),
  }),
  success: Schema.Struct({
    status: ThreadBackupStatus,
    thread: Schema.optionalKey(ThreadBackupDetail),
  }),
}).annotate(Tool.Destructive, false);

const ThreadStoreTool = Tool.make("t3_thread_store", {
  ...shared,
  description:
    'Move threads from this machine to the backup storage device, or with `to: "here"` from there to this machine. Only when the user asks. A stored thread stays readable but cannot run until it is moved back. For another computer, use `t3_thread_handoff`. Runs in the background; check `t3_backup_status`. Live full-access or default caller thread only.',
  parameters: Schema.Struct({
    threadIds: ThreadBackupMoveInput.fields.threadIds,
    to: Schema.Literals(["device", "here"]),
  }),
  success: ThreadBackupJob,
}).annotate(Tool.Destructive, false);

export const BackupToolkit = Toolkit.make(BackupStartTool, BackupStatusTool, ThreadStoreTool);
