import {
  atomCommandFailureMessage,
  isAtomCommandInterrupted,
  runAtomCommand,
} from "@t3tools/client-runtime/state/runtime";
import { runThreadBackupJob as requestThreadBackupJob } from "@t3tools/client-runtime/state/thread-backups";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ThreadBackupJob, ThreadBackupStartInput } from "@t3tools/contracts/threadBackup";
import { getMessages, msg } from "gt-react";

import { appAtomRegistry } from "~/rpc/atomRegistry";
import { threadBackupEnvironment, threadVersionsDialog } from "~/state/threadBackups";
import { threadEnvironment } from "~/state/threads";
import { stackedThreadToast, toastManager } from "../ui/toast";

/**
 * Backs threads up, stores them, or brings them back, and says how it went once it is done. The
 * work goes on at the machine, so nothing waits for it. Resolves with whether it worked.
 */
export async function runThreadBackupJob(
  kind: ThreadBackupJob["kind"],
  environmentId: EnvironmentId,
  threads: ReadonlyArray<ThreadId> | ThreadBackupStartInput,
): Promise<boolean> {
  const notice = await requestThreadBackupJob(
    appAtomRegistry,
    threadBackupEnvironment,
    { kind, environmentId, input: "length" in threads ? { threadIds: threads } : threads },
    await getMessages(),
  );
  if (notice !== null) {
    toastManager.add(
      stackedThreadToast({
        type: notice.type,
        title: notice.title,
        ...(notice.detail === undefined ? {} : { description: notice.detail }),
      }),
    );
  }
  return notice?.type === "success";
}

const isBackupAction = (action: string): action is ThreadBackupActionId =>
  action.startsWith("backup:");

export type ThreadBackupActionId =
  | "backup:follow"
  | "backup:on"
  | "backup:off"
  | "backup:now"
  | "backup:versions";

/** Runs a choice of the thread's backup menu. False for any other menu's. */
export function runThreadBackupAction(action: string, threadRef: ScopedThreadRef): boolean {
  if (!isBackupAction(action)) return false;
  if (action === "backup:now") {
    void runThreadBackupJob("backup", threadRef.environmentId, [threadRef.threadId]);
  } else if (action === "backup:versions") {
    threadVersionsDialog.open(threadRef);
  } else {
    void setThreadBackupBehavior(
      threadRef,
      action === "backup:on" ? "on" : action === "backup:off" ? "off" : null,
    );
  }
  return true;
}

async function setThreadBackupBehavior(threadRef: ScopedThreadRef, backup: "on" | "off" | null) {
  const result = await runAtomCommand(
    appAtomRegistry,
    threadEnvironment.setBackup,
    { environmentId: threadRef.environmentId, input: { threadId: threadRef.threadId, backup } },
    { label: "set thread backup behavior", reportFailure: false },
  );
  if (result._tag === "Success" || isAtomCommandInterrupted(result)) return;
  const m = await getMessages();
  toastManager.add(
    stackedThreadToast({
      type: "error",
      title: m(msg("Could not change the thread's backup behavior")),
      description: atomCommandFailureMessage(result, m),
    }),
  );
}
