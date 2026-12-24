import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ClientSettings } from "@t3tools/contracts/settings";
import type { DesktopQuickMessagePresentation } from "@t3tools/contracts/ipc";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useSyncExternalStore } from "react";

import { cancelPendingDetachedComposerFocus } from "../detachedChat/detachedComposerFocus";
import { projectScriptIdFromCommand } from "../../projectScripts";
import { isThreadRoutePathname, resolveThreadRouteTarget } from "../../threadRoutes";
import { isDetachedChatWindow } from "./quickMessageWindow";

/**
 * The floating window is sized for a 52rem composer: 916px wide is that width
 * plus the compact frame's 3rem of padding and a little slack. Expanded is the
 * same column, tall enough for the timeline.
 */
export const DETACHED_CHAT_CONTENT_MAX_WIDTH = "52rem";

export type DetachedChatPresentation = DesktopQuickMessagePresentation;

/**
 * Send and navigation moments that change the floating window. Null leaves the
 * current presentation alone: a server follow-up stays expanded, and a new
 * draft that never opened stays where it was.
 */
export type DetachedPresentationMilestone =
  | "foreground-draft-turn-started"
  | "thread-created-without-message"
  | "draft-send-failed"
  | "background-draft"
  | "fanout"
  | "server-follow-up"
  | "existing-thread-opened"
  | "new-draft-navigated"
  | "new-draft-failed";

const BLOCKED_DETACHED_SHORTCUTS = new Set([
  "splitView.toggle",
  "splitView.focusOther",
  "terminal.toggle",
  "terminal.split",
  "terminal.splitVertical",
  "terminal.new",
  "terminal.close",
  "threadPanel.toggle",
  "rightPanel.toggle",
  "rightPanel.new",
  "rightPanel.toggleMaximized",
  "rightPanel.close",
  "diff.toggle",
  "preview.toggle",
  "preview.refresh",
  "preview.focusUrl",
  "preview.zoomIn",
  "preview.zoomOut",
  "preview.resetZoom",
]);

let presentation: DetachedChatPresentation = "compact";
const listeners = new Set<() => void>();

export function presentationForDetachedMilestone(
  milestone: DetachedPresentationMilestone,
): DetachedChatPresentation | null {
  switch (milestone) {
    case "foreground-draft-turn-started":
    case "thread-created-without-message":
    case "existing-thread-opened":
      return "expanded";
    case "draft-send-failed":
    case "background-draft":
    case "fanout":
    case "new-draft-navigated":
      return "compact";
    case "server-follow-up":
    case "new-draft-failed":
      return null;
  }
}

/**
 * Split, terminal, browser, device, and project-script shortcuts have no
 * surface in this window. Matching still uses the real focus context; this
 * only decides whether the floating window consumes the chord.
 */
export function detachedChatShortcutRuns(command: string): boolean {
  if (!isDetachedChatWindow) return true;
  if (BLOCKED_DETACHED_SHORTCUTS.has(command)) return false;
  return projectScriptIdFromCommand(command) === null;
}

export function floatingSplitPartnerInput<T>(input: {
  readonly detached: boolean;
  readonly splitHidden: boolean;
  readonly serverThreadRef: T | null;
}): T | null {
  if (input.detached || input.splitHidden || input.serverThreadRef === null) return null;
  return input.serverThreadRef;
}

/** A thread route is `/$environmentId/$threadId`. Settings and drafts are not. */
export function detachedOpenExpandsThread(href: string): boolean {
  const withoutHash = href.includes("#") ? (href.split("#").pop() ?? "") : href;
  const path = withoutHash.split("?")[0] ?? "";
  const segments = path.split("/").filter((segment) => segment.length > 0);
  if (segments.length !== 2) return false;
  const [head] = segments;
  return (
    head !== "draft" &&
    head !== "settings" &&
    head !== "projects" &&
    head !== "pair" &&
    head !== "welcome" &&
    head !== "quick-message"
  );
}

export function compactBackdropShouldDismiss(event: {
  readonly target: unknown;
  readonly currentTarget: unknown;
}): boolean {
  return event.target !== null && event.target === event.currentTarget;
}

export function readDetachedChatPresentation(): DetachedChatPresentation {
  return presentation;
}

function emitPresentation(): void {
  for (const listener of listeners) listener();
}

