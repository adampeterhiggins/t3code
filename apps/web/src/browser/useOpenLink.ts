import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { type MouseEvent } from "react";

import { recordVisitForThread } from "~/browserHistoryStore";
import { isElectron } from "~/env";
import { toastManager } from "~/components/ui/toast";
import { useClientSettings } from "~/hooks/useSettings";
import { msg } from "gt-react";
import { m } from "~/i18n/messages";
import { previewEnvironment } from "~/state/preview";
import { useAtomCommand } from "~/state/use-atom-command";

import {
  canOpenLinksInApp,
  resolveBrowserLinkTargetPreference,
  resolveLinkTarget,
  type ResolveLinkTargetInput,
} from "./browserLinkTarget";
import { isBrowserSettingsReadError, openUrlInPreview } from "./openFileInPreview";
import { useOpenInSystemBrowser } from "./useOpenInSystemBrowser";

const NO_MODIFIER = { metaKey: false, ctrlKey: false } as const;

/** Rejects on settings read failure without opening a browser, or if the system-browser fallback fails. */
export function useOpenLink(threadRef: ScopedThreadRef | null | undefined): (
  url: string,
  options?: {
    readonly event?: ResolveLinkTargetInput["event"];
    readonly threadRef?: ScopedThreadRef | undefined;
  },
) => Promise<void> {
  const openPreview = useAtomCommand(previewEnvironment.open, { reportFailure: false });
  const openInSystemBrowser = useOpenInSystemBrowser(threadRef?.environmentId ?? null);
  return async (url, options = {}) => {
    const targetThreadRef = options.threadRef ?? threadRef;
    const target = resolveLinkTarget({
      url,
      event: options.event ?? NO_MODIFIER,
      preference: await resolveBrowserLinkTargetPreference(),
      canOpenInApp: canOpenLinksInApp(targetThreadRef),
    });
    if (target === "app" && targetThreadRef) {
      const result = await openUrlInPreview({ threadRef: targetThreadRef, url, openPreview });
      if (isAtomCommandInterrupted(result)) return;
      if (result._tag === "Success") {
        recordVisitForThread(targetThreadRef, url);
        return;
      }
      const failure = squashAtomCommandFailure(result);
      if (isBrowserSettingsReadError(failure)) throw failure;
      console.error(result.cause);
    }
    await openInSystemBrowser(url);
  };
}

/**
 * A click handler for host links that follows "Open links in", for anchors and buttons alike.
 * A real `_blank` anchor keeps its default whenever the link goes to the system browser — the
 * desktop shell turns it into openExternal. Alt-click needs interception in Electron because
 * Chromium would download the link. An element without an href opens through `useOpenLink`.
 */
export function useLinkClickHandler(
  threadRef: ScopedThreadRef | null | undefined,
): (event: MouseEvent<HTMLElement>, url: string) => void {
  const preference = useClientSettings((settings) => settings.browserLinkTarget);
  const openLink = useOpenLink(threadRef);
  return (event, url) => {
    if (event.defaultPrevented) return;
    const target = resolveLinkTarget({
      url,
      event,
      preference,
      canOpenInApp: canOpenLinksInApp(threadRef),
    });
    const isAnchor =
      event.currentTarget instanceof HTMLAnchorElement && event.currentTarget.href.length > 0;
    if (target === "system" && isAnchor && !(isElectron && event.altKey)) return;
    event.preventDefault();
    event.stopPropagation();
    void openLink(url, { event }).catch((error: unknown) => {
      console.error(error);
      toastManager.add({ type: "error", title: m(msg("Unable to open link")) });
    });
  };
}
