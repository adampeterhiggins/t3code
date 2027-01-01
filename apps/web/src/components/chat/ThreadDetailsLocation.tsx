import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { threadBackedUpLabel } from "@t3tools/client-runtime/state/thread-backups";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT, useMessages } from "gt-react";
import { DatabaseBackupIcon, HardDriveIcon } from "lucide-react";

import { textDirection } from "~/textDirection";
import { cn } from "~/lib/utils";
import { useEnvironmentQuery } from "~/state/query";
import {
  canBackUpThreadsAtom,
  threadBackupEnvironment,
  threadVersionsDialog,
} from "~/state/threadBackups";
import { openThreadHandoffDialog } from "~/state/threadHandoff";
import { ThreadDetailsControl } from "./ThreadDetailsControl";
import {
  THREAD_DETAILS_PANEL_ICON_CLASS,
  THREAD_DETAILS_PANEL_LABEL_CLASS,
} from "./threadDetailsPanelStyles";

const LABEL_CLASS = cn("min-w-0 flex-1 truncate text-left", THREAD_DETAILS_PANEL_LABEL_CLASS);

/** Takes the machine's row for a thread that lives on a storage device; picking it moves it. */
export function ThreadStorageLocationRow({
  threadRef,
  storedOn,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly storedOn: NonNullable<EnvironmentThreadShell["storedOn"]>;
}) {
  const gt = useGT();
  const canMove = useAtomValue(canBackUpThreadsAtom(threadRef.environmentId));
  return (
    <ThreadDetailsControl
      disabled={!canMove}
      aria-label={gt`Lives on ${{ device: storedOn.label }}. Move to location…`}
      onClick={() => openThreadHandoffDialog(threadRef)}
    >
      <HardDriveIcon className={THREAD_DETAILS_PANEL_ICON_CLASS} aria-hidden />
      <span className={LABEL_CLASS} dir={textDirection(storedOn.label)}>
        {storedOn.label}
      </span>
    </ThreadDetailsControl>
  );
}

/** When the thread was last backed up; picking it lists its earlier versions. */
export function ThreadBackupRow({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const messages = useMessages();
  const detail = useEnvironmentQuery(
    threadBackupEnvironment.thread({
      environmentId: threadRef.environmentId,
      input: { threadId: threadRef.threadId },
    }),
  ).data;
  if (detail === null) return null;
  return (
    <ThreadDetailsControl tone="muted" onClick={() => threadVersionsDialog.open(threadRef)}>
      <DatabaseBackupIcon className={THREAD_DETAILS_PANEL_ICON_CLASS} aria-hidden />
      <span className={LABEL_CLASS}>{threadBackedUpLabel(detail, messages)}</span>
    </ThreadDetailsControl>
  );
}