function subscribeDetachedChatPresentation(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function publishDetachedChatPresentation(
  next: DetachedChatPresentation,
  notifyShell: boolean,
): void {
  if (!isDetachedChatWindow) return;
  if (presentation !== next) {
    presentation = next;
    emitPresentation();
  }
  if (!notifyShell || typeof window === "undefined") return;
  const setPresentation = window.desktopBridge?.quickMessage?.setPresentation;
  if (!setPresentation) return;
  void setPresentation(next).catch(() => undefined);
}

/** No-ops unless this window was constructed as the isolated floating chat. */
export function requestDetachedComposerExpanded(): void {
  publishDetachedChatPresentation("expanded", true);
}

/** No-ops unless this window was constructed as the isolated floating chat. */
export function requestDetachedComposerCompact(): void {
  publishDetachedChatPresentation("compact", true);
}

/**
 * Match a presentation the shell already applied, such as the one it kept
 * across hide and show. Calling setPresentation again would fight that.
 */
export function adoptDetachedChatPresentation(next: DetachedChatPresentation): void {
  publishDetachedChatPresentation(next, false);
}

export function applyDetachedPresentationMilestone(milestone: DetachedPresentationMilestone): void {
  const next = presentationForDetachedMilestone(milestone);
  if (next === "expanded") requestDetachedComposerExpanded();
  else if (next === "compact") requestDetachedComposerCompact();
}

/**
 * A send captured `routeThreadKey`. Chat can move to another draft while the
 * command is still in flight; the result must not resize that newer route.
 */
export function applyDetachedSendMilestone(
  milestone: DetachedPresentationMilestone,
  route: {
    readonly routeThreadKey: string;
    readonly currentRouteThreadKey: string | null;
  },
): boolean {
  if (route.currentRouteThreadKey !== route.routeThreadKey) return false;
  applyDetachedPresentationMilestone(milestone);
  return true;
}

/** Await the send, then apply its milestone only if that route is still current. */
export async function settleDetachedSendPresentation(input: {
  readonly routeThreadKey: string;
  readonly readCurrentRouteThreadKey: () => string | null;
  readonly result: Promise<DetachedPresentationMilestone | null>;
}): Promise<boolean> {
  const milestone = await input.result;
  if (milestone === null) return false;
  return applyDetachedSendMilestone(milestone, {
    routeThreadKey: input.routeThreadKey,
    currentRouteThreadKey: input.readCurrentRouteThreadKey(),
  });
}

type DetachedRouterMatch = {
  readonly status: string;
  readonly params: object;
};

/**
 * The slice of TanStack router state that says which thread is on screen.
 * `status` stays pending after a client commit, so it is not part of this.
 */
type DetachedRouterState = {
  readonly isLoading: boolean;
  readonly location: { readonly pathname: string };
  readonly matches: ReadonlyArray<DetachedRouterMatch>;
};

function matchRouteParam(
  params: object,
  key: "environmentId" | "threadId" | "draftId",
): string | undefined {
  const value = (params as Record<string, unknown>)[key];
  return typeof value === "string" ? value : undefined;
}

/**
 * `location` moves before matches commit, and client navigations leave
 * `status` pending. The settled destination is the leaf match once loading
 * has finished. A failed match, or a route that won instead, does not count.
 */
function detachedRouterSelectsThread(
  state: DetachedRouterState,
  destination: ScopedThreadRef,
): boolean {
  if (state.isLoading) return false;
  const leaf = state.matches[state.matches.length - 1];
  if (!leaf || leaf.status !== "success") return false;
  const target = resolveThreadRouteTarget({
    environmentId: matchRouteParam(leaf.params, "environmentId"),
    threadId: matchRouteParam(leaf.params, "threadId"),
    draftId: matchRouteParam(leaf.params, "draftId"),
  });
  if (target?.kind !== "server") return false;
  if (scopedThreadKey(target.threadRef) !== scopedThreadKey(destination)) return false;
  return isThreadRoutePathname(state.location.pathname, destination);
}

/**
 * An explicit open of a server thread. Expand only after that navigation
 * finishes and the router itself is on the thread, so a failed or superseded
 * open leaves the window where the newer choice put it. The sending view's
 * route ref is not consulted: that view unmounts, and its cleanup clears it.
 */
export async function openDetachedExistingThread(input: {
  readonly navigate: () => Promise<unknown>;
  readonly router: { readonly state: DetachedRouterState };
  readonly destination: ScopedThreadRef;
}): Promise<boolean> {
  try {
    await input.navigate();
  } catch {
    return false;
  }
  if (!detachedRouterSelectsThread(input.router.state, input.destination)) return false;
  applyDetachedPresentationMilestone("existing-thread-opened");
  return true;
}

function detachedRouterSelectsDraft(state: DetachedRouterState, draftId: string): boolean {
  if (state.isLoading) return false;
  const leaf = state.matches[state.matches.length - 1];
  if (!leaf || leaf.status !== "success") return false;
  const target = resolveThreadRouteTarget({
    environmentId: matchRouteParam(leaf.params, "environmentId"),
    threadId: matchRouteParam(leaf.params, "threadId"),
    draftId: matchRouteParam(leaf.params, "draftId"),
  });
  if (target?.kind !== "draft" || target.draftId !== draftId) return false;
  return state.location.pathname.replace(/\/$/, "") === `/draft/${draftId}`;
}

/**
 * Bootstrap restore navigates directly, so it skips the new-thread hook that
 * compacts. Compact only when that navigation left the router on the same
 * draft. A thrown navigation fails the landing and does not resize.
 */
export async function restoreDetachedStartupDraft(input: {
  readonly navigate: () => Promise<unknown>;
  readonly router: { readonly state: DetachedRouterState };
  readonly draftId: string;
}): Promise<void> {
  await input.navigate();
  if (!detachedRouterSelectsDraft(input.router.state, input.draftId)) return;
  noteDetachedNewDraftOpened({ draftId: input.draftId });
}

/** Compact after a new draft actually opened. A null result leaves the window alone. */
export function noteDetachedNewDraftOpened(opened: unknown): void {
  if (opened === null || opened === undefined) return;
  applyDetachedPresentationMilestone("new-draft-navigated");
}

export function dismissDetachedChat(): void {
  cancelPendingDetachedComposerFocus();
  if (!isDetachedChatWindow) return;
  const dismiss = window.desktopBridge?.quickMessage?.dismiss;
  if (!dismiss) return;
  void dismiss().catch(() => undefined);
}

export const DETACHED_COMPOSER_INPUT_SELECTOR = '[data-testid="composer-editor"]';

interface DetachedComposerDom extends HTMLElement {
  readonly editor?: {
    readonly view?: {
      focus: () => void;
    };
  };
}

/**
 * Focus the composer that is already on screen. The editor view keeps its
 * selection; a plain field restores the DOM range around the focus call.
 */
export function focusDetachedComposerInput(root: ParentNode): boolean {
  const editor = root.querySelector<DetachedComposerDom>(DETACHED_COMPOSER_INPUT_SELECTOR);
  if (!editor) return false;
  const view = editor.editor?.view;
  if (view) {
    view.focus();
    return true;
  }
  const selection = editor.ownerDocument?.getSelection?.() ?? null;
  const range =
    selection !== null && selection.rangeCount > 0 && editor.contains(selection.anchorNode)
      ? selection.getRangeAt(0).cloneRange()
      : null;
  editor.focus({ preventScroll: true });
  if (range !== null && selection !== null) {
    selection.removeAllRanges();
    selection.addRange(range);
  }
  return true;
}

export function handleDetachedChatShow(
  event: {
    readonly clientSettings: ClientSettings;
    readonly presentation?: DetachedChatPresentation;
    readonly fresh?: boolean;
  },
  actions: {
    readonly adoptSettings: (settings: ClientSettings) => void;
    readonly focusInput: () => void;
    readonly adoptPresentation: (presentation: DetachedChatPresentation) => void;
    readonly startFresh: () => Promise<void>;
  },
): void {
  actions.adoptSettings(event.clientSettings);
  actions.adoptPresentation(event.presentation ?? "compact");
  if (!event.fresh) {
    actions.focusInput();
    return;
  }
  void actions.startFresh().then(actions.focusInput, actions.focusInput);
}

let freshComposerStarter: (() => Promise<void>) | null = null;

/** The router-level new-thread command, so a show or a handoff can open a new draft. */
export function setDetachedFreshComposerStarter(start: () => Promise<void>): () => void {
  freshComposerStarter = start;
  return () => {
    if (freshComposerStarter === start) freshComposerStarter = null;
  };
}

/** Moves the panel to a new draft in its current project, so the next shortcut starts fresh. */
export function startDetachedFreshComposer(): Promise<void> {
  return freshComposerStarter?.() ?? Promise.resolve();
}

function subscribeIdle(): () => void {
  return () => undefined;
}

function subscribeActivePresentation(listener: () => void): () => void {
  return isDetachedChatWindow ? subscribeDetachedChatPresentation(listener) : subscribeIdle();
}

function readActivePresentation(): DetachedChatPresentation | null {
  return isDetachedChatWindow ? presentation : null;
}

export function useDetachedChatPresentation(): DetachedChatPresentation | null {
  return useSyncExternalStore(
    subscribeActivePresentation,
    readActivePresentation,
    readActivePresentation,
  );
}

/** Test-only. The store is process-wide because the window has one presentation. */
export function resetDetachedChatPresentationForTests(): void {
  presentation = "compact";
  listeners.clear();
}
