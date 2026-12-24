import { useAtomValue } from "@effect/atom-react";
import { googleLinkForThread } from "@t3tools/client-runtime/state/google";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { GoogleThreadLink } from "@t3tools/contracts/google";
import { T, useGT } from "gt-react";
import { ExternalLinkIcon, PencilIcon, UnlinkIcon } from "lucide-react";

import { useLinkClickHandler } from "~/browser/useOpenLink";
import { useEnvironmentSettings } from "~/hooks/useSettings";
import { googleEnvironment } from "~/state/google";
import { useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";
import { GoogleSourceIcon } from "../Icons";
import { MenuItem, MenuSeparator } from "../ui/menu";
import { ThreadLinkRow } from "./ThreadLinkRow";
import { openGoogleFilePicker } from "./GoogleFilePicker";

/** Every Google link in the environment. Null until the server answers, or on servers without links. */
function useGoogleThreadLinks(environmentId: EnvironmentId | null) {
  return useEnvironmentQuery(
    environmentId === null ? null : googleEnvironment.threadLinks({ environmentId, input: {} }),
  ).data;
}

/** The Google file, event or email linked to the thread's tab group, if any. */
export function useThreadGoogleLink(threadRef: ScopedThreadRef | null) {
  const links = useGoogleThreadLinks(threadRef?.environmentId ?? null);
  return threadRef === null ? null : googleLinkForThread(links, threadRef.threadId);
}

export function useUnlinkGoogleFile() {
  const unlinkThread = useAtomCommand(googleEnvironment.unlinkThread);
  return (threadRef: ScopedThreadRef) =>
    unlinkThread({
      environmentId: threadRef.environmentId,
      input: { threadId: threadRef.threadId },
    });
}

/** The thread details row for the thread's linked Google file, event or email, showing its title when linked. */
export function GoogleThreadLinkRow(props: { threadRef: ScopedThreadRef; link: GoogleThreadLink }) {
  const { threadRef, link } = props;
  const gt = useGT();
  const googleEnabled = useEnvironmentSettings(
    threadRef.environmentId,
    (s) => s.enableGoogleIntegration,
  );
  const canEdit = useAtomValue(
    googleEnvironment.linkThread.permissionAtom(threadRef.environmentId),
  );
  const openLink = useLinkClickHandler(threadRef);
  const unlink = useUnlinkGoogleFile();

  return (
    <ThreadLinkRow
      watchKind="google"
      linkUrl={link.url}
      icon={<GoogleSourceIcon fileType={link.fileType} className="size-4 shrink-0" />}
      label={link.title}
      accessibleLabel={gt`Linked Google file, event or email: ${{ title: link.title }}`}
      threadRef={threadRef}
      url={link.url}
    >
      <MenuItem
        render={<a href={link.url} target="_blank" rel="noreferrer" />}
        onClick={(event) => openLink(event, link.url)}
      >
        <ExternalLinkIcon />
        <T>Open in Google</T>
      </MenuItem>
      {googleEnabled && canEdit ? (
        <MenuItem onClick={() => openGoogleFilePicker(threadRef, "link")}>
          <PencilIcon />
          <T>Change document…</T>
        </MenuItem>
      ) : null}
      {canEdit ? (
        <>
          <MenuSeparator />
          <MenuItem onClick={() => void unlink(threadRef)}>
            <UnlinkIcon />
            <T>Unlink document</T>
          </MenuItem>
        </>
      ) : null}
    </ThreadLinkRow>
  );
}
