import { useAtomValue } from "@effect/atom-react";
import { discordLinkForThread } from "@t3tools/client-runtime/state/discord";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { DiscordThreadLink } from "@t3tools/contracts/discord";
import { T, useGT } from "gt-react";
import { ExternalLinkIcon, PencilIcon, UnlinkIcon } from "lucide-react";

import { useLinkClickHandler } from "~/browser/useOpenLink";
import { useEnvironmentSettings } from "~/hooks/useSettings";
import { useEnvironmentQuery } from "~/state/query";
import { discordEnvironment } from "~/state/discord";
import { useAtomCommand } from "~/state/use-atom-command";
import { DiscordIcon } from "../Icons";
import { MenuItem, MenuSeparator } from "../ui/menu";
import { ThreadLinkRow } from "./ThreadLinkRow";
import { openDiscordMessagePicker } from "./DiscordMessagePicker";

/** Every Discord link in the environment. Null until the server answers, or on servers without links. */
function useDiscordThreadLinks(environmentId: EnvironmentId | null) {
  return useEnvironmentQuery(
    environmentId === null ? null : discordEnvironment.threadLinks({ environmentId, input: {} }),
  ).data;
}

/** The Discord thread linked to the thread's tab group, if any. */
export function useThreadDiscordLink(threadRef: ScopedThreadRef | null) {
  const links = useDiscordThreadLinks(threadRef?.environmentId ?? null);
  return threadRef === null ? null : discordLinkForThread(links, threadRef.threadId);
}

export function useUnlinkDiscordThread() {
  const unlinkThread = useAtomCommand(discordEnvironment.unlinkThread);
  return (threadRef: ScopedThreadRef) =>
    unlinkThread({
      environmentId: threadRef.environmentId,
      input: { threadId: threadRef.threadId },
    });
}

/**
 * The thread details row for the thread's linked Discord thread: the linked message's first line
 * and its channel. Discord threads have no status, so nothing is read live.
 */
export function DiscordThreadLinkRow(props: {
  threadRef: ScopedThreadRef;
  link: DiscordThreadLink;
}) {
  const { threadRef, link } = props;
  const gt = useGT();
  const discordEnabled = useEnvironmentSettings(
    threadRef.environmentId,
    (s) => s.enableDiscordIntegration,
  );
  const canEdit = useAtomValue(
    discordEnvironment.linkThread.permissionAtom(threadRef.environmentId),
  );
  const openLink = useLinkClickHandler(threadRef);
  const unlink = useUnlinkDiscordThread();
  const description = `${link.authorName}: ${link.title}`;

  return (
    <ThreadLinkRow
      watchKind="discord"
      linkUrl={link.url}
      icon={<DiscordIcon className="size-4 shrink-0" />}
      label={link.title}
      accessibleLabel={gt`Linked Discord thread in ${{ channel: link.channelLabel }}: ${{ description }}`}
      threadRef={threadRef}
      url={link.url}
      trailing={
        <span className="max-w-24 shrink-0 truncate text-2xs text-muted-foreground">
          {link.channelLabel}
        </span>
      }
    >
      <MenuItem
        render={<a href={link.url} target="_blank" rel="noreferrer" />}
        onClick={(event) => openLink(event, link.url)}
      >
        <ExternalLinkIcon />
        <T>Open in Discord</T>
      </MenuItem>
      {discordEnabled && canEdit ? (
        <MenuItem onClick={() => openDiscordMessagePicker(threadRef, "link")}>
          <PencilIcon />
          <T>Change Discord thread…</T>
        </MenuItem>
      ) : null}
      {canEdit ? (
        <>
          <MenuSeparator />
          <MenuItem onClick={() => void unlink(threadRef)}>
            <UnlinkIcon />
            <T>Unlink Discord thread</T>
          </MenuItem>
        </>
      ) : null}
    </ThreadLinkRow>
  );
}
