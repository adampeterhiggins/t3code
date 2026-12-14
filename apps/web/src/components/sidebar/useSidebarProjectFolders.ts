import { useState } from "react";
import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { PROJECT_FOLDER_PREVIEW_COUNT } from "@t3tools/client-runtime/state/thread-list";
import { resolveProjectExpanded, useUiStateStore } from "../../uiStateStore";
import type { SidebarProjectSnapshot } from "../../sidebarProjectGrouping";
import { groupSidebarThreadsByProject, sidebarFolderExpansionKeys } from "../Sidebar.logic";

const EMPTY_THREADS: readonly EnvironmentThreadShell[] = [];

export function useSidebarProjectFolders({
  projectExpandedById,
  projectGroups,
  scopeGroups,
  scopedProjectGroups,
  excludedProjectKeys,
  activeThreads,
  shelfRouteThreadKey,
}: {
  projectExpandedById: Readonly<Record<string, boolean>> | null;
  projectGroups: readonly SidebarProjectSnapshot[];
  scopeGroups: readonly SidebarProjectSnapshot[];
  scopedProjectGroups: readonly SidebarProjectSnapshot[];
  excludedProjectKeys: readonly string[];
  activeThreads: readonly EnvironmentThreadShell[];
  shelfRouteThreadKey: string | null;
}) {
  const sidebarThreadKey = (thread: EnvironmentThreadShell) =>
    scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
  const setProjectExpanded = useUiStateStore((store) => store.setProjectExpanded);
  const [showAllFolderKeys, setShowAllFolderKeys] = useState<ReadonlySet<string>>(() => new Set());
  const toggleProjectFolderShowAll = (projectKey: string) =>
    setShowAllFolderKeys((current) => {
      const next = new Set(current);
      if (!next.delete(projectKey)) next.add(projectKey);
      return next;
    });
  const toggleProjectFolder = (group: SidebarProjectSnapshot) => {
    if (!projectExpandedById) return;
    const keys = sidebarFolderExpansionKeys(group);
    setProjectExpanded(keys, !resolveProjectExpanded(projectExpandedById, keys));
  };
  if (!projectExpandedById) {
    return { projectFolders: null, toggleProjectFolder, toggleProjectFolderShowAll };
  }
  const folderGroups =
    scopedProjectGroups.length === 0
      ? [...scopeGroups, ...projectGroups.filter((project) => project.archived)].filter(
          (project) => !excludedProjectKeys.includes(project.projectKey),
        )
      : scopedProjectGroups;
  const projectFolders = groupSidebarThreadsByProject(
    folderGroups,
    activeThreads,
    (group) => scopedProjectGroups.length > 0 || (group.pinned && !group.archived),
  ).map((folder) => {
    const collapsed = !resolveProjectExpanded(
      projectExpandedById,
      sidebarFolderExpansionKeys(folder.group),
    );
    const showAll = !collapsed && showAllFolderKeys.has(folder.group.projectKey);
    const previewCount = collapsed ? 0 : PROJECT_FOLDER_PREVIEW_COUNT;
    const tail = folder.threads.slice(previewCount);
    const hidden = tail.filter((thread) => sidebarThreadKey(thread) !== shelfRouteThreadKey);
    return {
      group: folder.group,
      collapsed,
      threads:
        showAll || hidden.length === 0
          ? folder.threads
          : [
              ...folder.threads.slice(0, previewCount),
              ...tail.filter((thread) => sidebarThreadKey(thread) === shelfRouteThreadKey),
            ],
      hiddenThreads: showAll ? EMPTY_THREADS : hidden,
      canShowLess: showAll && hidden.length > 0,
    };
  });
  return { projectFolders, toggleProjectFolder, toggleProjectFolderShowAll };
}
