import { type M, msg, useGT, useMessages } from "gt-react";
import { useFormattingLocale } from "~/i18n/I18nProvider";
import {
  errorDisplayMessage,
  gitCommandErrorDetail,
  thrownErrorMessage,
} from "@t3tools/client-runtime/errors";
import { m } from "~/i18n/messages";
import { useNewThreadHandler } from "../../hooks/useHandleNewThread";
import {
  appendCitationToPrompt,
  type CitationDestination,
  type CitationDestinationAction,
} from "./citationDestination";
import { deriveThreadTitleSeed } from "@t3tools/client-runtime/operations";
import { newThreadId, newMessageId } from "~/lib/utils";
import {
  resolveComposerDispatchMode,
  type ComposerDispatchMode,
} from "@t3tools/client-runtime/state/composer-dispatch";
import { threadRuntimeIsActive } from "@t3tools/client-runtime/state/models";

import { type EnvironmentServerConfig } from "@t3tools/client-runtime/connection";
import { type EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { type Dispatch, type SetStateAction, useRef, useState } from "react";
import {
  type ComposerThreadTarget,
  composerDraftHasUserContent,
  useComposerDraftStore,
} from "../../composerDraftStore";
import { type ComposerHandleRef } from "../../composerHandleContext";
import { type ChatComposerHandle } from "./ChatComposer";
import { threadRuntimeCanArchive } from "@t3tools/client-runtime/state/models";
import { hasUnseenCompletion } from "@t3tools/client-runtime/state/thread-status";
import {
  isThreadWokeUnseen,
  branchMismatchKey,
  isBranchMismatchDismissedForSession,
  shouldShowBranchMismatchBanner,
  chatActionErrorMessage,
  makeThreadErrorSetter,
} from "../ChatView.logic";
import { useStableCallback } from "../../hooks/useStableCallback";
import { useDeadlinePassed, useNowAfter } from "../../hooks/useDeadline";
import { type usePendingThreadRequests } from "./usePendingThreadRequests";
import {
  AuthOrchestrationOperateScope,
  AuthSourceControlWriteScope,
} from "@t3tools/contracts/auth";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { ProviderInteractionMode, RuntimeMode } from "@t3tools/contracts/providerPolicy";
import { effectiveSnoozed, threadWokeAt } from "@t3tools/client-runtime/state/thread-settled";
import {
  BACKGROUND_WORK_STOP_RETRY_AFTER_MS,
  type BackgroundWorkStopRequest,
  isBackgroundWorkStopPending,
  type RunStopPresentation,
} from "@t3tools/client-runtime/state/thread-execution";
import { useMarkThreadVisited, useThreadActions } from "../../hooks/useThreadActions";
import { settleAndAdvance } from "../../settleAndAdvance";
import { type ChatShortcutCommands } from "./useChatShortcuts";
import { TYPE_TO_FOCUS_FLOATING_LAYER_SELECTOR } from "./composerFocusRedirect";
import { resolveThreadLastVisitedAt } from "../Sidebar.logic";
import {
  scopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";

import { canMarkLatestRunUnread } from "../threadActionMenu.logic";
import { useNavigate, useRouter } from "@tanstack/react-router";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import { useUiStateStore } from "../../uiStateStore";
import type { ChatMessage } from "../../types";
import { AlarmClockIcon } from "lucide-react";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { titleRegenerationToast } from "../threadTitleRegenerationToast";
import { buildThreadRouteParams } from "../../threadRoutes";
import { getClientSettings } from "../../hooks/useSettings";
import { eventDocument, useOwnerWindow } from "../../lib/ownerWindow";
import { popOutThread, useReturnToMainWindow } from "../../threadPopoutActions";
import { threadPopoutsSupported } from "../../threadPopoutStore";
import { useEnvironmentScope, useEnvironmentScopeDenied } from "~/state/session";
import { environmentThreadDetails, threadEnvironment } from "../../state/threads";
import { readLinkedThreadOpen } from "../../state/linkedThreadView";
import { threadTitlesRead } from "../../state/orchestration";
import { linkedThreadRouteParams } from "../../linkedThreadSurface";
import { vcsEnvironment } from "../../state/vcs";
import { useChildThreadInputs, readThreadShell, waitForThreadShell } from "../../state/entities";
import { serverEnvironment } from "../../state/server";
import { environmentShell } from "../../state/shell";
import {
  SettledThreadStatusLine,
  SnoozedThreadStatusLine,
  ThreadStatusLine,
} from "./ThreadStatusLine";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { readEnvironmentScope, readPreparedConnection } from "../../state/session";
import { createThreadTab } from "@t3tools/client-runtime/thread-tabs";
import { runConnected } from "../../connection/runtime";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  threadTriagePermitted,
  useOrchestrationCommand,
} from "../../state/use-orchestration-command";
import {
  backgroundWorkNowItems,
  childInputNowItem,
  goalNowItem,
  runStopNowItem,
} from "./ThreadActivityBanners";
import { useForceStopThread } from "./useForceStopThread";
import { useAtomValue } from "@effect/atom-react";
import * as Atom from "effect/reactivity/Atom";
import { type useLocalDispatchState } from "./useLocalDispatchState";
import {
  copyTextContent,
  dropTextAttachments,
  prepareTextMessage,
  referencedDraftContent,
  referencedForkMessageContext,
} from "./forkComposerContexts";
import { type SideThreadOpenIntent, sideThreadKindOf } from "@t3tools/client-runtime/side-thread";
import { openSideThread, resolveThreadOpenRoute } from "../../lib/sideChatPane";
const RELATED_THREAD_SHELL_WAIT_MS = 1_000;

function actionErrorMessage(error: unknown, m: M): string {
  return (
    gitCommandErrorDetail(error) ??
    errorDisplayMessage(error, m) ??
    chatActionErrorMessage(error, m)
  );
}
const NO_RUN_STOP_ATOM = Atom.make<RunStopPresentation | null>(null).pipe(
  Atom.withLabel("web-thread-run-stop:empty"),
);

type PendingThreadRequests = ReturnType<typeof usePendingThreadRequests>;
type LocalDispatchState = ReturnType<typeof useLocalDispatchState>;

interface ThreadLifecycleInput {
  readonly onViewAgents: (() => void) | null;
  readonly isServerThread: boolean;
  readonly interactionMode: ProviderInteractionMode;
  readonly phase: import("../../types").SessionPhase;
  readonly activeProject: import("../../types").Project | null;
  readonly activeThreadBranch: string | null;
  readonly settings: import("@t3tools/contracts/settings").UnifiedSettings;
  readonly messageDraftActions: ReturnType<
    typeof import("./useMessageDraftActions").useMessageDraftActions
  >;

  readonly environmentId: EnvironmentId;
  readonly routeThreadKey: string;
  readonly currentRouteThreadKeyRef: { readonly current: string | null };
  readonly canOperateThread: boolean;
  readonly clientSettingsHydrated: boolean;
  readonly activeThread: EnvironmentThreadShell | undefined;
  readonly activeThreadId: ThreadId | null;
  readonly activeThreadRef: ScopedThreadRef | null;
  /** Null until the thread's detail may load; see resolveThreadDetailRef. */
  readonly threadDetailRef: ScopedThreadRef | null;
  readonly activeThreadKey: string | null;
  readonly activeThreadShell: EnvironmentThreadShell | null;
  /** The driver of the started thread's provider, which decides its goal controls. */
  readonly threadDriver: ProviderDriverKind | null;
  /** The usage-limit recovery banner shows this snooze and its Wake now. */
  readonly limitRecoveryHoldsSnooze: boolean;
  readonly activeLatestRun: EnvironmentThreadShell["latestRun"];
  readonly activeProjectCwd: string | null;
  readonly serverConfig: EnvironmentServerConfig | null;
  readonly runtimeMode: RuntimeMode;
  readonly isWorking: boolean;
  /** Also true while the server prepares, starts, or queues a run this client did not send. */
  readonly runIsLive: boolean;
  readonly pendingBackgroundTasks: Parameters<typeof backgroundWorkNowItems>[0]["tasks"];
  readonly turnItems: Parameters<typeof backgroundWorkNowItems>[0]["turnItems"];
  readonly activePendingApproval: PendingThreadRequests["activePendingApproval"];
  readonly activePendingUserInput: PendingThreadRequests["activePendingUserInput"];
  readonly localCheckoutBranchMismatch: {
    readonly threadBranch: string;
    readonly currentBranch: string;
  } | null;
  readonly gitStatusQuery: { readonly refresh: () => void };
  readonly composerRef: ComposerHandleRef;
  readonly composerDraftTarget: ComposerThreadTarget;
  readonly sendInFlightRef: { current: boolean };
  readonly setOptimisticUserMessages: Dispatch<SetStateAction<ChatMessage[]>>;
  readonly setThreadError: ReturnType<typeof makeThreadErrorSetter>;
  readonly clearUsageLimitsFor: (threadKey: string) => void;
  readonly beginLocalDispatch: LocalDispatchState["beginLocalDispatch"];
  readonly resetLocalDispatch: LocalDispatchState["resetLocalDispatch"];
  readonly scrollToEnd: (animated?: boolean) => void;
  readonly persistThreadSettingsForNextTurn: (input: {
    threadId: ThreadId;
    createdAt: string;
    branch?: string;
    runtimeMode: RuntimeMode;
    interactionMode: ProviderInteractionMode;
  }) => Promise<AtomCommandResult<void, unknown>>;
}

/**
 * Thread state the chat shows and changes outside a normal send: snooze and settle with
 * their status line, the local checkout's branch, background work, child-thread and goal
 * banners, opening related threads, and standalone slash commands.
 */
export function useThreadLifecycle(input: ThreadLifecycleInput) {
  const {
    onViewAgents,
    isServerThread,
    interactionMode,
    phase,
    activeProject,
    activeThreadBranch,
    settings,
    messageDraftActions,
    environmentId,
    routeThreadKey,
    currentRouteThreadKeyRef,
    canOperateThread,
    clientSettingsHydrated,
    activeThread,
    activeThreadId,
    activeThreadRef,
    threadDetailRef,
    activeThreadKey,
    activeThreadShell,
    threadDriver,
    activeLatestRun,
    limitRecoveryHoldsSnooze,
    activeProjectCwd,
    serverConfig,
    runtimeMode,
    isWorking,
    runIsLive,
    pendingBackgroundTasks,
    turnItems,
    activePendingApproval,
    activePendingUserInput,
    localCheckoutBranchMismatch,
    gitStatusQuery,
    composerRef,
    composerDraftTarget,
    sendInFlightRef,
    setOptimisticUserMessages,
    setThreadError,
    clearUsageLimitsFor,
    beginLocalDispatch,
    resetLocalDispatch,
    scrollToEnd,
    persistThreadSettingsForNextTurn,
  } = input;
  const gt = useGT();
  const messages = useMessages();
  const handleNewThread = useNewThreadHandler();
  const locale = useFormattingLocale();
  const navigate = useNavigate();
  const view = useOwnerWindow();
  const router = useRouter();
  const { settleThread, pinThread, confirmAndUnpinThread, markThreadUnread } = useThreadActions();
  const returnToMainWindow = useReturnToMainWindow();
  const canWriteSourceControl = useEnvironmentScope(environmentId, AuthSourceControlWriteScope);
  const canTriageThread = !useEnvironmentScopeDenied(environmentId, AuthOrchestrationOperateScope);
  const switchGitRef = useAtomCommand(vcsEnvironment.switchRef, { reportFailure: false });
  const updateThreadMetadata = useOrchestrationCommand(threadEnvironment.updateMetadata, {
    reportFailure: false,
  });
  const regenerateThreadTitle = useOrchestrationCommand(threadEnvironment.regenerateTitle, {
    reportFailure: false,
  });
  const startThreadTurn = useOrchestrationCommand(threadEnvironment.startTurn, {
    reportFailure: false,
  });
  const interruptThreadTurn = useOrchestrationCommand(threadEnvironment.interruptTurn, {
    reportFailure: false,
  });

  const serverConfigLoaded = serverConfig !== null;
  const activeThreadPinned = serverConfigLoaded && activeThreadShell?.pinnedAt != null;
  // A clock read in render would stay frozen in the compiler's cache, so the
  // snooze checks read a snapshot that moves when the wake time changes or passes.
  const snoozeClock = new Date(
    useNowAfter(Date.parse(activeThreadShell?.snoozedUntil ?? "") || null),
  ).toISOString();
  const activeThreadSnoozed =
    activeThreadShell !== null &&
    serverConfigLoaded &&
    effectiveSnoozed(activeThreadShell, { now: snoozeClock });
  const activeThreadWokeAt =
    activeThreadShell !== null && serverConfigLoaded
      ? threadWokeAt(activeThreadShell, { now: snoozeClock })
      : null;
  const markThreadVisited = useMarkThreadVisited();
  const acknowledgeActiveThreadWoke = () => {
    if (activeThreadRef === null || activeThreadWokeAt === null) return;
    markThreadVisited(activeThreadRef, activeThreadWokeAt);
  };
  const acknowledgeActiveThreadWokeStable = useStableCallback(acknowledgeActiveThreadWoke);
  const activeThreadLocalVisitedAt = useUiStateStore((store) =>
    activeThreadKey === null ? undefined : store.threadLastVisitedAtById[activeThreadKey],
  );
  const activeThreadLastVisitedAt = resolveThreadLastVisitedAt(
    activeThreadShell?.lastVisitedAt,
    activeThreadLocalVisitedAt,
  );
  const activeThreadWokeVisible = isThreadWokeUnseen({
    wokeAt: activeThreadWokeAt,
    settled: activeThreadShell?.settledOverride === "settled",
    lastVisitedAt: activeThreadLastVisitedAt,
    latestRunCompletedAt: activeLatestRun?.completedAt ?? null,
  });
  const activeThreadSettled =
    serverConfigLoaded && activeThreadShell?.settledOverride === "settled";
  const unsettleThreadMutation = useOrchestrationCommand(
    threadEnvironment.unsettle,
    { reportFailure: false },
    threadTriagePermitted,
  );
  const [unsettlingThreadKey, setUnsettlingThreadKey] = useState<string | null>(null);
  const isUnsettling = unsettlingThreadKey !== null && unsettlingThreadKey === activeThreadKey;
  const handleUnsettleActiveThread = async () => {
    if (!activeThreadRef || !threadTriagePermitted(activeThreadRef.environmentId)) return;
    const threadKey = scopedThreadKey(activeThreadRef);
    setUnsettlingThreadKey(threadKey);
    // Commands settle into a result, so this always runs.
    const result = await unsettleThreadMutation({
      environmentId: activeThreadRef.environmentId,
      input: { threadId: activeThreadRef.threadId, reason: "user" },
    });
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: messages(msg("Failed to un-settle thread")),
          description: thrownErrorMessage(error, messages) ?? messages(msg("An error occurred.")),
        }),
      );
    }
    setUnsettlingThreadKey((current) => (current === threadKey ? null : current));
  };
  const handleUnsettleActiveThreadStable = useStableCallback(handleUnsettleActiveThread);
  const unsnoozeThreadMutation = useOrchestrationCommand(
    threadEnvironment.unsnooze,
    { reportFailure: false },
    threadTriagePermitted,
  );
  const [unsnoozingThreadKey, setUnsnoozingThreadKey] = useState<string | null>(null);
  const isUnsnoozing = unsnoozingThreadKey !== null && unsnoozingThreadKey === activeThreadKey;
  const handleUnsnoozeActiveThread = async () => {
    if (!activeThreadRef || !threadTriagePermitted(activeThreadRef.environmentId)) return;
    const threadKey = scopedThreadKey(activeThreadRef);
    setUnsnoozingThreadKey(threadKey);
    // Commands settle into a result, so this always runs.
    const recovery = activeThreadShell?.limitRecovery;
    const recoveryOwnsSnooze =
      recovery?.snooze === true &&
      recovery.runId === activeThreadShell?.latestRun?.runId &&
      activeThreadShell?.snoozedUntil != null &&
      Date.parse(activeThreadShell.snoozedUntil) === Date.parse(recovery.resetAt);
    const result = recoveryOwnsSnooze
      ? await updateThreadMetadata({
          environmentId: activeThreadRef.environmentId,
          input: {
            threadId: activeThreadRef.threadId,
            limitRecovery: { runId: recovery.runId, resetAt: recovery.resetAt, snooze: false },
          },
        })
      : await unsnoozeThreadMutation({
          environmentId: activeThreadRef.environmentId,
          input: { threadId: activeThreadRef.threadId, reason: "user" },
        });
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: messages(msg("Failed to wake thread")),
          description: thrownErrorMessage(error, messages) ?? messages(msg("An error occurred.")),
        }),
      );
    }
    setUnsnoozingThreadKey((current) => (current === threadKey ? null : current));
  };
  const handleUnsnoozeActiveThreadStable = useStableCallback(handleUnsnoozeActiveThread);
  const [restoringBranchThreadKeys, setRestoringBranchThreadKeys] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const isRestoringThreadBranch =
    activeThreadKey !== null && restoringBranchThreadKeys.has(activeThreadKey);
  const [revealedBranchMismatchKey, setRevealedBranchMismatchKey] = useState<string | null>(null);
  const [, setBranchMismatchDismissTick] = useState(0);
  const activeBranchMismatchKey = branchMismatchKey(
    activeThread?.id ?? null,
    localCheckoutBranchMismatch,
  );
  const needsDraftContentForMismatch =
    localCheckoutBranchMismatch !== null &&
    !isBranchMismatchDismissedForSession(activeBranchMismatchKey) &&
    revealedBranchMismatchKey !== activeBranchMismatchKey;
  const composerHasDraftContent = useComposerDraftStore((store) =>
    needsDraftContentForMismatch
      ? composerDraftHasUserContent(store.getComposerDraft(composerDraftTarget))
      : false,
  );
  const showBranchMismatchBanner = shouldShowBranchMismatchBanner({
    hasMismatch: localCheckoutBranchMismatch !== null,
    isDismissed: isBranchMismatchDismissedForSession(activeBranchMismatchKey),
    composerHasContent: composerHasDraftContent,
    wasShownForCurrentMismatch:
      revealedBranchMismatchKey !== null && revealedBranchMismatchKey === activeBranchMismatchKey,
  });
  const nextRevealedBranchMismatchKey = showBranchMismatchBanner
    ? activeBranchMismatchKey
    : revealedBranchMismatchKey !== activeBranchMismatchKey
      ? null
      : revealedBranchMismatchKey;
  if (nextRevealedBranchMismatchKey !== revealedBranchMismatchKey) {
    setRevealedBranchMismatchKey(nextRevealedBranchMismatchKey);
  }
  const handleSwitchCheckoutToThread = async () => {
    if (!canWriteSourceControl) return;
    if (
      !activeProjectCwd ||
      !activeThread ||
      !localCheckoutBranchMismatch ||
      isRestoringThreadBranch
    ) {
      return;
    }
    const threadKey = scopedThreadKey(scopeThreadRef(environmentId, activeThread.id));
    const finishRestore = () =>
      setRestoringBranchThreadKeys((current) => {
        const next = new Set(current);
        next.delete(threadKey);
        return next;
      });
    setRestoringBranchThreadKeys((current) => new Set(current).add(threadKey));
    const checkoutResult = await switchGitRef({
      environmentId,
      input: {
        cwd: activeProjectCwd,
        refName: localCheckoutBranchMismatch.threadBranch,
      },
    });
    if (checkoutResult._tag === "Failure") {
      finishRestore();
      if (!isAtomCommandInterrupted(checkoutResult)) {
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: messages(msg("Failed to switch checkout")),
            description: actionErrorMessage(squashAtomCommandFailure(checkoutResult), messages),
          }),
        );
      }
      return;
    }

    if (!readEnvironmentScope(environmentId, AuthSourceControlWriteScope)) {
      finishRestore();
      return;
    }
    const nextBranch = checkoutResult.value.refName ?? localCheckoutBranchMismatch.threadBranch;
    if (nextBranch !== activeThread.branch) {
      const updateResult = await updateThreadMetadata({
        environmentId,
        input: { threadId: activeThread.id, branch: nextBranch, worktreePath: null },
      });
      if (updateResult._tag === "Failure") {
        finishRestore();
        if (!isAtomCommandInterrupted(updateResult)) {
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: messages(msg("Checkout switched, but the thread could not be updated")),
              description: actionErrorMessage(squashAtomCommandFailure(updateResult), messages),
            }),
          );
        }
        gitStatusQuery.refresh();
        return;
      }
    }
    gitStatusQuery.refresh();
    finishRestore();
    if (currentRouteThreadKeyRef.current === routeThreadKey) {
      window.requestAnimationFrame(() => {
        if (currentRouteThreadKeyRef.current === routeThreadKey) composerRef.current?.focusAtEnd();
      });
    }
  };
  const handleSwitchCheckoutToThreadStable = useStableCallback(() => {
    void handleSwitchCheckoutToThread();
  });
  const activeBackgroundTasks = activeThread ? pendingBackgroundTasks : [];
  const [backgroundWorkStops, setBackgroundWorkStops] = useState<
    Record<string, BackgroundWorkStopRequest | undefined>
  >({});
  const backgroundWorkStop = backgroundWorkStops[`${environmentId}:${activeThreadId}`] ?? null;
  const isStoppingBackgroundWork = isBackgroundWorkStopPending(
    backgroundWorkStop,
    `${environmentId}:${activeThreadId}`,
    pendingBackgroundTasks,
    useDeadlinePassed(backgroundWorkStop?.retryAt ?? null),
  );
  const handleStopBackgroundWork = async () => {
    if (
      isStoppingBackgroundWork ||
      !activeThread ||
      !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)
    )
      return;
    const request: BackgroundWorkStopRequest = {
      threadKey: `${environmentId}:${activeThread.id}`,
      taskIds: pendingBackgroundTasks.map((task) => task.taskId),
      retryAt: null,
    };
    setBackgroundWorkStops((current) => ({ ...current, [request.threadKey]: request }));
    const result = await interruptThreadTurn({
      environmentId,
      input: { threadId: activeThread.id },
    });
    setBackgroundWorkStops((current) =>
      current[request.threadKey] !== request
        ? current
        : {
            ...current,
            [request.threadKey]:
              result._tag === "Failure"
                ? undefined
                : { ...request, retryAt: Date.now() + BACKGROUND_WORK_STOP_RETRY_AFTER_MS },
          },
    );
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        setThreadError(
          activeThread.id,
          thrownErrorMessage(error, messages) ?? messages(msg("Failed to stop background work.")),
        );
      }
    }
  };
  const handleStopBackgroundWorkStable = useStableCallback(handleStopBackgroundWork);
  const openRelatedThreadGenerationRef = useRef(0);
  const readThreadTitles = useAtomCommand(threadTitlesRead, { reportFailure: false });
  // A task delegated to a linked environment opens there; the default is this thread's own.
  // `intent` comes from the rows that open a subagent, and says the thread is one. Without it the
  // link leads to any thread, such as where a message came from, which may be out of reach or gone.
  const onOpenRelatedThread = async (
    threadId: ThreadId,
    threadEnvironmentId: EnvironmentId = environmentId,
    intent?: SideThreadOpenIntent,
  ) => {
    const generation = ++openRelatedThreadGenerationRef.current;
    const threadRef = scopeThreadRef(threadEnvironmentId, threadId);
    const location = router.latestLocation;
    const superseded = () =>
      generation !== openRelatedThreadGenerationRef.current ||
      currentRouteThreadKeyRef.current !== routeThreadKey ||
      router.latestLocation !== location;
    if (intent === undefined) {
      const open = await readLinkedThreadOpen(environmentId, threadEnvironmentId);
      if (superseded()) return;
      // Work from there took a link from there to here, which never promised one back.
      const detail =
        threadDetailRef === null
          ? null
          : appAtomRegistry.get(environmentThreadDetails.threadAtom(threadDetailRef))?.projection;
      const cameFromThere = [
        activeThread?.delegatedFrom,
        detail?.thread.launchedFrom,
        ...(detail?.messages.map((message) => message.linkedSender) ?? []),
      ].some((from) => from?.environmentId === threadEnvironmentId && from.threadId === threadId);
      if (open === "linked" || (open === "unavailable" && !cameFromThere)) {
        void navigate({
          to: "/linked/$viaEnvironmentId/$linkedEnvironmentId/$linkedThreadId",
          params: linkedThreadRouteParams({ viaEnvironmentId: environmentId, ...threadRef }),
        });
        return;
      }
    }
    const isEnvironmentLive = () =>
      appAtomRegistry.get(environmentShell.stateValueAtom(threadEnvironmentId)).status === "live";
    // The shell can leave idle subagent children out, so absence is not deletion there: the
    // route decides from the thread's own detail.
    const shellOmitsChildren =
      appAtomRegistry.get(serverEnvironment.configValueAtom(threadEnvironmentId))
        ?.shellThreadFamilies === true;
    // A just-launched child can reach this timeline before its shell syncs.
    if (!shellOmitsChildren && isEnvironmentLive() && readThreadShell(threadRef) === null) {
      await waitForThreadShell(threadRef, RELATED_THREAD_SHELL_WAIT_MS);
      if (superseded()) return;
    }
    const shell = readThreadShell(threadRef);
    let missing =
      shell === null ? !shellOmitsChildren && isEnvironmentLive() : shell.deletedAt != null;
    // Shells leave archived threads out too, so any thread they lack is asked for.
    if (shell === null && intent === undefined && isEnvironmentLive()) {
      const titles = await readThreadTitles({
        environmentId: threadEnvironmentId,
        input: { threadIds: [threadId] },
      });
      if (superseded()) return;
      // Deleted and unknown threads are absent from the titles; a failed read says nothing.
      missing = titles._tag === "Success" && titles.value[threadId] === undefined;
    }
    if (missing) {
      toastManager.add({
        type: "info",
        title: messages(msg("This thread is no longer available")),
      });
      return;
    }
    // A subagent or side chat opens beside this thread or in its place; its own parent, like any
    // other thread, only in its place.
    if (
      (intent !== undefined || sideThreadKindOf(shell) !== null) &&
      activeThread?.lineage?.parentThreadId !== threadId
    ) {
      openSideThread({
        threadRef,
        panelRef: activeThreadRef,
        intent: intent ?? "primary",
        navigate: (ref) =>
          void navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(ref) }),
      });
      return;
    }
    const routeRef = resolveThreadOpenRoute(threadRef, shell, view !== window);
    if (scopedThreadKey(routeRef) === routeThreadKey) return;
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(routeRef),
    });
  };
  const onOpenRelatedThreadStable = useStableCallback(onOpenRelatedThread);
  const childThreadInputs = useChildThreadInputs(activeThreadRef);
  // A captain's chat shows the requests themselves, above its composer.
  const childInputNow = activeThreadShell?.captain
    ? null
    : childInputNowItem(
        {
          childThreadInputs,
          parentAwaitingUser: Boolean(
            activePendingApproval ||
            activePendingUserInput ||
            activeThreadShell?.hasPendingUserInput,
          ),
          onOpenThread: onOpenRelatedThreadStable,
        },
        messages,
      );

  const sendAppMessage = async (text: string) => {
    if (!isServerThread || activeThreadId === null) {
      throw new Error("Messages from apps need a started thread.");
    }
    const settingsResult = await persistThreadSettingsForNextTurn({
      threadId: activeThreadId,
      createdAt: new Date().toISOString(),
      ...(localCheckoutBranchMismatch ? { branch: localCheckoutBranchMismatch.currentBranch } : {}),
      runtimeMode,
      interactionMode,
    });
    const result =
      settingsResult._tag === "Failure"
        ? settingsResult
        : await startThreadTurn({
            environmentId,
            input: {
              threadId: activeThreadId,
              message: { messageId: newMessageId(), role: "user", text, attachments: [] },
              runtimeMode,
              interactionMode,
              dispatchMode: "queue",
            },
          });
    if (result._tag === "Failure") {
      const error = squashAtomCommandFailure(result);
      throw error instanceof Error ? error : new Error("Could not send the app's message.");
    }
  };
  const sendAppMessageStable = useStableCallback(sendAppMessage);

  const sendStandaloneCommand = async (
    text: string,
    failureMessage: string,
    dispatchMode?: ComposerDispatchMode,
    prepared?: Awaited<ReturnType<typeof prepareTextMessage>>["message"],
  ): Promise<boolean> => {
    if (!activeThread || !clientSettingsHydrated || sendInFlightRef.current) return false;
    if (!activeThread || !clientSettingsHydrated || sendInFlightRef.current) return false;
    const context = composerRef.current?.getSendContext();
    if (!context?.providerAvailable) return false;
    const queued = phase === "running" && dispatchMode === "queue";
    const threadId = activeThread.id;
    const messageId = newMessageId();
    const createdAt = new Date().toISOString();
    sendInFlightRef.current = true;
    beginLocalDispatch();
    setThreadError(threadId, null);
    setOptimisticUserMessages((messages) => [
      ...messages,
      {
        id: messageId,
        role: "user",
        text,
        runId: null,
        createdAt,
        updatedAt: createdAt,
        streaming: false,
        ...(queued
          ? { inputIntent: "queued_turn" as const }
          : phase === "running" && dispatchMode === "steer"
            ? { inputIntent: "steer" as const }
            : {}),
      },
    ]);
    scrollToEnd();
    // Commands settle into a result, so this always runs.
    const settingsResult = await persistThreadSettingsForNextTurn({
      threadId,
      createdAt,
      ...(localCheckoutBranchMismatch ? { branch: localCheckoutBranchMismatch.currentBranch } : {}),
      runtimeMode,
      interactionMode: context.interactionMode,
    });
    const result =
      settingsResult._tag === "Failure"
        ? settingsResult
        : await startThreadTurn({
            environmentId,
            input: {
              threadId,
              message: {
                messageId,
                role: "user",
                text,
                ...(prepared ?? {
                  attachments: [],
                  ...referencedForkMessageContext(threadId, text),
                }),
              },
              modelSelection: context.selectedModelSelection,
              runtimeMode,
              interactionMode: context.interactionMode,
              ...(dispatchMode ? { dispatchMode } : {}),
              createdAt,
            },
          });
    if (result._tag === "Failure") {
      setOptimisticUserMessages((messages) =>
        messages.filter((message) => message.id !== messageId),
      );
      // ChatView stays mounted across threads, so this state may now be another thread's send.
      if (currentRouteThreadKeyRef.current === routeThreadKey) resetLocalDispatch();
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        setThreadError(threadId, thrownErrorMessage(error, messages) ?? failureMessage);
      }
    } else {
      clearUsageLimitsFor(routeThreadKey);
    }
    sendInFlightRef.current = false;
    return result._tag !== "Failure";
  };
  const sendStandaloneCommandStable = useStableCallback(sendStandaloneCommand);
  // A citation's comment can name the composer's attachments and records. They travel with it,
  // uploaded first, and attachments only it named leave the composer once it lands.
  const prepareCitation = async (text: string) => {
    if (!activeThread) return null;
    const draft = composerRef.current?.getSendContext();
    try {
      const prepared = await prepareTextMessage({
        environmentId,
        sourceThreadId: activeThread.id,
        draftTarget: composerDraftTarget,
        draft,
        text,
      });
      return {
        ...prepared,
        // The quote leaves the prompt once it lands; what is left decides what stays.
        drop: (release: boolean) =>
          dropTextAttachments({
            draftTarget: composerDraftTarget,
            attachments: prepared.attachments,
            remainingPrompt: (composerRef.current?.getSendContext().prompt ?? "").replace(text, ""),
            release,
          }),
      };
    } catch (error) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: m(msg("Could not send the quote")),
          description: thrownErrorMessage(error, m) ?? undefined,
        }),
      );
      return null;
    }
  };
  // A citation comment sends on its own, leaving the rest of the composer for later.
  const sendCitationStable = useStableCallback(
    async (text: string, dispatchMode: ComposerDispatchMode) => {
      const prepared = await prepareCitation(text);
      if (!prepared) return false;
      const sent = await sendStandaloneCommand(
        text,
        "Failed to send the citation.",
        dispatchMode,
        prepared.message,
      );
      if (sent) prepared.drop(true);
      return sent;
    },
  );
  const announceCitationDelivered = (title: string, threadRef: ScopedThreadRef) => {
    toastManager.add(
      stackedThreadToast({
        type: "success",
        title,
        timeout: 5000,
        actionProps: {
          children: m(msg({ context: "verb, opens the thread" })`Open`),
          onClick: () => {
            void navigate({
              to: "/$environmentId/$threadId",
              params: buildThreadRouteParams(threadRef),
            });
          },
        },
      }),
    );
  };
  // Saving the quote into another composer takes its chips' records and attachments along.
  const moveCitation = (input: {
    from: {
      threadId: ThreadId;
      draftTarget: ComposerThreadTarget;
      draft: ReturnType<ChatComposerHandle["getSendContext"]> | undefined;
    };
    to: Parameters<typeof copyTextContent>[0]["to"];
    text: string;
  }) => {
    copyTextContent(input);
    const { draft, draftTarget } = input.from;
    if (!draft) return;
    const moved = referencedDraftContent(draft, input.text);
    dropTextAttachments({
      draftTarget,
      attachments: [...moved.images, ...moved.files],
      remainingPrompt: draft.prompt.replace(input.text, ""),
      release: false,
    });
  };
  // A citation the comment panel sends to a new thread starts it with the project and model the
  // reader picked, and leaves the reader here. In this thread's own project it shares this
  // checkout; another project starts at that project's root.
  const startCitationThread = async (
    destination: Extract<CitationDestination, { kind: "new-thread" }>,
    text: string,
  ): Promise<boolean> => {
    if (!activeThread || !isServerThread) return false;
    const prepared = await prepareCitation(text);
    if (!prepared) return false;
    const sameProject = destination.projectId === activeProject?.id;
    const createdAt = new Date().toISOString();
    const nextThreadId = newThreadId();
    const nextThreadRef = scopeThreadRef(activeThread.environmentId, nextThreadId);
    const title = deriveThreadTitleSeed({ text, attachments: [] });
    const result = await startThreadTurn({
      environmentId,
      input: {
        threadId: nextThreadId,
        bootstrap: {
          createThread: {
            projectId: destination.projectId,
            title,
            modelSelection: destination.modelSelection,
            runtimeMode,
            interactionMode: "default",
            branch: sameProject ? activeThreadBranch : null,
            worktreePath: sameProject ? activeThread.worktreePath : null,
            createdAt,
          },
        },
        message: { messageId: newMessageId(), role: "user", text, ...prepared.message },
        modelSelection: destination.modelSelection,
        titleSeed: title,
        runtimeMode,
        interactionMode: "default",
        createdAt,
      },
    });
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: m(msg("Could not start the thread")),
            description: thrownErrorMessage(error, m) ?? undefined,
          }),
        );
      }
      return false;
    }
    prepared.drop(true);
    announceCitationDelivered("Started a new thread", nextThreadRef);
    return true;
  };
  // Saving to a new thread opens one with the quote in its composer, unsent.
  const openCitationInNewThread = async (
    destination: Extract<CitationDestination, { kind: "new-thread" }>,
    text: string,
  ): Promise<boolean> => {
    const sourceThreadId = activeThread?.id;
    const draft = composerRef.current?.getSendContext();
    const sourceDraftTarget = composerDraftTarget;
    const opened = await handleNewThread(scopeProjectRef(environmentId, destination.projectId));
    if (!opened) return false;
    if (sourceThreadId) {
      moveCitation({
        from: { threadId: sourceThreadId, draftTarget: sourceDraftTarget, draft },
        to: { threadId: opened.threadId, draftTarget: opened.draftId },
        text,
      });
    }
    const store = useComposerDraftStore.getState();
    store.setModelSelection(opened.draftId, destination.modelSelection, {
      explicit: true,
      replaceOptions: true,
    });
    store.setPrompt(
      opened.draftId,
      appendCitationToPrompt(store.getComposerDraft(opened.draftId)?.prompt ?? "", text),
    );
    return true;
  };
  // Joins the group of the thread it was picked under, like the header's New tab.
  const createCitationTab = async (
    destination: Extract<CitationDestination, { kind: "new-tab" }>,
  ): Promise<ScopedThreadRef | null> => {
    const prepared = readPreparedConnection(environmentId);
    if (!prepared) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: m(msg("Could not create tab")),
          description: m(msg("This environment is not connected.")),
        }),
      );
      return null;
    }
    const tabRef = scopeThreadRef(environmentId, newThreadId());
    try {
      await runConnected(
        createThreadTab(prepared, destination.threadId, {
          threadId: tabRef.threadId,
          modelSelection: destination.modelSelection,
        }),
      );
      await waitForThreadShell(tabRef);
      return tabRef;
    } catch (cause) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: m(msg("Could not create tab")),
          description: thrownErrorMessage(cause, m) ?? undefined,
        }),
      );
      return null;
    }
  };
  // The comment panel's other destinations. The quote travels as the same serialized link a
  // composer citation sends, so the destination shows its chip and can open the source.
  const sendCitationElsewhere = async (
    destination: Exclude<CitationDestination, { kind: "here" }>,
    action: CitationDestinationAction,
    text: string,
  ): Promise<boolean> => {
    if (!activeThread || !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)) {
      return false;
    }
    if (destination.kind === "new-thread") {
      return action === "send"
        ? startCitationThread(destination, text)
        : openCitationInNewThread(destination, text);
    }
    if (destination.kind === "new-tab") {
      const tab = await createCitationTab(destination);
      return tab === null
        ? false
        : sendCitationToThread(
            {
              kind: "thread",
              threadId: tab.threadId,
              title: m(msg`a new tab in ${{ title: destination.title }}`),
            },
            action,
            text,
          );
    }
    return sendCitationToThread(destination, action, text);
  };
  const sendCitationToThread = async (
    destination: Extract<CitationDestination, { kind: "thread" }>,
    action: CitationDestinationAction,
    text: string,
  ): Promise<boolean> => {
    if (!activeThread) return false;
    const targetRef = scopeThreadRef(environmentId, destination.threadId);
    const targetTitle = destination.title || m(msg("Untitled thread"));
    if (action === "save") {
      moveCitation({
        from: {
          threadId: activeThread.id,
          draftTarget: composerDraftTarget,
          draft: composerRef.current?.getSendContext(),
        },
        to: { threadId: destination.threadId, draftTarget: targetRef },
        text,
      });
      const store = useComposerDraftStore.getState();
      store.setPrompt(
        targetRef,
        appendCitationToPrompt(store.getComposerDraft(targetRef)?.prompt ?? "", text),
      );
      announceCitationDelivered(
        m(msg`Added to the composer in ${{ title: targetTitle }}`),
        targetRef,
      );
      return true;
    }
    const prepared = await prepareCitation(text);
    if (!prepared) return false;
    if (action === "draft") {
      const saved = await messageDraftActions.save(environmentId, {
        threadId: destination.threadId,
        text,
        ...prepared.message,
      });
      if (saved === null) return false;
      prepared.drop(true);
      announceCitationDelivered(m(msg`Saved as a draft in ${{ title: targetTitle }}`), targetRef);
      return true;
    }
    const target = readThreadShell(targetRef);
    if (!target) return false;
    const dispatchMode = resolveComposerDispatchMode({
      running: threadRuntimeIsActive(target.runtime),
      alternateModifier: false,
      activeTurnDefault: settings.followUpBehavior,
    });
    const result = await startThreadTurn({
      environmentId,
      input: {
        threadId: target.id,
        message: { messageId: newMessageId(), role: "user", text, ...prepared.message },
        modelSelection: target.modelSelection,
        runtimeMode: target.runtimeMode,
        interactionMode: target.interactionMode,
        dispatchMode,
        createdAt: new Date().toISOString(),
      },
    });
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: m(msg`Could not send to ${{ target: targetTitle }}`),
            description: thrownErrorMessage(error, m) ?? undefined,
          }),
        );
      }
      return false;
    }
    prepared.drop(true);
    announceCitationDelivered(
      dispatchMode === "queue"
        ? m(msg`Queued in ${{ title: targetTitle }}`)
        : m(msg`Sent to ${{ title: targetTitle }}`),
      targetRef,
    );
    return true;
  };
  const sendCitationElsewhereStable = useStableCallback(sendCitationElsewhere);
  const activeGoal = activeThreadShell?.goal ?? null;
  const goalNow =
    activeThread && activeGoal !== null
      ? goalNowItem(
          {
            threadId: activeThread.id,
            goal: activeGoal,
            driver: threadDriver,
            isWorking,
            onSendCommand: sendStandaloneCommandStable,
            locale,
          },
          messages,
        )
      : null;

  const forceStop = useForceStopThread(environmentId);
  const anyRunStop = useAtomValue(
    threadDetailRef ? environmentThreadDetails.runStopAtom(threadDetailRef) : NO_RUN_STOP_ATOM,
  );
  // A background Stop matters only while that work is still pending.
  const runStop = anyRunStop?.background && activeBackgroundTasks.length === 0 ? null : anyRunStop;
  const runStopNow =
    activeThread && runStop !== null
      ? runStopNowItem({
          resolve: messages,
          locale,
          environmentId,
          threadId: activeThread.id,
          stop: runStop,
          canForceStop: forceStop.canForceStop,
          forceStopping: forceStop.stoppingThreadId === activeThread.id,
          onForceStop: () => void forceStop.forceStopThread(activeThread.id, runStop.runId),
        })
      : null;
  const backgroundWorkNow = activeThread
    ? backgroundWorkNowItems(
        {
          environmentId,
          threadId: activeThread.id,
          tasks: activeBackgroundTasks,
          turnItems,
          locale,
          onViewAgents,
          stopDisabled: !canOperateThread || runIsLive || isStoppingBackgroundWork,
          stopping: isStoppingBackgroundWork,
          onStop: handleStopBackgroundWorkStable,
          onOpenThread: onOpenRelatedThreadStable,
        },
        messages,
      )
    : null;
  const snoozedUntil = activeThreadShell?.snoozedUntil ?? null;
  const settledAt = activeThreadShell?.settledAt ?? null;
  const threadStatusLine = activeThreadSnoozed ? (
    limitRecoveryHoldsSnooze ? null : (
      <SnoozedThreadStatusLine
        snoozedUntil={snoozedUntil}
        isUnsnoozing={isUnsnoozing}
        actionDisabled={!canTriageThread || isUnsnoozing}
        onAction={() => void handleUnsnoozeActiveThreadStable()}
      />
    )
  ) : activeThreadSettled ? (
    <SettledThreadStatusLine
      settledAt={settledAt}
      isUnsettling={isUnsettling}
      actionDisabled={!canTriageThread || isUnsettling}
      onAction={() => void handleUnsettleActiveThreadStable()}
    />
  ) : activeThreadWokeVisible ? (
    <ThreadStatusLine
      icon={<AlarmClockIcon />}
      label={gt`Woke from snooze`}
      actionLabel={gt`Dismiss`}
      onAction={acknowledgeActiveThreadWokeStable}
    />
  ) : null;
  const toastThreadActionFailure =
    (title: string) => (result: AtomCommandResult<unknown, unknown>) => {
      if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
      const error = squashAtomCommandFailure(result);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title,
          description: thrownErrorMessage(error, messages) ?? messages(msg("An error occurred.")),
        }),
      );
    };
  const shortcuts = {
    "thread.toggleRead": ({ event }) => {
      if (
        activeThreadRef === null ||
        eventDocument(event).querySelector(TYPE_TO_FOCUS_FLOATING_LAYER_SELECTOR) !== null
      ) {
        return false;
      }
      const thread = readThreadShell(activeThreadRef);
      if (
        !thread ||
        (thread.lastVisitedAt !== undefined &&
          !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)) ||
        !canMarkLatestRunUnread(thread.latestRun) ||
        !threadRuntimeCanArchive(thread.runtime) ||
        thread.source.latestRunQuiet === true
      ) {
        return false;
      }
      if (event.repeat) return;
      const lastVisitedAt = resolveThreadLastVisitedAt(
        thread.lastVisitedAt,
        useUiStateStore.getState().threadLastVisitedAtById[scopedThreadKey(activeThreadRef)],
      );
      if (hasUnseenCompletion({ ...thread, lastVisitedAt })) {
        const completedAt = thread.latestRun?.completedAt ?? thread.updatedAt;
        const visitedAt =
          Date.parse(thread.updatedAt) > Date.parse(completedAt) ? thread.updatedAt : completedAt;
        markThreadVisited(activeThreadRef, visitedAt);
      } else {
        markThreadUnread(activeThreadRef);
      }
    },
    "thread.settle": ({ event }) => {
      if (eventDocument(event).querySelector(TYPE_TO_FOCUS_FLOATING_LAYER_SELECTOR) !== null)
        return false;
      if (!threadTriagePermitted(environmentId)) return false;
      // A held key would toggle back on every repeat; act on the first press only.
      if (event.repeat || !activeThreadShell || !activeThreadRef || !serverConfigLoaded) return;
      if (activeThreadSettled) {
        void handleUnsettleActiveThread();
        return;
      }
      if (settleAndAdvance(activeThreadRef)) return;
      void settleThread(activeThreadRef).then(
        toastThreadActionFailure(messages(msg("Failed to settle thread"))),
      );
    },
    "thread.pin": ({ event }) => {
      if (eventDocument(event).querySelector(TYPE_TO_FOCUS_FLOATING_LAYER_SELECTOR) !== null)
        return false;
      // An open project list pins its highlighted project with this key instead.
      if (
        event.target instanceof Element &&
        event.target.closest('[role="combobox"][aria-expanded="true"]') !== null
      ) {
        return false;
      }
      if (!readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)) return false;
      if (event.repeat || !activeThreadShell || !activeThreadRef || !serverConfigLoaded) return;
      void (
        activeThreadPinned ? confirmAndUnpinThread(activeThreadRef) : pinThread(activeThreadRef)
      ).then(
        toastThreadActionFailure(
          activeThreadPinned
            ? messages(msg("Failed to unpin thread"))
            : messages(msg("Failed to pin thread")),
        ),
      );
    },
    // In the main window it opens the thread's own window; in that window it is the way back.
    "thread.popout": ({ event }) => {
      if (eventDocument(event).querySelector(TYPE_TO_FOCUS_FLOATING_LAYER_SELECTOR) !== null)
        return false;
      // An unsent draft has no thread to move.
      if (!threadPopoutsSupported || !activeThreadShell || !activeThreadRef) return false;
      if (returnToMainWindow === null && !getClientSettings().threadPopoutWindowsEnabled)
        return false;
      if (event.repeat) return;
      if (returnToMainWindow) returnToMainWindow();
      else popOutThread(activeThreadRef, messages);
    },
    "thread.regenerateTitle": ({ event }) => {
      if (eventDocument(event).querySelector(TYPE_TO_FOCUS_FLOATING_LAYER_SELECTOR) !== null)
        return false;
      if (!readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)) return false;
      if (event.repeat || !activeThreadShell || !activeThreadRef || !serverConfigLoaded) return;
      if (activeThreadShell.titleRegeneration != null) return;
      void regenerateThreadTitle({
        environmentId: activeThreadRef.environmentId,
        input: { threadId: activeThreadRef.threadId },
      }).then((result) => {
        const toast = titleRegenerationToast([result], messages);
        if (toast) toastManager.add(toast);
      });
    },
  } satisfies ChatShortcutCommands;
  return {
    shortcuts,
    acknowledgeActiveThreadWoke,
    activeBranchMismatchKey,
    // A Stop that went unanswered needs the user; one in progress is the thread's work.
    attentionNow:
      runStop?.state === "unresponsive"
        ? runStopNow
        : (backgroundWorkNow?.userAction ?? childInputNow),
    workNow: runStop?.state === "stopping" ? runStopNow : (backgroundWorkNow?.background ?? null),
    childInputNow,
    goalNow,
    handleSwitchCheckoutToThread,
    handleSwitchCheckoutToThreadStable,
    isRestoringThreadBranch,
    onOpenRelatedThread,
    onOpenRelatedThreadStable,
    sendStandaloneCommand,
    setBranchMismatchDismissTick,
    showBranchMismatchBanner,
    sendAppMessageStable,
    sendCitationStable,
    sendCitationElsewhereStable,
    threadStatusLine,
  };
}
