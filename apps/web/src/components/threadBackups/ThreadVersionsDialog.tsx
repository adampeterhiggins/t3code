import { useAtomValue } from "@effect/atom-react";
import { threadRestoreChoice } from "@t3tools/client-runtime/state/thread-backups";
import { AuthEnvironmentMaintainScope } from "@t3tools/contracts/auth";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ThreadBackupHere, ThreadBackupVersion } from "@t3tools/contracts/threadBackup";
import { T, part, plural, useGT, useMessages, Var } from "gt-react";
import { useState } from "react";

import { useFormattingLocale } from "~/i18n/I18nProvider";
import { formatBytes } from "~/lib/formatBytes";
import { useQuietThreadShell } from "~/state/entities";
import { useEnvironmentQuery } from "~/state/query";
import { useEnvironmentScope } from "~/state/session";
import { threadBackupEnvironment, threadVersionsDialog } from "~/state/threadBackups";
import { DialogWindow } from "../DialogWindow";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Spinner } from "../ui/spinner";
import { beginThreadRestore, RestoreThreadDialog, type ThreadToRestore } from "./RestoreThread";
import { runThreadBackupJob } from "./threadBackupActions";

export function ThreadVersionsDialogHost() {
  const request = useAtomValue(threadVersionsDialog.atom);
  if (request === null) return null;
  const close = () => threadVersionsDialog.close(request);
  return (
    <DialogWindow key={request.id} onWindowClosed={close}>
      <ThreadVersions threadRef={request.threadRef} onClose={close} />
    </DialogWindow>
  );
}

/** A version's time, and what it holds. */
function VersionLine({ version }: { readonly version: ThreadBackupVersion }) {
  const gt = useGT();
  const locale = useFormattingLocale();
  return (
    <span className="min-w-0 flex-1">
      <span className="block text-sm tabular-nums">
        {new Date(version.updatedAt).toLocaleString(locale, {
          dateStyle: "medium",
          timeStyle: "short",
        })}
      </span>
      <span className="block text-muted-foreground text-xs tabular-nums">
        {[
          gt`${plural(
            { count: version.messages },
            {
              one: part`${{ count: version.messages }} message`,
              other: part`${{ count: version.messages }} messages`,
            },
          )}`,
          version.machineLabel,
          formatBytes(version.bytes),
        ].join(" · ")}
      </span>
    </span>
  );
}

/** A thread's saved versions, to put one back or to carry on from it as a new thread. */
function ThreadVersions({
  threadRef,
  onClose,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly onClose: () => void;
}) {
  const messages = useMessages();
  const { environmentId, threadId } = threadRef;
  const shell = useQuietThreadShell(threadRef);
  const allowed = useEnvironmentScope(environmentId, AuthEnvironmentMaintainScope);
  const detail = useEnvironmentQuery(
    threadBackupEnvironment.thread({ environmentId, input: { threadId, refresh: true } }),
    messages,
  );
  const [asking, setAsking] = useState<ThreadToRestore | null>(null);
  const device = detail.data?.device?.label ?? "";
  const title = shell?.title ?? detail.data?.title ?? "";
  const here: ThreadBackupHere =
    shell === null ? "deleted" : shell.storedOn != null ? "stored" : "different";
  return (
    <>
      <Dialog open={asking === null} onOpenChange={(open) => !open && onClose()}>
        <DialogPopup className="max-w-lg">
          <DialogHeader>
            <DialogTitle>
              <T>Earlier versions</T>
            </DialogTitle>
            <DialogDescription>
              {detail.data === null ? (
                title
              ) : (
                <T>
                  “<Var>{title}</Var>” as it was each time it was backed up to <Var>{device}</Var>.
                </T>
              )}
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            {detail.data === null ? (
              detail.error === null ? (
                <p className="flex items-center gap-2 text-muted-foreground text-sm">
                  <Spinner size="sm" />
                  <T>Looking for versions…</T>
                </p>
              ) : (
                <p role="alert" className="text-destructive-foreground text-sm">
                  {detail.error}
                </p>
              )
            ) : detail.data.versions.length === 0 ? (
              <p className="text-muted-foreground text-sm">
                <T>This thread has no backup yet.</T>
              </p>
            ) : (
              <ul className="divide-y rounded-lg border">
                {detail.data.versions.map((version) => (
                  <li key={version.id} className="flex items-center gap-3 px-3 py-2">
                    <VersionLine version={version} />
                    {allowed ? (
                      <Button
                        variant="outline"
                        size="xs"
                        onClick={() => {
                          const thread = {
                            environmentId,
                            threadId,
                            title,
                            versionId: version.id,
                            choice: threadRestoreChoice({ here, stored: here === "stored" }),
                          };
                          if (thread.choice === "add") onClose();
                          beginThreadRestore(thread, setAsking);
                        }}
                      >
                        <T>Restore…</T>
                      </Button>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </DialogPanel>
          <DialogFooter>
            {shell !== null && shell.storedOn == null ? (
              <Button
                variant="outline"
                className="me-auto"
                onClick={() => {
                  onClose();
                  void runThreadBackupJob("backup", environmentId, [threadId]);
                }}
              >
                <T>Back up now</T>
              </Button>
            ) : null}
            <DialogClose render={<Button />}>
              <T>Done</T>
            </DialogClose>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
      <RestoreThreadDialog thread={asking} device={device} onClose={onClose} />
    </>
  );
}
