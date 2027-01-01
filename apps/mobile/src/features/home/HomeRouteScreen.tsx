import { useAtomValue } from "@effect/atom-react";
import { uuidv4 } from "../../lib/uuid";
import { use, useEffect } from "react";
import { NativePrimaryColumnContext } from "../../native/v5-workspace-context";
import { useNavigation } from "@react-navigation/native";
import { useMemo, useState } from "react";
import { Platform } from "react-native";
import { useGT, useMessages } from "gt-react-native";

import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  enterThreadSelection,
  exitThreadSelection,
  IDLE_THREAD_SELECTION,
  type ThreadSelectionState,
} from "@t3tools/client-runtime/state/thread-selection";
import { useRememberThreadSearch } from "./useThreadSearchHistory";

import { useProjects } from "../../state/entities";
import { useThreadListPages } from "../threads/use-thread-list-pages";
import { useThreadListOrganisations } from "./use-thread-list-organisations";
import { useThreadListFilterFacets } from "./use-thread-list-filter-facets";
import { readNewThreadProject } from "../../state/new-thread-project";
import { threadListEnvironmentsAtom } from "../../state/presentation";
import {
  searchThreadShellsAtom,
  steadyNavigationThreadShellsAtom,
  useThreadListOnScreen,
} from "../../state/threads";
import { useLaunchingThreads, usePendingNewTasks } from "../../state/use-pending-new-tasks";
import { useWorkspaceState } from "../../state/workspace";
import {
  useAdaptiveWorkspaceLayout,
  useWorkspacePaneState,
} from "../layout/AdaptiveWorkspaceLayout";
import { reviewPrompt } from "../app-store/reviewPrompt";
import { HomeScreen } from "./HomeScreen";
import { useHomeListOptions } from "./home-list-options";
import {
  runWhenHomeCovered,
  useAtomValueWhileVisible,
  useHomeRouteVisible,
} from "./home-route-visibility";
import { buildHomeProjectScopes, resolveHomeProjectFilterScope } from "./homeThreadList";
import { usePendingTaskListActions } from "./usePendingTaskListActions";
import { useThreadListActions } from "./useThreadListActions";
import { useHiddenTabThreads } from "../threads/useHiddenTabThreads";
import {
  useWorkspaceTabControls,
  useWorkspaceTabsSelector,
} from "../layout/workspace/WorkspaceTabsContext";
import { openSettings } from "../settings/settings-navigation";
import { useSelectWorkspaceTab } from "../layout/workspace/useSelectWorkspaceTab";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { WorkspaceListEmptyDetail } from "../layout/workspace/WorkspaceListEmptyDetail";
import { WorkspaceListHeader } from "../layout/workspace/WorkspaceListHeader";
import { isDefaultThreadListPages } from "../threads/threadList";
import { buildHomeListFilterMenuItems, homeListFilterEnvironments } from "./home-list-filter-menu";

import { AndroidHomeFabLayout } from "./AndroidHomeFab";

