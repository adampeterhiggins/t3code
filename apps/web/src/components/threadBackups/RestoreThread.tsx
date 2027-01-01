import {
  atomCommandFailureMessage,
  isAtomCommandInterrupted,
  runAtomCommand,
} from "@t3tools/client-runtime/state/runtime";
import { followJob, type ThreadRestoreChoice } from "@t3tools/client-runtime/state/thread-backups";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ThreadBackupRestoreInput } from "@t3tools/contracts/threadBackup";
import { getMessages, msg, T, useGT, Var } from "gt-react";

import { appAtomRegistry } from "~/rpc/atomRegistry";
import { historyTransferStatus } from "~/state/historyTransfer";
import { threadBackupEnvironment } from "~/state/threadBackups";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { runThreadBackupJob } from "./threadBackupActions";

export interface ThreadToRestore {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly title: string;
  /** An earlier version. Left out, the newest. */
  readonly versionId?: string | undefined;
  readonly choice: ThreadRestoreChoice;
}

/**
 * Restores one thread and says how it went. The work goes on at the machine meanwhile. Resolves
 * with false when it was left as it is, because it was carried on here too.
 */
async function restoreThread(
  { environmentId, threadId, title, versionId }: ThreadToRestore,
  mode: ThreadBackupRestoreInput["mode"],
): Promise<boolean> {
  const m = await getMessages();
  const fail = (description: string | null) => {
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: m(msg`Could not restore ${{ thread: title }}`),
        ...(description === null ? {} : { description }),
      }),
    );
    return true;
  };
  const result = await runAtomCommand(
    appAtomRegistry,
    threadBackupEnvironment.restore,
    {
      environmentId,
      input: { threadIds: [threadId], mode, ...(versionId === undefined ? {} : { versionId }) },
    },
    { label: "restore thread", reportFailure: false },
  );
  if (result._tag === "Failure") {
    return isAtomCommandInterrupted(result) || fail(atomCommandFailureMessage(result, m));
  }
  const job = await followJob(
    appAtomRegistry,
    historyTransferStatus({ environmentId, input: {} }),
    result.value.id,
  );
  if (job === null || job.status === "cancelled") return true;
  const reason = job.error ?? job.failedThreads[0]?.reason ?? null;
  if (job.status === "failed" || reason !== null) return fail(reason);
  if (job.behindThreadCount > 0) return false;
  toastManager.add({ type: "success", title: m(msg`Restored ${{ thread: title }}`) });
  return true;
}

/** Starts at once when nothing here is in the way, and otherwise asks through `ask`. */
export function beginThreadRestore(
  thread: ThreadToRestore,
  ask: (thread: ThreadToRestore) => void,
): void {
  if (thread.choice === "bring-back" && thread.versionId === undefined) {
    void runThreadBackupJob("bring-back", thread.environmentId, [thread.threadId]);
  } else if (thread.choice === "add") {
    void restoreThread(thread, thread.versionId === undefined ? "merge" : "replace");
  } else if (thread.choice === "catch-up" && thread.versionId === undefined) {
    void restoreThread(thread, "merge").then((settled) => settled || ask(thread));
  } else {
    ask(thread);
  }
}

/** Asks what becomes of the thread that is here. Nothing is replaced without this. */
export function RestoreThreadDialog({
  thread,
  device,
  onClose,
}: {
  readonly thread: ThreadToRestore | null;
  readonly device: string;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const pick = (mode: "copy" | "replace") => {
    if (thread === null) return;
    onClose();
    void restoreThread(thread, mode);
  };
  return (
    <AlertDialog open={thread !== null} onOpenChange={(open) => !open && onClose()}>
      <AlertDialogPopup>
        <AlertDialogHeader>
          <AlertDialogTitle>
            <T>This thread is still here</T>
          </AlertDialogTitle>
          <AlertDialogDescription>
            <T>
              Restore “<Var>{thread?.title ?? ""}</Var>” as a new thread next to it, or replace the
              one that is here. The one here is backed up to <Var>{device}</Var> before it is
              replaced.
            </T>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogClose render={<Button variant="outline" />}>
            <T>Cancel</T>
          </AlertDialogClose>
          {thread?.choice === "bring-back" ? null : (
            <Button variant="destructive-outline" onClick={() => pick("replace")}>
              {gt`Replace it`}
            </Button>
          )}
          <Button onClick={() => pick("copy")}>{gt`Add as new thread`}</Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}
