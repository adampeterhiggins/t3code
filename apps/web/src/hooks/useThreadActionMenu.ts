import {
  joinableGroups,
  openThreadGroupDialog,
  ungrouped,
  useSetThreadGroups,
} from "../components/ThreadGroupDialog";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  scopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import { requestCustomSnooze } from "../components/customSnoozeDialogStore";
import { openGuestShareDialog } from "../components/chat/guestShareDialogState";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  settlePromise,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { canSnooze, effectiveSnoozed } from "@t3tools/client-runtime/state/thread-settled";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { ProjectId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import { type ScopedThreadRef } from "@t3tools/contracts/environment";
import { type ContextMenuSource } from "@t3tools/contracts/ipc";
import { useRouter } from "@tanstack/react-router";
import { type M, useMessages, msg } from "gt-react";

import { pickSnoozePreset, resolveSnoozePresets } from "../components/Sidebar.snooze";
import {
  buildThreadActionMenuItems,
  canMarkLatestRunUnread,
  collectThreadGroupNames,
  resolveThreadGroupMenuPick,
  resolveThreadProjectMenuPick,
  isThreadTriageAction,
  threadActionRequiresOperate,
  type ThreadActionMenuId,
  type ThreadActionMenuState,
} from "../components/threadActionMenu.logic";
import { threadMoveTargets } from "@t3tools/client-runtime/state/projects";
import { requestThreadGroup } from "../components/NamedThreadGroupDialog";
import { useThreadGroups } from "./useThreadGroups";
import { isGitHubProject } from "@t3tools/client-runtime/state/github-issues";
import { openGitHubIssuePicker } from "../components/chat/GitHubIssuePicker";
import { openLinearIssuePicker } from "../components/chat/LinearIssuePicker";
import { openNotionPagePicker } from "../components/chat/NotionPagePicker";
import { openGoogleFilePicker } from "../components/chat/GoogleFilePicker";
import { openGranolaNotePicker } from "../components/chat/GranolaNotePicker";
import { openSlackMessagePicker } from "../components/chat/SlackMessagePicker";
import { openDiscordMessagePicker } from "../components/chat/DiscordMessagePicker";
import { openTranscriptExportDialog } from "../components/TranscriptExportDialog";
import { titleRegenerationToast } from "../components/threadTitleRegenerationToast";
import { stackedThreadToast, toastManager } from "../components/ui/toast";
import { copyThreadReference } from "../lib/copyThreadReference";
import { popOutThread } from "../threadPopoutActions";
import { closeThreadPopout, isThreadPoppedOut, threadPopoutsSupported } from "../threadPopoutStore";
import { buildThreadRouteParams } from "../threadRoutes";
import { openedThreadCopy } from "@t3tools/client-runtime/state/thread-copies";
import { threadChipCopyTarget } from "@t3tools/client-runtime/thread-reference";
import { canMoveThreadWorkspace, openThreadWorkspaceDialog } from "../state/threadWorkspace";
import { openThreadHandoffDialog, readCanMoveThreadLocation } from "../state/threadHandoff";
import { readCanBackUpThreads, storedCopiesGoLines } from "../state/threadBackups";
import { runThreadBackupAction } from "../components/threadBackups/threadBackupActions";
import { otherCopiesStayLines, readThreadCopies } from "../state/threadCopies";
import { threadEnvironment } from "../state/threads";
import { threadTriagePermitted, useOrchestrationCommand } from "../state/use-orchestration-command";
import { readEnvironmentScope } from "../state/session";
import {
  readEnvironmentServerConfigLoaded,
  readEnvironmentSupportsAutoSettleOptOut,
  readEnvironmentSupportsGroups,
  readEnvironmentLinkIntegrations,
  readEnvironmentSupportsHiding,
  readEnvironmentSupportsPinning,
  readEnvironmentSupportsProjectMove,
  readEnvironmentSupportsSnooze,
  readEnvironmentSupportsTitleRegeneration,
  readEnvironmentCaptainsEnabled,
  readThreadShell,
  readThreadShells,
  readProjects,
} from "../state/entities";
import { usePrimaryEnvironmentId } from "../state/environments";
import { readLocalApi } from "../localApi";
import { settleAndAdvance, snoozeAndAdvance } from "../settleAndAdvance";
import { configuredHostedAppUrl } from "../hostedPairing";
import {
  deriveLogicalProjectKeyFromSettings,
  derivePhysicalProjectKey,
  selectProjectGroupingSettings,
} from "@t3tools/client-runtime/state/project-grouping";
import { buildPhysicalToLogicalProjectKeyMap } from "../sidebarProjectGrouping";
import { threadRuntimeCanArchive } from "@t3tools/client-runtime/state/models";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { hasUnseenCompletion } from "@t3tools/client-runtime/state/thread-status";
import { useUiStateStore } from "../uiStateStore";
import { useCopyToClipboard } from "./useCopyToClipboard";
import { type NewThreadHandler, useNewThreadHandler } from "./useHandleNewThread";
import {
  canRemoveFromCaptain,
  captainMenuState,
  captainOfMenu,
  linkedCaptainOf,
} from "@t3tools/client-runtime/state/captain";
import { captainRefOf, readCaptainsFor, useMoveToCaptain } from "./useMoveToCaptain";
import { useSetThreadCaptain } from "./useSetThreadCaptain";
import { useClientSettings } from "./useSettings";
import {
  canTurnThreadIntoProject,
  readThreadSubscriptionLimitGuard,
  useThreadActions,
} from "./useThreadActions";
import { useThreadTabActions } from "../components/chat/ThreadTabs";

function failureToast(title: string, error: unknown, m: M) {
  toastManager.add(
    stackedThreadToast({
      type: "error",
      title,
      description: thrownErrorMessage(error, m) ?? m(msg("An error occurred.")),
    }),
  );
}

export async function newThreadOnBranch(
  thread: EnvironmentThreadShell,
  handleNewThread: NewThreadHandler,
  m: M,
) {
  const result = await settlePromise(() =>
    handleNewThread(scopeProjectRef(thread.environmentId, thread.projectId), {
      branch: thread.branch,
      worktreePath: thread.worktreePath,
      envMode: thread.worktreePath ? "worktree" : "local",
      startFromOrigin: false,
      environmentSelection: "manual",
    }),
  );
  if (result._tag === "Failure") {
    failureToast(m(msg("Could not create thread")), squashAtomCommandFailure(result), m);
  }
}

export function useThreadActionMenu(input: {
  readonly threadRef: ScopedThreadRef | null;
  /** Null where the caller has no project at hand; the thread's own is then looked up. */
  readonly projectCwd: string | null;
  /** Omitted where no inline title editor is rendered; the rename item is then disabled. */
  readonly onStartRename?: (() => void) | undefined;
  readonly onFind?: ((threadRef: ScopedThreadRef) => void) | undefined;
  readonly canShareWithGuest: boolean;
  readonly tabsSupported: boolean;
  /** Only where the menu belongs to the open thread, which is what the shortcuts act on. */
  readonly shortcutLabel?: ThreadActionMenuState["shortcutLabel"];
}) {
  const m = useMessages();
  const {
    threadRef,
    projectCwd,
    onStartRename,
    tabsSupported,
    onFind,
    canShareWithGuest,
    shortcutLabel,
  } = input;
  const { createTab } = useThreadTabActions();
  const router = useRouter();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const projectGroupingSettings = useClientSettings(selectProjectGroupingSettings);

  const {
    settleThread,
    unsettleThread,
    snoozeThread,
    unsnoozeThread,
    pinThread,
    confirmAndUnpinThread,
    setThreadAutoSettle,
    setThreadSubscriptionLimitGuard,
    setThreadHidden,
    setThreadGroup,
    confirmAndMoveThreadToProject,
    archiveThread,
    deleteThread,
    markThreadUnread,
    turnThreadIntoProject,
  } = useThreadActions();
  const { groups: namedGroups, saveGroup } = useThreadGroups();
  const setThreadGroups = useSetThreadGroups();
  const setThreadCaptain = useSetThreadCaptain();
  const moveToCaptain = useMoveToCaptain();
  const regenerateThreadTitle = useOrchestrationCommand(threadEnvironment.regenerateTitle, {
    reportFailure: false,
  });
  const handleNewThread = useNewThreadHandler();
  const confirmThreadDelete = useClientSettings((s) => s.confirmThreadDelete);
  const confirmThreadArchive = useClientSettings((s) => s.confirmThreadArchive);
  const timestampFormat = useClientSettings((s) => s.timestampFormat);
  const threadPopoutWindowsEnabled = useClientSettings((s) => s.threadPopoutWindowsEnabled);
  const { copyToClipboard: copyPathToClipboard } = useCopyToClipboard<{ path: string }>({
    onError: (error) => failureToast(m(msg("Failed to copy path")), error, m),
  });
  const { copyToClipboard: copyBranchToClipboard } = useCopyToClipboard<{ branch: string }>({
    target: {
      target: "branch name",
      unavailableMessage: msg("Clipboard API is unavailable while copying branch name."),
      failureMessage: msg("Failed to copy branch name to the clipboard."),
    },
    onError: (error) => failureToast(m(msg("Failed to copy branch")), error, m),
  });
  const { copyToClipboard: copyThreadIdToClipboard } = useCopyToClipboard<{ threadId: ThreadId }>({
    onError: (error) => failureToast(m(msg("Failed to copy thread ID")), error, m),
  });

  /** The thread's menu as of now, and a runner for its actions. Null until the thread loads. */
  const readMenu = (shortcutLabel?: ThreadActionMenuState["shortcutLabel"]) => {
    if (threadRef === null) return null;
    const thread = readThreadShell(threadRef);
    if (!thread) return null;
    const now = new Date();
    const configLoaded = readEnvironmentServerConfigLoaded(threadRef.environmentId);
    const supports = {
      settlement: configLoaded,
      autoSettleOptOut: readEnvironmentSupportsAutoSettleOptOut(threadRef.environmentId),
      snooze: readEnvironmentSupportsSnooze(threadRef.environmentId),
      pinning: readEnvironmentSupportsPinning(threadRef.environmentId),
      hiding: readEnvironmentSupportsHiding(threadRef.environmentId),
      groups: readEnvironmentSupportsGroups(threadRef.environmentId),
      titleRegeneration: readEnvironmentSupportsTitleRegeneration(threadRef.environmentId),
    };
    const isRegeneratingTitle = thread.titleRegeneration != null;
    const snoozePresets = resolveSnoozePresets(now, timestampFormat, threadRef.environmentId, m);
    const groups = joinableGroups([thread]);
    const parentThreadId = thread.lineage.parentThreadId;
    const runBy =
      linkedCaptainOf(thread) ??
      (parentThreadId != null &&
      canRemoveFromCaptain(thread.source, parentThreadId) &&
      readThreadShell(scopeThreadRef(threadRef.environmentId, parentThreadId))?.captain
        ? scopeThreadRef(threadRef.environmentId, parentThreadId)
        : null);
    const canOperate = readEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope);
    // Server visits override local watermarks, including mark-unread rewinds.
    const lastVisitedAt =
      thread.lastVisitedAt === undefined
        ? useUiStateStore.getState().threadLastVisitedAtById[scopedThreadKey(threadRef)]
        : (thread.lastVisitedAt ?? undefined);
    const canToggleUnread =
      !hasUnseenCompletion({ ...thread, lastVisitedAt }) &&
      (thread.lastVisitedAt === undefined || canOperate);
    // The menu item the user reads decides the action, also when the pop-out closes meanwhile.
    const wasPoppedOut = isThreadPoppedOut(threadRef);
    const projects = readProjects();
    const items = buildThreadActionMenuItems(
      {
        canOperate,
        canTriage: threadTriagePermitted(threadRef.environmentId),
        canFind: onFind !== undefined,
        // With Labs off, an open window still offers its way back.
        canPopout: threadPopoutsSupported && (threadPopoutWindowsEnabled || wasPoppedOut),
        isPoppedOut: wasPoppedOut,
        canRename: onStartRename !== undefined,
        ...(groups ? { grouped: !!thread.group, groups } : {}),
        captain: captainMenuState(thread, readEnvironmentCaptainsEnabled(thread.environmentId)),
        captains: readCaptainsFor([thread]),
        canLeaveCaptain: runBy !== null,
        branch: thread.branch ?? null,
        projectFilter: null,
        copies: readThreadCopies(threadRef),
        // Closing tabs belongs to the tab crumb; this menu acts on the group's root thread.
        tabs: tabsSupported ? { canClose: false } : null,
        canLinkGitHubIssue: isGitHubProject(
          projects.find(
            (candidate) =>
              candidate.environmentId === thread.environmentId && candidate.id === thread.projectId,
          ),
        ),
        isPinned: thread.pinnedAt != null,
        isSettled: supports.settlement && thread.settledOverride === "settled",
        autoSettleEnabled: thread.autoSettleDisabledAt == null,
        subscriptionLimit: readThreadSubscriptionLimitGuard(thread),
        isHidden: thread.hiddenAt != null,
        groupName: thread.groupName ?? null,
        groupNames: collectThreadGroupNames(readThreadShells(), Object.keys(namedGroups)),
        moveTargets: threadMoveTargets(
          thread,
          projects,
          readEnvironmentSupportsProjectMove(threadRef.environmentId),
        ),
        isSnoozed: supports.snooze && effectiveSnoozed(thread, { now: now.toISOString() }),
        canSnoozeNow: canSnooze(thread, { now: now.toISOString() }),
        isRegeneratingTitle,
        isRunning: !threadRuntimeCanArchive(thread.runtime),
        hasCompletedRun: canMarkLatestRunUnread(thread.latestRun, thread.source),
        canToggleUnread,
        supports,
        snoozePresets,
        integrations: readEnvironmentLinkIntegrations(threadRef.environmentId),
        canShareWithGuest,
        canMoveWorkspace: canMoveThreadWorkspace(thread),
        canContinueElsewhere: readCanMoveThreadLocation(thread),
        ...(readCanBackUpThreads(threadRef.environmentId)
          ? { backup: { behavior: thread.backup ?? null, stored: thread.storedOn != null } }
          : {}),
        canTurnIntoProject: canTurnThreadIntoProject(threadRef),
        ...(shortcutLabel ? { shortcutLabel } : {}),
      },
      m,
    );
    const run = async (action: ThreadActionMenuId) => {
      const api = readLocalApi();
      if (!api) return;
      if (
        threadActionRequiresOperate(action) &&
        !(isThreadTriageAction(action)
          ? threadTriagePermitted(threadRef.environmentId)
          : readEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope))
      ) {
        failureToast(
          m(msg("Thread action unavailable")),
          new Error(m(msg("This connection cannot change threads."))),
          m,
        );
        return;
      }
      const groupPick = resolveThreadGroupMenuPick(action);
      if (groupPick !== undefined) {
        let groupName = groupPick === "new" ? null : groupPick.groupName;
        if (groupPick === "new") {
          const draft = await requestThreadGroup();
          if (draft === null || draft === "delete") return;
          groupName = draft.name;
          saveGroup(draft);
        }
        const result = await setThreadGroup(threadRef, groupName);
        if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
          failureToast(m(msg("Failed to move thread")), squashAtomCommandFailure(result), m);
        }
        return;
      }
      const projectPick = resolveThreadProjectMenuPick(action);
      if (projectPick !== undefined) {
        const result = await confirmAndMoveThreadToProject(threadRef, ProjectId.make(projectPick));
        if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
          failureToast(m(msg("Failed to move thread")), squashAtomCommandFailure(result), m);
        }
        return;
      }
      if (action.startsWith("snooze:")) {
        const preset =
          action === "snooze:custom"
            ? await requestCustomSnooze()
            : pickSnoozePreset(
                snoozePresets,
                action.slice("snooze:".length),
                timestampFormat,
                threadRef.environmentId,
                m,
              );
        if (!preset || snoozeAndAdvance(threadRef, preset)) return;
        const result = await snoozeThread(threadRef, preset.snoozedUntil);
        if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
          failureToast(m(msg("Failed to snooze thread")), squashAtomCommandFailure(result), m);
        }
        return;
      }
      if (action.startsWith("group:")) {
        // Read again: a group can be renamed or removed while the menu is open.
        const group = joinableGroups([thread])?.find((g) => g.id === action.slice("group:".length));
        if (group) void setThreadGroups([{ thread, group }]);
        return;
      }
      const copyRef = openedThreadCopy(action, threadRef);
      if (copyRef) {
        void router.navigate({
          to: "/$environmentId/$threadId",
          params: buildThreadRouteParams(copyRef),
        });
        return;
      }
      if (runThreadBackupAction(action, threadRef)) return;
      if (action.startsWith("captain:")) {
        const captain = captainOfMenu(action, readCaptainsFor([thread]));
        if (captain) void moveToCaptain([threadRef], { to: captainRefOf(captain) });
        return;
      }
      const reportFailure = async (
        title: string,
        run: () => Promise<AtomCommandResult<unknown, unknown>>,
      ) => {
        const result = await run();
        if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
          failureToast(title, squashAtomCommandFailure(result), m);
        }
      };
      switch (action) {
        case "new-tab":
          await createTab(threadRef, thread.modelSelection);
          return;
        case "group":
          openThreadGroupDialog({ kind: "add", threads: [thread] });
          return;
        case "ungroup":
          void setThreadGroups(ungrouped([thread]));
          return;
        case "make-captain":
        case "end-captain":
          void setThreadCaptain(threadRef, action === "make-captain");
          return;
        case "leave-captain":
          if (runBy !== null) void moveToCaptain([threadRef], { from: runBy });
          return;
        case "find":
          onFind?.(threadRef);
          return;
        case "popout":
          if (!wasPoppedOut) {
            popOutThread(threadRef, m);
            return;
          }
          closeThreadPopout(threadRef);
          // The thread comes into view in the main window. Chosen in the pop-out, its router
          // also brings that window to the front.
          void router.navigate({
            to: "/$environmentId/$threadId",
            params: buildThreadRouteParams(threadRef),
          });
          return;
        case "project-settings": {
          const project = projects.find(
            (candidate) =>
              candidate.environmentId === thread.environmentId && candidate.id === thread.projectId,
          );
          if (!project) return;
          const logicalProjectKeyByPhysicalKey = buildPhysicalToLogicalProjectKeyMap({
            projects,
            settings: projectGroupingSettings,
            primaryEnvironmentId,
          });
          const projectKey =
            logicalProjectKeyByPhysicalKey.get(derivePhysicalProjectKey(project)) ??
            deriveLogicalProjectKeyFromSettings(project, projectGroupingSettings);
          void router.navigate({
            to: "/projects/$projectKey",
            params: { projectKey },
          });
          return;
        }
        case "new-thread-on-branch":
          return newThreadOnBranch(thread, handleNewThread, m);
        case "settle":
          if (settleAndAdvance(threadRef)) return;
          await reportFailure(m(msg("Failed to settle thread")), () => settleThread(threadRef));
          return;
        case "unsettle":
          await reportFailure(m(msg("Failed to un-settle thread")), () =>
            unsettleThread(threadRef),
          );
          return;
        case "unsnooze":
          await reportFailure(m(msg("Failed to wake thread")), () => unsnoozeThread(threadRef));
          return;
        case "pin":
          await reportFailure(m(msg("Failed to pin thread")), () => pinThread(threadRef));
          return;
        case "unpin": {
          await reportFailure(m(msg("Failed to unpin thread")), () =>
            confirmAndUnpinThread(threadRef),
          );
          return;
        }
        case "auto-settle:enabled":
        case "auto-settle:disabled":
          await reportFailure(m(msg("Failed to update auto-settle")), () =>
            setThreadAutoSettle(threadRef, action === "auto-settle:enabled"),
          );
          return;
        case "subscription-limit:on":
        case "subscription-limit:off":
          await reportFailure(m(msg("Failed to update subscription limit")), () =>
            setThreadSubscriptionLimitGuard(thread, action === "subscription-limit:on"),
          );
          return;
        case "hide":
        case "unhide":
          await reportFailure(
            action === "hide" ? m(msg("Failed to hide thread")) : m(msg("Failed to unhide thread")),
            () => setThreadHidden(threadRef, action === "hide"),
          );
          return;
        case "rename":
          onStartRename?.();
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
            m,
          );
          if (toast) toastManager.add(toast);
          return;
        }
        case "mark-unread":
          markThreadUnread(threadRef);
          return;
        case "move-workspace":
          openThreadWorkspaceDialog(threadRef, "project");
          return;
        case "continue-elsewhere":
          openThreadHandoffDialog(threadRef);
          return;
        case "share-guest":
          openGuestShareDialog(threadRef);
          return;
        case "turn-into-project": {
          const result = await turnThreadIntoProject(threadRef);
          if (result._tag === "Success") {
            toastManager.add({
              type: "success",
              title: m(msg("Project created")),
              description: thread.title,
            });
          } else if (!isAtomCommandInterrupted(result)) {
            failureToast(
              m(msg("Could not turn thread into a project")),
              squashAtomCommandFailure(result),
              m,
            );
          }
          return;
        }
        case "copy-path": {
          const workspacePath =
            thread.worktreePath ??
            projectCwd ??
            readProjects().find(
              (candidate) =>
                candidate.environmentId === thread.environmentId &&
                candidate.id === thread.projectId,
            )?.workspaceRoot;
          if (!workspacePath) {
            toastManager.add(
              stackedThreadToast({
                type: "error",
                title: m(msg("Path unavailable")),
                description: m(msg("This thread does not have a workspace path to copy.")),
              }),
            );
            return;
          }
          copyPathToClipboard(workspacePath, { path: workspacePath });
          return;
        }
        case "copy-branch":
          if (thread.branch) {
            copyBranchToClipboard(thread.branch, { branch: thread.branch });
          }
          return;
        case "copy-thread":
          void copyThreadReference(
            threadChipCopyTarget(threadRef, thread.title, configuredHostedAppUrl(), m),
          );
          return;
        case "copy-thread-id":
          copyThreadIdToClipboard(thread.id, { threadId: thread.id });
          return;
        case "export-transcript":
          openTranscriptExportDialog(threadRef);
          return;
        case "link-linear-issue":
          openLinearIssuePicker(threadRef, "link");
          return;
        case "link-slack-thread":
          openSlackMessagePicker(threadRef, "link");
          return;
        case "link-discord-thread":
          openDiscordMessagePicker(threadRef, "link");
          return;
        case "link-notion-page":
          openNotionPagePicker(threadRef, "link");
          return;
        case "link-google-file":
          openGoogleFilePicker(threadRef, "link");
          return;
        case "link-granola-note":
          openGranolaNotePicker(threadRef, "link");
          return;
        case "link-github-issue":
          openGitHubIssuePicker(threadRef, "link");
          return;
        case "archive": {
          if (confirmThreadArchive) {
            const confirmed = await settlePromise(() =>
              api.dialogs.confirm(
                [
                  m(msg`Archive thread "${{ title: thread.title }}"?`),
                  ...otherCopiesStayLines([threadRef], m),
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
            failureToast(
              didArchive
                ? m(msg("Thread archived, but navigation failed"))
                : m(msg("Failed to archive thread")),
              squashAtomCommandFailure(result),
              m,
            );
          }
          return;
        }
        case "delete": {
          if (confirmThreadDelete) {
            const confirmed = await settlePromise(() =>
              api.dialogs.confirm(
                [
                  m(msg`Delete thread "${{ title: thread.title }}"?`),
                  m(msg("This permanently clears conversation history for this thread.")),
                  ...otherCopiesStayLines([threadRef], m),
                  ...storedCopiesGoLines([threadRef], m),
                ].join("\n"),
                { variant: "destructive" },
              ),
            );
            if (confirmed._tag === "Failure" || !confirmed.value) return;
          }
          const deleted = await deleteThread(threadRef);
          if (
            deleted._tag === "Failure" &&
            !isAtomCommandInterrupted(deleted) &&
            // A missing thread means cleanup failed after deletion; deleteThread already toasted that failure.
            readThreadShell(threadRef) !== null
          ) {
            failureToast(m(msg("Failed to delete thread")), squashAtomCommandFailure(deleted), m);
          }
          return;
        }
        default:
          return;
      }
    };
    return { items, run, canToggleUnread };
  };

  const openMenu = (position: { x: number; y: number }, source?: ContextMenuSource) => {
    void (async () => {
      const api = readLocalApi();
      if (!api || threadRef === null) return;
      const menu = readMenu(shortcutLabel);
      if (!menu) {
        failureToast(
          m(msg("Thread actions unavailable")),
          new Error(m(msg("This thread has not loaded yet."))),
          m,
        );
        return;
      }
      const clicked = await settlePromise(() => api.contextMenu.show(menu.items, position, source));
      if (clicked._tag === "Failure" || clicked.value === null) return;
      await menu.run(clicked.value);
    })();
  };

  const closeMenu = () => {
    void readLocalApi()?.contextMenu.close();
  };

  return { openMenu, closeMenu, readMenu };
}
