import { useProjectPin } from "../hooks/useProjectGroupUpdate";
import { isEditableFocused } from "../lib/editableFocus";
import { isScopedSelectAllEvent } from "../lib/selectAll";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { type M, msg, T, useGT, useMessages, plural, part } from "gt-react";
import { useSearchQueryHistoryStore } from "../searchQueryHistoryStore";
import { attachSidebarTree } from "../lib/sidebarTree";
import { useSidebarProjectFolders } from "./sidebar/useSidebarProjectFolders";
import { useUiStateStore } from "../uiStateStore";
import {
  SidebarProjectFolderHeader,
  sidebarFolderRowId,
} from "./sidebar/SidebarProjectFolderHeader";
import { openSidebarIntegrationLink } from "./sidebar/integrationLinks";
import { useSidebarTabs } from "./sidebar/useSidebarTabs";
import { createSidebarRowTabs } from "./sidebar/SidebarTabRows";
import { groupSidebarThreadsByName, projectSidebarPages } from "./sidebar/pageProjection";
import {
  sidebarThreadView,
  sidebarScopedMemberKeys,
  widenSidebarScopes,
  buildSidebarFilterFacets,
  sidebarGroupPage,
  type SidebarScope,
} from "./sidebar/organization.logic";
import { useSidebarProjectScope } from "./sidebar/useSidebarProjectScope";
import { useSidebarOrganization } from "./sidebar/useSidebarOrganization";
import { useSidebarFilterDefaults } from "./sidebar/useSidebarFilterDefaults";
import { ALL_SCOPE, sidebarPageChanges, sidebarScopeChanges } from "./sidebar/filterDefaults.logic";
import { createSidebarGroupActions } from "./sidebar/groupActions";
import {
  partitionSidebarThreads,
  isOptimisticDropReleased,
  type SidebarOptimisticDrop,
} from "./sidebar/partitionThreads";
import { SidebarGroupHeader } from "./sidebar/SidebarGroupHeader";
import { type ScopedProjectRef, type ScopedThreadRef } from "@t3tools/contracts/environment";
import { EnvironmentId, ProjectId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { type ContextMenuSource } from "@t3tools/contracts/ipc";
import { CollapsibleSectionHeader } from "./ui/collapsible-section-header";
import {
  dropThreadContext,
  endThreadContextDrag,
  moveThreadContextDrag as moveThreadContextDragGhost,
} from "./chat/threadContextDrag";
import { discardComposerDraft } from "../lib/discardComposerDraft";
import { requestCustomSnooze } from "./customSnoozeDialogStore";
import { useAtomValue } from "@effect/atom-react";
import * as Schema from "effect/Schema";
import {
  DndContext,
  useSensor,
  useSensors,
  type AutoScrollOptions,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
  type Modifier,
} from "@dnd-kit/core";
import { SortableContext } from "@dnd-kit/sortable";
import { restrictToFirstScrollableAncestor, restrictToVerticalAxis } from "@dnd-kit/modifiers";
import {
  canSnooze,
  effectiveSnoozed,
  threadWokeAt,
} from "@t3tools/client-runtime/state/thread-settled";
import {
  asLaunchingThread,
  createInboxReturnTracker,
  inboxActiveOrder,
} from "@t3tools/client-runtime/state/thread-inbox";
import {
  canLeadThreadList,
  threadGroupSnoozeTargets,
  THREAD_LIST_SETTLED_INITIAL_COUNT,
  THREAD_LIST_SETTLED_PAGE_COUNT,
} from "@t3tools/client-runtime/state/thread-list";
import { threadLocation } from "@t3tools/client-runtime/state/thread-backups";
import { openedThreadCopy } from "@t3tools/client-runtime/state/thread-copies";
import { availableSelectedKeys } from "@t3tools/client-runtime/state/thread-selection";
import { activeSortKeys, sortSettledThreads } from "@t3tools/client-runtime/state/thread-sort";
import { readNewThreadProjectRef } from "../lib/newThreadProject";
import {
  pinnedThreadsByGroup,
  threadGroupDestinations,
  threadGroupPinTargets,
} from "@t3tools/client-runtime/state/thread-groups";
import {
  filterSearchableThreads,
  leadFor,
  makeThreadListSearchScope,
  nextShownOrder,
  threadSearchMatchKey,
  threadSearchSubject,
  type ShownOrder,
} from "@t3tools/client-runtime/state/thread-search";
import { foldSearchQuery, rankMessageMatches } from "@t3tools/shared/paletteSearch";
import { findForMessageMatch, openThreadFindOnQuery } from "./chat/threadFindStore";
import {
  threadRuntimeCanArchive,
  type EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import { threadTabGroupHeaderTarget } from "@t3tools/client-runtime/thread-tabs";
import { useHiddenTabThreads } from "./sidebar/useHiddenTabThreads";
import { resolveThreadTabTarget, useThreadTabRecencyStore } from "../threadTabRecencyStore";
import { hasUnseenCompletion } from "@t3tools/client-runtime/state/thread-status";
import {
  parseScopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
  scopedThreadKey,
} from "@t3tools/client-runtime/environment";
import {
  resolveListedAncestorThreadRef,
  type OlderSettledScope,
} from "@t3tools/client-runtime/state/threads";

import { ChevronDownIcon, PlusIcon } from "lucide-react";
import {
  memo,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import { flushSync } from "react-dom";
import { useStore } from "zustand";
import { type AnyRouter, type HistoryState, useMatches, useRouter } from "@tanstack/react-router";

import {
  isAtomCommandInterrupted,
  settlePromise,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import { isElectron } from "../env";
import {
  resolveShortcutCommand,
  shortcutLabelForCommand,
  threadJumpCommandForIndex,
  threadJumpIndexFromCommand,
  threadTraversalDirectionFromCommand,
} from "../keybindings";
import { isModelPickerOpen } from "../modelPickerVisibility";
import { isMacPlatform, cn } from "~/lib/utils";
import { readLocalApi } from "../localApi";
import { configuredHostedAppUrl } from "../hostedPairing";
import { useSidebarPendingFileDropStore } from "../sidebarPendingFileDropStore";
import { SidebarFolderDrop } from "./sidebar/SidebarFolderDrop";
import {
  buildProjectGroups,
  memberIconFallbacks,
  pickableProjectGroups,
  projectDisplayNamesByKey,
  selectProjectGroupingSettings,
} from "@t3tools/client-runtime/state/project-grouping";
import {
  buildSidebarProjectPickerEntries,
  projectGroupsSpanEnvironments,
  getSidebarProjectSettingsKey,
  type SidebarProjectSnapshot,
} from "../sidebarProjectGrouping";
import {
  getThreadKeysToDeselectAfterDelete,
  useThreadSelectionStore,
} from "../threadSelectionStore";
import {
  canTurnThreadIntoProject,
  readThreadSubscriptionLimitGuard,
  useMarkThreadVisited,
  useThreadActions,
} from "../hooks/useThreadActions";
import {
  captainMenuState,
  captainOfMenu,
  groupThreadsFor,
  linkedCaptainOf,
} from "@t3tools/client-runtime/state/captain";
import {
  captainRefOf,
  readCaptainClaims,
  readCaptains,
  readCaptainsFor,
  threadRefsOf,
  useMoveToCaptain,
} from "../hooks/useMoveToCaptain";
import { useSetThreadCaptain } from "../hooks/useSetThreadCaptain";
import { useHandleNewThread } from "../hooks/useHandleNewThread";
import { useRestartAgentSessionWithToast } from "../hooks/useRestartAgentSession";
import { newThreadOnBranch } from "../hooks/useThreadActionMenu";
import { useSidebarProjectGroups } from "../hooks/useSidebarProjectGroups";
import { isCommandPaletteOpen, openCommandPalette } from "../commandPaletteBus";
import { registerAdvanceToNextThread } from "../advanceToNextThread";
import { registerSettleAndAdvance, registerSnoozeAndAdvance } from "../settleAndAdvance";
import { resolveThreadActionProjectRef, startNewThreadFromContext } from "../lib/chatThreadActions";
import {
  useClientSettings,
  updateClientSettings,
  useBoringSidebarEnabled,
} from "../hooks/useSettings";
import { useCopyToClipboard } from "../hooks/useCopyToClipboard";
import { useLocalStorage } from "../hooks/useLocalStorage";
import {
  useEnvironmentIdentities,
  useConnectedEnvironmentIds,
  useEnvironmentMachines,
  usePrimaryEnvironmentId,
} from "../state/environments";
import {
  readEnvironmentLinkIntegrations,
  readProject,
  readThreadShell,
  useProjects,
  useServerConfigs,
  useQuietThreadShells,
  useDelegatedUnderParent,
  readEnvironmentCaptainsEnabled,
  readEnvironmentThreadGroupsEnabled,
} from "../state/entities";
import {
  providerEntriesByEnvironmentAtom,
  type ProviderEntrySummary,
} from "../state/providerEntries";

import { usePagePanelRef } from "../state/pagePanel";
import { primaryServerKeybindingsAtom } from "../state/server";

import { otherCopiesStayLines, readThreadCopies, useThreadCopies } from "../state/threadCopies";
import { isLatestPendingTriage, threadEnvironment } from "../state/threads";
import { useOlderSettledShelf, useOlderSettledShelfGrowth } from "../state/olderSettledShelf";
import { useThreadSearch } from "../state/queries";
import { threadTriagePermitted, useOrchestrationCommand } from "../state/use-orchestration-command";
import {
  readEnvironmentScope,
  useEnvironmentScope,
  useEnvironmentsWithScope,
} from "../state/session";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { canShareWithGuestAtom } from "./chat/guestShareAvailability";
import { openGuestShareDialog } from "./chat/guestShareDialogState";
import { canMoveThreadWorkspace, openThreadWorkspaceDialog } from "../state/threadWorkspace";
import { openThreadHandoffDialog, readCanMoveThreadLocation } from "../state/threadHandoff";
import { readCanBackUpThreads, storedCopiesGoLines } from "../state/threadBackups";
import { runThreadBackupAction } from "./threadBackups/threadBackupActions";
import {
  buildThreadRouteParams,
  resolveActiveThreadRouteRef,
  resolveThreadRouteTarget,
} from "../threadRoutes";
import type { SidebarThreadSummary } from "../types";
import { threadMoveTargets } from "@t3tools/client-runtime/state/projects";
import { resolveSidebarRowLayout } from "./sidebar/sidebarRowLayout";
import { ProjectEnvironmentBadge } from "./ProjectEnvironmentBadge";
import {
  buildDraftActionMenuItems,
  buildCaptainMoveItems,
  buildGroupMenuItems,
  buildThreadActionMenuItems,
  joinMenuGroups,
  canMarkLatestRunUnread,
  isThreadTriageAction,
  threadActionRequiresOperate,
  collectThreadGroupNames,
  resolveThreadGroupMenuPick,
  resolveThreadProjectMenuPick,
} from "./threadActionMenu.logic";
import { isGitHubProject } from "@t3tools/client-runtime/state/github-issues";
import { openTranscriptExportDialog } from "./TranscriptExportDialog";
import { closeThreadPopout, isThreadPoppedOut, threadPopoutsSupported } from "../threadPopoutStore";
import { popOutThread } from "../threadPopoutActions";
import {
  applySidebarThreadDrop,
  buildBulkTitleRegenerationContextMenuItem,
  buildBulkUnpinContextMenuItem,
  deleteSelectedThreadEntries,
  sidebarTabGroupRowKey,
  sidebarTabNeighbourKey,
  isSidebarNestedLinkClick,
  isTrailingDoubleClick,
  planSidebarGroupMove,
  planSidebarThreadDrop,
  resolveAdjacentThreadId,
  resolveSidebarSweepKeys,
  resolveSidebarDropTarget,
  resolveSidebarDropVerb,
  resolveThreadLastVisitedAt,
  searchSidebarThreads,
  shouldCreateNewThreadInCurrentProject,
  resolveScopedNewThreadProjectRef,
  shouldNavigateAfterThreadPark,
  sidebarListItemId,
  sidebarThreadKeyAtY,
  withSidebarTabThreads,
  threadShortcutContext,
  useThreadJumpHintsVisible,
  type SidebarListItem,
  type SidebarSection,
} from "./Sidebar.logic";
import {
  createSidebarCollisionDetection,
  createSidebarSortingStrategy,
  isOverMoveTarget,
  restingBox,
  restrictBelowSidebarLabel,
  restrictCarriedRowsToScrollContent,
} from "./Sidebar.drag";
import { SidebarPointerSensor } from "./Sidebar.pointer";
import { createSidebarListMotion } from "./Sidebar.motion";
import { createSidebarShiftGuard } from "./Sidebar.shiftGuard";
import { pickSnoozePreset, resolveSnoozePresets, type SnoozePreset } from "./Sidebar.snooze";
import { useThreadTabActions } from "./chat/ThreadTabs";
import {
  SPLIT_VIEW_HIDDEN_MEDIA_QUERY,
  useSplitPartner,
  useSplitViewActions,
} from "./chat/splitPane";
import { useMediaQuery } from "../hooks/useMediaQuery";
import { splitMenuAction, useSplitViewStore } from "../splitViewStore";

import { useNowMinute } from "../hooks/useNowMinute";
import { useStableCallback } from "../hooks/useStableCallback";
import {
  resolveSidebarRouteReveal,
  useActiveRowReveal,
  type SidebarRouteReveal,
} from "./sidebar/routeReveal";
import { stackedThreadToast, toastManager } from "./ui/toast";
import { titleRegenerationToast } from "./threadTitleRegenerationToast";
import { copyThreadReference } from "../lib/copyThreadReference";
import { threadChipCopyTarget } from "@t3tools/client-runtime/thread-reference";
import { blockConfirmationShortcut, isInsideKeybindingCapture } from "../shortcuts/dispatcher";
import { Button } from "./ui/button";
import { SidebarContent, SidebarGroup, useSidebarMobile } from "./ui/sidebar";
import {
  joinableGroups,
  openThreadGroupDialog,
  ungrouped,
  useSetThreadGroups,
} from "./ThreadGroupDialog";
import {
  outlineGroupId,
  outlineSection,
  SidebarThreadGroup,
  useSidebarOutlines,
} from "./sidebar/SidebarThreadGroup";
import { SidebarChromeFooter, SidebarChromeHeader } from "./sidebar/SidebarChrome";
import { SidebarAttentionInbox } from "./sidebar/SidebarAttentionInbox";
import { isSidebarUtilityPage } from "./sidebar/mainAppLocation";
import { onNavigationBlocked } from "../lib/navigationBlockers";
import { restoreFocusOnThreadReenter } from "../lib/terminalFocus";
import { SidebarThreadHeader } from "./sidebar/SidebarThreadHeader";
import {
  SidebarFilterMenu,
  SidebarFilterPills,
  sidebarPageLabeler,
} from "./sidebar/SidebarFilterMenu";
import { requestThreadGroup } from "./NamedThreadGroupDialog";

import { SidebarTabsMenu } from "./sidebar/SidebarTabsMenu";
import { DraftId, useComposerDraftStore, usePromotingDraftThreadKeys } from "../composerDraftStore";
import { useComposerHandleContext } from "../composerHandleContext";
import { selectThreadTerminalUiState, useTerminalUiStateStore } from "../terminalUiStateStore";
import { useShownThreadRouteTarget } from "../hooks/useShownThreadRouteTarget";
import {
  activeSearchResultIndex,
  createSearchHighlight,
  SidebarRecentSearches,
  SidebarThreadSearchResults,
} from "./sidebar/SidebarSearchResults";
import { SortableThreadRow, type SidebarSweepAction } from "./sidebar/SidebarThreadRow";
import {
  SidebarDraftBlock,
  useDraftTerminalLabels,
  useSidebarDrafts,
} from "./sidebar/SidebarDraftBlock";
import {
  SortableSidebarMarker,
  SidebarSectionPlaceholder,
  SidebarDragBoundary,
  SidebarSectionHeader,
} from "./sidebar/SidebarListMarkers";

declare module "@tanstack/react-router" {
  interface HistoryState {
    sidebarFileDropId?: string;
  }
}

let nextFileDropNavigationId = 0;

const SETTLED_TAIL_INITIAL_COUNT = THREAD_LIST_SETTLED_INITIAL_COUNT;
const SETTLED_TAIL_PAGE_COUNT = THREAD_LIST_SETTLED_PAGE_COUNT;
const EMPTY_PROVIDER_ENTRIES: ReadonlyMap<string, ProviderEntrySummary> = new Map();
// Most sidebar renders, such as each environment's reconnect, leave a row's props unchanged.
const MemoSortableThreadRow = memo(SortableThreadRow);

// Rows call the strategy only while dragging, so between drags one fixed strategy keeps them still.
const IDLE_SORTING_STRATEGY = () => null;

// A new strategy changes SortableContext's value, which re-renders every row. React Compiler can't
// memoize one built in the sidebar body from the derived drag order, but it memoizes one built here.
function SidebarSortableContext({
  children,
  items,
  dragging,
  enabled,
  settledOrder,
  settledExpanded,
  settledVisibleCount,
  routeThreadKey,
  snoozedThreadCount,
}: Required<
  Omit<Parameters<typeof createSidebarSortingStrategy>[0], "cardHeight" | "slimHeight">
> & {
  dragging: boolean;
  children: ReactNode;
}) {
  const strategy = dragging
    ? createSidebarSortingStrategy({
        items,
        enabled,
        settledOrder,
        settledExpanded,
        settledVisibleCount,
        routeThreadKey,
        snoozedThreadCount,
      })
    : IDLE_SORTING_STRATEGY;
  return (
    <SortableContext items={items.map(sidebarListItemId)} strategy={strategy}>
      {children}
    </SortableContext>
  );
}

const EMPTY_THREADS: readonly EnvironmentThreadShell[] = [];
const EMPTY_DRAGGED_ORDER: readonly string[] = [];
const SIDEBAR_PAGE_BY_MARKER = {
  "automations-header": "automations",
  "snoozed-header": "snoozed",
  "hidden-header": "hidden",
  "settled-header": "settled",
} as const;
const EMPTY_DRAFT_IDS: readonly DraftId[] = [];

const REVEAL_ROW_CLASS_NAME =
  "flex h-9 w-full cursor-pointer items-center gap-2.5 rounded-md px-2.5 text-left text-sm text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground aria-disabled:cursor-default";
const WORKING_SHELF_EXPANDED_KEY = "t3code:sidebar:working-expanded";
const inboxReturns = createInboxReturnTracker();

function scrollSidebarToTop(content: HTMLElement | null) {
  content?.closest("[data-slot=scroll-area-viewport]")?.scrollTo({ top: 0 });
}

/** A selected thread can lose its row, as in a collapsed group. Bulk actions must leave it alone. */
function selectedListedThreadKeys(listedThreadKeys: readonly string[]): string[] {
  const { selectedThreadKeys } = useThreadSelectionStore.getState();
  return [...availableSelectedKeys(selectedThreadKeys, new Set(listedThreadKeys))];
}

function canOperateThreads(
  threads: ReadonlyArray<Pick<SidebarThreadSummary, "environmentId">>,
  triage = false,
): boolean {
  return threads.every((thread) =>
    triage
      ? threadTriagePermitted(thread.environmentId)
      : readEnvironmentScope(thread.environmentId, AuthOrchestrationOperateScope),
  );
}

function checkThreadOperations(
  threads: ReadonlyArray<Pick<SidebarThreadSummary, "environmentId">>,
  triage = false,
  m: M,
): boolean {
  if (canOperateThreads(threads, triage)) return true;
  toastManager.add({
    type: "error",
    title: m(msg("Thread action unavailable")),
    description: m(msg("This connection cannot change one or more selected threads.")),
  });
  return false;
}
const EMPTY_TABS_BY_ROW: ReadonlyMap<string, readonly EnvironmentThreadShell[]> = new Map();
function sidebarThreadKey(thread: Pick<EnvironmentThreadShell, "environmentId" | "id">): string {
  return scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
}
const SIDEBAR_DRAG_DISTANCE = 6;

function useSidebarDragSensors(
  handlers: Required<
    Pick<
      ConstructorParameters<typeof SidebarPointerSensor>[0]["options"],
      "onAttach" | "onFinish" | "onMove" | "onDrop"
    >
  >,
) {
  const onAttach = useStableCallback(handlers.onAttach);
  const onFinish = useStableCallback(handlers.onFinish);
  const onMove = useStableCallback(handlers.onMove);
  const onDrop = useStableCallback(handlers.onDrop);
  // dnd-kit publishes new activators to every row when the sensor options change.
  return useSensors(
    useSensor(SidebarPointerSensor, {
      distance: SIDEBAR_DRAG_DISTANCE,
      commitReleasePosition: true,
      onAttach,
      onFinish,
      onMove,
      onDrop,
    }),
  );
}

// dnd-kit's 20% edge zone at full speed runs the list away while the pointer rests near the bottom.
const SIDEBAR_AUTO_SCROLL: AutoScrollOptions = { threshold: { x: 0, y: 0.05 }, acceleration: 3 };
const SIDEBAR_DRAG_LABEL_HEIGHT = 24;
function olderSettledScopes(
  environmentIds: ReadonlyArray<EnvironmentId>,
  scopedProjectKeys: ReadonlySet<string> | null,
): ReadonlyArray<OlderSettledScope> {
  if (scopedProjectKeys === null) {
    return environmentIds.map((environmentId) => ({ environmentId, projectIds: null }));
  }
  return environmentIds.flatMap((environmentId) => {
    const prefix = `${environmentId}:`;
    const projectIds = [...scopedProjectKeys].flatMap((key) =>
      key.startsWith(prefix) ? [ProjectId.make(key.slice(prefix.length))] : [],
    );
    return projectIds.length === 0 ? [] : [{ environmentId, projectIds }];
  });
}

// Continuations that outlive a render read the open thread from the router.
function readRouteThreadKey(router: AnyRouter): string | null {
  const target = resolveThreadRouteTarget(router.state.matches.at(-1)?.params ?? {});
  const draft =
    target?.kind === "draft"
      ? useComposerDraftStore.getState().getDraftSession(target.draftId)
      : null;
  const ref = resolveActiveThreadRouteRef(target, draft);
  return ref === null ? null : scopedThreadKey(ref);
}

export default function Sidebar({ routeReveal }: { routeReveal: SidebarRouteReveal }) {
  const gt = useGT();
  const messages = useMessages();
  const sidebarPageLabel = sidebarPageLabeler(messages);
  const [threadSearchQuery, setThreadSearchQuery] = useState("");
  const clearSearchHistoryRef = useRef<HTMLButtonElement>(null);
  // Recent searches cover the threads, so only a click or ArrowDown opens them. Focus alone,
  // as when tabbing through the header or clearing the field, leaves the threads showing.
  const [recentSearchesOpen, setRecentSearchesOpen] = useState(false);
  const recentSearches = useSearchQueryHistoryStore((state) => state.queries);
  const isSearchingThreads = threadSearchQuery.trim().length > 0;
  const showRecentSearches = recentSearchesOpen && !isSearchingThreads && recentSearches.length > 0;
  const showThreadList = !isSearchingThreads && !showRecentSearches;

  const quietThreads = useQuietThreadShells(isSearchingThreads);
  const promotingDraftThreadKeys = usePromotingDraftThreadKeys();
  const threads =
    promotingDraftThreadKeys.length === 0
      ? quietThreads
      : quietThreads.map((thread) =>
          promotingDraftThreadKeys.includes(sidebarThreadKey(thread))
            ? asLaunchingThread(thread)
            : thread,
        );
  const inboxReturnsVersion = useSyncExternalStore(
    inboxReturns.subscribe,
    inboxReturns.getSnapshot,
  );
  const {
    hiddenTabThreads: tabThreadGroups,
    tabEnvironmentIds,
    groupNames: tabGroupNames,
  } = useHiddenTabThreads(threads);
  const { createTab, closeTab } = useThreadTabActions();
  const restartAgentSession = useRestartAgentSessionWithToast();
  const splitViewActions = useSplitViewActions();
  const threadViews = useClientSettings((s) => s.sidebarThreadViews);
  const sidebarTabs = useSidebarTabs(threads, tabGroupNames, tabThreadGroups);
  const {
    showTabs,
    tabLimit,
    tabSortOrder,
    tabSortDirection,
    setExpandedTabRowKey,
    hiddenTabThreads,
    tabsByRowKey,
    listedTabsByRowKey,
    displayTabsByRowKey,
    layoutTabGroups,
    nameTabGroup,
    closeTabTarget,
    commitTabLayout,
    handleTabsShownChange,
    handleTabSortOrderChange,
    handleTabSortDirectionChange,
  } = sidebarTabs;

  const projects = useProjects();
  const router = useRouter();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const composerRef = useComposerHandleContext();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const confirmThreadDelete = useClientSettings((s) => s.confirmThreadDelete);
  const confirmThreadArchive = useClientSettings((s) => s.confirmThreadArchive);
  const timestampFormat = useClientSettings((s) => s.timestampFormat);
  const threadPopoutWindowsEnabled = useClientSettings((s) => s.threadPopoutWindowsEnabled);
  const projectGroupingSettings = useClientSettings(selectProjectGroupingSettings);
  const {
    settleThread,
    unsettleThread,
    snoozeThread,
    unsnoozeThread,
    pinThread,
    unpinThread,
    confirmAndUnpinThread,
    requestThreadsUnpinConfirmation,
    requestThreadGroupUnpinConfirmation,
    setThreadAutoSettle,
    setThreadSubscriptionLimitGuard,
    setThreadHidden,
    setThreadGroup,
    confirmAndMoveThreadToProject,
    turnThreadIntoProject,
    reorderPinnedThread,
    reorderActiveThread,
    markThreadUnread,
    archiveThread,
    deleteThread,
  } = useThreadActions();
  const updateThreadMetadata = useOrchestrationCommand(threadEnvironment.updateMetadata, {
    reportFailure: false,
  });
  const regenerateThreadTitle = useOrchestrationCommand(threadEnvironment.regenerateTitle, {
    reportFailure: false,
  });
  const setRelatedThreadGroup = useOrchestrationCommand(threadEnvironment.setRelatedGroup, {
    reportFailure: false,
  });
  const { copyToClipboard: copyPathToClipboard } = useCopyToClipboard<{ path: string }>({
    onError: (error) => {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Failed to copy path`,
          description: thrownErrorMessage(error, messages) ?? gt`An error occurred.`,
        }),
      );
    },
  });
  const { copyToClipboard: copyBranchToClipboard } = useCopyToClipboard<{ branch: string }>({
    target: {
      target: "branch name",
      unavailableMessage: msg("Clipboard API is unavailable while copying branch name."),
      failureMessage: msg("Failed to copy branch name to the clipboard."),
    },
    onError: (error) => {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Failed to copy branch`,
          description: thrownErrorMessage(error, messages) ?? gt`An error occurred.`,
        }),
      );
    },
  });
  const { copyToClipboard: copyThreadIdToClipboard } = useCopyToClipboard<{ threadId: ThreadId }>({
    onError: (error) => {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Failed to copy thread ID`,
          description: thrownErrorMessage(error, messages) ?? gt`An error occurred.`,
        }),
      );
    },
  });
  const legacySidebarEnabled = useClientSettings((settings) => settings.legacySidebarEnabled);
  const boringSidebarEnabled = useBoringSidebarEnabled();
  const workingShelfEnabled =
    useClientSettings((s) => s.sidebarWorkingShelfEnabled) && !boringSidebarEnabled;
  const folderRowsMultiline = useClientSettings((settings) => settings.boringSidebarMultilineRows);
  const storedRowLayout = useClientSettings((settings) => settings.sidebarRowLayout);
  const newThreadContext = useHandleNewThread();
  const { handleNewThread } = newThreadContext;
  const openAddProjectCommandPalette = () => {
    if (isMobile) setOpenMobile(false);
    openCommandPalette({ open: "add-project" });
  };
  const environments = useEnvironmentIdentities();
  const serverConfigs = useServerConfigs();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const clearSelection = useThreadSelectionStore((s) => s.clearSelection);
  const toggleThreadSelection = useThreadSelectionStore((s) => s.toggleThread);
  const rangeSelectTo = useThreadSelectionStore((s) => s.rangeSelectTo);
  const acknowledgeWoke = useMarkThreadVisited();
  // A Settings or Usage modal keeps the thread behind it current.
  const routeTarget = useShownThreadRouteTarget().shownTarget;
  // Read matches, not location, so this agrees with the params routeTarget reads.
  const routeUtilityPathname = useMatches({
    select: (matches) =>
      matches.find((match) => isSidebarUtilityPage(match.pathname))?.pathname ?? null,
  });
  const routeDraftThread = useComposerDraftStore((store) =>
    routeTarget?.kind === "draft" ? store.getDraftSession(routeTarget.draftId) : null,
  );
  const renamingOriginalTitleRef = useRef("");
  const searchResultsListRef = useRef<HTMLUListElement | null>(null);
  const sidebarContentRef = useRef<HTMLDivElement | null>(null);
  const routeDraftRedirect = useComposerDraftStore((store) =>
    routeTarget?.kind === "draft" ? store.getPromotedDraftRedirect(routeTarget.draftId) : null,
  );
  const [searchHighlight] = useState(createSearchHighlight);
  const isSearchHighlightMoved = useStore(searchHighlight, ({ key }) => key !== null);
  const [lostSearchHighlightKey, setLostSearchHighlightKey] = useState<string | null>(null);
  const clearSearchHighlight = () => searchHighlight.setState({ key: null, scrollIntoView: true });
  const connectedEnvironmentIds = useConnectedEnvironmentIds();
  const [renamingThreadRef, setRenamingThreadRef] = useState<ScopedThreadRef | null>(null);
  const canOperateRenamingThread = useEnvironmentScope(
    renamingThreadRef?.environmentId ?? null,
    AuthOrchestrationOperateScope,
  );
  // Losing operate access cancels the rename without committing the title.
  if (renamingThreadRef !== null && !canOperateRenamingThread) setRenamingThreadRef(null);
  const renamingThreadKey =
    renamingThreadRef !== null && canOperateRenamingThread
      ? scopedThreadKey(renamingThreadRef)
      : null;
  const [renamingSection, setRenamingSection] = useState<SidebarSection>("active");
  const threadListRef = useRef<HTMLUListElement | null>(null);
  const dragLabelOffsetRef = useRef(0);
  const dragCarriedRef = useRef<{ height: number; contentHeight: number } | null>(null);
  const listMotionRef = useRef<ReturnType<typeof createSidebarListMotion> | null>(null);
  const shiftGuardRef = useRef<ReturnType<typeof createSidebarShiftGuard> | null>(null);
  const [dragState, setDragState] = useState<{
    readonly activeKey: string;
    /** How far drop hints and a row turning into a card can reach past the list end. */
    readonly reach: number;
    readonly activeSection: SidebarSection;
    readonly occurredAt: string;
    readonly activationY: number | null;
    readonly targetSection: SidebarSection | null;
    /** The group the dragged thread would join or stay in. */
    readonly targetGroup: string | null;
    readonly contextDrag: boolean;
    /** Over a captain that would take the dragged threads, so nothing sorts. */
    readonly overCaptain: boolean;
    /** The pointer is on a project folder the thread can move to. */
    readonly overFolder: boolean;
    /** How far drop hints and a row turning into a card can reach past the list end. */
  } | null>(null);
  const dragSensorRef = useRef<SidebarPointerSensor | null>(null);
  const contextDragKeyRef = useRef<string | null>(null);
  const moveTargetRowRef = useRef<HTMLElement | null>(null);
  const dragScrollRef = useRef<{
    readonly viewport: Element;
    readonly top: number;
    readonly labelHeight: number;
    outside: boolean;
  } | null>(null);
  const routeThreadRef = resolveActiveThreadRouteRef(
    routeTarget,
    routeDraftThread,
    routeDraftRedirect,
  );
  const routeThreadKey = routeThreadRef ? scopedThreadKey(routeThreadRef) : null;
  const pagePanelRef = usePagePanelRef();
  const shortcutPanelRef = routeThreadRef ?? pagePanelRef;

  const routeRowThreadKey = routeThreadRef
    ? scopedThreadKey(resolveListedAncestorThreadRef(routeThreadRef, threads))
    : null;
  // The open thread's group row, which must stay rendered even inside a collapsed shelf.
  const sidebarRouteThreadKey =
    routeRowThreadKey === null
      ? null
      : (tabThreadGroups.get(routeRowThreadKey) ?? routeRowThreadKey);
  // A listed tab carries its own highlight; a folded one lights its group's row.
  const highlightedRouteThreadKey =
    routeRowThreadKey === null
      ? null
      : (hiddenTabThreads.get(routeRowThreadKey) ?? routeRowThreadKey);
  // The chat shown beside the routed one in split view, mapped to its row the same way.
  const splitHidden = useMediaQuery(SPLIT_VIEW_HIDDEN_MEDIA_QUERY);
  const splitPartnerRef = useSplitPartner(
    routeTarget?.kind === "server" && !splitHidden ? routeThreadRef : null,
  );
  const splitPartnerThreadKey = splitPartnerRef ? scopedThreadKey(splitPartnerRef) : null;
  const splitPartnerRowKey =
    splitPartnerThreadKey === null
      ? null
      : (hiddenTabThreads.get(splitPartnerThreadKey) ?? splitPartnerThreadKey);
  // Rows the "more" fold never hides: the routed chat's and its split partner's.
  const openRowKeys = [highlightedRouteThreadKey, splitPartnerRowKey].filter(
    (key): key is string => key !== null,
  );
  const isSplitRowKey = (key: string) =>
    splitPartnerRowKey !== null &&
    (key === splitPartnerRowKey || key === highlightedRouteThreadKey);
  const routeTargetRef = useRef(routeTarget);

  const routeThreadKeyRef = useRef(routeThreadKey);
  const [departingThreadKey, setDepartingThreadKey] = useState<string | null>(null);
  if (departingThreadKey !== null && departingThreadKey !== routeThreadKey) {
    setDepartingThreadKey(null);
  }
  const departRouteThread = (threadKey: string) => setDepartingThreadKey(threadKey);
  const stayOnRouteThread = (threadKey: string) =>
    setDepartingThreadKey((current) => (current === threadKey ? null : current));
  const shelfRouteThreadKey = departingThreadKey === routeThreadKey ? null : sidebarRouteThreadKey;

  const environmentLabelById = new Map(
    environments.map((environment) => [environment.environmentId, environment.label] as const),
  );
  const environmentMachineById = useEnvironmentMachines();
  const projectGroups = useSidebarProjectGroups();
  const projectGroupsRef = useRef(projectGroups);
  const scopeGroups = pickableProjectGroups(projectGroups);

  const providerEntriesByEnvironment = useAtomValue(providerEntriesByEnvironmentAtom);
  const projectByKey = new Map(
    projects.map((project) => [`${project.environmentId}:${project.id}`, project]),
  );
  const projectIconFallbacksByKey = new Map(
    buildProjectGroups({
      projects,
      settings: projectGroupingSettings,
      preferredEnvironmentId: primaryEnvironmentId,
      groupScratchProjects: true,
    }).flatMap((group) => {
      const members = group.members.map((member) => member.project);
      return members.flatMap((member) => {
        const fallbacks = memberIconFallbacks(members, group.representative, member);
        return fallbacks.length > 0
          ? [[`${member.environmentId}:${member.id}`, fallbacks] as const]
          : [];
      });
    }),
  );
  const projectDisplayNameByKey = new Map([
    ...projects.map(
      (project) => [`${project.environmentId}:${project.id}`, project.title] as const,
    ),
    ...projectDisplayNamesByKey(
      projects,
      projectGroups.map((group) => ({
        key: group.projectKey,
        label: group.displayName,
        memberProjectRefs: group.memberProjectRefs,
      })),
    ),
  ]);
  const delegatedUnderParent = useDelegatedUnderParent();
  const nowMinute = useNowMinute();
  // Snooze wake times are second-precise, so classifying with the quantized
  // minute would hold a woken thread on the shelf for up to a minute.
  const [snoozeWakeTick, bumpSnoozeWakeTick] = useState(() => Date.now());
  const { filterDefaults, setFilterDefaults } = useSidebarFilterDefaults();
  const {
    setProjectScopeKeys: setPickedProjectScopeKeys,
    projectScopeKeys,
    scopedProjectGroups: chosenProjectGroups,
    storedExcludedProjectKeys,
    excludedProjectKeys,
    setExcludedProjectKeys,
    setOrganisationKeys,
    scopedOrganisationKeys,
    storedExcludedOrganisationKeys,
    excludedOrganisationKeys,
    setExcludedOrganisationKeys,
    projectScope,
    organisationScope,
    organisationOptions,
    machineScope,
    setMachineScope,
    savedMachines,
    defaultScopes,
    storedScopes,
    scopedProjectKeys: chosenScopeProjectKeys,
  } = useSidebarProjectScope(
    [...environmentLabelById.keys()],
    projectGroups,
    projectGroupingSettings,
  );
  const routeRevealKey =
    sidebarRouteThreadKey ??
    (routeTarget?.kind === "draft"
      ? `draft:${routeTarget.draftId}`
      : routeUtilityPathname === null
        ? null
        : `page:${routeUtilityPathname}`);
  const routeKeyInPlace = routeDraftThread?.promotedTo != null;
  const { hiddenThread } = resolveSidebarRouteReveal({
    reveal: routeReveal,
    routeKey: routeRevealKey,
    routeKeyInPlace,
    isSearching: isSearchingThreads,
    scopedProjectKeys: chosenScopeProjectKeys,
    delegatedUnderParent,
    findThread: (key) =>
      !routeKeyInPlace && key === sidebarRouteThreadKey
        ? threads.find((thread) => sidebarThreadKey(thread) === key)
        : undefined,
  });
  const widened =
    hiddenThread === null
      ? null
      : widenSidebarScopes({
          thread: hiddenThread,
          groups: scopeGroups,
          projectScope,
          organisationScope,
          machineScope,
        });
  const scopedProjectKeys =
    widened === null
      ? chosenScopeProjectKeys
      : sidebarScopedMemberKeys({ projects: projectGroups, ...widened });
  const scopedProjectGroups =
    widened === null
      ? chosenProjectGroups
      : scopeGroups.filter((group) => widened.projectScope.picked.includes(group.projectKey));
  const persistRevealedThreadScope = useStableCallback(() => {
    if (widened === null) return;
    clearSelection();
    if (widened.projectScope !== projectScope) {
      setPickedProjectScopeKeys(widened.projectScope.picked);
      setExcludedProjectKeys(widened.projectScope.excluded);
    }
    if (widened.organisationScope !== organisationScope) {
      setOrganisationKeys(widened.organisationScope.picked);
      setExcludedOrganisationKeys(widened.organisationScope.excluded);
    }
    if (widened.machineScope !== machineScope) setMachineScope(widened.machineScope);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- persists the widened scope after route navigation
  useEffect(() => {
    if (widened !== null) persistRevealedThreadScope();
  }, [persistRevealedThreadScope, widened]);
  const revealActiveRow = useActiveRowReveal(routeReveal, routeRevealKey, routeKeyInPlace);
  const revealSidebarRow = useStableCallback((row: HTMLElement) =>
    sidebarRouteThreadKey === null ? undefined : revealActiveRow(row, sidebarRouteThreadKey),
  );
  const rowLayout = resolveSidebarRowLayout(storedRowLayout);
  const setProjectScopeKeys = useStableCallback((keys: readonly string[]) => {
    clearSelection();
    setPickedProjectScopeKeys(keys);
    scrollSidebarToTop(sidebarContentRef.current);
  });
  const showProjectEnvironments = projectGroupsSpanEnvironments(projectGroups);
  const routeDraftIdForRows = routeTarget?.kind === "draft" ? routeTarget.draftId : null;
  const draftTerminalLabels = useDraftTerminalLabels();
  const selectionScope = {
    clearSelection,
    savedMachines,
    // Any project update rebuilds this list, so compare its contents.
    projectScope: projectScopeKeys.join("\n"),
    scopedOrganisationKeys,
    storedExcludedProjectKeys,
    storedExcludedOrganisationKeys,
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears the external thread-selection store when sidebar scope changes
  useEffect(() => {
    selectionScope.clearSelection();
  }, [selectionScope]);
  const openProjectSettings = useStableCallback(
    (projectGroup: SidebarProjectSnapshot, projectRef?: ScopedProjectRef) => {
      if (isMobile) {
        setOpenMobile(false);
      }
      void router.navigate({
        to: "/projects/$projectKey",
        params: {
          projectKey: getSidebarProjectSettingsKey(
            projectGroup,
            projectGroupingSettings,
            projects,
            projectRef,
          ),
        },
      });
    },
  );
  const { canPinProjectGroup: canPinProject, setProjectGroupPinned } = useProjectPin();
  const startThreadInProjectFolder = useStableCallback((group: SidebarProjectSnapshot) => {
    if (isMobile) setOpenMobile(false);
    const [entry] = buildSidebarProjectPickerEntries({
      groups: [group],
      preferredProjectRef: resolveThreadActionProjectRef({
        ...newThreadContext,
        activeThread: newThreadContext.activeThread ?? undefined,
      }),
    });
    const target = entry?.targetProject ?? group;
    void handleNewThread(readNewThreadProjectRef(scopeProjectRef(target.environmentId, target.id)));
  });
  const handleProjectFolderContextMenu = useStableCallback(
    (
      group: SidebarProjectSnapshot,
      position: { x: number; y: number },
      source: ContextMenuSource,
    ) => {
      const api = readLocalApi();
      if (!api) return;
      void (async () => {
        const clicked = await settlePromise(() =>
          api.contextMenu.show(
            [
              { id: "new-thread", label: gt`New thread` },
              { id: "copy-path", label: gt`Copy path` },
              ...(canPinProject(group)
                ? [
                    group.pinned
                      ? { id: "unpin", label: gt`Unpin project`, icon: "pin-off" }
                      : { id: "pin", label: gt`Pin project`, icon: "pin" },
                  ]
                : []),
              { id: "project-settings", label: gt`Project settings`, icon: "settings" },
            ],
            position,
            source,
          ),
        );
        if (clicked._tag === "Failure") return;
        switch (clicked.value) {
          case "new-thread":
            startThreadInProjectFolder(group);
            return;
          case "copy-path":
            copyPathToClipboard(group.workspaceRoot, { path: group.workspaceRoot });
            return;
          case "pin":
          case "unpin":
            setProjectGroupPinned(group, clicked.value === "pin");
            return;
          case "project-settings":
            openProjectSettings(group);
            return;
        }
      })();
    },
  );
  const handleProjectSettings = useStableCallback(
    (event: ReactMouseEvent<HTMLElement>, projectGroup: SidebarProjectSnapshot) => {
      event.preventDefault();
      event.stopPropagation();
      openProjectSettings(projectGroup);
    },
  );
  // Groups are names threads share, so they are read off every thread, not just the scoped ones.
  const {
    threadGroups,
    saveGroup,
    deleteGroup,
    groupsShownInThreads,
    groupsHidingSettled,
    storedPageScope,
    defaultPages,
    setDefaultPages,
    setPageScope,
    togglePage,
    sidebarPages,
    setSidebarPages,
    pickSidebarPages,
    excludedPages,
    setExcludedPages,
    setStoredExcludedPages,
    availablePages,
    collapsedPages,
    setCollapsedPages,
    togglePageCollapsed,
  } = useSidebarOrganization(threads);
  // Keep a dropped row at its destination while its server applies the
  // lifecycle command and any order-key writes. The next pickup waits for
  // this hold so a second drop cannot replace an unconfirmed placement.
  const [optimisticDrop, setOptimisticDrop] = useState<SidebarOptimisticDrop | null>(null);
  const automationsHidingSettledEnvironmentIds = new Set(
    [...serverConfigs]
      .filter(([, config]) => !config.settings.automationsShowSettled)
      .map(([environmentId]) => environmentId),
  );
  // Only an open thread with copies changes what is listed, so other navigation reuses the lists.
  const openCopyKey =
    useThreadCopies(
      sidebarRouteThreadKey === null ? null : parseScopedThreadKey(sidebarRouteThreadKey),
    ) === null
      ? null
      : sidebarRouteThreadKey;
  const {
    pinnedThreads,
    draggableThreadKeys,
    activeReorderableThreadKeys,
    activeThreads,
    workingThreads,
    snoozedThreads,
    hiddenThreads,
    groupedThreads,
    shownGroupThreads,
    automationThreads,
    settledThreads,
    supersededThreads,
    facetThreads,
    copies: copyOptions,
    snoozeNow,
  } = partitionSidebarThreads({
    renamingRow:
      renamingThreadKey === null ? null : { key: renamingThreadKey, section: renamingSection },
    delegatedUnderParent,
    openCopyKey,
    connectedEnvironmentIds,
    primaryEnvironmentId,
    tabsByRowKey,
    inboxReturns,
    threads,
    tabThreadGroups,
    groupsShownInThreads,
    groupsHidingSettled,
    automationsHidingSettledEnvironmentIds,
    serverConfigs,
    scopedProjectKeys,
    optimisticDrop,
    workingShelfEnabled,
    sortActiveBySend: boringSidebarEnabled,
    clockKey: `${nowMinute}:${snoozeWakeTick}:${inboxReturnsVersion}`,
  });
  const projectExpandedById = useUiStateStore((state) =>
    boringSidebarEnabled ? state.projectExpandedById : null,
  );
  const { projectFolders, toggleProjectFolder, toggleProjectFolderShowAll } =
    useSidebarProjectFolders({
      projectExpandedById,
      projectGroups,
      scopeGroups,
      scopedProjectGroups,
      excludedProjectKeys,
      activeThreads,
      shelfRouteThreadKey,
    });
  const manualProjectOrder = useClientSettings(
    (settings) => settings.sidebarProjectSortOrder === "manual",
  );
  const [draggedProjectKey, setDraggedProjectKey] = useState<string | null>(null);
  const draggedProject =
    draggedProjectKey === null
      ? undefined
      : projectGroups.find((group) => group.projectKey === draggedProjectKey);
  const dropProject = useStableCallback((target: SidebarProjectSnapshot) => {
    if (!draggedProject) return;
    useUiStateStore
      .getState()
      .reorderProjects(
        projectGroups,
        projectGroups.indexOf(draggedProject),
        projectGroups.indexOf(target),
      );
    setDraggedProjectKey(null);
  });
  const threadSearchInputRef = useRef<HTMLInputElement>(null);
  const [isThreadSearchApplied, setIsThreadSearchApplied] = useState(false);

  const searchableThreads = withSidebarTabThreads(
    [
      ...pinnedThreads,
      ...activeThreads,
      ...workingThreads,
      ...groupedThreads,
      ...automationThreads,
      ...snoozedThreads,
      ...hiddenThreads,
      ...settledThreads,
      ...supersededThreads,
    ],
    sidebarThreadKey,
    listedTabsByRowKey,
  );
  const searchEnvironmentIds = useConnectedEnvironmentIds();
  const threadSearch = useThreadSearch(
    searchEnvironmentIds,
    threadSearchQuery,
    makeThreadListSearchScope(
      searchEnvironmentIds,
      environmentLabelById.size > 1 ? environmentLabelById : undefined,
      scopedProjectKeys === null
        ? null
        : projects.flatMap((project) =>
            scopedProjectKeys.has(`${project.environmentId}:${project.id}`)
              ? [{ environmentId: project.environmentId, projectId: project.id }]
              : [],
          ),
    ),
  );

  const setThreadGroups = useSetThreadGroups();
  const setThreadCaptain = useSetThreadCaptain();
  const moveToCaptain = useMoveToCaptain();
  // Unpin group also covers pinned members the outline hides (other projects, snoozed, settled),
  // since any of them would bring the group back to Pinned.
  const pinnedByGroup = pinnedThreadsByGroup(threads);
  const groupPinTargets = (outline: Parameters<typeof SidebarThreadGroup>[0]["outline"]) =>
    threadGroupPinTargets(
      { section: outline.section, groupId: outline.group.id },
      outline.members,
      pinnedByGroup,
    );
  // Ranked across environments as the palette ranks them, so one
  // environment's list does not sit above another's better matches; rows
  // lock in place once multi-environment responses settle or the user navigates.
  const searchCandidates = isSearchingThreads
    ? filterSearchableThreads(searchableThreads)
    : searchableThreads;
  const searchProjectTitleOf = (thread: EnvironmentThreadShell) => {
    const key = `${thread.environmentId}:${thread.projectId}` as const;
    const project = projectByKey.get(key);
    return project && !project.isScratch
      ? (projectDisplayNameByKey.get(key) ?? project.title)
      : null;
  };
  const searchEnvironmentLabelOf =
    environmentLabelById.size > 1
      ? (thread: EnvironmentThreadShell) =>
          thread.storedOn?.label ?? environmentLabelById.get(thread.environmentId) ?? null
      : undefined;
  const threadByMatchKey =
    threadSearch.matches.length === 0
      ? null
      : new Map(
          searchCandidates.map((thread) => [
            threadSearchMatchKey({ environmentId: thread.environmentId, threadId: thread.id }),
            thread,
          ]),
        );
  const searchSubjectOf = (key: string) => {
    const thread = threadByMatchKey?.get(key);
    return thread
      ? threadSearchSubject(
          { ...thread, tabGroupName: tabGroupNames.get(sidebarThreadKey(thread)) ?? "" },
          searchProjectTitleOf(thread),
          searchEnvironmentLabelOf?.(thread),
        )
      : undefined;
  };
  // oxlint-disable-next-line react/purity -- Recency ranking samples the clock when the search matches change; the compiler recomputes it only then.
  const searchRankedAt = Date.now();
  const rankedServerMatches =
    threadByMatchKey === null
      ? []
      : rankMessageMatches(
          threadSearch.matches,
          (match) => searchSubjectOf(threadSearchMatchKey(match)),
          foldSearchQuery(threadSearchQuery),
          searchRankedAt,
          // A list filter, as on mobile: a pick would move rows unexplained.
          { picks: false },
        );
  const serverMatchByKey = new Map(
    rankedServerMatches.map((match) => [threadSearchMatchKey(match), match] as const),
  );
  const [shownMessageOrder, setShownMessageOrder] = useState<ShownOrder | null>(null);
  const messageOrder = nextShownOrder(
    shownMessageOrder,
    threadSearch.query,
    [...serverMatchByKey.keys()],
    Number.POSITIVE_INFINITY,
    {
      locked: isSearchHighlightMoved || threadSearch.isSettled,
      canLead: (key) =>
        canLeadThreadList({
          match: serverMatchByKey.get(key),
          subject: searchSubjectOf(key),
          openThreadKey: routeRowThreadKey,
          query: threadSearch.query,
          now: searchRankedAt,
        }),
    },
  );
  if (messageOrder !== shownMessageOrder) setShownMessageOrder(messageOrder);
  const leadKey = leadFor(messageOrder, threadSearchQuery);
  const { results: threadSearchResults, contentMatches: threadContentResults } =
    searchSidebarThreads(
      searchCandidates,
      threadSearchQuery,
      new Map(messageOrder.keys.map((key) => [key, { leads: key === leadKey }])),
      undefined,
      tabGroupNames,
      {
        projectTitleOf: searchProjectTitleOf,
        ...(searchEnvironmentLabelOf === undefined
          ? {}
          : { environmentLabelOf: searchEnvironmentLabelOf }),
        // Keep the unvirtualized sidebar search list bounded when a query matches a large project name.
        titleLimit: 50,
        copies: copyOptions,
      },
    );
  // Only rows listed for their messages show one, and open find on it.
  const threadSearchMatchByKey = new Map(
    threadContentResults.flatMap((thread) => {
      const key = threadSearchMatchKey({
        environmentId: thread.environmentId,
        threadId: thread.id,
      });
      const match = serverMatchByKey.get(key);
      return match ? [[key, match] as const] : [];
    }),
  );
  const searchResultKeys = showRecentSearches
    ? recentSearches
    : threadSearchResults.map((thread) =>
        scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
      );

  // Reads the highlight without following it, so a move does not render the sidebar.
  const missingSearchHighlightKey = useStore(searchHighlight, ({ key }) =>
    key === null || searchResultKeys.includes(key) ? null : key,
  );
  if (missingSearchHighlightKey !== null && missingSearchHighlightKey !== lostSearchHighlightKey) {
    setLostSearchHighlightKey(missingSearchHighlightKey);
  }
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Arm the next precise snooze wake against the browser clock.
  useEffect(() => {
    const nextWakeAtMs =
      snoozedThreads.length > 0 && snoozedThreads[0]?.snoozedUntil != null
        ? Date.parse(snoozedThreads[0].snoozedUntil)
        : Number.NaN;
    if (Number.isNaN(nextWakeAtMs)) return;
    // setTimeout delays are signed 32-bit: anything larger overflows and fires
    // immediately, turning a far-future wake (event-condition snoozes synced
    // from elsewhere) into a tight re-arm loop.
    const delayMs = Math.min(Math.max(0, nextWakeAtMs - new Date().getTime()) + 50, 2147483647);
    const id = window.setTimeout(() => bumpSnoozeWakeTick(Date.now()), delayMs);
    return () => window.clearTimeout(id);
  }, [snoozedThreads]);
  // A group shown in Threads lists only the members no other picked page already lists.
  const groupedThreadsByName = groupSidebarThreadsByName(
    groupedThreads,
    shownGroupThreads,
    sidebarPages,
  );
  const [settledVisibleCount, setSettledVisibleCount] = useState(SETTLED_TAIL_INITIAL_COUNT);
  const settledResetKey = JSON.stringify([projectScope, organisationScope, machineScope]);
  const [lastSettledResetKey, setLastSettledResetKey] = useState(settledResetKey);
  if (lastSettledResetKey !== settledResetKey) {
    setLastSettledResetKey(settledResetKey);
    setSettledVisibleCount(SETTLED_TAIL_INITIAL_COUNT);
  }
  const olderSettledShelf = useOlderSettledShelf({
    scopes: olderSettledScopes([...serverConfigs.keys()], scopedProjectKeys),
    expanded: sidebarPages.includes("settled") && !collapsedPages.has("settled"),
    visibleCount: settledVisibleCount,
  });
  const listedSettledThreads = settledThreads.filter(olderSettledShelf.isListed);
  const olderSettledFailed = useOlderSettledShelfGrowth(olderSettledShelf, listedSettledThreads);
  const settledCount = settledThreads.length + olderSettledShelf.unloadedCount(threads);
  const visibleSettledThreads = (() => {
    const visible = listedSettledThreads.slice(0, settledVisibleCount);
    if (
      shelfRouteThreadKey !== null &&
      !visible.some((thread) => sidebarThreadKey(thread) === shelfRouteThreadKey)
    ) {
      const routeThread = settledThreads.find(
        (thread) => sidebarThreadKey(thread) === shelfRouteThreadKey,
      );
      if (routeThread !== undefined) visible.push(routeThread);
    }
    return visible;
  })();
  const hiddenSettledCount = settledCount - visibleSettledThreads.length;
  const showMoreSettled = () => setSettledVisibleCount((count) => count + SETTLED_TAIL_PAGE_COUNT);

  const filterFacets = buildSidebarFilterFacets({
    threads: facetThreads,
    projects: projectGroups,
    pages: sidebarPages,
    projectScope,
    organisationScope,
    machineScope,
    copies: copyOptions,
  });
  const machineFilter = {
    options: environments.map((environment) => ({
      key: environment.environmentId,
      label: environment.label,
      kind: environmentMachineById.get(environment.environmentId) ?? ("server" as const),
    })),
    scope: machineScope,
    defaultScope: defaultScopes.machines,
    onChange: setMachineScope,
    counts: filterFacets.machineCounts,
  };
  const filterChanges = {
    pages: sidebarPageChanges({ pages: sidebarPages, excludedPages, availablePages, defaultPages }),
    organisations: sidebarScopeChanges(organisationScope, defaultScopes.organisations),
    projects: sidebarScopeChanges(projectScope, defaultScopes.projects),
  };
  const setOrganisationScope = (scope: SidebarScope) => {
    setOrganisationKeys(scope.picked);
    setExcludedOrganisationKeys(scope.excluded);
  };
  const setProjectScope = (scope: SidebarScope) => {
    setProjectScopeKeys(scope.picked);
    setExcludedProjectKeys(scope.excluded);
  };
  const pageCounts = new Map(filterFacets.pageCounts);
  pageCounts.set("settled", settledCount);
  const filterOrganisationOptions = organisationOptions.filter((option) =>
    filterFacets.organisationKeys.has(option.key),
  );
  const {
    visibleGroups,
    showsPage,
    showsThreads,
    threadsOnly,
    visibleAutomationThreads,
    renderedSettledThreads,
    visibleSnoozedThreads,
    visibleHiddenThreads,
  } = projectSidebarPages({
    sidebarPages,
    collapsedPages,
    sidebarRouteThreadKey: shelfRouteThreadKey,
    groupedThreadsByName,
    automationThreads,
    visibleSettledThreads,
    snoozedThreads,
    hiddenThreads,
  });
  // Navigating anywhere folds an expanded tab list back to its limit.
  const [expandedForRouteKey, setExpandedForRouteKey] = useState(routeThreadKey);
  if (expandedForRouteKey !== routeThreadKey) {
    setExpandedForRouteKey(routeThreadKey);
    setExpandedTabRowKey(null);
  }
  const tabLayoutByRowKey = layoutTabGroups(
    listedTabsByRowKey,
    listedTabsByRowKey.size === 0
      ? EMPTY_THREADS
      : [
          ...(threadViews.pinned === "card" ? pinnedThreads : []),
          ...(threadViews.active === "card" ? activeThreads : []),
          ...(threadViews.working === "card" ? workingThreads : []),
          ...visibleGroups.flatMap((group) =>
            sidebarThreadView("grouped", group.name, threadGroups, threadViews) === "card"
              ? group.threads
              : [],
          ),
          ...(threadViews.automations === "card" ? visibleAutomationThreads : []),
          ...(threadViews.hidden === "card" ? visibleHiddenThreads : []),
          ...(threadViews.snoozed === "card" ? visibleSnoozedThreads : []),
          ...(threadViews.settled === "card" ? renderedSettledThreads : []),
        ],
    openRowKeys,
  );
  const shownTabsByRowKey =
    tabLayoutByRowKey.size === 0
      ? EMPTY_TABS_BY_ROW
      : new Map([...tabLayoutByRowKey].map(([rowKey, layout]) => [rowKey, layout.shown]));
  const [workingShelfExpanded, setWorkingShelfExpanded] = useLocalStorage(
    WORKING_SHELF_EXPANDED_KEY,
    false,
    Schema.Boolean,
  );
  const projectChoiceCount = scopeGroups.length;
  const toggleWorkingShelf = () => setWorkingShelfExpanded((value) => !value);
  const visibleWorkingThreads = (() => {
    if (workingShelfExpanded) return workingThreads;
    if (shelfRouteThreadKey === null) return EMPTY_THREADS;
    const routeThread = workingThreads.find(
      (thread) =>
        scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)) === shelfRouteThreadKey,
    );
    return routeThread === undefined ? EMPTY_THREADS : [routeThread];
  })();
  // Every thread that renders a row, in list order, before tabs are spliced in.
  const rowThreads = [
    ...(showsThreads ? [...pinnedThreads, ...activeThreads, ...visibleWorkingThreads] : []),
    ...visibleGroups.flatMap((group) => group.threads),
    ...visibleAutomationThreads,
    ...visibleSnoozedThreads,
    ...visibleHiddenThreads,
    ...renderedSettledThreads,
  ];
  const orderedThreads = withSidebarTabThreads(
    rowThreads,
    sidebarThreadKey,
    shownTabsByRowKey,
    (rowKey) => tabLayoutByRowKey.get(rowKey)?.listsRow === true,
  );
  const allOrderedThreadKeys = orderedThreads.map((thread) =>
    scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
  );
  const { outlines, groupOutlines, groupOutlinesByGroup, toggleGroup, orderedThreadKeys } =
    useSidebarOutlines({
      sections: [
        ["pinned", showsThreads ? pinnedThreads : []],
        ["active", showsThreads && projectFolders === null ? activeThreads : []],
        ["working", showsThreads ? visibleWorkingThreads : []],
        ["snoozed", visibleSnoozedThreads],
        ["settled", renderedSettledThreads],
      ],
      routeKey: sidebarRouteThreadKey,
      threadKeys: allOrderedThreadKeys,
      loadedThreads: threads,
      settledThreads,
    });
  const readActiveSearchResultIndex = () =>
    activeSearchResultIndex(searchResultKeys, searchHighlight.getState().key, showRecentSearches);
  const highlightSearchResult = (index: number, isKeyboard: boolean) => {
    // Setting the same null again can still render the sidebar once.
    if (lostSearchHighlightKey !== null) setLostSearchHighlightKey(null);
    searchHighlight.setState({
      key: searchResultKeys[index] ?? null,
      isKeyboard,
      scrollIntoView: isKeyboard,
    });
  };
  const highlightHoveredSearchResult = useStableCallback((index: number) => {
    if (readActiveSearchResultIndex() !== index) highlightSearchResult(index, false);
  });

  const orderedThreadKeysRef = useRef(orderedThreadKeys);

  // Every row's thread as well as the shown tabs: a card whose tab list stands in for it can
  // sort its own thread past the tab limit, yet the row still renders and drags by that key.
  const threadByKey = new Map(
    [...rowThreads, ...orderedThreads].map((thread) => [sidebarThreadKey(thread), thread] as const),
  );
  // Handlers read these through refs: depending on per-update Map/Set
  // identities would give every row a fresh callback prop on each shell
  // event and defeat row memoization during streaming.
  const threadByKeyRef = useRef(threadByKey);

  const handleNewThreadRef = useRef(newThreadContext.handleNewThread);

  const settledThreadKeys = new Set(
    [
      ...settledThreads,
      // Groups and Automations can list their settled threads among the others.
      ...[...groupedThreads, ...automationThreads].filter(
        (thread) => thread.settledOverride === "settled",
      ),
    ].map(sidebarThreadKey),
  );
  const settledThreadKeysRef = useRef(settledThreadKeys);

  const snoozedThreadKeys = new Set(
    snoozedThreads.map((thread) =>
      scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
    ),
  );
  const snoozedThreadKeysRef = useRef(snoozedThreadKeys);

  const { draftIds, routeDraftComposer } = useSidebarDrafts(
    scopedProjectKeys,
    routeDraftIdForRows,
    draftTerminalLabels,
  );
  // Draft rows sit above the threads, so jumps and traversal reach them first.
  // Search hides them, so they drop out while it is open.
  const listedDraftIds = showThreadList ? draftIds : EMPTY_DRAFT_IDS;
  const draftIdByRowKey = new Map<string, DraftId>(listedDraftIds.map((id) => [`draft:${id}`, id]));
  const orderedRowKeys = [...draftIdByRowKey.keys(), ...orderedThreadKeys];
  const routeDraftRowKey = `draft:${routeDraftIdForRows}`;
  const routeRowKey = draftIdByRowKey.has(routeDraftRowKey) ? routeDraftRowKey : routeRowThreadKey;

  const jumpLabelByKey = (() => {
    const mapping = new Map<string, string>();
    for (const [index, rowKey] of orderedRowKeys.entries()) {
      const jumpCommand = threadJumpCommandForIndex(index);
      if (!jumpCommand) break;
      const label = shortcutLabelForCommand(keybindings, jumpCommand);
      if (label) mapping.set(rowKey, label);
    }
    return mapping;
  })();
  const tabThreadGroupsRef = useRef(tabThreadGroups);

  const openThreadRoute = (
    threadRef: ScopedThreadRef,
    target: ScopedThreadRef,
    state?: HistoryState,
  ) => {
    if (useThreadSelectionStore.getState().selectedThreadKeys.size > 0) {
      clearSelection();
    }
    if (isMobile) {
      setOpenMobile(false);
    }
    return router.navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(target),
      ...(state ? { state } : {}),
    });
  };
  const navigateToThread = (threadRef: ScopedThreadRef, keepOpenGroupTab = false) =>
    openThreadRoute(
      threadRef,
      keepOpenGroupTab
        ? (parseScopedThreadKey(
            threadTabGroupHeaderTarget(
              scopedThreadKey(threadRef),
              routeThreadKeyRef.current,
              tabThreadGroupsRef.current,
              hiddenTabThreads,
              useThreadTabRecencyStore.getState().openedAtByThreadKey,
            ),
          ) ?? threadRef)
        : resolveThreadTabTarget(threadRef, hiddenTabThreads),
    );
  const navigateToThreadStable = useStableCallback(navigateToThread);
  // A tab picked from a list opens itself, even the tab that stands for its folded group.
  const openTab = (threadRef: ScopedThreadRef) => openThreadRoute(threadRef, threadRef);
  // New tabs join the clicked thread's group and start on its model.
  const handleNewTab = (threadRef: ScopedThreadRef) => {
    // Compact rows act on the displayed tab, which can be hidden from the ordered list.
    const thread = readThreadShell(threadRef);
    if (!thread) return;
    if (isMobile) setOpenMobile(false);
    void createTab(threadRef, thread.modelSelection);
  };
  const handleCloseTab = (threadRef: ScopedThreadRef) => {
    const nextKey = closeTabTarget(scopedThreadKey(threadRef), tabThreadGroupsRef.current);
    const nextRef = nextKey === null ? null : parseScopedThreadKey(nextKey);
    if (nextRef === null || readThreadShell(nextRef) === null) return;
    void closeTab(threadRef, nextRef);
  };
  const queuePendingFileDrop = useSidebarPendingFileDropStore((s) => s.queuePendingFileDrop);
  const clearPendingFileDrop = useSidebarPendingFileDropStore((s) => s.clearPendingFileDrop);

  const navigateToDraft = (draftId: DraftId, state?: HistoryState) => {
    clearSelection();
    if (isMobile) {
      setOpenMobile(false);
    }
    return router.navigate({
      to: "/draft/$draftId",
      params: { draftId },
      ...(state ? { state } : {}),
    });
  };

  const handleFileDrop = async (rowTarget: ScopedThreadRef | DraftId, files: File[]) => {
    const target =
      typeof rowTarget === "string"
        ? rowTarget
        : resolveThreadTabTarget(rowTarget, hiddenTabThreads);
    const location =
      typeof target === "string"
        ? ({ to: "/draft/$draftId", params: { draftId: target } } as const)
        : ({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(target) } as const);
    const landedBefore = router.buildLocation(location).pathname === router.state.location.pathname;
    if (landedBefore) {
      queuePendingFileDrop({ target, files });
      return;
    }

    // Hand files to the composer only once this drop's own history entry commits. Wait on that
    // entry, not navigate: TanStack leaves navigate pending when a blocker declines the push,
    // and settles it early when a later navigation starts.
    const navigationId = `sidebar-file-drop-${(nextFileDropNavigationId += 1)}`;
    const settled = Promise.withResolvers<void>();
    let queuedId: string | null = null;
    const unsubscribeCommit = router.history.subscribe(({ location }) => {
      if (location.state.sidebarFileDropId !== navigationId) return;
      if (queuedId === null) queuedId = queuePendingFileDrop({ target, files });
      settled.resolve();
    });
    const unsubscribeBlocked = onNavigationBlocked(router.history, (state) => {
      if (state.sidebarFileDropId === navigationId) settled.resolve();
    });
    const state = { sidebarFileDropId: navigationId };
    const navigation =
      typeof target === "string"
        ? navigateToDraft(target, state)
        : openThreadRoute(target, target, state);
    navigation.catch(() => {
      if (queuedId !== null) clearPendingFileDrop(queuedId);
      settled.resolve();
    });
    await settled.promise;
    unsubscribeCommit();
    unsubscribeBlocked();
  };
  const handleThreadFileDropStable = useStableCallback(handleFileDrop);
  const changeThreadSearch = (query: string) => {
    setThreadSearchQuery(query);
    setIsThreadSearchApplied(false);
    if (query.trim().length > 0) setRecentSearchesOpen(false);
    searchHighlight.setState({ key: null, isKeyboard: false, scrollIntoView: true });
  };
  const clearThreadSearch = () => {
    useSearchQueryHistoryStore.getState().remember(threadSearchQuery);
    changeThreadSearch("");
  };
  const selectThreadSearchResult = useStableCallback((thread: EnvironmentThreadShell) => {
    useSearchQueryHistoryStore.getState().remember(threadSearchQuery);
    setIsThreadSearchApplied(true);
    threadSearchInputRef.current?.blur();
    const ref = scopeThreadRef(thread.environmentId, thread.id);
    const match = threadSearchMatchByKey.get(
      threadSearchMatchKey({ environmentId: thread.environmentId, threadId: thread.id }),
    );
    navigateToThread(ref);
    if (match && match.source !== "group_name")
      openThreadFindOnQuery(scopedThreadKey(ref), findForMessageMatch(match, threadSearch.query));
  });
  const handleThreadSearchKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) {
      if (event.key === "Escape") event.stopPropagation();
      return;
    }
    if (event.key === "Escape") {
      const hasQuery = threadSearchQuery.length > 0;
      const isModified = event.metaKey || event.ctrlKey || event.altKey || event.shiftKey;
      // After a held Escape clears the field, its repeats must not close the sheet or page behind it.
      if (showThreadList && !hasQuery && (isModified || !event.repeat)) return;
      event.stopPropagation();
      if (isModified) return;
      event.preventDefault();
      if (event.repeat) return;
      if (hasQuery) clearThreadSearch();
      else event.currentTarget.blur();
      return;
    }
    const count = searchResultKeys.length;
    if (count === 0) {
      if (event.key === "Enter" && isSearchingThreads)
        useSearchQueryHistoryStore.getState().remember(threadSearchQuery);
      const [firstRecent] = recentSearches;
      if (event.key === "ArrowDown" && showThreadList && firstRecent !== undefined) {
        event.preventDefault();
        setRecentSearchesOpen(true);
        searchHighlight.setState({ key: firstRecent, isKeyboard: true, scrollIntoView: true });
      }
      return;
    }
    const activeIndex = readActiveSearchResultIndex();
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      const from = activeIndex < 0 && step < 0 ? 0 : activeIndex;
      highlightSearchResult((from + step + count) % count, true);
      return;
    }
    if (event.key === "Enter" && activeIndex >= 0) {
      event.preventDefault();
      if (showRecentSearches) {
        changeThreadSearch(recentSearches[activeIndex]!);
        return;
      }
      const result = threadSearchResults[activeIndex];
      if (result) selectThreadSearchResult(result);
    }
  };
  if (renamingThreadKey !== null && !orderedThreadKeys.includes(renamingThreadKey))
    setRenamingThreadRef(null);
  const [renamingTitle, setRenamingTitle] = useState("");
  const sectionByThreadKey = (() => {
    const map = new Map<string, SidebarSection>();
    const add = (list: readonly EnvironmentThreadShell[], section: SidebarSection) => {
      for (const thread of list) {
        map.set(scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)), section);
      }
    };
    add(pinnedThreads, "pinned");
    add(activeThreads, "active");
    add(workingThreads, "working");
    add(snoozedThreads, "snoozed");
    add(groupedThreads, "grouped");
    add(automationThreads, "automations");
    add(hiddenThreads, "hidden");
    add(settledThreads, "settled");
    return map;
  })();
  const readThreadSection = useStableCallback((key: string) => sectionByThreadKey.get(key));
  const startThreadRename = useStableCallback((threadRef: ScopedThreadRef, title: string) => {
    if (!readEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope)) return;
    setRenamingThreadRef(threadRef);
    setRenamingSection(readThreadSection(scopedThreadKey(threadRef)) ?? "active");
    setRenamingTitle(title);
    renamingOriginalTitleRef.current = title;
  });
  const cancelThreadRename = () => setRenamingThreadRef(null);
  const commitThreadRename = (threadRef: ScopedThreadRef, title: string) => {
    const originalTitle = renamingOriginalTitleRef.current;
    void (async () => {
      if (!readEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope)) return;
      const trimmed = title.trim();
      setRenamingThreadRef(null);
      if (trimmed.length === 0) {
        toastManager.add({ type: "warning", title: gt`Thread title cannot be empty` });
        return;
      }
      if (trimmed === originalTitle) return;
      const result = await updateThreadMetadata({
        environmentId: threadRef.environmentId,
        input: { threadId: threadRef.threadId, title: trimmed },
      });
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Failed to rename thread`,
            description: thrownErrorMessage(error, messages) ?? gt`An error occurred.`,
          }),
        );
      }
    })();
  };
  const readOpensPullRequestsInRightPanel = useStableCallback(() => routeThreadRef !== null);
  const handleThreadClick = (
    event: ReactMouseEvent,
    threadRef: ScopedThreadRef,
    keepOpenGroupTab = false,
  ) => {
    if (isSidebarNestedLinkClick(event.target)) return;
    const isMac = isMacPlatform(navigator.platform);
    const isModClick = isMac ? event.metaKey : event.ctrlKey;
    const threadKey = scopedThreadKey(threadRef);
    const openThreadKey =
      routeRowThreadKey !== null && orderedThreadKeysRef.current.includes(routeRowThreadKey)
        ? routeRowThreadKey
        : null;
    if (isModClick) {
      event.preventDefault();
      toggleThreadSelection(threadKey, openThreadKey);
      return;
    }
    if (event.shiftKey) {
      event.preventDefault();
      rangeSelectTo(threadKey, orderedThreadKeysRef.current, openThreadKey);
      return;
    }
    // macOS keeps counting quick clicks across rows, so only the open row's trailing click is a double-click.
    if (routeThreadKey === threadKey) {
      if (isTrailingDoubleClick(event.detail)) return;
      // Staying on the same route skips the usual thread-entry focus effect.
      if (event.detail === 1 && !isMobile && !window.matchMedia("(pointer: coarse)").matches) {
        const { terminalOpen } = selectThreadTerminalUiState(
          useTerminalUiStateStore.getState().terminalUiStateByThreadKey,
          threadRef,
        );
        if (!terminalOpen) composerRef?.current?.focusAtEnd();
      }
    }
    setExpandedTabRowKey(null);
    navigateToThread(threadRef, keepOpenGroupTab);
    if (routeThreadKey !== threadKey) return;
    const doc = event.currentTarget.ownerDocument;
    restoreFocusOnThreadReenter(threadRef, doc);
    if (renamingThreadKey === threadKey) return;
    // Focus left the row, so its own F2 rename cannot see the key; honour F2 as the next key.
    const disarm = () => {
      doc.removeEventListener("keydown", onNextKey, true);
      doc.removeEventListener("pointerdown", disarm, true);
    };
    const onNextKey = (keyEvent: KeyboardEvent) => {
      disarm();
      const thread = threadByKeyRef.current.get(threadKey);
      if (
        keyEvent.key !== "F2" ||
        keyEvent.defaultPrevented ||
        keyEvent.isComposing ||
        keyEvent.metaKey ||
        keyEvent.ctrlKey ||
        keyEvent.altKey ||
        keyEvent.shiftKey ||
        !thread
      ) {
        return;
      }
      // Focus may be back in a terminal, which must not also send F2 to its program.
      keyEvent.preventDefault();
      keyEvent.stopPropagation();
      startThreadRename(threadRef, thread.title);
    };
    doc.addEventListener("keydown", onNextKey, true);
    doc.addEventListener("pointerdown", disarm, true);
  };
  const handleThreadClickStable = useStableCallback(handleThreadClick);
  // Callers snapshot the plan BEFORE the command mutates the partition;
  // background parks never navigate (null plan).
  const planForwardNavigation = (
    threadKey: string,
    coParkingKeys?: ReadonlySet<string>,
    wrap = true,
  ): (() => void) | null => {
    if (readRouteThreadKey(router) !== threadKey) return null;
    const shell = threadByKeyRef.current.get(threadKey);
    const orderedKeys = orderedThreadKeysRef.current;
    const settledKeys = settledThreadKeysRef.current;
    const snoozedKeys = snoozedThreadKeysRef.current;
    const anchorKey = routeThreadKey === threadKey ? routeRowThreadKey : null;
    const currentIndex = orderedKeys.indexOf(anchorKey ?? threadKey);
    const nextCardRefs =
      currentIndex === -1
        ? []
        : [
            ...orderedKeys.slice(currentIndex + 1),
            ...(wrap ? orderedKeys.slice(0, currentIndex) : []),
          ].flatMap((key) => {
            const thread = threadByKeyRef.current.get(key);
            return thread &&
              !settledKeys.has(key) &&
              !snoozedKeys.has(key) &&
              !coParkingKeys?.has(key)
              ? [scopeThreadRef(thread.environmentId, thread.id)]
              : [];
          });
    return () => {
      // Another client can delete, settle or snooze a candidate while the park is pending.
      const now = new Date().toISOString();
      const nextRef = nextCardRefs.find((ref) => {
        const thread = readThreadShell(ref);
        return (
          thread !== null &&
          thread.settledOverride !== "settled" &&
          !effectiveSnoozed(thread, { now })
        );
      });
      if (nextRef) navigateToThread(nextRef);
      else if (shell) {
        void handleNewThread(
          readNewThreadProjectRef(scopeProjectRef(shell.environmentId, shell.projectId)),
        );
      } else void router.navigate({ to: "/" });
    };
  };
  const attemptSettle = (
    threadRef: ScopedThreadRef,
    opts: {
      coSettlingKeys?: ReadonlySet<string>;
    } = {},
  ) => {
    void (async () => {
      const threadKey = scopedThreadKey(threadRef);
      if (isLatestPendingTriage(threadRef, "settle")) return;
      const navigateAfterSettle = planForwardNavigation(threadKey, opts.coSettlingKeys);
      if (navigateAfterSettle) departRouteThread(threadKey);
      const result = await settleThread(threadRef);
      if (result._tag === "Failure") {
        stayOnRouteThread(threadKey);
        if (!isAtomCommandInterrupted(result)) {
          const error = squashAtomCommandFailure(result);
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: gt`Failed to settle thread`,
              description: thrownErrorMessage(error, messages) ?? gt`An error occurred.`,
            }),
          );
        }
        return;
      }
      if (
        shouldNavigateAfterThreadPark({
          threadKey,
          currentThreadKey: readRouteThreadKey(router),
          action: "settle",
          now: new Date().toISOString(),
          thread: readThreadShell(threadRef),
        })
      ) {
        navigateAfterSettle?.();
      } else {
        stayOnRouteThread(threadKey);
      }
    })();
  };
  const attemptSettleStable = useStableCallback(attemptSettle);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers this sidebar's settle handler in the module-level settleAndAdvance registry
  useEffect(() => registerSettleAndAdvance(attemptSettleStable), [attemptSettleStable]);
  // Send-and-next stops at the end of the list (new thread) instead of wrapping to the top.
  const planNextThreadStable = useStableCallback(
    (threadRef: ScopedThreadRef) =>
      planForwardNavigation(scopedThreadKey(threadRef), undefined, false) ?? (() => {}),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers this sidebar's list order in the module-level advanceToNextThread registry
  useEffect(() => registerAdvanceToNextThread(planNextThreadStable), [planNextThreadStable]);
  const settleThreads = (threadKeys: readonly string[]) => {
    const coSettlingKeys = new Set(threadKeys);
    for (const threadKey of threadKeys) {
      const thread = threadByKeyRef.current.get(threadKey);
      if (!thread || thread.settledOverride === "settled") continue;
      attemptSettle(scopeThreadRef(thread.environmentId, thread.id), { coSettlingKeys });
    }
  };
  const attemptUnsettle = (threadRef: ScopedThreadRef) => {
    void (async () => {
      const result = await unsettleThread(threadRef);
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Failed to un-settle thread`,
            description: thrownErrorMessage(error, messages) ?? gt`An error occurred.`,
          }),
        );
      }
    })();
  };
  const attemptUnsnooze = (threadRef: ScopedThreadRef) => {
    void (async () => {
      const result = await unsnoozeThread(threadRef);
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Failed to wake thread`,
            description: thrownErrorMessage(error, messages) ?? gt`An error occurred.`,
          }),
        );
      }
    })();
  };
  const attemptSetHidden = (threadRef: ScopedThreadRef, hidden: boolean) => {
    void (async () => {
      const result = await setThreadHidden(threadRef, hidden);
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: hidden ? gt`Failed to hide thread` : gt`Failed to unhide thread`,
            description: thrownErrorMessage(error, messages) ?? gt`An error occurred.`,
          }),
        );
      }
    })();
  };
  const attemptSetGroup = (threadRef: ScopedThreadRef, groupName: string | null) => {
    void (async () => {
      const result = await setThreadGroup(threadRef, groupName);
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Failed to move thread`,
            description: thrownErrorMessage(error, messages) ?? gt`An error occurred.`,
          }),
        );
      }
    })();
  };
  const attemptMoveToProject = (threadRef: ScopedThreadRef, projectId: ProjectId) => {
    void (async () => {
      const result = await confirmAndMoveThreadToProject(threadRef, projectId);
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Failed to move thread`,
            description: thrownErrorMessage(error, messages) ?? gt`An error occurred.`,
          }),
        );
      }
    })();
  };
  const { editThreadGroup, createThreadGroup } = createSidebarGroupActions({
    threads,
    threadGroups,
    saveGroup,
    deleteGroup,
    setSidebarPages,
    setExcludedPages: setStoredExcludedPages,
    setCollapsedPages,
    setDefaultPages,
    attemptSetGroup,
  });
  const attemptUnhide = (threadRef: ScopedThreadRef) => attemptSetHidden(threadRef, false);
  const restrictBelowPins: Modifier = (args) =>
    restrictBelowSidebarLabel(args, dragLabelOffsetRef.current);
  const restrictCarriedRows: Modifier = (args) =>
    restrictCarriedRowsToScrollContent(args, dragCarriedRef.current);
  const dndModifiers = [
    restrictToVerticalAxis,
    restrictBelowPins,
    restrictToFirstScrollableAncestor,
    // Last: keeping the heading on screen must not push its members past the content end.
    restrictCarriedRows,
  ];
  const attachListMotionRef = (node: HTMLUListElement) => {
    threadListRef.current = node;
    if (node === null) return;
    const motion = createSidebarListMotion(node);
    listMotionRef.current = motion;
    motion.update(false);
    const shiftGuard = createSidebarShiftGuard(node);
    shiftGuardRef.current = shiftGuard;
    return () => {
      // Search replaces this list while the Sidebar stays mounted, and a drag
      // whose rows are gone can never drop. The compiler memoizes this callback
      // with no deps (it reads only refs), so the cleanup runs only on unmount.
      dragSensorRef.current?.cancel();
      motion.dispose();
      shiftGuard.dispose();
      if (listMotionRef.current === motion) listMotionRef.current = null;
      if (shiftGuardRef.current === shiftGuard) shiftGuardRef.current = null;
      if (threadListRef.current === node) threadListRef.current = null;
    };
  };
  // A group's tabs resize its row in place. Re-baseline without animating so
  // the next list change measures from where rows actually are.
  const refreshListMotion = useStableCallback(() => listMotionRef.current?.update(false));
  // A group's tab list changed height in place (its "more" row, a limit, a new tab), so the
  // rows below glide to where it pushed them. Never mid-drag, which owns every row's position.
  const animateListMotion = useStableCallback(() => {
    if (dragState === null) listMotionRef.current?.update(true);
  });

  // Folder rows drag out to the composer or onto another project's folder. Folders own their
  // order, so only Pinned sorts in the list.
  const isContextDrag =
    (projectFolders !== null && dragState?.activeSection !== "pinned") ||
    dragState?.contextDrag === true ||
    dragState?.activeSection === "working";
  // Over a folder or a captain that takes the thread, the lifted row goes home so it does not cover
  // it. The section labels stay, or the target would move away from the pointer.
  const rowsAtRest =
    isContextDrag || dragState?.overFolder === true || dragState?.overCaptain === true;
  const dragTargetSection = rowsAtRest ? null : (dragState?.targetSection ?? null);
  const finishThreadDrag = (started: boolean) => {
    dragSensorRef.current = null;
    contextDragKeyRef.current = null;
    const scroll = dragScrollRef.current;
    dragScrollRef.current = null;
    endThreadContextDrag();
    showMoveTarget(null);
    if (started) {
      listMotionRef.current?.release(scroll && !scroll.outside ? scroll.labelHeight : 0);
      setDragState(null);
    }
  };
  const attachDragSensor = (sensor: SidebarPointerSensor) => {
    dragSensorRef.current = sensor;
  };
  const cancelThreadDrag = () => {
    dragSensorRef.current?.cancel();
  };
  // A dragged heading carries the listed threads of its group. The callbacks below read refs
  // only: a render value here would stop the compiler from caching them.
  const groupDragThreads = (key: string) => {
    const groupId = outlineGroupId(key);
    const section = outlineSection(key);
    // A group can list in two sections. The heading carries the rows under it only.
    return groupId === undefined
      ? []
      : [...threadByKeyRef.current.values()].filter(
          (thread) =>
            thread.group?.id === groupId && readThreadSection(sidebarThreadKey(thread)) === section,
        );
  };
  const contextDragThreads = (): ReadonlyArray<ScopedThreadRef> => {
    const key = contextDragKeyRef.current;
    if (key === null) return [];
    const members = groupDragThreads(key);
    if (members.length > 0)
      return members.map((member) => scopeThreadRef(member.environmentId, member.id));
    const listed = orderedThreadKeysRef.current;
    // A search result can be a selected thread the list hides; it then drags alone.
    const dragsSelection =
      useThreadSelectionStore.getState().selectedThreadKeys.has(key) && listed.includes(key);
    const keys = dragsSelection ? selectedListedThreadKeys(listed) : [key];
    return keys.flatMap((candidate) => {
      const ref = parseScopedThreadKey(candidate);
      return ref ? [ref] : [];
    });
  };
  // The folder a lone thread would move to, opened in the menu's "Move to project" dialog.
  const resolveFolderMove = (point: { x: number; y: number }) => {
    const key = contextDragKeyRef.current;
    const thread = key === null ? undefined : threadByKeyRef.current.get(key);
    if (
      !thread ||
      contextDragThreads().length !== 1 ||
      !canMoveThreadWorkspace(thread) ||
      !threadRuntimeCanArchive(thread.runtime)
    ) {
      return null;
    }
    // A lifted pinned row lies between the pointer and the folder.
    const row = document
      .elementsFromPoint(point.x, point.y)
      .find((element) => element.closest("[data-project-folder]"))
      ?.closest<HTMLElement>("[data-project-folder]");
    const group = row
      ? projectGroupsRef.current.find((group) => group.projectKey === row.dataset.projectFolder)
      : undefined;
    const members = group?.memberProjects.filter(
      (member) => member.environmentId === thread.environmentId,
    );
    if (!row || !members || members.some((member) => member.id === thread.projectId)) return null;
    const project = members.find((member) => !member.archivedAt && !member.isScratch);
    return project ? { row, thread, projectId: project.id } : null;
  };
  const showMoveTarget = (row: HTMLElement | null) => {
    if (moveTargetRowRef.current === row) return;
    moveTargetRowRef.current?.removeAttribute("data-thread-move-over");
    row?.setAttribute("data-thread-move-over", "");
    moveTargetRowRef.current = row;
  };
  // The captain the drag is over, for threads it can take over.
  const resolveCaptainMove = (point: { x: number; y: number }) => {
    const list = threadListRef.current;
    const dragKey = contextDragKeyRef.current;
    const viewport = list?.closest('[data-slot="scroll-area-viewport"]')?.getBoundingClientRect();
    if (
      !list ||
      dragKey === null ||
      pointerOutsideThreadList(point) ||
      // A captain can be scrolled out of sight under the sidebar's own header or footer.
      (viewport && (point.y < viewport.top || point.y > viewport.bottom))
    ) {
      return null;
    }
    const dragged = contextDragThreads().flatMap((ref) => readThreadShell(ref) ?? []);
    const groupSection = outlineSection(dragKey);
    const threads = dragged.filter((thread) => !thread.captain);
    const captains = groupSection === undefined ? readCaptainsFor(dragged) : readCaptains();
    const lifted = new Set([dragKey, ...groupDragThreads(dragKey).map(sidebarThreadKey)]);
    // Rows that never sort here leave the whole captain to drop on. A group sorts in its own
    // section only, and captains list above the groups in Active.
    const sorts =
      groupSection === undefined
        ? projectFolders === null && readThreadSection(dragKey) !== "working"
        : groupSection === "pinned" ||
          (groupSection === "active" && dragged.some((thread) => thread.captain));
    const restingRow = (key: string) => {
      const row = list.querySelector<HTMLElement>(`[data-sidebar-row="${CSS.escape(key)}"]`);
      const box = row?.closest("li")?.getBoundingClientRect();
      return row && box ? { row, box: restingBox(row.closest("li")!, box) } : null;
    };
    for (const captain of captains) {
      const key = sidebarThreadKey(captain);
      const section = readThreadSection(key);
      if (lifted.has(key) || section === "settled" || section === "snoozed") continue;
      const target = restingRow(key);
      if (target === null) continue;
      const from =
        sorts && (groupSection === undefined || groupSection === section)
          ? (restingRow(dragKey)?.box.top ?? null)
          : null;
      // The part in sight, so its far end can still be reached where the list scrolls.
      const top = Math.max(target.box.top, viewport?.top ?? -Infinity);
      const bottom = Math.min(
        target.box.top + target.box.height,
        viewport?.bottom ?? Number.POSITIVE_INFINITY,
      );
      if (isOverMoveTarget(point.y, { top, height: bottom - top }, from)) {
        const moving =
          groupSection === undefined
            ? threads
            : groupThreadsFor(dragged, captain, readCaptainClaims());
        return moving.length > 0 && canOperateThreads(moving)
          ? { captain, threads: moving, row: target.row }
          : null;
      }
    }
    return null;
  };
  const pointerOutsideThreadList = (point: { x: number; y: number }) => {
    // Search results replace the thread list, so only one of them is mounted.
    const bounds = (threadListRef.current ?? searchResultsListRef.current)?.getBoundingClientRect();
    return bounds !== undefined && (point.x < bounds.left || point.x > bounds.right);
  };
  // The path out of the list often crosses dnd-kit's edge zone, which autoscrolls the sidebar.
  const restoreDragScroll = () => {
    const scroll = dragScrollRef.current;
    if (!scroll) return;
    scroll.outside = true;
    if (scroll.viewport.scrollTop !== scroll.top) scroll.viewport.scrollTop = scroll.top;
  };
  // Names the grabbed row, or the first of `moving` when that row itself stays.
  const contextDragTitle = (moving?: ReadonlyArray<EnvironmentThreadShell>) => {
    const dragKey = contextDragKeyRef.current ?? "";
    const threadRef = parseScopedThreadKey(dragKey);
    const grabbed =
      moving === undefined || moving.some((thread) => sidebarThreadKey(thread) === dragKey)
        ? threadRef && readThreadShell(threadRef)
        : moving[0];
    return groupDragThreads(dragKey)[0]?.group?.name || grabbed?.title.trim() || gt`Thread`;
  };
  // A captain is looked up by where the rows are, so a drag that comes back in restores them first.
  const returnDragToList = () => {
    const scroll = dragScrollRef.current;
    if (!scroll?.outside) return;
    // The list regains the labels' room before the scroll back, or a short list clamps it.
    flushSync(() =>
      setDragState((current) => (current === null ? null : { ...current, contextDrag: false })),
    );
    scroll.outside = false;
    scroll.viewport.scrollTop = scroll.top + scroll.labelHeight;
  };
  const moveThreadContextDrag = (point: { x: number; y: number }) => {
    // Search results cannot reorder, so their context preview starts inside the list.
    const contextDrag = searchResultsListRef.current !== null || pointerOutsideThreadList(point);
    if (!contextDrag) returnDragToList();
    const captainMove = contextDrag ? null : resolveCaptainMove(point);
    const overCaptain = captainMove !== null;
    const folderMove = contextDrag || overCaptain ? null : resolveFolderMove(point);
    const overFolder = folderMove !== null;
    const updateDragState = () =>
      setDragState((current) =>
        current === null ||
        (current.contextDrag === contextDrag &&
          current.overCaptain === overCaptain &&
          current.overFolder === overFolder)
          ? current
          : { ...current, contextDrag, overCaptain, overFolder },
      );
    updateDragState();
    showMoveTarget(captainMove?.row ?? folderMove?.row ?? null);
    if (!contextDrag) {
      if (captainMove !== null) {
        moveThreadContextDragGhost(point, {
          title: contextDragTitle(captainMove.threads),
          count: captainMove.threads.length,
          action: gt`Move to ${{ captain: captainMove.captain.title }}`,
        });
        return true;
      }
      if (folderMove === null) {
        endThreadContextDrag();
        return false;
      }
      moveThreadContextDragGhost(point, {
        title: folderMove.thread.title.trim() || gt`Thread`,
        count: 1,
      });
      return true;
    }
    restoreDragScroll();
    moveThreadContextDragGhost(point, {
      title: contextDragTitle(),
      count: contextDragThreads().length,
    });
    return true;
  };
  const dropThreadContextDrag = (point: { x: number; y: number }) => {
    if (!pointerOutsideThreadList(point)) returnDragToList();
    const captainMove = resolveCaptainMove(point);
    if (captainMove) {
      clearSelection();
      void moveToCaptain(threadRefsOf(captainMove.threads), {
        to: captainRefOf(captainMove.captain),
      });
      return true;
    }
    const folderMove = resolveFolderMove(point);
    if (folderMove) {
      const { thread, projectId } = folderMove;
      openThreadWorkspaceDialog(
        scopeThreadRef(thread.environmentId, thread.id),
        "project",
        projectId,
      );
      return true;
    }
    if (!pointerOutsideThreadList(point)) return false;
    restoreDragScroll();
    dropThreadContext(point, contextDragThreads());
    return true;
  };
  const dndSensors = useSidebarDragSensors({
    onAttach: attachDragSensor,
    onFinish: finishThreadDrag,
    onMove: moveThreadContextDrag,
    onDrop: dropThreadContextDrag,
  });

  const [actionSweep, setActionSweep] = useState<{
    action: SidebarSweepAction;
    keys: ReadonlySet<string>;
  } | null>(null);
  const startActionSweep = useStableCallback(
    (threadRef: ScopedThreadRef, action: SidebarSweepAction, event: PointerEvent) => {
      const originKey = scopedThreadKey(threadRef);
      const originSection = readThreadSection(originKey);
      const canApply = (key: string) => {
        const thread = threadByKeyRef.current.get(key);
        return (
          thread !== undefined &&
          readThreadSection(key) === originSection &&
          // A section can list settled threads among the others, which the sweep passes over.
          (action === "unsnooze" ||
            (action === "unsettle") === (thread.settledOverride === "settled")) &&
          serverConfigs.has(thread.environmentId)
        );
      };
      let targetKey: string | null = null;
      let sweptKeys: string[] = [];
      const sweepTo = (key: string | null) => {
        if (key === null || key === targetKey) return;
        targetKey = key;
        sweptKeys = resolveSidebarSweepKeys(orderedThreadKeysRef.current, originKey, key, canApply);
        setActionSweep({ action, keys: new Set(sweptKeys) });
      };
      dragSensorRef.current = new SidebarPointerSensor({
        active: originKey,
        event,
        options: {
          distance: SIDEBAR_DRAG_DISTANCE,
          onAttach: () => {},
          onFinish: () => {
            dragSensorRef.current = null;
            setActionSweep(null);
          },
          // Leaving the list backs out of the press: show no sweep, and a release there applies nothing.
          onMove: (point) => {
            if (!pointerOutsideThreadList(point)) return false;
            targetKey = null;
            sweptKeys = [];
            setActionSweep(null);
            return true;
          },
          onDrop: pointerOutsideThreadList,
        },
        onPending: () => {},
        onStart: () => sweepTo(originKey),
        onMove: ({ y }) =>
          sweepTo(threadListRef.current && sidebarThreadKeyAtY(threadListRef.current, y)),
        onEnd: () => {
          const keys = sweptKeys.filter(canApply);
          if (action === "settle") {
            settleThreads(keys);
            return;
          }
          for (const key of keys) {
            const ref = parseScopedThreadKey(key);
            if (ref === null) continue;
            if (action === "unsettle") attemptUnsettle(ref);
            else attemptUnsnooze(ref);
          }
        },
        onCancel: () => {},
        onAbort: () => {},
      });
    },
  );
  const pinnedKeys = pinnedThreads.map((thread) =>
    scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
  );
  const activeKeys = activeThreads.map((thread) =>
    scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
  );
  const releaseOptimisticDrop = isOptimisticDropReleased({
    threads,
    optimisticDrop,
    snoozeNow,
    groupsShownInThreads,
    groupsHidingSettled,
    automationsHidingSettledEnvironmentIds,
    pinnedKeys,
    activeKeys,
    groupsEnabled: readEnvironmentThreadGroupsEnabled,
  });
  if (releaseOptimisticDrop) setOptimisticDrop(null);
  const attemptPin = (threadRef: ScopedThreadRef) => {
    void (async () => {
      const result = await pinThread(threadRef);
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Failed to pin thread`,
            description: thrownErrorMessage(error, messages) ?? gt`An error occurred.`,
          }),
        );
      }
    })();
  };
  const attemptUnpin = (
    threadRef: ScopedThreadRef,
    confirmation?: ReturnType<typeof requestThreadGroupUnpinConfirmation>,
  ) => {
    void (async () => {
      const result = await confirmAndUnpinThread(threadRef, confirmation);
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Failed to unpin thread`,
            description: thrownErrorMessage(error, messages) ?? gt`An error occurred.`,
          }),
        );
      }
    })();
  };
  const pinThreadGroup = useStableCallback((outlineId: string) => {
    const outline = groupOutlines.get(outlineId);
    if (!outline) return;
    const targets = groupPinTargets(outline);
    if (!checkThreadOperations(targets, undefined, messages)) return;
    const refs = targets.map((member) => scopeThreadRef(member.environmentId, member.id));
    if (outline.section === "pinned") {
      const confirmation = requestThreadGroupUnpinConfirmation(outline.group.name);
      for (const ref of refs) attemptUnpin(ref, confirmation);
    } else {
      // Each pin goes to the top of Pinned, so pin the last thread first.
      for (const ref of refs.toReversed()) attemptPin(ref);
    }
  });

  const handleThreadDragStart = (event: DragStartEvent) => {
    const activeKey = String(event.active.id);
    contextDragKeyRef.current = activeKey;
    // A group moves within its section only, so its drag shows no section labels.
    const draggedGroup = groupOutlines.has(activeKey);
    const activeSection =
      sectionByThreadKey.get(activeKey) ?? groupOutlines.get(activeKey)?.section;
    if (activeSection === undefined) return;
    listMotionRef.current?.suspend();
    const list = threadListRef.current;
    const viewport = list?.closest('[data-slot="scroll-area-viewport"]');
    // The labels are sized in rem, and the interface font size setting changes the root size.
    const labelHeight =
      (SIDEBAR_DRAG_LABEL_HEIGHT *
        Number.parseFloat(getComputedStyle(document.documentElement).fontSize)) /
      16;
    // dnd-kit compensates for the headers above the lifted row once, on pickup.
    dragScrollRef.current =
      viewport &&
      (projectFolders === null || activeSection === "pinned") &&
      activeSection !== "working" &&
      !draggedGroup
        ? {
            viewport,
            top: viewport.scrollTop,
            labelHeight: labelHeight * (activeSection === "pinned" ? 1 : 2),
            outside: false,
          }
        : null;
    // The lifted row stops under the label of the first section it can drop in.
    const header = list?.querySelector<HTMLElement>(
      draggedGroup && activeSection === "active"
        ? '[data-testid="sidebar-pinned-divider"]'
        : '[data-testid="sidebar-pinned-header"]',
    );
    if (list && header) {
      const listRect = list.getBoundingClientRect();
      const scale = list.offsetWidth > 0 ? listRect.width / list.offsetWidth : 1;
      dragLabelOffsetRef.current =
        header.getBoundingClientRect().top -
        listRect.top +
        (draggedGroup ? 0 : labelHeight * scale);
    } else {
      dragLabelOffsetRef.current = 0;
    }
    const heading = draggedGroup
      ? list?.querySelector(`[data-sidebar-row="${CSS.escape(activeKey)}"]`)?.closest("li")
      : null;
    let carried = null;
    if (heading && viewport) {
      const members = new Set(groupOutlines.get(activeKey)!.members.map(sidebarThreadKey));
      let last: Element = heading;
      for (
        let row = heading.nextElementSibling;
        row instanceof HTMLElement && members.has(row.dataset.threadItem ?? "");
        row = row.nextElementSibling
      ) {
        last = row;
      }
      carried = {
        height: last.getBoundingClientRect().bottom - heading.getBoundingClientRect().bottom,
        contentHeight: viewport.scrollHeight,
      };
    }
    dragCarriedRef.current = carried;
    const firstShelf = list?.querySelector(
      '[data-testid="sidebar-working-header"], [data-testid="sidebar-snoozed-header"], [data-testid="sidebar-settled-header"]',
    );
    const scale = labelHeight / SIDEBAR_DRAG_LABEL_HEIGHT;
    // Match the sorting strategy's measured card height and fallback when the list has only slim rows.
    const cardGrowth =
      activeSection === "settled" || activeSection === "snoozed"
        ? (list
            ?.querySelector('[data-testid="sidebar-row-card"]')
            ?.closest("li")
            ?.getBoundingClientRect().height ?? 82 * scale) -
          36 * scale
        : 0;
    const hints =
      Number(
        activeThreads.length === 0 || (activeSection === "active" && activeThreads.length === 1),
      ) +
      Number(
        renderedSettledThreads.length === 0 ||
          (activeSection === "settled" && renderedSettledThreads.length === 1),
      );
    setDragState({
      activeKey,
      activeSection,
      targetSection: activeSection,
      targetGroup: outlines.get(activeKey)?.group.id ?? null,
      contextDrag: false,
      overCaptain: false,
      overFolder: false,
      // Two labels, the hints, and a slim row turning into a card, less the space above the shelves
      // and the room the list gains for the labels.
      reach:
        2 * labelHeight +
        hints * (36 * scale + 1) +
        cardGrowth -
        (firstShelf ? Number.parseFloat(getComputedStyle(firstShelf).marginTop) : 0) -
        (viewport && dragScrollRef.current
          ? Math.max(
              0,
              viewport.clientHeight + dragScrollRef.current.labelHeight - viewport.scrollHeight,
            )
          : 0),
      occurredAt: new Date().toISOString(),
      activationY:
        event.activatorEvent instanceof PointerEvent ? event.activatorEvent.clientY : null,
    });
  };
  const attachTreeRef = (node: HTMLUListElement) => {
    const detachMotion = attachListMotionRef(node);
    const detachTree = attachSidebarTree(node);
    return () => {
      detachTree?.();
      detachMotion?.();
    };
  };
  const hasProjectFolders = projectFolders !== null && projectFolders.length > 0;
  const showEmptyThreadScope =
    showThreadList &&
    !hasProjectFolders &&
    draftIds.length === 0 &&
    pinnedThreads.length + activeThreads.length + workingThreads.length + snoozedThreads.length ===
      0 &&
    (settledCount === 0 || scopedProjectGroups.length > 0);
  const sidebarListItemsFresh = ((): readonly SidebarListItem[] => {
    const rowsOf = (
      list: readonly EnvironmentThreadShell[],
      section: SidebarSection,
    ): SidebarListItem[] =>
      list.flatMap((thread): SidebarListItem[] => {
        const key = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
        const outline = outlines.get(key);
        const captain = thread.captain ? { captain: true as const } : {};
        if (!outline) return [{ kind: "thread", key, section, ...captain }];
        const group = outline.group.id;
        return [
          ...(outline.members[0] === thread
            ? [
                {
                  kind: "group" as const,
                  key: outline.id,
                  section,
                  group,
                  ...(outline.collapsed ? { collapsed: true as const } : {}),
                },
              ]
            : []),
          {
            kind: "thread",
            key,
            section,
            group,
            // A collapsed group keeps the open thread's row, so the user can see where they are.
            ...(outline.collapsed && key !== sidebarRouteThreadKey ? { hidden: true } : {}),
            ...captain,
          },
        ];
      });
    const items: SidebarListItem[] = [];
    if (
      showsThreads &&
      (hasProjectFolders || pinnedThreads.length + activeThreads.length + workingThreads.length > 0)
    ) {
      items.push({ kind: "marker", marker: "pinned-header" });
      items.push(...rowsOf(pinnedThreads, "pinned"));
      items.push({ kind: "marker", marker: "pinned-divider" });
      items.push({ kind: "marker", marker: "active-placeholder" });
      items.push(...rowsOf(activeThreads, "active"));
      if (workingThreads.length > 0) {
        items.push({ kind: "marker", marker: "working-header" });
        items.push(...rowsOf(visibleWorkingThreads, "working"));
      }
    }
    // Each other page lists under its own title: groups by name, then the shelves.
    // A picked group keeps its title while empty, so it stays editable and reads as picked.
    for (const group of visibleGroups) {
      items.push(
        { kind: "marker", marker: "group-header", group: group.name },
        ...rowsOf(group.threads, "grouped"),
      );
    }
    const pages = [
      ["automations-header", rowsOf(visibleAutomationThreads, "automations")],
      ["snoozed-header", rowsOf(visibleSnoozedThreads, "snoozed")],
      ["hidden-header", rowsOf(visibleHiddenThreads, "hidden")],
      ["settled-header", rowsOf(renderedSettledThreads, "settled")],
    ] as const;
    for (const [marker, rows] of pages) {
      const page = SIDEBAR_PAGE_BY_MARKER[marker];
      // A folded page keeps its header so it can be opened again.
      if (!sidebarPages.includes(page) || (pageCounts.get(page) ?? 0) === 0) continue;
      items.push({ kind: "marker", marker }, ...rows);
    }
    return items;
  })();
  // Preserve the list while streamed updates leave order unchanged to retain row memoization.
  const sidebarListItemsKey = sidebarListItemsFresh
    .map((item) =>
      item.kind === "marker"
        ? item.marker + (item.group ?? "")
        : item.section +
          ":" +
          item.key +
          (item.kind === "thread" && item.group
            ? ":" + item.group + (item.hidden ? ":hidden" : "")
            : item.kind === "group" && item.collapsed
              ? ":collapsed"
              : "") +
          (item.kind === "thread" && item.captain ? ":captain" : ""),
    )
    .join("\n");
  const [sidebarListItemsState, setSidebarListItems] = useState(sidebarListItemsFresh);
  const [sidebarListItemsKeyState, setSidebarListItemsKeyState] = useState(sidebarListItemsKey);
  let sidebarListItems = sidebarListItemsState;
  if (sidebarListItemsKeyState !== sidebarListItemsKey) {
    setSidebarListItemsKeyState(sidebarListItemsKey);
    setSidebarListItems(sidebarListItemsFresh);
    // Update the local list too; threadByKey already omits rows moved into collapsed shelves.
    sidebarListItems = sidebarListItemsFresh;
  }
  // Nothing below Pinned takes a drop between folders, and the sorting strategy has no place for
  // folder headers, so those rows stay out of it.
  const sortableListItems =
    projectFolders !== null && dragState?.activeSection === "pinned"
      ? sidebarListItems.slice(
          0,
          sidebarListItems.findIndex(
            (item) => item.kind === "marker" && item.marker === "pinned-divider",
          ) + 1,
        )
      : sidebarListItems;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Cancel the external drag sensor when its source disappears.
  useEffect(() => {
    if (
      dragState !== null &&
      !sidebarListItems.some((item) => item.kind !== "marker" && item.key === dragState.activeKey)
    ) {
      cancelThreadDrag();
    }
  }, [cancelThreadDrag, dragState, sidebarListItems]);
  // Only order, section, or draft changes need layout reads and motion.
  const listMotionLayoutKey = [
    sidebarListItemsKey,
    projectFolders
      ?.map(
        (folder) =>
          `${folder.group.projectKey}:${folder.canShowLess}:${folder.threads.map(sidebarThreadKey).join(",")}`,
      )
      .join("\n") ?? "",
    draftIds.join("\n"),
  ].join("\0");
  const listMotionAnimate = dragState === null && sidebarListItems.length + draftIds.length > 0;
  // Cache on both fields so layout-key changes trigger the effect even when animate is unchanged.
  const listMotionPass = { layoutKey: listMotionLayoutKey, animate: listMotionAnimate };
  const shelfLayoutKey = [
    workingShelfExpanded,
    ...[...collapsedPages].sort(),
    showEmptyThreadScope,
  ].join(":");
  const previousShelfLayoutKeyRef = useRef(shelfLayoutKey);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- records moved rows and updates list motion after each layout-affecting commit
  useLayoutEffect(() => {
    shiftGuardRef.current?.update();
    // Expanding a shelf or hiding the empty state shifts offsets even for stationary rows.
    const shelvesUnchanged = previousShelfLayoutKeyRef.current === shelfLayoutKey;
    previousShelfLayoutKeyRef.current = shelfLayoutKey;
    listMotionRef.current?.update(listMotionPass.animate && shelvesUnchanged);
  }, [listMotionPass, shelfLayoutKey, previousShelfLayoutKeyRef, shiftGuardRef, listMotionRef]);
  const handleThreadDragOver = (event: DragOverEvent) => {
    const target = event.over
      ? resolveSidebarDropTarget(sidebarListItems, String(event.active.id), String(event.over.id))
      : null;
    const targetSection = target?.section ?? null;
    const targetGroup = target?.group ?? null;
    setDragState((current) =>
      current === null ||
      current.activeKey !== String(event.active.id) ||
      (current.targetSection === targetSection && current.targetGroup === targetGroup)
        ? current
        : { ...current, targetSection, targetGroup },
    );
  };

  const draggedSettledOrder = (() => {
    const thread = dragState === null ? undefined : threadByKey.get(dragState.activeKey);
    if (dragState === null || thread === undefined) return EMPTY_DRAGGED_ORDER;
    const key = (candidate: EnvironmentThreadShell) =>
      scopedThreadKey(scopeThreadRef(candidate.environmentId, candidate.id));
    return sortSettledThreads([
      ...settledThreads.filter((candidate) => key(candidate) !== dragState.activeKey),
      applySidebarThreadDrop(thread, "settled", dragState.occurredAt),
    ]).map(key);
  })();
  const { pinnedKeysById, activeKeysById } = {
    pinnedKeysById: new Map(
      threads.map((thread) => [
        scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
        thread.pinOrderKey ?? null,
      ]),
    ),
    activeKeysById: new Map([
      ...threads.map(
        (thread) => [sidebarThreadKey(thread), thread.activeOrderKey ?? null] as const,
      ),
      ...Array.from(
        activeSortKeys(
          activeThreads,
          workingShelfEnabled ? inboxActiveOrder(inboxReturns.returnedAt) : undefined,
          threads,
        ),
        ([thread, key]) => [sidebarThreadKey(thread), key] as const,
      ),
    ]),
  };
  const operableEnvironments = useEnvironmentsWithScope(
    connectedEnvironmentIds.map((environmentId) => ({ environmentId })),
    AuthOrchestrationOperateScope,
  );
  const reorderableKeys = new Set(
    [...draggableThreadKeys].filter((key) => {
      const thread = threadByKey.get(key);
      return thread && operableEnvironments.has(thread.environmentId);
    }),
  );
  const activeReorderableKeys = new Set(
    [...reorderableKeys].filter((key) => activeReorderableThreadKeys.has(key)),
  );
  const draggedKey = dragState?.activeKey;
  const dragActivationY = dragState?.activationY;
  // What dropping the dragged row on `overId` does. Null when the drop changes nothing.
  const planDrop = (activeKey: string, overId: string) => {
    const target = resolveSidebarDropTarget(sidebarListItems, activeKey, overId);
    if (target === null) return null;
    const outline = groupOutlines.get(activeKey);
    const listed = outline?.section ?? sectionByThreadKey.get(activeKey);
    // Between folders, only a drag within Pinned changes the list.
    if (projectFolders !== null && (listed !== "pinned" || target.section !== "pinned"))
      return null;
    if (outline) {
      const pinned = target.section === "pinned";
      const order = pinned ? target.pinnedOrder : target.activeOrder;
      const current = pinned ? pinnedKeys : activeKeys;
      if (order.every((key, index) => key === current[index])) return null;
      // Unpinned members of a pinned group follow its pinned members and hold no place of their own.
      const members = outline.members.filter((member) => !pinned || member.pinnedAt != null);
      const assignments = planSidebarGroupMove({
        members: members.map(sidebarThreadKey),
        target,
        keysById: pinned ? pinnedKeysById : activeKeysById,
        reorderableKeys,
      });
      const thread = members[0];
      if (!assignments || !thread) return null;
      return {
        target,
        thread,
        source: outline.section,
        group: undefined,
        plan: pinned
          ? ({ kind: "reorder-pinned", order, assignments } as const)
          : ({
              kind: "move-active",
              order,
              assignments,
              unpin: false,
              unsettle: false,
              unsnooze: false,
            } as const),
      };
    }
    const thread = threadByKey.get(activeKey);
    if (thread === undefined || listed === undefined) return null;
    // An unpinned member of a pinned group lists under Pinned. A drop there pins it.
    const source = listed === "pinned" && thread.pinnedAt == null ? "active" : listed;
    const plan = planSidebarThreadDrop({
      activeKey,
      activeSection: source,
      activePinned: thread.pinnedAt != null,
      activeSettled: thread.settledOverride === "settled",
      supportsSettlement: serverConfigs.has(thread.environmentId),
      target,
      pinnedOrder: pinnedKeys,
      pinnedKeysById,
      reorderableKeys: target.section === "active" ? activeReorderableKeys : reorderableKeys,
      activeOrder: activeKeys,
      activeKeysById,
    });
    // A pin with no key goes to the top of Pinned, and the thread's group would go with it.
    if (
      (listed === "pinned" || target.group !== null) &&
      plan.kind === "pin" &&
      plan.orderKey === undefined
    )
      return null;
    const from = thread.group?.id ?? null;
    const to = target.group === null ? null : groupOutlinesByGroup.get(target.group)?.group;
    // A thread that comes back from Snoozed or Settled keeps its group wherever it lands.
    const group =
      to === undefined ||
      target.group === from ||
      (listed !== "pinned" && listed !== "active") ||
      !reorderableKeys.has(activeKey) ||
      !readEnvironmentThreadGroupsEnabled(thread.environmentId)
        ? undefined
        : { from, to };
    if (plan.kind === "none") {
      // No plan also means the order could not be written. Only a drop that keeps the order and
      // leaves the group's first place alone can change the group with no key write.
      const order = target.section === "pinned" ? target.pinnedOrder : target.activeOrder;
      const current = target.section === "pinned" ? pinnedKeys : activeKeys;
      if (
        group === undefined ||
        target.section !== source ||
        target.heir !== undefined ||
        order.length !== current.length ||
        order.some((key, index) => key !== current[index])
      )
        return null;
    }
    return { target, thread, source, group, plan };
  };
  const dndCollisionDetection =
    draggedKey === undefined
      ? createSidebarCollisionDetection(() => true)
      : createSidebarCollisionDetection((id) => planDrop(draggedKey, id) !== null, {
          items: sidebarListItems,
          activationY: dragActivationY ?? null,
        });
  const handleThreadDragEnd = (event: DragEndEvent) => {
    // dnd-kit publishes `over` in an effect, one commit behind the measured collisions.
    const overId = event.collisions?.[0]?.id ?? event.over?.id;
    const planned = overId === undefined ? null : planDrop(String(event.active.id), String(overId));
    if (planned === null) return;
    const { plan, target, thread: activeThread, group } = planned;
    const activeKey = sidebarThreadKey(activeThread);
    const threadRef = scopeThreadRef(activeThread.environmentId, activeThread.id);
    if (plan.kind === "settle" && isLatestPendingTriage(threadRef, "settle")) return;
    const assignments =
      plan.kind === "pin"
        ? [
            ...(plan.orderKey === undefined ? [] : [{ id: activeKey, orderKey: plan.orderKey }]),
            ...plan.extraAssignments,
          ]
        : plan.kind === "reorder-pinned" || plan.kind === "move-active"
          ? plan.assignments
          : [];
    if (
      !checkThreadOperations(
        [activeKey, ...assignments.map(({ id }) => id)].flatMap((key) => {
          const thread = threadByKey.get(key);
          return thread ? [thread] : [];
        }),
        undefined,
        messages,
      )
    )
      return;
    const drop = {
      key: activeKey,
      sourceSection: planned.source,
      section: target.section,
      occurredAt: new Date().toISOString(),
      clearsSnooze:
        plan.kind === "pin" ||
        plan.kind === "settle" ||
        (plan.kind === "move-active" && plan.unsnooze),
      order:
        plan.kind === "settle"
          ? null
          : plan.kind !== "none"
            ? plan.order
            : target.section === "pinned"
              ? target.pinnedOrder
              : target.activeOrder,
      // Stored keys, not sort keys: an unpinned row gaining its implied key is not a foreign write.
      keysAtDrop:
        target.section === "active"
          ? new Map([...threadByKey].map(([key, thread]) => [key, thread.activeOrderKey ?? null]))
          : pinnedKeysById,
      assignedKeys: new Map(assignments.map(({ id, orderKey }) => [id, orderKey])),
      ...(group ? { group } : {}),
    };
    setOptimisticDrop(drop);
    void (async () => {
      const run = async (
        operation: Promise<AtomCommandResult<unknown, unknown>>,
        title: string,
      ) => {
        const result = await operation;
        if (result._tag === "Success") return true;
        setOptimisticDrop((current) => (current === drop ? null : current));
        if (!isAtomCommandInterrupted(result)) {
          const error = squashAtomCommandFailure(result);
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title,
              description: thrownErrorMessage(error, messages) ?? gt`An error occurred.`,
            }),
          );
        }
        return false;
      };
      switch (plan.kind) {
        case "settle": {
          const navigateAfterSettle = planForwardNavigation(activeKey);
          if (navigateAfterSettle) departRouteThread(activeKey);
          const settled = await run(settleThread(threadRef), gt`Failed to settle thread`);
          if (
            settled &&
            shouldNavigateAfterThreadPark({
              threadKey: activeKey,
              currentThreadKey: readRouteThreadKey(router),
              action: "settle",
              now: new Date().toISOString(),
              thread: readThreadShell(threadRef),
            })
          )
            navigateAfterSettle?.();
          else stayOnRouteThread(activeKey);
          return;
        }
        case "move-active":
          if (plan.unpin && !(await run(unpinThread(threadRef), gt`Failed to unpin thread`)))
            return;
          if (
            plan.unsettle &&
            !(await run(unsettleThread(threadRef), gt`Failed to un-settle thread`))
          )
            return;
          if (plan.unsnooze && !(await run(unsnoozeThread(threadRef), gt`Failed to wake thread`)))
            return;
          break;
        case "pin":
          if (
            !(await run(
              pinThread(threadRef, plan.orderKey === undefined ? {} : { orderKey: plan.orderKey }),
              gt`Failed to pin thread`,
            ))
          )
            return;
          break;
        case "reorder-pinned":
        case "none":
          break;
      }
      const keyWrites =
        plan.kind === "pin" ? plan.extraAssignments : plan.kind === "none" ? [] : plan.assignments;
      for (const assignment of keyWrites) {
        const thread = threadByKey.get(assignment.id);
        if (thread === undefined) continue;
        const ref = scopeThreadRef(thread.environmentId, thread.id);
        if (
          !(await run(
            plan.kind === "move-active"
              ? reorderActiveThread(ref, assignment.orderKey)
              : // An unpinned member of a pinned group has no key to reorder. The key pins it.
                thread.pinnedAt == null
                ? pinThread(ref, { orderKey: assignment.orderKey })
                : reorderPinnedThread(ref, assignment.orderKey),
            plan.kind === "move-active"
              ? gt`Failed to reorder active threads`
              : gt`Failed to reorder pinned threads`,
          ))
        )
          return;
      }
      if (group) {
        await run(
          setRelatedThreadGroup({
            environmentId: activeThread.environmentId,
            input: {
              threadId: activeThread.id,
              group: group.to,
              expectedGroup: activeThread.group ?? null,
            },
          }),
          gt`Failed to update the thread group`,
        );
      }
    })();
  };
  const performSnooze = async (
    threadRef: ScopedThreadRef,
    preset: Pick<SnoozePreset, "snoozedUntil">,
    opts: {
      coSnoozingKeys?: ReadonlySet<string>;
    } = {},
  ) => {
    const threadKey = scopedThreadKey(threadRef);
    if (isLatestPendingTriage(threadRef, "snooze")) {
      return { status: "skipped" } as const;
    }
    const navigateAfterSnooze = planForwardNavigation(threadKey, opts.coSnoozingKeys);
    if (navigateAfterSnooze) departRouteThread(threadKey);
    const result = await snoozeThread(threadRef, preset.snoozedUntil);
    if (result._tag === "Failure") {
      stayOnRouteThread(threadKey);
      return isAtomCommandInterrupted(result)
        ? ({ status: "interrupted" } as const)
        : ({ status: "failure", error: squashAtomCommandFailure(result) } as const);
    }
    if (
      shouldNavigateAfterThreadPark({
        threadKey,
        currentThreadKey: readRouteThreadKey(router),
        action: "snooze",
        now: new Date().toISOString(),
        thread: readThreadShell(threadRef),
      })
    ) {
      navigateAfterSnooze?.();
    } else {
      stayOnRouteThread(threadKey);
    }
    return { status: "success" } as const;
  };
  const attemptSnooze = useStableCallback(
    (
      threadRef: ScopedThreadRef,
      preset: Pick<SnoozePreset, "snoozedUntil">,
      opts: { coSnoozingKeys?: ReadonlySet<string> } = {},
    ) => {
      void (async () => {
        const outcome = await performSnooze(threadRef, preset, opts);
        if (outcome.status === "failure") {
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: gt`Failed to snooze thread`,
              description: thrownErrorMessage(outcome.error, messages) ?? gt`An error occurred.`,
            }),
          );
          return;
        }
      })();
    },
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers this sidebar's snooze handler in the module-level snoozeAndAdvance registry
  useEffect(() => registerSnoozeAndAdvance(attemptSnooze), [attemptSnooze]);

  const removeFromSelection = useThreadSelectionStore((state) => state.removeFromSelection);
  const snoozeThreads = async (
    selectedThreads: readonly EnvironmentThreadShell[],
    preset: Pick<SnoozePreset, "snoozedUntil">,
  ) => {
    if (!checkThreadOperations(selectedThreads, true, messages)) return;
    const coSnoozingKeys = new Set(selectedThreads.map(sidebarThreadKey));
    clearSelection();
    const outcomes = await Promise.all(
      selectedThreads.map(async (thread) => {
        const threadRef = scopeThreadRef(thread.environmentId, thread.id);
        const outcome = await performSnooze(threadRef, preset, { coSnoozingKeys });
        return { outcome, threadRef };
      }),
    );
    const snoozedThreadRefs = outcomes.flatMap(({ outcome, threadRef }) =>
      outcome.status === "success" ? [threadRef] : [],
    );
    const failures = outcomes.flatMap(({ outcome }) =>
      outcome.status === "failure" ? [outcome.error] : [],
    );

    if (failures.length > 0) {
      const firstError = failures[0];
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title:
            snoozedThreadRefs.length > 0
              ? gt`${plural(
                  { count: failures.length },
                  {
                    one: part`Failed to snooze ${{ count: failures.length }} thread`,
                    other: part`Failed to snooze ${{ count: failures.length }} threads`,
                  },
                )}`
              : gt`Failed to snooze threads`,
          description: thrownErrorMessage(firstError, messages) ?? gt`An error occurred.`,
        }),
      );
    }
  };

  const handleMultiSelectContextMenu = useStableCallback(
    async (position: { x: number; y: number }, source: ContextMenuSource) => {
      const api = readLocalApi();
      if (!api) return;
      const selectedThreadKeys = [...useThreadSelectionStore.getState().selectedThreadKeys];
      const threadKeys = selectedListedThreadKeys(orderedThreadKeysRef.current);
      if (threadKeys.length === 0) return;
      const count = threadKeys.length;
      const selectionNow = new Date();
      const selectedThreads = threadKeys.flatMap((threadKey) => {
        const thread = threadByKeyRef.current.get(threadKey);
        return thread ? [thread] : [];
      });
      const settlingThreads = selectedThreads.filter(
        (thread) => thread.settledOverride !== "settled",
      );
      const canSnoozeSelection = selectedThreads.every(
        (thread) =>
          serverConfigs.has(thread.environmentId) &&
          canSnooze(thread, { now: selectionNow.toISOString() }),
      );
      const titleRegenerationThreads = selectedThreads.filter((thread) =>
        serverConfigs.has(thread.environmentId),
      );
      const regeneratableTitleThreads = titleRegenerationThreads.filter(
        (thread) => thread.titleRegeneration == null,
      );
      const titleRegenerationMenuItem = buildBulkTitleRegenerationContextMenuItem(
        {
          supportedCount: titleRegenerationThreads.length,
          actionableCount: regeneratableTitleThreads.length,
        },
        messages,
      );
      const pinnedSelectedThreads = selectedThreads.filter(
        (thread) => serverConfigs.has(thread.environmentId) && thread.pinnedAt != null,
      );
      const unpinMenuItem = buildBulkUnpinContextMenuItem(
        {
          pinnedCount: pinnedSelectedThreads.length,
        },
        messages,
      );
      // Same rule as the single-thread menu: only a settled, completed run can be marked unread.
      const markUnreadThreads = selectedThreads.filter(
        (thread) =>
          canMarkLatestRunUnread(thread.latestRun, thread.source) &&
          threadRuntimeCanArchive(thread.runtime),
      );
      const snoozePresets = resolveSnoozePresets(
        new Date(),
        timestampFormat,
        selectedThreads[0]!.environmentId,
        messages,
      );
      const groups = joinableGroups(selectedThreads);
      const clicked = await settlePromise(() =>
        api.contextMenu.show(
          // Same groups as the single-thread menu: status, edit and organize, remove.
          joinMenuGroups([
            [
              ...(unpinMenuItem
                ? [{ ...unpinMenuItem, disabled: !canOperateThreads(pinnedSelectedThreads) }]
                : []),
              ...(canSnoozeSelection
                ? [
                    {
                      id: "snooze",
                      label: gt`Snooze (${{ count }})`,
                      disabled: !canOperateThreads(selectedThreads, true),
                      children: [
                        ...snoozePresets.map((preset) => ({
                          id: `snooze:${preset.id}`,
                          label: preset.label,
                          detail: preset.whenLabel,
                          disabled: !canOperateThreads(selectedThreads, true),
                        })),
                        {
                          id: "snooze:custom",
                          label: gt`Custom…`,
                          separatorBefore: snoozePresets.length > 0,
                          disabled: !canOperateThreads(selectedThreads, true),
                        },
                      ],
                    },
                  ]
                : []),
              {
                id: "settle",
                label: gt`Settle (${{ count: settlingThreads.length }})`,
                disabled: settlingThreads.length === 0 || !canOperateThreads(settlingThreads, true),
              },
              ...(markUnreadThreads.length > 0
                ? [
                    {
                      id: "mark-unread",
                      label: gt`Mark unread (${{ count: markUnreadThreads.length }})`,
                    },
                  ]
                : []),
            ],
            [
              ...(titleRegenerationMenuItem
                ? [
                    {
                      ...titleRegenerationMenuItem,
                      disabled:
                        titleRegenerationMenuItem.disabled ||
                        !canOperateThreads(regeneratableTitleThreads),
                    },
                  ]
                : []),
              ...(groups
                ? buildGroupMenuItems(
                    {
                      grouped: selectedThreads.some((thread) => thread.group),
                      groups,
                      disabled: !canOperateThreads(selectedThreads),
                    },
                    messages,
                  )
                : []),
              ...(canOperateThreads(selectedThreads)
                ? buildCaptainMoveItems(readCaptainsFor(selectedThreads), messages)
                : []),
            ],
            [
              {
                id: "delete",
                label: gt`Delete (${{ count }})`,
                destructive: true,
                disabled: !canOperateThreads(selectedThreads),
              },
            ],
          ]),
          position,
          source,
        ),
      );
      if (clicked._tag === "Failure" || clicked.value === null) return;
      const actionTargets =
        clicked.value === "unpin"
          ? pinnedSelectedThreads
          : clicked.value === "regenerate-title"
            ? regeneratableTitleThreads
            : clicked.value === "settle"
              ? settlingThreads.flatMap((thread) => {
                  const current = threadByKeyRef.current.get(
                    scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
                  );
                  return current && current.settledOverride !== "settled" ? [current] : [];
                })
              : selectedThreads;
      if (clicked.value === "settle" && actionTargets.length === 0) return;
      if (
        clicked.value !== "mark-unread" &&
        !checkThreadOperations(actionTargets, isThreadTriageAction(clicked.value), messages)
      )
        return;
      // Read again: a group can be renamed or removed while the menu is open.
      const joined = joinableGroups(selectedThreads)?.find(
        (g) => clicked.value === `group:${g.id}`,
      );
      const captain = captainOfMenu(clicked.value, readCaptainsFor(selectedThreads));
      if (captain) {
        clearSelection();
        void moveToCaptain(threadRefsOf(selectedThreads), { to: captainRefOf(captain) });
        return;
      }
      if (joined || clicked.value === "group" || clicked.value === "ungroup") {
        clearSelection();
        if (joined)
          void setThreadGroups(selectedThreads.map((thread) => ({ thread, group: joined })));
        else if (clicked.value === "group")
          openThreadGroupDialog({ kind: "add", threads: selectedThreads });
        else void setThreadGroups(ungrouped(selectedThreads));
        return;
      }
      if (clicked.value?.startsWith("snooze:")) {
        const preset =
          clicked.value === "snooze:custom"
            ? await requestCustomSnooze()
            : pickSnoozePreset(
                snoozePresets,
                clicked.value.slice("snooze:".length),
                timestampFormat,
                selectedThreads[0]!.environmentId,
                messages,
              );
        if (preset) {
          await snoozeThreads(selectedThreads, preset);
        }
        return;
      }
      if (clicked.value === "unpin") {
        const confirmation =
          pinnedSelectedThreads.length > 1
            ? requestThreadsUnpinConfirmation(pinnedSelectedThreads.length)
            : undefined;
        for (const thread of pinnedSelectedThreads) {
          attemptUnpin(scopeThreadRef(thread.environmentId, thread.id), confirmation);
        }
        clearSelection();
        return;
      }
      if (clicked.value === "regenerate-title") {
        clearSelection();
        const toast = titleRegenerationToast(
          await Promise.all(
            regeneratableTitleThreads.map((thread) =>
              regenerateThreadTitle({
                environmentId: thread.environmentId,
                input: { threadId: thread.id },
              }),
            ),
          ),
          messages,
        );
        if (toast) toastManager.add(toast);
        return;
      }
      if (clicked.value === "settle") {
        settleThreads(
          actionTargets.map((thread) =>
            scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
          ),
        );
        clearSelection();
        return;
      }
      if (clicked.value === "mark-unread") {
        for (const thread of markUnreadThreads) {
          markThreadUnread(scopeThreadRef(thread.environmentId, thread.id));
        }
        clearSelection();
        return;
      }
      if (clicked.value !== "delete") return;
      if (confirmThreadDelete) {
        const confirmed = await settlePromise(() =>
          api.dialogs.confirm(
            [
              gt`${plural(
                { count },
                {
                  one: part`Delete ${{ count }} thread?`,
                  other: part`Delete ${{ count }} threads?`,
                },
              )}`,
              gt`This permanently clears conversation history for these threads.`,
              ...otherCopiesStayLines(
                selectedThreads.map((thread) => scopeThreadRef(thread.environmentId, thread.id)),
                messages,
              ),
              ...storedCopiesGoLines(
                selectedThreads.map((thread) => scopeThreadRef(thread.environmentId, thread.id)),
                messages,
              ),
            ].join("\n"),
            { variant: "destructive" },
          ),
        );
        if (confirmed._tag === "Failure" || !confirmed.value) return;
      }
      if (
        !checkThreadOperations(
          threadKeys.flatMap((threadKey) => {
            const thread = threadByKeyRef.current.get(threadKey);
            return thread ? [thread] : [];
          }),
          undefined,
          messages,
        )
      )
        return;
      const { deletedThreadKeys, firstFailure } = await deleteSelectedThreadEntries({
        entries: threadKeys.map((threadKey) => ({ threadKey })),
        delete: async ({ threadKey }, deletedThreadKeys) => {
          const thread = threadByKeyRef.current.get(threadKey);
          if (!thread) return null;
          return deleteThread(scopeThreadRef(thread.environmentId, thread.id), {
            deletedThreadKeys,
          });
        },
      });
      if (firstFailure !== null) {
        const firstError = squashAtomCommandFailure(firstFailure);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Failed to delete threads`,
            description: thrownErrorMessage(firstError, messages) ?? gt`An error occurred.`,
          }),
        );
      }
      removeFromSelection(
        getThreadKeysToDeselectAfterDelete(selectedThreadKeys, deletedThreadKeys, (threadKey) => {
          const threadRef = parseScopedThreadKey(threadKey);
          return threadRef !== null && readThreadShell(threadRef) !== null;
        }),
      );
    },
  );
  const handleDraftContextMenu = useStableCallback(
    (draftId: DraftId, position: { x: number; y: number }, source: ContextMenuSource) => {
      void (async () => {
        const api = readLocalApi();
        const session = useComposerDraftStore.getState().getDraftSession(draftId);
        if (!api || !session || session.promotedTo) return;
        const projectGroup = projectGroupsRef.current.find((group) =>
          group.memberProjectRefs.some(
            (ref) =>
              ref.environmentId === session.environmentId && ref.projectId === session.projectId,
          ),
        );
        const workspacePath =
          session.worktreePath ??
          projectByKey.get(`${session.environmentId}:${session.projectId}`)?.workspaceRoot;
        const clicked = await settlePromise(() =>
          api.contextMenu.show(
            buildDraftActionMenuItems(
              {
                hasPath: Boolean(workspacePath),
                hasBranch: Boolean(session.branch),
                hasProject: projectGroup != null,
              },
              messages,
            ),
            position,
            source,
          ),
        );
        if (clicked._tag === "Failure") return;
        switch (clicked.value) {
          case "project-settings":
            if (projectGroup)
              openProjectSettings(projectGroup, {
                environmentId: session.environmentId,
                projectId: session.projectId,
              });
            return;
          case "copy-path":
            if (workspacePath) copyPathToClipboard(workspacePath, { path: workspacePath });
            return;
          case "copy-branch":
            if (session.branch) copyBranchToClipboard(session.branch, { branch: session.branch });
            return;
          case "discard": {
            // The menu may outlive draft promotion; discarding then would strand the send.
            const current = useComposerDraftStore.getState().getDraftSession(draftId);
            if (current && !current.promotedTo) discardComposerDraft(draftId);
            return;
          }
        }
      })();
    },
  );
  const handleThreadContextMenu = useStableCallback(
    (
      threadRef: ScopedThreadRef,
      position: { x: number; y: number },
      source: ContextMenuSource,
      fromSearch = false,
    ) => {
      void (async () => {
        const api = readLocalApi();
        if (!api) return;
        const threadKey = scopedThreadKey(threadRef);
        const selectionState = useThreadSelectionStore.getState();
        // Search results are not selectable rows, so they always act on their own thread.
        if (
          !fromSearch &&
          selectionState.hasSelection() &&
          selectionState.selectedThreadKeys.has(threadKey)
        ) {
          await handleMultiSelectContextMenu(position, source);
          return;
        }
        const thread = readThreadShell(threadRef);
        if (!thread) return;
        // The row the shelf classifies may be a different tab than the one this menu was
        // opened on. Hide follows the row, and the server mirrors that to the other tabs.
        const rowKey = sidebarTabGroupRowKey(threadKey, tabThreadGroupsRef.current);
        const rowRef = parseScopedThreadKey(rowKey) ?? threadRef;
        const rowThread = threadByKeyRef.current.get(rowKey) ?? thread;
        const threadWorkspacePath =
          thread.worktreePath ??
          projectByKey.get(`${thread.environmentId}:${thread.projectId}`)?.workspaceRoot ??
          null;
        const configLoaded = serverConfigs.has(thread.environmentId);
        const supportsAutoSettleOptOut =
          serverConfigs.get(thread.environmentId)?.environment.capabilities
            .threadAutoSettleOptOut === true;
        const supportsHiding =
          serverConfigs.get(thread.environmentId)?.environment.capabilities.threadHiding === true;
        const supportsGroups =
          serverConfigs.get(thread.environmentId)?.environment.capabilities.threadGroups === true;
        const supportsTitleRegeneration =
          serverConfigs.get(thread.environmentId)?.environment.capabilities
            .threadTitleRegeneration === true;
        const isRegeneratingTitle = thread.titleRegeneration != null;
        const isSettled = settledThreadKeysRef.current.has(threadKey);
        const isSnoozed = snoozedThreadKeysRef.current.has(rowKey);
        const isPinned = thread.pinnedAt != null;
        const snoozePresets = resolveSnoozePresets(
          new Date(),
          timestampFormat,
          thread.environmentId,
          messages,
        );
        const routeKey = routeThreadKeyRef.current;
        const routeRef = routeKey ? parseScopedThreadKey(routeKey) : null;
        // Only a started chat can be split; a draft route has no server thread yet.
        const splitAction =
          routeRef && readThreadShell(routeRef)
            ? splitMenuAction(useSplitViewStore.getState().panes, threadKey, routeKey)
            : null;
        const threadProjectGroup =
          projectGroupsRef.current.find((project) =>
            project.memberProjectRefs.some(
              (projectRef) =>
                projectRef.environmentId === thread.environmentId &&
                projectRef.projectId === thread.projectId,
            ),
          ) ?? null;
        const groups = joinableGroups([thread]);
        const canOperate = readEnvironmentScope(
          threadRef.environmentId,
          AuthOrchestrationOperateScope,
        );
        const lastVisitedAt = resolveThreadLastVisitedAt(
          thread.lastVisitedAt,
          useUiStateStore.getState().threadLastVisitedAtById[threadKey],
        );
        const canToggleUnread =
          !hasUnseenCompletion({ ...thread, lastVisitedAt }) &&
          (thread.lastVisitedAt === undefined || canOperate);
        // The menu item the user reads decides the action, also when the pop-out closes meanwhile.
        const wasPoppedOut = isThreadPoppedOut(threadRef);
        const clicked = await settlePromise(() =>
          api.contextMenu.show(
            [
              ...(tabsByRowKey.has(rowKey) && canOperate
                ? [
                    {
                      id: "name-tab-group" as const,
                      label: gt`Name thread group…`,
                    },
                  ]
                : []),
              ...buildThreadActionMenuItems(
                {
                  canOperate,
                  canTriage: threadTriagePermitted(threadRef.environmentId),
                  ...(groups ? { grouped: !!thread.group, groups } : {}),
                  captain: captainMenuState(
                    thread,
                    readEnvironmentCaptainsEnabled(thread.environmentId),
                  ),
                  captains: readCaptainsFor([thread]),
                  // Listed here only when its captain on another machine is gone.
                  canLeaveCaptain: linkedCaptainOf(thread) !== null,
                  branch: thread.branch ?? null,
                  projectFilter:
                    threadProjectGroup && !threadProjectGroup.archived
                      ? {
                          label: threadProjectGroup.displayName,
                          isActive:
                            projectScopeKeys.length === 1 &&
                            projectScopeKeys[0] === threadProjectGroup.projectKey,
                        }
                      : null,
                  tabs: tabEnvironmentIds.has(thread.environmentId)
                    ? {
                        canClose:
                          sidebarTabNeighbourKey(threadKey, tabThreadGroupsRef.current) !== null,
                      }
                    : null,
                  split: splitAction,
                  copies: readThreadCopies(threadRef),
                  canRestartSession: true,
                  canShareWithGuest: appAtomRegistry.get(
                    canShareWithGuestAtom(threadRef.environmentId),
                  ),
                  canContinueElsewhere: readCanMoveThreadLocation(thread),
                  ...(readCanBackUpThreads(threadRef.environmentId)
                    ? {
                        backup: {
                          behavior: thread.backup ?? null,
                          stored: thread.storedOn != null,
                        },
                      }
                    : {}),
                  canMoveWorkspace:
                    serverConfigs.get(thread.environmentId)?.environment.capabilities
                      .threadProjectMove !== true &&
                    thread.archivedAt === null &&
                    canMoveThreadWorkspace(thread),
                  canTurnIntoProject: canTurnThreadIntoProject(threadRef),
                  canRename: !fromSearch,
                  canPopout: threadPopoutsSupported && (threadPopoutWindowsEnabled || wasPoppedOut),
                  isPoppedOut: wasPoppedOut,
                  canLinkGitHubIssue: isGitHubProject(
                    readProject(scopeProjectRef(thread.environmentId, thread.projectId)),
                  ),
                  isPinned,
                  isSettled,
                  autoSettleEnabled: thread.autoSettleDisabledAt == null,
                  subscriptionLimit: readThreadSubscriptionLimitGuard(thread),
                  isSnoozed,
                  isHidden: supportsHiding && rowThread.hiddenAt != null,
                  groupName: thread.groupName ?? null,
                  groupNames: collectThreadGroupNames(threads, Object.keys(threadGroups)),
                  moveTargets: threadMoveTargets(
                    thread,
                    projects,
                    serverConfigs.get(thread.environmentId)?.environment.capabilities
                      .threadProjectMove === true,
                  ),
                  canSnoozeNow: canSnooze(thread, {
                    now: new Date().toISOString(),
                  }),
                  isRegeneratingTitle,
                  isRunning: !threadRuntimeCanArchive(thread.runtime),
                  hasCompletedRun: canMarkLatestRunUnread(thread.latestRun, thread.source),
                  canToggleUnread,
                  supports: {
                    settlement: configLoaded,
                    autoSettleOptOut: supportsAutoSettleOptOut,
                    snooze: configLoaded,
                    pinning: configLoaded,
                    hiding: supportsHiding,
                    groups: supportsGroups,
                    titleRegeneration: supportsTitleRegeneration,
                  },
                  snoozePresets,
                  integrations: readEnvironmentLinkIntegrations(thread.environmentId),
                },
                messages,
              ),
            ],
            position,
            source,
            { minWidth: 176 },
          ),
        );
        if (clicked._tag === "Failure" || clicked.value === null) return;
        if (
          threadActionRequiresOperate(clicked.value) &&
          !checkThreadOperations([thread], isThreadTriageAction(clicked.value), messages)
        )
          return;
        if (clicked.value?.startsWith("snooze:")) {
          const preset =
            clicked.value === "snooze:custom"
              ? await requestCustomSnooze()
              : pickSnoozePreset(
                  snoozePresets,
                  clicked.value.slice("snooze:".length),
                  timestampFormat,
                  thread.environmentId,
                  messages,
                );
          if (preset) attemptSnooze(threadRef, preset);
          return;
        }
        const groupPick = clicked.value ? resolveThreadGroupMenuPick(clicked.value) : undefined;
        if (groupPick !== undefined) {
          if (groupPick !== "new") {
            attemptSetGroup(threadRef, groupPick.groupName);
            return;
          }
          const draft = await requestThreadGroup();
          if (draft === null || draft === "delete") return;
          saveGroup(draft);
          attemptSetGroup(threadRef, draft.name);
          return;
        }
        const projectPick = clicked.value ? resolveThreadProjectMenuPick(clicked.value) : undefined;
        if (projectPick !== undefined) {
          attemptMoveToProject(threadRef, ProjectId.make(projectPick));
          return;
        }
        const copyRef = openedThreadCopy(clicked.value ?? "", threadRef);
        if (copyRef) {
          navigateToThread(copyRef);
          return;
        }
        if (openSidebarIntegrationLink(clicked.value, threadRef)) return;
        if (runThreadBackupAction(clicked.value, threadRef)) return;
        const joined = joinableGroups([thread])?.find((g) => clicked.value === `group:${g.id}`);
        if (joined) {
          void setThreadGroups([{ thread, group: joined }]);
          return;
        }
        const captain = captainOfMenu(clicked.value, readCaptainsFor([thread]));
        if (captain) {
          void moveToCaptain([threadRef], { to: captainRefOf(captain) });
          return;
        }
        switch (clicked.value) {
          case "new-thread-on-branch":
            if (isMobile) setOpenMobile(false);
            return newThreadOnBranch(thread, handleNewThread, messages);
          case "group":
            openThreadGroupDialog({ kind: "add", threads: [thread] });
            return;
          case "ungroup":
            void setThreadGroups(ungrouped([thread]));
            return;
          case "filter-by-project":
            // This item is the only scope control here, so it narrows the
            // list to this one project, and picking it again while that is
            // the whole scope is the way back to all projects.
            if (threadProjectGroup) {
              setProjectScopeKeys(
                projectScopeKeys.length === 1 &&
                  projectScopeKeys[0] === threadProjectGroup.projectKey
                  ? []
                  : [threadProjectGroup.projectKey],
              );
            }
            return;
          case "project-settings":
            if (threadProjectGroup)
              openProjectSettings(threadProjectGroup, {
                environmentId: threadRef.environmentId,
                projectId: thread.projectId,
              });
            return;
          case "new-tab":
            handleNewTab(threadRef);
            return;
          case "close-tab":
            handleCloseTab(threadRef);
            return;
          case "restart-session":
            void restartAgentSession(threadRef);
            return;
          case "open-in-split":
            if (!routeRef) return;
            if (isMobile) setOpenMobile(false);
            splitViewActions.openBeside(routeRef, threadRef);
            return;
          case "close-split":
            useSplitViewStore.getState().close();
            return;
          case "leave-captain": {
            const captain = linkedCaptainOf(thread);
            if (captain) void moveToCaptain([threadRef], { from: captain });
            return;
          }
          case "make-captain":
          case "end-captain":
            void setThreadCaptain(threadRef, clicked.value === "make-captain");
            return;
          case "popout":
            if (wasPoppedOut) closeThreadPopout(threadRef);
            else popOutThread(threadRef, messages);
            return;
          case "settle":
            attemptSettle(threadRef);
            return;
          case "unsettle":
            attemptUnsettle(threadRef);
            return;
          case "unsnooze":
            attemptUnsnooze(threadRef);
            return;
          case "pin":
            attemptPin(threadRef);
            return;
          case "unpin":
            attemptUnpin(threadRef);
            return;
          case "hide":
          case "unhide":
            attemptSetHidden(rowRef, clicked.value === "hide");
            return;
          case "turn-into-project": {
            const result = await turnThreadIntoProject(threadRef);
            if (result._tag === "Success") {
              toastManager.add({
                type: "success",
                title: gt`Project created`,
                description: thread.title,
              });
            } else if (!isAtomCommandInterrupted(result)) {
              const error = squashAtomCommandFailure(result);
              toastManager.add(
                stackedThreadToast({
                  type: "error",
                  title: gt`Could not turn thread into a project`,
                  description: thrownErrorMessage(error, messages) ?? gt`An error occurred.`,
                }),
              );
            }
            return;
          }
          case "auto-settle:enabled":
          case "auto-settle:disabled": {
            const result = await setThreadAutoSettle(
              threadRef,
              clicked.value === "auto-settle:enabled",
            );
            if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
              const error = squashAtomCommandFailure(result);
              toastManager.add(
                stackedThreadToast({
                  type: "error",
                  title: gt`Failed to update auto-settle`,
                  description: thrownErrorMessage(error, messages) ?? gt`An error occurred.`,
                }),
              );
            }
            return;
          }
          case "subscription-limit:on":
          case "subscription-limit:off": {
            const result = await setThreadSubscriptionLimitGuard(
              thread,
              clicked.value === "subscription-limit:on",
            );
            if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
              const error = squashAtomCommandFailure(result);
              toastManager.add(
                stackedThreadToast({
                  type: "error",
                  title: gt`Failed to update subscription limit`,
                  description: thrownErrorMessage(error, messages) ?? gt`An error occurred.`,
                }),
              );
            }
            return;
          }
          case "name-tab-group":
            nameTabGroup(threadRef);
            return;
          case "rename":
            startThreadRename(threadRef, thread.title);
            return;
          case "share-guest":
            openGuestShareDialog(threadRef);
            return;
          case "move-workspace":
            openThreadWorkspaceDialog(threadRef, "project");
            return;
          case "continue-elsewhere":
            openThreadHandoffDialog(threadRef);
            return;
          case "regenerate-title": {
            if (isRegeneratingTitle) return;
            const toast = titleRegenerationToast(
              [
                await regenerateThreadTitle({
                  environmentId: threadRef.environmentId,
                  input: { threadId: threadRef.threadId },
                }),
              ],
              messages,
            );
            if (toast) toastManager.add(toast);
            return;
          }
          case "mark-unread":
            markThreadUnread(threadRef);
            return;
          case "copy-path":
            if (!threadWorkspacePath) {
              toastManager.add(
                stackedThreadToast({
                  type: "error",
                  title: gt`Path unavailable`,
                  description: gt`This thread does not have a workspace path to copy.`,
                }),
              );
              return;
            }
            copyPathToClipboard(threadWorkspacePath, {
              path: threadWorkspacePath,
            });
            return;
          case "copy-branch":
            if (thread.branch) {
              copyBranchToClipboard(thread.branch, { branch: thread.branch });
            }
            return;
          case "copy-thread":
            void copyThreadReference(
              threadChipCopyTarget(threadRef, thread.title, configuredHostedAppUrl(), messages),
            );
            return;
          case "copy-thread-id":
            copyThreadIdToClipboard(thread.id, { threadId: thread.id });
            return;
          case "export-transcript":
            openTranscriptExportDialog(threadRef);
            return;
          case "archive": {
            if (confirmThreadArchive) {
              const confirmed = await settlePromise(() =>
                api.dialogs.confirm(
                  [
                    gt`Archive thread "${{ title: thread.title }}"?`,
                    ...otherCopiesStayLines([threadRef], messages),
                  ].join("\n"),
                ),
              );
              if (confirmed._tag === "Failure" || !confirmed.value) return;
            }
            let didArchive = false;
            const result = await archiveThread(threadRef, {
              onArchived: () => {
                didArchive = true;
              },
            });
            if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
              const error = squashAtomCommandFailure(result);
              toastManager.add(
                stackedThreadToast({
                  type: "error",
                  title: didArchive
                    ? gt`Thread archived, but navigation failed`
                    : gt`Failed to archive thread`,
                  description: thrownErrorMessage(error, messages) ?? gt`An error occurred.`,
                }),
              );
              return;
            }
            return;
          }
          case "delete": {
            if (confirmThreadDelete) {
              const confirmed = await settlePromise(() =>
                api.dialogs.confirm(
                  [
                    gt`Delete thread "${{ title: thread.title }}"?`,
                    gt`This permanently clears conversation history for this thread.`,
                    ...otherCopiesStayLines([threadRef], messages),
                    ...storedCopiesGoLines([threadRef], messages),
                  ].join("\n"),
                  { variant: "destructive" },
                ),
              );
              if (confirmed._tag === "Failure" || !confirmed.value) return;
            }
            const result = await deleteThread(threadRef);
            if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
              const error = squashAtomCommandFailure(result);
              toastManager.add(
                stackedThreadToast({
                  type: "error",
                  title: gt`Failed to delete thread`,
                  description: thrownErrorMessage(error, messages) ?? gt`An error occurred.`,
                }),
              );
              return;
            }
            return;
          }
          default:
            return;
        }
      })();
    },
  );
  const toggleShowTabs = () => {
    void updateClientSettings({ sidebarShowTabs: !showTabs });
  };
  const toggleTabsShortcutLabel = shortcutLabelForCommand(keybindings, "sidebar.toggleTabs");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Publish committed row snapshots to asynchronous drag and menu callbacks.
  useLayoutEffect(() => {
    routeTargetRef.current = routeTarget;
    routeThreadKeyRef.current = routeThreadKey;
    projectGroupsRef.current = projectGroups;
    commitTabLayout(tabLayoutByRowKey);
    orderedThreadKeysRef.current = orderedThreadKeys;
    threadByKeyRef.current = threadByKey;
    handleNewThreadRef.current = newThreadContext.handleNewThread;
    settledThreadKeysRef.current = settledThreadKeys;
    snoozedThreadKeysRef.current = snoozedThreadKeys;
    tabThreadGroupsRef.current = tabThreadGroups;
  });
  const handleSearchResultContextMenu = useStableCallback(
    (threadRef: ScopedThreadRef, position: { x: number; y: number }, source: ContextMenuSource) =>
      handleThreadContextMenu(threadRef, position, source, true),
  );

  // A tab held on another pairs them in split view. The routed chat keeps focus when it is one of
  // the two; otherwise the dragged tab opens with the other beside it.
  const handleTabPair = (draggedKey: string, targetKey: string) => {
    const dragged = parseScopedThreadKey(draggedKey);
    const target = parseScopedThreadKey(targetKey);
    if (!dragged || !target) return;
    const keepTarget = routeThreadKeyRef.current === targetKey;
    splitViewActions.openBeside(keepTarget ? target : dragged, keepTarget ? dragged : target);
    if (!keepTarget && routeThreadKeyRef.current !== draggedKey) void navigateToThread(dragged);
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to window keydown for thread navigation shortcuts using the current thread list
  useEffect(() => {
    const onWindowKeyDown = (event: KeyboardEvent, capture: boolean) => {
      if (
        event.defaultPrevented ||
        event.repeat ||
        event.isComposing ||
        event.keyCode === 229 ||
        isCommandPaletteOpen() ||
        isModelPickerOpen()
      ) {
        return;
      }
      // An input method commits its open word after this keydown, so switching now would move the word.
      if (event.isComposing || event.keyCode === 229) return;
      if (isInsideKeybindingCapture(event.target)) return;
      const command = resolveShortcutCommand(event, keybindings, {
        platform: navigator.platform,
        matchCommand: (candidate) =>
          capture
            ? threadTraversalDirectionFromCommand(candidate) !== null
            : threadJumpIndexFromCommand(candidate) !== null,
        readContext: () => threadShortcutContext(shortcutPanelRef),
      });
      const navigateToRowKey = (targetRowKey: string | null) => {
        if (!targetRowKey) return false;
        const targetDraftId = draftIdByRowKey.get(targetRowKey);
        const targetThread = threadByKey.get(targetRowKey);
        if (targetDraftId === undefined && !targetThread) return false;
        event.preventDefault();
        event.stopPropagation();
        if (targetDraftId !== undefined) navigateToDraft(targetDraftId);
        else if (targetThread)
          navigateToThread(scopeThreadRef(targetThread.environmentId, targetThread.id));
        return true;
      };
      if (capture && command === "sidebar.toggleTabs") {
        if (blockConfirmationShortcut(event)) return;
        event.preventDefault();
        event.stopPropagation();
        toggleShowTabs();
        return;
      }
      // Traversal runs before a focused editor can consume the key. Jumps wait for the
      // bubble phase, because focused widgets (the SSH host suggestions) claim them.
      const traversalDirection = capture ? threadTraversalDirectionFromCommand(command) : null;
      const jumpIndex = capture ? null : threadJumpIndexFromCommand(command ?? "");
      if (traversalDirection === null && jumpIndex === null) return;
      if (blockConfirmationShortcut(event)) return;
      if (traversalDirection !== null) {
        navigateToRowKey(
          resolveAdjacentThreadId({
            threadIds: orderedRowKeys,
            currentThreadId: routeRowKey,
            direction: traversalDirection,
          }),
        );
        return;
      }
      if (jumpIndex === null) return;
      navigateToRowKey(orderedRowKeys[jumpIndex] ?? null);
    };
    const onCaptureKeyDown = (event: KeyboardEvent) => onWindowKeyDown(event, true);
    const onBubbleKeyDown = (event: KeyboardEvent) => onWindowKeyDown(event, false);
    window.addEventListener("keydown", onCaptureKeyDown, true);
    window.addEventListener("keydown", onBubbleKeyDown);
    return () => {
      window.removeEventListener("keydown", onCaptureKeyDown, true);
      window.removeEventListener("keydown", onBubbleKeyDown);
    };
  }, [
    draftIdByRowKey,
    keybindings,
    navigateToDraft,
    navigateToThread,
    orderedRowKeys,
    routeRowKey,
    shortcutPanelRef,
    threadByKey,
    toggleShowTabs,
  ]);

  const showJumpHints = useThreadJumpHintsVisible(keybindings, shortcutPanelRef);
  const draftJumpLabelById = showJumpHints
    ? new Map(
        listedDraftIds.flatMap((id) => {
          const label = jumpLabelByKey.get(`draft:${id}`);
          return label ? [[id, label] as const] : [];
        }),
      )
    : null;

  const viewed = newThreadContext.activeThread ?? newThreadContext.activeDraftThread;
  const canReuseCurrentProject = shouldCreateNewThreadInCurrentProject(
    false,
    scopeGroups.length,
    projectGroups.length,
  );
  const handleNewThreadClick = (event?: ReactMouseEvent) => {
    const scopedProjectRef = resolveScopedNewThreadProjectRef({
      shiftKey: event?.shiftKey ?? false,
      scopedProjectGroups: boringSidebarEnabled ? [] : scopedProjectGroups,
      viewed,
    });
    if (scopedProjectRef) {
      if (isMobile) setOpenMobile(false);
      void handleNewThread(readNewThreadProjectRef(scopedProjectRef));
      return;
    }
    if (
      legacySidebarEnabled ||
      shouldCreateNewThreadInCurrentProject(
        event?.shiftKey ?? false,
        pickableProjectGroups(
          scopedProjectGroups.length
            ? scopedProjectGroups
            : projectGroups.filter((project) => !excludedProjectKeys.includes(project.projectKey)),
        ).length,
        projectChoiceCount,
      )
    ) {
      if (isMobile) setOpenMobile(false);
      // With no current or open project, such as when every project is archived, pick one.
      void startNewThreadFromContext({
        activeDraftThread: newThreadContext.activeDraftThread,
        activeThread: newThreadContext.activeThread ?? undefined,
        defaultProjectRef: newThreadContext.defaultProjectRef,
        handleNewThread: (ref) => handleNewThread(readNewThreadProjectRef(ref)),
      }).then((started) => {
        if (!started) openCommandPalette({ open: "new-thread-in" });
      });
      return;
    }
    if (isMobile) setOpenMobile(false);
    openCommandPalette({ open: "new-thread-in" });
  };
  const newThreadShortcutLabel =
    shortcutLabelForCommand(keybindings, "chat.new") ??
    (projectChoiceCount <= 1 ? shortcutLabelForCommand(keybindings, "chat.newLocal") : undefined);
  const projectBadges = new Map(
    projectGroups.map((project) => [
      project.projectKey,
      showProjectEnvironments ? (
        <ProjectEnvironmentBadge
          key={project.projectKey}
          group={project}
          primaryEnvironmentId={primaryEnvironmentId}
          machineByEnvironmentId={environmentMachineById}
        />
      ) : null,
    ]),
  );
  const newThreadInProjectShortcutLabel = shortcutLabelForCommand(keybindings, "chat.newLocal");
  const rowTabProps = createSidebarRowTabs({
    state: sidebarTabs,
    tabLayoutByRowKey,
    tabGroupNames,
    tabEnvironmentIds,
    highlightedRouteThreadKey,
    isSplitRowKey,
    jumpLabelByKey: showJumpHints ? jumpLabelByKey : null,
    projectDisplayNameByKey,
    providerEntriesByEnvironment,
    renamingThreadKey,
    renamingTitle,
    handleNewTab,
    openTab,
    handleTabPair: useStableCallback(handleTabPair),
    refreshListMotion,
    animateListMotion,
    actions: {
      onThreadClick: handleThreadClickStable,
      onThreadActivate: navigateToThreadStable,
      onStartRename: startThreadRename,
      onRenameTitleChange: setRenamingTitle,
      onCommitRename: useStableCallback(commitThreadRename),
      onCancelRename: cancelThreadRename,
      onContextMenu: handleThreadContextMenu,
      onFileDropThreads: handleThreadFileDropStable,
      onCloseTab: useStableCallback(handleCloseTab),
    },
  });
  return (
    <SidebarFolderDrop>
      <SidebarChromeHeader isElectron={isElectron} />
      <SidebarContent
        ref={sidebarContentRef}
        className={cn(
          "min-h-full",
          // dnd-kit scrolls by the labels that open above the lifted row; a short list must have that room.
          dragState !== null &&
            !isContextDrag &&
            !groupOutlines.has(dragState.activeKey) &&
            (dragState.activeSection === "pinned"
              ? "min-h-[calc(100%+1.5rem)]"
              : "min-h-[calc(100%+3rem)]"),
        )}
        fixedHeader={
          // Lifted above the stage backdrop, whose fade bleeds below the
          // header and would otherwise paint across the search row's outline.
          <SidebarGroup
            className="z-[1]"
            onBlur={(event) => {
              const next = event.relatedTarget;
              if (
                next &&
                (event.currentTarget.contains(next) || next === clearSearchHistoryRef.current)
              ) {
                return;
              }
              setRecentSearchesOpen(false);
              if (showRecentSearches) clearSearchHighlight();
            }}
          >
            <SidebarThreadHeader
              attentionInbox={<SidebarAttentionInbox />}
              onNewThread={handleNewThreadClick}
              newThreadDisabled={projects.length === 0}
              newThreadShortcutLabel={newThreadShortcutLabel}
              newThreadInProjectShortcutLabel={newThreadInProjectShortcutLabel}
              showNewThreadInProjectHint={!canReuseCurrentProject}
              searchInputRef={threadSearchInputRef}
              searchQuery={isThreadSearchApplied ? "" : threadSearchQuery}
              onSearchFocus={() => setIsThreadSearchApplied(false)}
              onSearchQueryChange={changeThreadSearch}
              onSearchClick={() => {
                if (!isSearchingThreads && recentSearches.length > 0) setRecentSearchesOpen(true);
              }}
              onSearchKeyDown={handleThreadSearchKeyDown}
              isSearching={isSearchingThreads && !isThreadSearchApplied}
              searchResultKeys={searchResultKeys}
              searchHighlight={searchHighlight}
              onClearSearch={clearThreadSearch}
              filterMenu={
                <SidebarFilterMenu
                  changes={filterChanges}
                  hasSavedDefaults={filterDefaults !== null}
                  onSaveDefaults={() =>
                    setFilterDefaults({ pages: storedPageScope, ...storedScopes })
                  }
                  onClearDefaults={() => setFilterDefaults(null)}
                  onTogglePage={togglePage}
                  pages={sidebarPages}
                  availablePages={availablePages}
                  pageCounts={pageCounts}
                  groupStyles={threadGroups}
                  onNewGroup={createThreadGroup}
                  machineFilter={machineFilter}
                  organisations={filterOrganisationOptions}
                  organisationCounts={filterFacets.organisationCounts}
                  scopedOrganisationKeys={scopedOrganisationKeys}
                  onScopedOrganisationKeysChange={setOrganisationKeys}
                  excludedOrganisationKeys={excludedOrganisationKeys}
                  onExcludedOrganisationKeysChange={setExcludedOrganisationKeys}
                  onPagesChange={pickSidebarPages}
                  excludedPages={excludedPages}
                  onExcludedPagesChange={setExcludedPages}
                  projects={filterFacets.projects}
                  projectCounts={filterFacets.projectCounts}
                  scopedProjectKeys={projectScopeKeys}
                  onScopedProjectKeysChange={setProjectScopeKeys}
                  excludedProjectKeys={excludedProjectKeys}
                  onExcludedProjectKeysChange={setExcludedProjectKeys}
                  onProjectSettings={handleProjectSettings}
                  onAddProject={openAddProjectCommandPalette}
                  projectBadge={(project) => projectBadges.get(project.projectKey) ?? null}
                />
              }
              tabsMenu={
                tabsByRowKey.size > 0 || showTabs ? (
                  <SidebarTabsMenu
                    shown={showTabs}
                    limit={tabLimit}
                    sortOrder={tabSortOrder}
                    sortDirection={tabSortDirection}
                    shortcutLabel={toggleTabsShortcutLabel}
                    onToggle={toggleShowTabs}
                    onShownChange={handleTabsShownChange}
                    onSortOrderChange={handleTabSortOrderChange}
                    onSortDirectionChange={handleTabSortDirectionChange}
                  />
                ) : null
              }
            />
            <SidebarFilterPills
              changes={filterChanges}
              searchQuery={isThreadSearchApplied ? threadSearchQuery : ""}
              onClearSearch={clearThreadSearch}
              groupStyles={threadGroups}
              onTogglePage={togglePage}
              machineFilter={machineFilter}
              organisations={organisationOptions}
              onOrganisationScopeChange={setOrganisationScope}
              projects={projectGroups}
              onProjectScopeChange={setProjectScope}
              onResetAll={() => {
                setMachineScope(filterDefaults?.machines ?? ALL_SCOPE);
                setPageScope(filterDefaults?.pages ?? { picked: ["threads"], excluded: [] });
                setOrganisationScope(filterDefaults?.organisations ?? ALL_SCOPE);
                setProjectScope(filterDefaults?.projects ?? ALL_SCOPE);
              }}
            />
          </SidebarGroup>
        }
      >
        <SidebarGroup className="flex-1" role="presentation">
          {showRecentSearches ? (
            <>
              <SidebarRecentSearches
                queries={recentSearches}
                highlight={searchHighlight}
                onHighlight={highlightHoveredSearchResult}
                onSelect={(query) => {
                  changeThreadSearch(query);
                  threadSearchInputRef.current?.focus();
                }}
              />
              <div className="mt-2 pl-0.5">
                <Button
                  ref={clearSearchHistoryRef}
                  size="xs-multiline"
                  variant="ghost-muted"
                  onPointerDown={(event) => event.preventDefault()}
                  onBlur={() => {
                    setRecentSearchesOpen(false);
                    clearSearchHighlight();
                  }}
                  onClick={() => {
                    changeThreadSearch("");
                    useSearchQueryHistoryStore.getState().clear();
                    threadSearchInputRef.current?.focus();
                  }}
                >
                  <span className="text-xs font-normal opacity-75">{gt`Clear search history`}</span>
                </Button>
              </div>
            </>
          ) : null}
          {isSearchingThreads ? (
            threadSearchResults.length > 0 ? (
              <DndContext
                sensors={dndSensors}
                autoScroll={false}
                onDragStart={(event) => {
                  contextDragKeyRef.current = String(event.active.id);
                }}
              >
                <SidebarThreadSearchResults
                  listRef={searchResultsListRef}
                  results={threadSearchResults}
                  resultKeys={searchResultKeys}
                  highlight={searchHighlight}
                  lostHighlightKey={lostSearchHighlightKey}
                  routeThreadKey={routeRowThreadKey}
                  settledThreadKeys={settledThreadKeys}
                  projectByKey={projectByKey}
                  projectIconFallbacksByKey={projectIconFallbacksByKey}
                  projectDisplayNameByKey={projectDisplayNameByKey}
                  matchByKey={threadSearchMatchByKey}
                  searchQuery={threadSearchQuery}
                  searchMatchQuery={threadSearch.query}
                  onInteract={threadSearch.holdOrder}
                  onHighlight={highlightHoveredSearchResult}
                  onSelect={selectThreadSearchResult}
                  onContextMenu={handleSearchResultContextMenu}
                  onFileDropThreads={handleFileDrop}
                />
              </DndContext>
            ) : (
              <p
                role="status"
                className="px-2 py-6 text-center text-xs text-sidebar-muted-foreground"
              >
                {threadSearch.isPending
                  ? gt`Searching thread messages…`
                  : threadSearch.failed
                    ? gt`Couldn't search thread messages`
                    : gt`No threads found`}
              </p>
            )
          ) : null}
          {/* A scope can hide every active thread; say so even when its project still has settled ones. */}
          {showEmptyThreadScope ? (
            <div className="flex flex-col items-center gap-2 px-2 py-6 text-center text-xs text-muted-foreground/60">
              {projects.length === 0 ? (
                <>
                  <span>
                    <T>No projects yet</T>
                  </span>
                  <button
                    type="button"
                    onClick={openAddProjectCommandPalette}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-sidebar-border px-2.5 py-1 text-2xs font-medium text-sidebar-muted-foreground transition-colors hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
                  >
                    <PlusIcon className="-mx-0.5 size-3" />
                    <T>Add project</T>
                  </button>
                </>
              ) : scopedProjectGroups.length > 0 ? (
                <>
                  <span>
                    {settledCount > 0
                      ? scopedProjectGroups.length > 1
                        ? gt`No active threads in these projects`
                        : gt`No active threads in ${{ project: scopedProjectGroups[0]!.displayName }}`
                      : scopedProjectGroups.length > 1
                        ? gt`No threads in these projects yet`
                        : gt`No threads in ${{ project: scopedProjectGroups[0]!.displayName }} yet`}
                  </span>
                  <button
                    type="button"
                    onClick={() => setProjectScopeKeys([])}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-sidebar-border px-2.5 py-1 text-2xs font-medium text-sidebar-muted-foreground transition-colors hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
                  >
                    <T>Show all projects</T>
                  </button>
                </>
              ) : (
                <T>No threads yet</T>
              )}
            </div>
          ) : null}
          {showThreadList ? (
            <DndContext
              sensors={dndSensors}
              autoScroll={rowsAtRest ? false : SIDEBAR_AUTO_SCROLL}
              collisionDetection={dndCollisionDetection}
              modifiers={dndModifiers}
              onDragStart={handleThreadDragStart}
              onDragOver={handleThreadDragOver}
              onDragEnd={handleThreadDragEnd}
            >
              <SidebarSortableContext
                items={sortableListItems}
                dragging={dragState !== null}
                enabled={!rowsAtRest}
                settledOrder={draggedSettledOrder}
                settledExpanded={false}
                settledVisibleCount={settledVisibleCount}
                routeThreadKey={sidebarRouteThreadKey}
                snoozedThreadCount={snoozedThreads.length}
              >
                <ul
                  ref={attachTreeRef}
                  onKeyDown={(event) => {
                    // The browser would select the transcript even with focus on a sidebar row.
                    if (isScopedSelectAllEvent(event) && !isEditableFocused(event.target)) {
                      event.preventDefault();
                    }
                  }}
                  // Presentation flattens VoiceOver's list interaction boundary while preserving descendant
                  // controls.
                  role="presentation"
                  className={cn(
                    "relative flex flex-col gap-px",
                    sidebarListItems.length > 0 && "flex-1",
                    actionSweep !== null && "**:pointer-events-none",
                    // Projected rows (two boundary labels, two hints) extend the scroll range; a range that
                    // shrinks as the target changes clamps scrollTop and flips the target under a still pointer.
                    // A group drag projects none.
                    dragState !== null &&
                      !isContextDrag &&
                      !groupOutlines.has(dragState.activeKey) &&
                      "after:pointer-events-none after:absolute after:inset-x-0 after:-bottom-(--sidebar-drag-reach) after:h-px after:content-['']",
                  )}
                  style={
                    dragState === null
                      ? undefined
                      : ({ "--sidebar-drag-reach": `${dragState.reach}px` } as CSSProperties)
                  }
                >
                  {(() => {
                    const draggedOutline =
                      dragState === null || rowsAtRest
                        ? undefined
                        : groupOutlines.get(dragState.activeKey);
                    const renderThreadRow = (
                      thread: EnvironmentThreadShell,
                      section: SidebarSection,
                      // The tree row of the project folder this row sits in.
                      folderRow?: string,
                    ) => {
                      const threadKey = scopedThreadKey(
                        scopeThreadRef(thread.environmentId, thread.id),
                      );
                      const outline = outlines.get(threadKey);
                      const rowVariant = folderRow
                        ? folderRowsMultiline
                          ? "folder-multiline"
                          : "folder"
                        : outline
                          ? "outline"
                          : sidebarThreadView(section, thread.groupName, threadGroups, threadViews);
                      const isCard = rowVariant === "card";
                      const displayThread = displayTabsByRowKey.get(threadKey) ?? thread;
                      const displayThreadKey = sidebarThreadKey(displayThread);
                      const location = threadLocation(thread, {
                        label: environmentLabelById.get(thread.environmentId) ?? null,
                        kind: environmentMachineById.get(thread.environmentId) ?? "server",
                      });
                      return (
                        <MemoSortableThreadRow
                          key={threadKey}
                          sortableId={threadKey}
                          contextDrag={rowsAtRest}
                          sortableDisabled={
                            projectFolders !== null ||
                            renamingThreadKey === displayThreadKey ||
                            section === "working" ||
                            section === "automations" ||
                            !threadsOnly ||
                            !reorderableKeys.has(threadKey) ||
                            optimisticDrop !== null
                          }
                          thread={thread}
                          displayThread={displayThread}
                          revealRef={
                            sidebarRouteThreadKey === threadKey ? revealSidebarRow : undefined
                          }
                          {...rowTabProps(thread, threadKey, isCard)}
                          variant={rowVariant}
                          lastInGroup={
                            outline?.collapsed === true || outline?.members.at(-1) === thread
                          }
                          followsGroupDrag={outline !== undefined && outline === draggedOutline}
                          dragInGroup={
                            dragState?.activeKey === threadKey && !rowsAtRest
                              ? dragState.targetSection !== "settled" &&
                                dragState.targetGroup !== null
                              : null
                          }
                          activeGroup={outline?.active}
                          layout={rowLayout}
                          section={section}
                          navigationParent={
                            outline?.id ??
                            folderRow ??
                            (section === "working" || section === "snoozed" || section === "settled"
                              ? `shelf:${section}`
                              : undefined)
                          }
                          // Each category keeps its action in either view.
                          variantAction={
                            section === "hidden"
                              ? "unhide"
                              : section === "snoozed"
                                ? "unsnooze"
                                : section === "settled" || settledThreadKeys.has(threadKey)
                                  ? "unsettle"
                                  : "settle"
                          }
                          settlementSupported={serverConfigs.has(thread.environmentId)}
                          snoozeSupported={serverConfigs.has(thread.environmentId)}
                          pinningSupported={serverConfigs.has(thread.environmentId)}
                          multiplePullRequestsSupported={serverConfigs.has(thread.environmentId)}
                          isPinned={thread.pinnedAt != null}
                          dropVerb={
                            dragState?.activeKey === threadKey
                              ? resolveSidebarDropVerb(dragState.activeSection, dragTargetSection)
                              : null
                          }
                          dragOverPinned={
                            dragState?.activeKey === threadKey && dragTargetSection === "pinned"
                          }
                          sweepAction={actionSweep?.keys.has(threadKey) ? actionSweep.action : null}
                          snoozedUntil={
                            section === "snoozed" && !outline?.sharedWakeAt
                              ? (thread.snoozedUntil ?? null)
                              : null
                          }
                          // All sections: a woken thread can classify straight
                          // into the settled tail (PR merged while snoozed), and
                          // the wake signal must survive the trip. Still-snoozed
                          // rows resolve to null on their own.
                          wokeAt={threadWokeAt(thread, { now: snoozeNow })}
                          isActive={highlightedRouteThreadKey === threadKey}
                          isRouteThread={routeThreadKey === threadKey}
                          inSplit={isSplitRowKey(threadKey)}
                          readOpensPullRequestsInRightPanel={readOpensPullRequestsInRightPanel}
                          jumpLabel={showJumpHints ? (jumpLabelByKey.get(threadKey) ?? null) : null}
                          environmentLabel={location.label}
                          environmentMachine={location.kind}
                          project={
                            projectByKey.get(`${thread.environmentId}:${thread.projectId}`) ?? null
                          }
                          projectIconFallbacks={projectIconFallbacksByKey.get(
                            `${thread.environmentId}:${thread.projectId}`,
                          )}
                          projectDisplayName={
                            projectDisplayNameByKey.get(
                              `${thread.environmentId}:${thread.projectId}`,
                            ) ?? null
                          }
                          providerEntryByInstanceId={
                            providerEntriesByEnvironment.get(thread.environmentId) ??
                            EMPTY_PROVIDER_ENTRIES
                          }
                          timestampFormat={timestampFormat}
                          onThreadClick={handleThreadClickStable}
                          onThreadActivate={navigateToThreadStable}
                          onStartRename={startThreadRename}
                          onRenameTitleChange={setRenamingTitle}
                          onCommitRename={commitThreadRename}
                          onCancelRename={cancelThreadRename}
                          isRenaming={renamingThreadKey === displayThreadKey}
                          renamingTitle={
                            renamingThreadKey === displayThreadKey ? renamingTitle : ""
                          }
                          onContextMenu={handleThreadContextMenu}
                          onSettle={attemptSettleStable}
                          onActionSweepStart={startActionSweep}
                          onUnsettle={attemptUnsettle}
                          onSnooze={attemptSnooze}
                          onUnsnooze={attemptUnsnooze}
                          onUnhide={attemptUnhide}
                          onUnpin={attemptUnpin}
                          onAcknowledgeWoke={acknowledgeWoke}
                          onFileDropThreads={handleThreadFileDropStable}
                        />
                      );
                    };
                    const from =
                      isContextDrag ||
                      (dragState !== null && groupOutlines.has(dragState.activeKey))
                        ? null
                        : (dragState?.activeSection ?? null);
                    const items: ReactNode[] = !showsThreads
                      ? []
                      : [
                          <SidebarDraftBlock
                            key="draft-sessions"
                            draftIds={draftIds}
                            routeDraftComposer={routeDraftComposer}
                            terminalLabels={draftTerminalLabels}
                            jumpLabelByDraftId={draftJumpLabelById}
                            projectByKey={projectByKey}
                            projectIconFallbacksByKey={projectIconFallbacksByKey}
                            projectDisplayNameByKey={projectDisplayNameByKey}
                            routeDraftId={routeDraftIdForRows}
                            layout={rowLayout}
                            onNavigateToDraft={navigateToDraft}
                            onDraftContextMenu={handleDraftContextMenu}
                            onFileDropDraft={handleThreadFileDropStable}
                          />,
                        ];
                    for (const item of sidebarListItems) {
                      if (item.kind === "group") {
                        const outline = groupOutlines.get(item.key);
                        if (!outline) continue;
                        const pinTargets = groupPinTargets(outline);
                        items.push(
                          <SidebarThreadGroup
                            key={outline.id}
                            outline={outline}
                            canEdit={canOperateThreads(outline.members)}
                            canSettle={canOperateThreads(outline.members, true)}
                            canPin={
                              pinTargets.length > 0 &&
                              pinTargets.every((member) =>
                                serverConfigs.has(member.environmentId),
                              ) &&
                              canOperateThreads(pinTargets)
                            }
                            onPin={pinThreadGroup}
                            contextDrag={rowsAtRest}
                            // Snoozed and settled groups have no order, so they drag only onto a captain.
                            draggable={
                              optimisticDrop === null &&
                              (item.section === "pinned" ||
                                item.section === "active" ||
                                readCaptains().some(
                                  (captain) =>
                                    canOperateThreads([captain]) &&
                                    groupThreadsFor(outline.members, captain, readCaptainClaims())
                                      .length > 0,
                                ))
                            }
                            timestampFormat={timestampFormat}
                            onSnooze={(choice) => {
                              const members = outline.members.flatMap(({ environmentId, id }) => {
                                const live = readThreadShell(scopeThreadRef(environmentId, id));
                                return live?.group?.id === outline.group.id ? [live] : [];
                              });
                              const targets = threadGroupSnoozeTargets(
                                members,
                                new Date().toISOString(),
                              );
                              if (targets.length > 0) void snoozeThreads(targets, choice);
                            }}
                            onWake={() => {
                              if (!checkThreadOperations(outline.members, true, messages)) return;
                              for (const member of outline.members)
                                attemptUnsnooze(scopeThreadRef(member.environmentId, member.id));
                            }}
                            onToggle={() => toggleGroup(outline.section, outline.group.id)}
                            onSettle={() => {
                              if (!checkThreadOperations(outline.members, true, messages)) return;
                              if (outline.section === "settled") {
                                for (const member of outline.members)
                                  attemptUnsettle(scopeThreadRef(member.environmentId, member.id));
                              } else {
                                settleThreads(outline.members.map(sidebarThreadKey));
                              }
                            }}
                            newThreadDestinations={() =>
                              threadGroupDestinations({
                                members: threads.filter(
                                  (t) => t.group?.id === outline.group.id && t.archivedAt === null,
                                ),
                                projectLabel: (projectRef) => {
                                  const key =
                                    `${projectRef.environmentId}:${projectRef.projectId}` as const;
                                  const project = projectByKey.get(key);
                                  return project &&
                                    project.archivedAt == null &&
                                    connectedEnvironmentIds.includes(projectRef.environmentId) &&
                                    readEnvironmentThreadGroupsEnabled(projectRef.environmentId) &&
                                    readEnvironmentScope(
                                      projectRef.environmentId,
                                      AuthOrchestrationOperateScope,
                                    )
                                    ? (projectDisplayNameByKey.get(key) ?? project.title)
                                    : null;
                                },
                                environmentLabel: (environmentId) =>
                                  environmentLabelById.get(environmentId) ?? null,
                              })
                            }
                            onNewThread={(projectRef) => {
                              if (isMobile) setOpenMobile(false);
                              void handleNewThread(projectRef, { group: outline.group });
                            }}
                            onEdit={(kind) => {
                              const members = threads.filter(
                                (t) => t.group?.id === outline.group.id && t.archivedAt === null,
                              );
                              if (checkThreadOperations(members, undefined, messages))
                                openThreadGroupDialog({
                                  kind,
                                  group: outline.group,
                                  threads: members,
                                });
                            }}
                          />,
                        );
                        continue;
                      }
                      if (item.kind === "thread") {
                        // Folders draw active rows in their own place below.
                        if (projectFolders !== null && item.section === "active") continue;
                        if (!item.hidden)
                          items.push(renderThreadRow(threadByKey.get(item.key)!, item.section));
                        continue;
                      }
                      if (projectFolders !== null && item.marker === "active-placeholder") {
                        for (const folder of projectFolders) {
                          const folderRow = sidebarFolderRowId(folder.group.projectKey);
                          const showMore = !folder.collapsed && folder.hiddenThreads.length > 0;
                          items.push(
                            <SidebarProjectFolderHeader
                              key={`project-folder:${folder.group.projectKey}`}
                              group={folder.group}
                              collapsed={folder.collapsed}
                              hiddenThreads={folder.hiddenThreads}
                              onDragProject={manualProjectOrder ? setDraggedProjectKey : undefined}
                              draggedProject={draggedProject}
                              onDropProject={dropProject}
                              onToggle={toggleProjectFolder}
                              onNewThread={startThreadInProjectFolder}
                              onContextMenu={handleProjectFolderContextMenu}
                            />,
                          );
                          for (const thread of folder.threads) {
                            items.push(renderThreadRow(thread, "active", folderRow));
                          }
                          if (showMore || folder.canShowLess) {
                            items.push(
                              <li
                                key={`project-folder-more:${folder.group.projectKey}`}
                                className="list-none"
                              >
                                <button
                                  type="button"
                                  data-sidebar-row={`${folderRow}:more`}
                                  data-sidebar-parent={folderRow}
                                  onClick={() =>
                                    toggleProjectFolderShowAll(folder.group.projectKey)
                                  }
                                  className={REVEAL_ROW_CLASS_NAME}
                                >
                                  <ChevronDownIcon
                                    aria-hidden
                                    className={cn("size-4 shrink-0", !showMore && "rotate-180")}
                                  />
                                  {showMore
                                    ? gt`${plural(
                                        { count: folder.hiddenThreads.length },
                                        {
                                          one: part`Show ${{ count: folder.hiddenThreads.length }} more`,
                                          other: part`Show ${{ count: folder.hiddenThreads.length }} more`,
                                        },
                                      )}`
                                    : gt`Show less`}
                                </button>
                              </li>,
                            );
                          }
                        }
                        continue;
                      }
                      switch (item.marker) {
                        case "pinned-header":
                          items.push(
                            <SidebarDragBoundary
                              key="pinned-header"
                              marker="pinned-header"
                              label={gt({ context: "sidebar section" })`Pinned`}
                              visible={from !== null}
                              isDropTarget={dragTargetSection === "pinned"}
                            />,
                          );
                          break;
                        case "pinned-divider":
                          items.push(
                            <SidebarDragBoundary
                              key="pinned-divider"
                              marker="pinned-divider"
                              label={gt({ context: "sidebar section" })`Active`}
                              visible={from !== null}
                              isDropTarget={dragTargetSection === "active"}
                            />,
                          );
                          break;
                        case "active-placeholder":
                          items.push(
                            <SidebarSectionPlaceholder
                              key="active-placeholder"
                              marker="active-placeholder"
                              label={gt({ context: "sidebar section" })`Active`}
                              showHint={
                                from !== null &&
                                (activeThreads.length === 0 ||
                                  (from === "active" &&
                                    activeThreads.length === 1 &&
                                    dragTargetSection !== null &&
                                    dragTargetSection !== "active"))
                              }
                              isDropTarget={dragTargetSection === "active"}
                            />,
                          );
                          break;
                        case "working-header":
                          items.push(
                            <SidebarSectionHeader
                              key="working-shelf-header"
                              marker="working-header"
                              className="mt-auto"
                              label={gt({ context: "sidebar section" })`Working`}
                              count={workingThreads.length}
                              toggle={{
                                expanded: workingShelfExpanded,
                                onToggle: toggleWorkingShelf,
                              }}
                            />,
                          );
                          break;
                        case "automations-header":
                        case "snoozed-header":
                        case "hidden-header":
                        case "settled-header": {
                          const page = SIDEBAR_PAGE_BY_MARKER[item.marker];
                          const collapsed = collapsedPages.has(page);
                          items.push(
                            <SortableSidebarMarker
                              key={item.marker}
                              marker={item.marker}
                              className="mx-0.5 h-8"
                            >
                              <CollapsibleSectionHeader
                                expanded={!collapsed}
                                onClick={() => togglePageCollapsed(page)}
                              >
                                {collapsed
                                  ? `${sidebarPageLabel(page)} (${pageCounts.get(page) ?? 0})`
                                  : sidebarPageLabel(page)}
                              </CollapsibleSectionHeader>
                            </SortableSidebarMarker>,
                          );
                          break;
                        }
                        case "group-header":
                          items.push(
                            <SortableSidebarMarker
                              key={sidebarListItemId(item)}
                              id={sidebarListItemId(item)}
                              marker={item.marker}
                              className="mx-0.5"
                            >
                              <SidebarGroupHeader
                                name={item.group!}
                                count={groupedThreadsByName.get(item.group!)?.length ?? 0}
                                collapsed={collapsedPages.has(sidebarGroupPage(item.group!))}
                                onEdit={editThreadGroup}
                                onToggle={() => togglePageCollapsed(sidebarGroupPage(item.group!))}
                              />
                            </SortableSidebarMarker>,
                          );
                          break;
                      }
                    }
                    return items;
                  })()}
                  {showsPage("settled") &&
                  !collapsedPages.has("settled") &&
                  hiddenSettledCount > 0 ? (
                    <li className="list-none" onContextMenu={(event) => event.preventDefault()}>
                      <button
                        type="button"
                        data-sidebar-row="settled:more"
                        data-sidebar-parent="shelf:settled"
                        aria-disabled={olderSettledShelf.loading}
                        onClick={() => {
                          if (olderSettledShelf.loading) return;
                          olderSettledShelf.retry();
                          // A failed page was already counted when it was first asked for.
                          if (!olderSettledFailed) showMoreSettled();
                        }}
                        className={REVEAL_ROW_CLASS_NAME}
                      >
                        {/* Plus means "add", so revealing more uses a chevron. */}
                        <ChevronDownIcon aria-hidden className="size-4 shrink-0" />
                        {olderSettledShelf.loading
                          ? gt`Loading`
                          : olderSettledFailed
                            ? gt`Could not load older threads. Retry`
                            : gt`${plural(
                                {
                                  count: Math.min(
                                    hiddenSettledCount,
                                    THREAD_LIST_SETTLED_PAGE_COUNT,
                                  ),
                                },
                                {
                                  one: part`Show ${{ count: Math.min(hiddenSettledCount, THREAD_LIST_SETTLED_PAGE_COUNT) }} more`,
                                  other: part`Show ${{ count: Math.min(hiddenSettledCount, THREAD_LIST_SETTLED_PAGE_COUNT) }} more`,
                                },
                              )}`}
                      </button>
                    </li>
                  ) : null}
                </ul>
              </SidebarSortableContext>
            </DndContext>
          ) : null}
          {!isSearchingThreads && !showsThreads && sidebarListItems.length === 0 ? (
            <p
              role="status"
              className="px-2 py-6 text-center text-xs text-sidebar-muted-foreground"
            >
              {gt`No ${{ pages: sidebarPages.map(sidebarPageLabel).join(" or ") }} threads`}
            </p>
          ) : null}
          {!isSearchingThreads &&
          showsThreads &&
          !showEmptyThreadScope &&
          sidebarListItems.length === 0 &&
          draftIds.length === 0 ? (
            <div className="flex flex-col items-center gap-2 px-2 py-6 text-center text-xs text-muted-foreground/60">
              {projects.length === 0 ? (
                <>
                  <span>
                    <T>No projects yet</T>
                  </span>
                  <button
                    type="button"
                    onClick={openAddProjectCommandPalette}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-sidebar-border px-2.5 py-1 text-2xs font-medium text-sidebar-muted-foreground transition-colors hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
                  >
                    <PlusIcon className="-mx-0.5 size-3" />
                    <T>Add project</T>
                  </button>
                </>
              ) : scopedProjectGroups.length === 1 ? (
                gt`No threads in ${{ project: scopedProjectGroups[0]!.displayName }} yet`
              ) : scopedProjectGroups.length > 1 ? (
                gt`No threads in these projects yet`
              ) : (
                gt`No threads yet`
              )}
            </div>
          ) : null}
        </SidebarGroup>
      </SidebarContent>
      <SidebarChromeFooter isElectron={isElectron} />
    </SidebarFolderDrop>
  );
}
