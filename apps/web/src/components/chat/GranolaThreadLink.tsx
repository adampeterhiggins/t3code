import { useAtomValue } from "@effect/atom-react";
import { granolaLinkForThread } from "@t3tools/client-runtime/state/granola";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { GranolaThreadLink } from "@t3tools/contracts/granola";
import { T, useGT } from "gt-react";
import { ExternalLinkIcon, PencilIcon, UnlinkIcon } from "lucide-react";

import { useLinkClickHandler } from "~/browser/useOpenLink";
import { useEnvironmentSettings } from "~/hooks/useSettings";
import { granolaEnvironment } from "~/state/granola";
import { useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";
import { GranolaIcon } from "../Icons";
import { MenuItem, MenuSeparator } from "../ui/menu";
import { ThreadLinkRow } from "./ThreadLinkRow";
import { openGranolaNotePicker } from "./GranolaNotePicker";

/** Every Granola link in the environment. Null until the server answers, or on servers without links. */
function useGranolaThreadLinks(environmentId: EnvironmentId | null) {
  return useEnvironmentQuery(
    environmentId === null ? null : granolaEnvironment.threadLinks({ environmentId, input: {} }),
  ).data;
}

/** The Granola note linked to the thread's tab group, if any. */
export function useThreadGranolaLink(threadRef: ScopedThreadRef | null) {
  const links = useGranolaThreadLinks(threadRef?.environmentId ?? null);
  return threadRef === null ? null : granolaLinkForThread(links, threadRef.threadId);
}

export function useUnlinkGranolaNote() {
  const unlinkThread = useAtomCommand(granolaEnvironment.unlinkThread);
  return (threadRef: ScopedThreadRef) =>
    unlinkThread({
      environmentId: threadRef.environmentId,
      input: { threadId: threadRef.threadId },
    });
}

/** The thread details row for the thread's linked Granola note, showing its title when linked. */
export function GranolaThreadLinkRow(props: {
  threadRef: ScopedThreadRef;
  link: GranolaThreadLink;
}) {
  const { threadRef, link } = props;
  const gt = useGT();
  const granolaEnabled = useEnvironmentSettings(
    threadRef.environmentId,
    (s) => s.enableGranolaIntegration,
  );
  const canEdit = useAtomValue(
    granolaEnvironment.linkThread.permissionAtom(threadRef.environmentId),
  );
  const openLink = useLinkClickHandler(threadRef);
  const unlink = useUnlinkGranolaNote();

  return (
    <ThreadLinkRow
      watchKind="granola"
      linkUrl={link.url}
      icon={<GranolaIcon className="size-4 shrink-0" />}
      label={link.title}
      accessibleLabel={gt`Linked Granola note: ${{ title: link.title }}`}
      threadRef={threadRef}
      url={link.url}
    >
      <MenuItem
        render={<a href={link.url} target="_blank" rel="noreferrer" />}
        onClick={(event) => openLink(event, link.url)}
      >
        <ExternalLinkIcon />
        <T>Open in Granola</T>
      </MenuItem>
      {granolaEnabled && canEdit ? (
        <MenuItem onClick={() => openGranolaNotePicker(threadRef, "link")}>
          <PencilIcon />
          <T>Change note…</T>
        </MenuItem>
      ) : null}
      {canEdit ? (
        <>
          <MenuSeparator />
          <MenuItem onClick={() => void unlink(threadRef)}>
            <UnlinkIcon />
            <T>Unlink note</T>
          </MenuItem>
        </>
      ) : null}
    </ThreadLinkRow>
  );
}
