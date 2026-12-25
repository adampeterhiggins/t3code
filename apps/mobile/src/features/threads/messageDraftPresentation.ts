import type { Msg } from "gt-react-native";
import type { MessageDraftOrigin, MessageDraftSendMode } from "@t3tools/contracts/messageDrafts";
import { draftMenuLabel } from "@t3tools/client-runtime/state/send-menu";
import { mSource, msg } from "gt-react-native";

import type { MessageResolver } from "../../i18n/messages";
import type { FollowUpBehavior } from "../../lib/followUpBehavior";

/** What the tray's send button does: the same choice the composer's send button would make. */
export function defaultMessageDraftSendMode(input: {
  readonly running: boolean;
  readonly canSteer: boolean;
  readonly followUpBehavior: FollowUpBehavior;
}): MessageDraftSendMode {
  if (!input.running) return "auto";
  return input.canSteer ? input.followUpBehavior : "queue";
}

const ORIGIN_LABEL: Record<MessageDraftOrigin, string | Msg | null> = {
  // Drafts saved on this phone need no provenance.
  mobile: null,
  web: msg({ context: "where a draft was saved" })`Web`,
  desktop: msg({ context: "where a draft was saved" })`Desktop`,
  agent: msg({ context: "who saved a draft" })`Agent`,
};

export function messageDraftRowPresentation(
  draft: {
    readonly text: string;
    readonly attachments: ReadonlyArray<unknown>;
    readonly origin: MessageDraftOrigin;
  },
  resolve: MessageResolver = mSource,
): {
  readonly title: string;
  readonly attachmentCount: number;
  readonly originLabel: string | null;
} {
  const hasText = draft.text.trim().length > 0;
  const originLabel = ORIGIN_LABEL[draft.origin];
  return {
    title:
      hasText || draft.attachments.length === 0
        ? draftMenuLabel(draft.text, resolve)
        : resolve(msg("Attachments")),
    attachmentCount: draft.attachments.length,
    originLabel: originLabel === null ? null : resolve(originLabel),
  };
}