export function HomeRouteScreen() {
  const gt = useGT();
  const m = useMessages();
  const nativePrimaryColumn = use(NativePrimaryColumnContext);
  const { layout, setPrimarySidebarSearchQuery, startNewTask } = useAdaptiveWorkspaceLayout();
  const { primarySidebarSearchQuery } = useWorkspacePaneState();
  const selectDetail = useSelectWorkspaceDetail();
  const projects = useProjects();
  // Stop rebuilding the streaming thread list while Thread covers Home.
  const visible = useHomeRouteVisible();
  // Split views keep the thread open beside the list, so nothing marks the end of reading it.
  const listAlone = visible && !layout.usesSplitView;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks the store for its rating sheet when a finished thread closes, and drops the ask if the list is covered first
  useEffect(() => (listAlone ? reviewPrompt.threadListShown() : undefined), [listAlone]);
  const threadsTab = useWorkspaceTabsSelector((state) => state.tabs.threads);
  const [localSearchQuery, setLocalSearchQuery] = useState("");
  const [androidSearchActive, setAndroidSearchActive] = useState(false);
  const searchQuery =
    Platform.OS === "android" ? primarySidebarSearchQuery : (threadsTab?.query ?? localSearchQuery);
  const searchActive =
    Platform.OS === "android" ? androidSearchActive : threadsTab?.searchMode === "active";
  // From the query, not its setters, which the native search bar and recents bypass. Results
  // read live rows, so the held list is off screen and catches up meanwhile.
  const searching = searchQuery.trim().length > 0;
  useThreadListOnScreen(
    visible && !searching && (!layout.usesSplitView || Boolean(nativePrimaryColumn)),
  );
  const threads = useLaunchingThreads(
    useAtomValueWhileVisible(
      searching ? searchThreadShellsAtom : steadyNavigationThreadShellsAtom,
      visible,
    ),
  );
  const { hiddenTabThreads, groupNames: tabGroupNames, copies } = useHiddenTabThreads(threads);
  const visibleThreads = (() =>
    threads
      .filter((thread) => !hiddenTabThreads.has(`${thread.environmentId}:${thread.id}`))
      .map((thread) => ({
        ...thread,
        tabGroupName: tabGroupNames.get(`${thread.environmentId}:${thread.id}`),
      })))();
  const { environments: workspaceEnvironments, state: catalogState } = useWorkspaceState();
  const navigation = useNavigation();
  const selectTab = useSelectWorkspaceTab();
  const workspace = useWorkspaceTabControls();
  const [selection, setSelection] = useState<ThreadSelectionState>(IDLE_THREAD_SELECTION);
  const [hasSelectableThreads, setHasSelectableThreads] = useState(false);
  const setSearchQuery = (query: string) => {
    if (Platform.OS === "android") setPrimarySidebarSearchQuery(query);
    else if (workspace) workspace.dispatch({ type: "query", query, tab: "threads" });
    else setLocalSearchQuery(query);
  };
  const rememberQuery = useRememberThreadSearch();
  // Split layouts keep the query; only the stacked layout opens the thread over the list.
  // Android's search field keeps its own open state, which a cleared query would leave open.
  const clearsSearchOnOpen = Platform.OS !== "android" && !layout.usesSplitView;
  const selectThreadRoute = (params: ReactNavigation.RootParamList["Thread"]) => {
    rememberQuery(searchQuery);
    if (searchQuery !== "" && clearsSearchOnOpen && workspace)
      runWhenHomeCovered(() => workspace.cancelSearch("threads"));
    selectDetail({ name: "Thread", params });
  };
  const handleSelectThread = (thread: EnvironmentThreadShell) =>
    selectThreadRoute({ environmentId: String(thread.environmentId), threadId: String(thread.id) });
  const handleNewThreadOnBranch = (thread: EnvironmentThreadShell) => {
    selectThreadRoute({
      draft: {
        requestId: uuidv4(),
        environmentId: String(thread.environmentId),
        projectId: String(thread.projectId),
        branch: thread.branch,
        worktreePath: thread.worktreePath,
      },
    });
  };

  const threadListActions = useThreadListActions();
  const {
    archiveThread,
    confirmDeleteThread,
    settleThread,
    snoozeThread,
    unsnoozeThread,
    pinThread,
    unpinThread,
    setThreadAutoSettle,
    setThreadSubscriptionLimitGuard,
    setThreadHidden,
    setThreadGroup,
    moveThreadToNewGroup,
    moveThreadToProject,
    createThreadGroup,
    editThreadGroup,
    moveThread,
    renameThread,
    regenerateThreadTitle,
    unsettleThread,
  } = threadListActions;
  const pendingTasks = usePendingNewTasks();
  const { openPendingTask, confirmDeletePendingTask } =
    usePendingTaskListActions(selectThreadRoute);
  const machines = useAtomValue(
    threadListEnvironmentsAtom,
    (state) => state.machineByEnvironmentId,
  );
  const environments = homeListFilterEnvironments(workspaceEnvironments, machines);
  const availableEnvironmentIds = useMemo(
    () => new Set(environments.map((environment) => environment.environmentId)),
    [environments],
  );
  const {
    options: listOptions,
    setSelectedEnvironmentId,
    setSelectedProjectKey,
  } = useHomeListOptions(availableEnvironmentIds);
  const selectedEnvironmentId = listOptions.selectedEnvironmentId;
  const projectScopes = useMemo(
    () =>
      buildHomeProjectScopes(
        {
          projects,
          environmentId: selectedEnvironmentId,
          projectGroupingMode: listOptions.projectGroupingMode,
        },
        m,
      ),
    [listOptions.projectGroupingMode, projects, selectedEnvironmentId, m],
  );
  const {
    pages,
    availablePages,
    groups,
    groupNames,
    groupsSupported,
    togglePage,
    renameGroupPage,
  } = useThreadListPages(visibleThreads);
  const { organisations, organisationKeys, toggleOrganisation, clearOrganisations } =
    useThreadListOrganisations(projects);
  const handleEditGroup = async (name: string) => {
    const result = await editThreadGroup(name);
    if (result !== null) renameGroupPage(result.from, result.to);
  };
  const selectedProjectKey =
    resolveHomeProjectFilterScope(projectScopes, projects, listOptions)?.key ?? null;
  const filterFacets = useThreadListFilterFacets({
    threads: visibleThreads,
    copies,
    projects,
    projectGroupingMode: listOptions.projectGroupingMode,
    organisations,
    environmentId: selectedEnvironmentId,
    projectKey: selectedProjectKey,
    organisationKeys,
    pages,
    searchQuery,
  });
  const filterEnvironments = (() =>
    environments.map((environment) => ({
      ...environment,
      count: filterFacets.environmentCounts.get(environment.environmentId) ?? 0,
    })))();
  const selectionResetKey = `${selectedEnvironmentId ?? "all"}:${selectedProjectKey ?? "all"}:${searchQuery.trim()}:${pages.join(",")}:${organisationKeys.join(",")}`;
  const [lastSelectionResetKey, setLastSelectionResetKey] = useState(selectionResetKey);
  const resetSelection = lastSelectionResetKey !== selectionResetKey;
  if (resetSelection) {
    setLastSelectionResetKey(selectionResetKey);
  }
  const effectiveSelection =
    (resetSelection || !visible) && selection.active ? exitThreadSelection() : selection;
  if (effectiveSelection !== selection) {
    setSelection(effectiveSelection);
  }

  if (layout.usesSplitView && !nativePrimaryColumn) {
    return (
      <WorkspaceListEmptyDetail
        hasConnections={catalogState.hasConnections}
        onAddConnection={() => openSettings(navigation, "SettingsEnvironmentNew")}
        onStartNewTask={startNewTask}
      />
    );
  }

  return (
    <AndroidHomeFabLayout onStartNewTask={startNewTask}>
      <>
        <WorkspaceListHeader
          accessibilityLabel={gt`T3 Code, Threads`}
          onOpenEnvironments={() => openSettings(navigation, "SettingsEnvironments")}
          search={{
            value: searchQuery,
            onChangeText: setSearchQuery,
            onActiveChange: setAndroidSearchActive,
            placeholder: gt({ context: "search field placeholder" })`Search`,
            accessibilityLabel: gt`Search threads`,
          }}
          filter={{
            customized:
              selectedEnvironmentId !== null ||
              selectedProjectKey !== null ||
              organisationKeys.length > 0 ||
              !isDefaultThreadListPages(pages),
            items: buildHomeListFilterMenuItems(
              {
                environments: filterEnvironments,
                projects: filterFacets.projects,
                selectedEnvironmentId,
                selectedProjectKey,
                onEnvironmentChange: setSelectedEnvironmentId,
                onProjectChange: setSelectedProjectKey,
                pages,
                availablePages,
                onTogglePage: togglePage,
                pageCounts: filterFacets.pageCounts,
                groups,
                onCreateGroup: groupsSupported ? createThreadGroup : undefined,
                organisations: filterFacets.organisations,
                organisationKeys,
                onToggleOrganisation: toggleOrganisation,
                onClearOrganisations: clearOrganisations,
                ...(hasSelectableThreads && !effectiveSelection.active
                  ? { onSelectThreads: () => setSelection(enterThreadSelection()) }
                  : {}),
              },
              m,
            ),
          }}
        />

        <HomeScreen
          copies={copies}
          bulkActions={threadListActions}
          onOpenThread={selectThreadRoute}
          onSelectionChange={setSelection}
          onHasSelectableThreadsChange={setHasSelectableThreads}
          selection={effectiveSelection}
          catalogState={catalogState}
          environments={filterEnvironments}
          onAddConnection={() => openSettings(navigation, "SettingsEnvironmentNew")}
          onArchiveThread={archiveThread}
          onDeleteThread={confirmDeleteThread}
          onSettleThread={settleThread}
          onSnoozeThread={snoozeThread}
          onUnsnoozeThread={unsnoozeThread}
          onUnsettleThread={unsettleThread}
          onPinThread={pinThread}
          onUnpinThread={unpinThread}
          onSetThreadAutoSettle={setThreadAutoSettle}
          onSetThreadSubscriptionLimitGuard={setThreadSubscriptionLimitGuard}
          onSetThreadHidden={setThreadHidden}
          onSetThreadGroup={setThreadGroup}
          onMoveThreadToNewGroup={moveThreadToNewGroup}
          onMoveThreadToProject={moveThreadToProject}
          onMoveThread={moveThread}
          onRenameThread={renameThread}
          onRegenerateThreadTitle={regenerateThreadTitle}
          onEnvironmentChange={setSelectedEnvironmentId}
          onProjectChange={setSelectedProjectKey}
          onOpenSettings={() => selectTab("settings")}
          onSearchQueryChange={setSearchQuery}
          onSelectThread={handleSelectThread}
          onSelectPendingTask={openPendingTask}
          onDeletePendingTask={confirmDeletePendingTask}
          onNewThreadOnBranch={handleNewThreadOnBranch}
          onNewThreadInGroup={(group, projectRef) =>
            selectThreadRoute({
              draft: {
                requestId: uuidv4(),
                environmentId: String(projectRef.environmentId),
                projectId: String(projectRef.projectId),
                group,
              },
            })
          }
          onNewThreadInProject={(folderProject) => {
            const project = readNewThreadProject(folderProject);
            selectThreadRoute({
              draft: {
                requestId: uuidv4(),
                environmentId: String(project.environmentId),
                projectId: String(project.id),
                title: project.title,
              },
            });
          }}
          onStartNewTask={startNewTask}
          pendingTasks={pendingTasks}
          projectGroupingMode={listOptions.projectGroupingMode}
          projects={projects}
          projectScopes={projectScopes}
          projectSortOrder={listOptions.projectSortOrder}
          searchActive={searchActive}
          searchQuery={searchQuery}
          selectedEnvironmentId={selectedEnvironmentId}
          selectedProjectKey={selectedProjectKey}
          organisationKeys={organisationKeys}
          organisations={filterFacets.organisations}
          filterProjects={filterFacets.projects}
          pageCounts={filterFacets.pageCounts}
          onToggleOrganisation={toggleOrganisation}
          onClearOrganisations={clearOrganisations}
          pages={pages}
          availablePages={availablePages}
          onTogglePage={togglePage}
          onCreateGroup={groupsSupported ? createThreadGroup : undefined}
          groupNames={groupNames}
          groups={groups}
          onEditGroup={handleEditGroup}
          threads={visibleThreads}
          visible={visible}
        />
      </>
    </AndroidHomeFabLayout>
  );
}
