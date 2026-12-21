import { useState } from "react";
import { extendReplacementRangeForTrailingSpace, type ComposerTrigger } from "../../composer-logic";
import { useComposerDraftStore } from "../../composerDraftStore";
import { useStableCallback } from "../../hooks/useStableCallback";
import { reviewCommentContextReference } from "../../lib/composerContextRecords";
import { formatInlineContextReference } from "@t3tools/client-runtime/composer-editor/inline-context-references";
import { buildPullRequestReferenceContext } from "../pullRequest/pullRequestDetail.logic";
import type { ChatComposerProps } from "./ChatComposer";
import type { ComposerReferenceItem } from "./composerReferenceMenu.logic";
import { recordComposerReferenceRecents } from "./composerReferenceRecents";
import { attachRepository } from "./RepositoryAttachPicker";
import { useAttachCheckout } from "./useComposerCheckoutItems";
import { useComposerIntegrationReferences } from "./useComposerIntegrationReferences";

export function useComposerReferenceSelection({
  trigger,
  environmentId,
  routeThreadRef,
  composerDraftTarget,
  pullRequestProjectId,
  selectedProvider,
  readTrigger,
  replace,
  clearHighlight,
}: Pick<
  ChatComposerProps,
  "environmentId" | "routeThreadRef" | "composerDraftTarget" | "pullRequestProjectId"
> & {
  trigger: ComposerTrigger | null;
  selectedProvider: string | null;
  readTrigger: () => { snapshot: { value: string }; trigger: ComposerTrigger | null };
  replace: (start: number, end: number, text: string, expectedText: string) => boolean;
  clearHighlight: () => void;
}) {
  const attachCheckout = useAttachCheckout(selectedProvider);
  const attachIntegrationReference = useComposerIntegrationReferences(routeThreadRef);
  const [selection, setReferenceSelection] = useState<{
    rangeStart: number;
    items: ReadonlyArray<ComposerReferenceItem>;
  } | null>(null);
  const selected =
    trigger?.kind === "pull-request" && selection?.rangeStart === trigger.rangeStart
      ? selection.items
      : [];
  const selectedReferenceItemIds = new Set(selected.map((item) => item.id));

  // Only publish attachments after the prompt or citation editor accepts the token replacement.
  const attach = (
    prompt: string,
    token: ComposerTrigger,
    items: ReadonlyArray<ComposerReferenceItem>,
    link = false,
  ) => {
    if (items.some((item) => item.type === "checkout" && !item.selectable)) return;
    const comments = items.flatMap((item) =>
      item.type === "pull-request" ? [buildPullRequestReferenceContext(item.pullRequest)] : [],
    );
    const replacement = comments
      .map((comment) => `${formatInlineContextReference(reviewCommentContextReference(comment))} `)
      .join("");
    const end =
      replacement.length > 0
        ? extendReplacementRangeForTrailingSpace(prompt, token.rangeEnd, replacement)
        : token.rangeEnd;
    if (!replace(token.rangeStart, end, replacement, prompt.slice(token.rangeStart, end))) return;
    clearHighlight();
    setReferenceSelection(null);
    recordComposerReferenceRecents(environmentId, pullRequestProjectId, items);
    for (const comment of comments) {
      useComposerDraftStore
        .getState()
        .addReviewComment(composerDraftTarget, comment, { appendReference: false });
    }
    for (const item of items) {
      attachIntegrationReference(item);
      if (item.type === "repository") {
        attachRepository(routeThreadRef, {
          nameWithOwner: item.nameWithOwner,
          remoteUrl: item.remoteUrl,
        });
      }
      if (item.type === "checkout") attachCheckout(routeThreadRef, item, { link });
    }
  };
  const commitReferenceSelection = useStableCallback(() => {
    if (!selected.length) return false;
    const { snapshot, trigger: token } = readTrigger();
    if (token?.kind !== "pull-request") return false;
    attach(snapshot.value, token, selected);
    return true;
  });
  const selectReference = useStableCallback(
    (
      item: ComposerReferenceItem,
      prompt: string,
      token: ComposerTrigger,
      currentItems: ReadonlyArray<{ id: string }>,
      options?: { toggle?: boolean; link?: boolean },
    ) => {
      if (token.kind !== "pull-request") return;
      if (options?.toggle || selected.length > 0) {
        setReferenceSelection({
          rangeStart: token.rangeStart,
          items: selected.some((candidate) => candidate.id === item.id)
            ? selected.filter((candidate) => candidate.id !== item.id)
            : [...selected, item],
        });
        return;
      }
      if (
        item.type === "pull-request" &&
        !currentItems.some((candidate) => candidate.id === item.id)
      )
        return;
      attach(prompt, token, [item], options?.link);
    },
  );
  return {
    setReferenceSelection,
    selectedReferenceItemIds,
    commitReferenceSelection,
    selectReference,
  };
}
