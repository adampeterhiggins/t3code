import { captainMoveMenu, type ListedCaptain } from "@t3tools/client-runtime/state/captain";
import type { ContextMenuItem } from "@t3tools/contracts/ipc";
import type { KeybindingCommand } from "@t3tools/contracts/keybindings";
import type { ThreadBackupBehavior, ThreadGroup } from "@t3tools/contracts/orchestrationV2";
import { threadBackupBehaviorOptions } from "@t3tools/client-runtime/state/thread-backups";
import {
  openThreadCopyActions,
  threadCopyActionTitle,
  type ThreadCopies,
} from "@t3tools/client-runtime/state/thread-copies";
import type { SnoozePreset } from "@t3tools/client-runtime/state/thread-settled";
import type { ThreadSubscriptionLimitGuard } from "@t3tools/client-runtime/state/subscription-limit-guard";
import { msg, mSource } from "gt-react";

import type { MessageResolver } from "../i18n/messages";
import type { ThreadBackupActionId } from "./threadBackups/threadBackupActions";

export type ThreadActionMenuId =
  | "name-tab-group"
  | "new-tab"
  | "close-tab"
  | "open-in-split"
  | "close-split"
  | `open-copy:${string}`
  | "find"
  | "popout"
  | "new-thread-on-branch"
  | "filter-by-project"
  | "turn-into-project"
  | "project-settings"
  | "pin"
  | "unpin"
  | "settle"
  | "unsettle"
  | "auto-settle"
  | "auto-settle:enabled"
  | "auto-settle:disabled"
  | "backup"
  | ThreadBackupActionId
  | "subscription-limit"
  | "subscription-limit:on"
  | "subscription-limit:off"
  | "snooze"
  | `snooze:${string}`
  | "unsnooze"
  | "hide"
  | "unhide"
  | "move-to-group"
  | "move-to-group:new"
  | "move-to-group:remove"
  | `move-to-group:name:${string}`
  | "move-to-project"
  | `move-to-project:${string}`
  | GroupMenuId
  | "make-captain"
  | "end-captain"
  | CaptainMoveMenuId
  | "rename"
  | "regenerate-title"
  | "mark-unread"
  | "restart-session"
  | "organize"
  | "hand-off"
  | "share-guest"
  | "move-workspace"
  | "continue-elsewhere"
  | "copy"
  | "copy-path"
  | "copy-branch"
  | "copy-thread"
  | "copy-thread-id"
  | "export-transcript"
  | "link"
  | "link-linear-issue"
  | "link-slack-thread"
  | "link-discord-thread"
  | "link-notion-page"
  | "link-google-file"
  | "link-granola-note"
  | "link-github-issue"
  | "archive"
  | "delete";

/** `group` opens the dialog. `group:<id>` joins that group. `groups` is the submenu itself. */
export type GroupMenuId = "groups" | "group" | `group:${string}` | "ungroup";

/** `captain:<id>` moves the thread there. `captains` is the submenu itself. */
export type CaptainMoveMenuId = "captains" | `captain:${string}` | "leave-captain";

export type DraftActionMenuId =
  | "copy"
  | "copy-path"
  | "copy-branch"
  | "project-settings"
  | "discard";

export function buildDraftActionMenuItems(
  options: {
    readonly hasPath: boolean;
    readonly hasBranch: boolean;
    readonly hasProject: boolean;
  },
  resolve: MessageResolver = mSource,
): ReadonlyArray<ContextMenuItem<DraftActionMenuId>> {
  return [
    {
      id: "copy",
      label: resolve(msg({ context: "submenu of things to copy" })`Copy`),
      icon: "copy",
      disabled: !options.hasPath && !options.hasBranch,
      children: [
        ...(options.hasPath
          ? [
              {
                id: "copy-path" as const,
                label: resolve(msg({ context: "copy the file path" })`Path`),
                icon: "folder",
              },
            ]
          : []),
        ...(options.hasBranch
          ? [
              {
                id: "copy-branch" as const,
                label: resolve(msg({ context: "copy the git branch name" })`Branch`),
                icon: "git-branch",
              },
            ]
          : []),
      ],
    },
    ...(options.hasProject
      ? [
          {
            id: "project-settings" as const,
            label: resolve(msg("Project settings")),
            icon: "settings",
          },
        ]
      : []),
    {
      id: "discard",
      label: resolve(msg("Discard draft")),
      icon: "trash",
      destructive: true,
      separatorBefore: true,
    },
  ];
}

export interface ThreadActionMenuState {
  readonly canOperate: boolean;
  /** Settle, snooze and their undo stay available until the host denies the operate scope. */
  readonly canTriage?: boolean;
  readonly canFind?: boolean;
  /** Labs pop-out windows are on, or the thread has a window to return from. */
  readonly canPopout?: boolean;
  readonly isPoppedOut?: boolean;
  /** False where no inline title editor is rendered, such as sidebar search results. */
  readonly canRename?: boolean;
  readonly grouped?: boolean;
  /** Whether the thread is a captain. Omitted where it can neither become nor stop being one. */
  readonly captain?: boolean | undefined;
  /** The captains this thread can move to. */
  readonly captains?: ReadonlyArray<ListedCaptain>;
  /** A captain runs this thread and can give it back. */
  readonly canLeaveCaptain?: boolean;
  /** The groups this thread can join. */
  readonly groups?: ReadonlyArray<ThreadGroup>;
  readonly branch: string | null;
  readonly projectFilter: {
    readonly label: string;
    readonly isActive: boolean;
  } | null;
  /**
   * Chat tabs for this thread. Null where the environment has no tabs; `canClose` is false for
   * a thread with no sibling tab, where closing would just be archiving.
   */
  readonly tabs: { readonly canClose: boolean } | null;
  /**
   * Split view for this thread: "open" shows it beside the routed chat, "close" ends the split
   * it is in. Null where neither applies, such as the routed chat outside a split.
   */
  readonly split?: "open" | "close" | null;
  /**
   * Set when other machines hold a copy of this thread: what this copy's machine is called, and
   * the other copies to open. Actions that end a copy then say which one they act on.
   */
  readonly copies?: ThreadCopies | null;
  /**
   * Offers restarting the thread's agent session. Off for the chat header, whose menu acts on a
   * tab group's root thread rather than the open tab.
   */
  readonly canRestartSession?: boolean;
  /** The thread's project is on GitHub, so a GitHub issue can be linked to it. */
  readonly canLinkGitHubIssue?: boolean;
  readonly isPinned: boolean;
  readonly isSettled: boolean;
  readonly autoSettleEnabled: boolean;
  /** Null where the thread's provider does not offer Stop at subscription limit. */
  readonly subscriptionLimit?: ThreadSubscriptionLimitGuard | null;
  readonly isSnoozed: boolean;
  readonly isHidden: boolean;
  /** The thread's sidebar group, and every group name it could move to. */
  readonly groupName: string | null;
  readonly groupNames: readonly string[];
  /**
   * Projects in the thread's environment it could move to. Null where the server can't move
   * threads, or the thread can't leave its project (a subagent).
   */
  readonly moveTargets?: ReadonlyArray<{ readonly id: string; readonly label: string }> | null;
  readonly canSnoozeNow: boolean;
  readonly isRegeneratingTitle: boolean;
  /** Archive rejects attached providers, so disable it while running. */
  readonly isRunning: boolean;
  /** The server marks unread against the latest run's completion, so in-flight runs cannot be. */
  readonly hasCompletedRun: boolean;
  /** False when `thread.toggleRead` would mark read or refuse, so hide its hint on Mark unread. */
  readonly canToggleUnread?: boolean;
  readonly supports: {
    readonly settlement: boolean;
    readonly autoSettleOptOut: boolean;
    readonly snooze: boolean;
    readonly pinning: boolean;
    /** Server understands thread.hidden.set. */
    readonly hiding: boolean;
    /** Server understands thread.group.set. */
    readonly groups: boolean;
    readonly titleRegeneration: boolean;
  };
  readonly snoozePresets: ReadonlyArray<SnoozePreset>;
  /** Integrations the thread's environment has turned on, which add their "Link …" items. */
  readonly integrations?: {
    readonly slack: boolean;
    readonly discord: boolean;
    readonly notion: boolean;
    readonly google?: boolean;
    readonly granola: boolean;
  };
  /** Guest links need their own grant, so the caller checks it instead of `canOperate`. */
  readonly canShareWithGuest?: boolean;
  /** Set where the thread's machine backs threads up and this client may ask it to. */
  readonly backup?: { readonly behavior: ThreadBackupBehavior | null; readonly stored: boolean };
  /** Another machine or a storage device can take the thread, and no move is under way. */
  readonly canContinueElsewhere?: boolean;
  readonly canMoveWorkspace?: boolean;
  /** A No project thread with its own folder, on a server that can promote it. */
  readonly canTurnIntoProject?: boolean;
  /** Only for the open thread's menu: elsewhere these shortcuts would act on another thread. */
  readonly shortcutLabel?: (command: KeybindingCommand) => string | null;
}

/**
 * Local navigation, read markers, and copying remain available to read-only clients. Organize and
 * Hand off are only submenus; their children decide.
 */
export function threadActionRequiresOperate(action: ThreadActionMenuId): boolean {
  if (action.startsWith("open-copy:")) return false;
  return ![
    "find",
    "filter-by-project",
    "organize",
    "hand-off",
    "popout",
    "new-thread-on-branch",
    "project-settings",
    "mark-unread",
    "open-in-split",
    "close-split",
    "export-transcript",
    // Only a submenu; its children decide.
    "backup",
    "backup:versions",
    "share-guest",
    "copy",
    "copy-path",
    "copy-branch",
    "copy-thread",
    "copy-thread-id",
  ].includes(action);
}

/**
 * A stopped run and a scheduled check that said nothing have no result of their own to mark
 * unread, so the menus leave the action out after one.
 */
export function canMarkLatestRunUnread(
  run: { readonly status: string; readonly completedAt?: string | null } | null | undefined,
  source?: { readonly latestRunQuiet?: boolean | undefined } | undefined,
): boolean {
  return (
    run?.completedAt != null &&
    run.status !== "interrupted" &&
    run.status !== "cancelled" &&
    source?.latestRunQuiet !== true
  );
}

export function isThreadTriageAction(action: string): boolean {
  return (
    action === "settle" ||
    action === "unsettle" ||
    action === "snooze" ||
    action === "unsnooze" ||
    action.startsWith("snooze:")
  );
}

export function buildCaptainMoveItems(
  captains: ReadonlyArray<ListedCaptain>,
  resolve: MessageResolver,
): ReadonlyArray<ContextMenuItem<CaptainMoveMenuId>> {
  const menu = captainMoveMenu(captains, resolve);
  if (menu === null) return [];
  return [
    {
      id: menu.id,
      label: menu.title,
      icon: "ship-wheel",
      ...(menu.choices.length === 0
        ? {}
        : { children: menu.choices.map(({ id, title }) => ({ id, label: title })) }),
    },
  ];
}

/** A captain's tools come with its session, so the role changes only between turns. */
function captainMenuItems(
  state: Pick<ThreadActionMenuState, "captain" | "captains" | "canLeaveCaptain" | "isRunning">,
  resolve: MessageResolver,
): ReadonlyArray<ContextMenuItem<ThreadActionMenuId>> {
  return [
    ...buildCaptainMoveItems(state.captains ?? [], resolve),
    ...(state.canLeaveCaptain
      ? [
          {
            id: "leave-captain" as const,
            label: resolve(msg("Remove from captain")),
            icon: "ship-wheel",
          },
        ]
      : []),
    ...(state.captain === undefined
      ? []
      : [
          {
            id: state.captain ? ("end-captain" as const) : ("make-captain" as const),
            label: state.captain
              ? resolve(msg("Stop being captain"))
              : resolve(msg("Make captain")),
            icon: "ship-wheel",
            disabled: state.isRunning,
          },
        ]),
  ];
}

/** Lists the groups to join. With none to join, the entry opens the dialog for a new group. */
export function buildGroupMenuItems(
  state: {
    readonly grouped: boolean;
    readonly groups: ReadonlyArray<ThreadGroup>;
    readonly disabled?: boolean;
  },
  resolve: MessageResolver = mSource,
): ReadonlyArray<ContextMenuItem<GroupMenuId>> {
  const { grouped, groups } = state;
  const lock = state.disabled ? { disabled: true } : {};
  return [
    groups.length === 0
      ? {
          id: "group",
          label: grouped ? resolve(msg("Move to group…")) : resolve(msg("Add to group…")),
          icon: "list-tree",
          ...lock,
        }
      : {
          id: "groups",
          label: grouped ? resolve(msg("Move to group")) : resolve(msg("Add to group")),
          icon: "list-tree",
          ...lock,
          children: [
            ...groups.map((group) => ({
              id: `group:${group.id}` as const,
              label: group.name,
              ...lock,
            })),
            { id: "group", label: resolve(msg("New group…")), separatorBefore: true, ...lock },
          ],
        },
    ...(grouped
      ? [
          {
            id: "ungroup" as const,
            label: resolve(msg("Remove from group")),
            icon: "ungroup",
            ...lock,
          },
        ]
      : []),
  ];
}

/** Thread actions whose keyboard shortcut runs the same action on the open thread. */
export const THREAD_ACTION_SHORTCUTS: Partial<Record<ThreadActionMenuId, KeybindingCommand>> = {
  popout: "thread.popout",
  settle: "thread.settle",
  unsettle: "thread.settle",
  pin: "thread.pin",
  unpin: "thread.pin",
  "regenerate-title": "thread.regenerateTitle",
  "mark-unread": "thread.toggleRead",
};

function withShortcutDetails(
  items: ReadonlyArray<ContextMenuItem<ThreadActionMenuId>>,
  shortcutLabel: ThreadActionMenuState["shortcutLabel"],
  canToggleUnread: boolean,
): ReadonlyArray<ContextMenuItem<ThreadActionMenuId>> {
  if (!shortcutLabel) return items;
  return items.map((item) => {
    if (item.id === "mark-unread" && !canToggleUnread) return item;
    const command = THREAD_ACTION_SHORTCUTS[item.id];
    const label = command ? shortcutLabel(command) : null;
    return label ? { ...item, detail: label } : item;
  });
}

function snoozeChildren(
  presets: ReadonlyArray<SnoozePreset>,
  resolve: MessageResolver,
): ReadonlyArray<ContextMenuItem<ThreadActionMenuId>> {
  return [
    ...presets.map((preset) => ({
      id: `snooze:${preset.id}` as const,
      label: preset.label,
      detail: preset.whenLabel,
    })),
    {
      id: "snooze:custom" as const,
      label: resolve(msg("Custom…")),
      separatorBefore: presets.length > 0,
    },
  ];
}

/** Thread identifiers first, then workspace details. */
function copyChildren(
  branch: string | null,
  resolve: MessageResolver,
): ReadonlyArray<ContextMenuItem<ThreadActionMenuId>> {
  return [
    { id: "copy-thread-id", label: resolve(msg("Thread ID")), icon: "hash" },
    ...(branch
      ? [
          {
            id: "copy-branch" as const,
            label: resolve(msg({ context: "copy the git branch name" })`Branch`),
            icon: "git-branch",
            separatorBefore: true,
          },
        ]
      : []),
    {
      id: "copy-path",
      label: resolve(msg({ context: "copy the file path" })`Path`),
      icon: "folder",
      separatorBefore: !branch,
    },
  ];
}

/** Without the operate scope, disable what needs it. A submenu is disabled when all its entries are. */
function lockForReadOnly(
  items: ReadonlyArray<ContextMenuItem<ThreadActionMenuId>>,
  canTriage: boolean,
): ReadonlyArray<ContextMenuItem<ThreadActionMenuId>> {
  return items.map((item) => {
    const locked =
      threadActionRequiresOperate(item.id) && !(canTriage && isThreadTriageAction(item.id));
    if (locked) {
      return {
        ...item,
        disabled: true,
        ...(item.children
          ? { children: item.children.map((child) => ({ ...child, disabled: true })) }
          : {}),
      };
    }
    if (!item.children) return item;
    const children = lockForReadOnly(item.children, canTriage);
    return children.every((child) => child.disabled)
      ? { ...item, disabled: true, children }
      : { ...item, children };
  });
}

export function buildThreadActionMenuItems(
  state: ThreadActionMenuState,
  resolve: MessageResolver = mSource,
): ReadonlyArray<ContextMenuItem<ThreadActionMenuId>> {
  const copyTitle = (action: string) => threadCopyActionTitle(action, state.copies, resolve);
  const menuItems: ReadonlyArray<ContextMenuItem<ThreadActionMenuId>> = [
    // The way back leads a popped-out thread's menu.
    ...(state.canPopout && state.isPoppedOut
      ? [
          {
            id: "popout" as const,
            label: resolve(msg("Return to main window")),
            icon: "square-arrow-down-left",
          },
        ]
      : []),
    ...(state.tabs
      ? [{ id: "new-tab" as const, label: resolve(msg("New tab")), icon: "plus" }]
      : []),
    ...(state.split === "open"
      ? [
          {
            id: "open-in-split" as const,
            label: resolve(msg("Open in split view")),
            icon: "columns-2",
          },
        ]
      : state.split === "close"
        ? [
            {
              id: "close-split" as const,
              label: resolve(msg("Close split view")),
              icon: "columns-2",
            },
          ]
        : []),
    ...openThreadCopyActions(state.copies, resolve).map(({ id, title }) => ({
      id,
      label: title,
      icon: "copy",
    })),
    ...(state.canFind
      ? [{ id: "find" as const, label: resolve(msg("Find in thread")), icon: "text-search" }]
      : []),
    ...(state.canPopout && !state.isPoppedOut
      ? [
          {
            id: "popout" as const,
            label: resolve(msg("Pop out into window")),
            icon: "square-arrow-out-up-right",
          },
        ]
      : []),
    ...(state.branch
      ? [
          {
            id: "new-thread-on-branch" as const,
            label: resolve(msg`New thread on ${{ branch: state.branch }}`),
            icon: "message-square-plus",
          },
        ]
      : []),
    ...(state.supports.pinning
      ? [
          state.isPinned
            ? { id: "unpin" as const, label: resolve(msg("Unpin thread")), icon: "pin-off" }
            : { id: "pin" as const, label: resolve(msg("Pin thread")), icon: "pin" },
        ]
      : []),
    ...(state.supports.settlement
      ? [
          state.isSettled
            ? {
                id: "unsettle" as const,
                label: copyTitle("unsettle") ?? resolve(msg("Un-settle thread")),
                icon: "circle-check",
              }
            : {
                id: "settle" as const,
                label: copyTitle("settle") ?? resolve(msg("Settle thread")),
                icon: "circle-check",
              },
        ]
      : []),
    ...(state.supports.snooze
      ? [
          state.isSnoozed
            ? { id: "unsnooze" as const, label: resolve(msg("Wake thread")), icon: "clock" }
            : {
                id: "snooze" as const,
                label: resolve(msg({ context: "verb, snooze the thread" })`Snooze`),
                icon: "clock",
                disabled: !state.canSnoozeNow,
                children: snoozeChildren(state.snoozePresets, resolve),
              },
        ]
      : []),
    ...(state.supports.hiding
      ? [
          state.isHidden
            ? { id: "unhide" as const, label: resolve(msg("Unhide thread")), icon: "eye" }
            : { id: "hide" as const, label: resolve(msg("Hide thread")), icon: "eye-off" },
        ]
      : []),
    ...(state.supports.groups
      ? [
          {
            id: "move-to-group" as const,
            label: resolve(msg("Move to group")),
            icon: "folder",
            children: [
              ...state.groupNames.map((name) => ({
                id: `move-to-group:name:${name}` as const,
                label: name,
                checked: name === state.groupName,
              })),
              {
                id: "move-to-group:new" as const,
                label: resolve(msg("New group…")),
                separatorBefore: state.groupNames.length > 0,
              },
              ...(state.groupName === null
                ? []
                : [
                    {
                      id: "move-to-group:remove" as const,
                      label: resolve(msg("Remove from group")),
                    },
                  ]),
            ],
          },
        ]
      : []),
    ...(state.moveTargets
      ? [
          {
            id: "move-to-project" as const,
            label: resolve(msg("Move to project")),
            icon: "folder-input",
            // Moving detaches the agent, which would end a running turn.
            disabled: state.isRunning || state.moveTargets.length === 0,
            children: state.moveTargets.map((project) => ({
              id: `move-to-project:${project.id}` as const,
              label: project.label,
            })),
          },
        ]
      : []),
    ...(state.grouped !== undefined
      ? buildGroupMenuItems({ grouped: state.grouped, groups: state.groups ?? [] }, resolve)
      : []),
    ...captainMenuItems(state, resolve),
    {
      id: "rename",
      label: resolve(msg("Rename thread")),
      icon: "pencil",
      disabled: state.canRename === false,
      separatorBefore: true,
    },
    ...(state.supports.titleRegeneration
      ? [
          {
            id: "regenerate-title" as const,
            label: state.isRegeneratingTitle
              ? resolve(msg("Regenerating…"))
              : resolve(msg("Regenerate title")),
            icon: "refresh-cw",
            disabled: state.isRegeneratingTitle,
          },
        ]
      : []),
    ...(state.canRestartSession
      ? [
          {
            id: "restart-session" as const,
            label: resolve(msg("Restart agent session")),
            icon: "rotate-ccw",
          },
        ]
      : []),
    ...(state.canShareWithGuest
      ? [{ id: "share-guest" as const, label: resolve(msg("Share with guest")), icon: "user-plus" }]
      : []),
    ...(state.canMoveWorkspace
      ? [
          {
            id: "move-workspace" as const,
            label: resolve(msg("Move to project…")),
            icon: "folder",
            disabled: state.isRunning,
          },
        ]
      : []),
    ...(state.canContinueElsewhere
      ? [
          {
            id: "continue-elsewhere" as const,
            label: resolve(msg("Move to location…")),
            icon: "monitor-up",
            // A move waits for nothing: the server refuses one while a turn runs.
            disabled: state.isRunning,
          },
        ]
      : []),
    ...(state.canTurnIntoProject
      ? [
          {
            id: "turn-into-project" as const,
            label: resolve(msg("Turn into project")),
            icon: "folder-plus",
            disabled: state.isRunning,
          },
        ]
      : []),
    ...(state.hasCompletedRun && !state.isRunning
      ? [{ id: "mark-unread" as const, label: resolve(msg("Mark unread")), icon: "mail-open" }]
      : []),
    ...(state.projectFilter
      ? [
          {
            id: "filter-by-project" as const,
            label: state.projectFilter.isActive
              ? resolve(msg("Show all projects"))
              : resolve(msg`Filter by ${{ project: state.projectFilter.label }}`),
            icon: "folder-tree",
          },
        ]
      : []),
    ...(state.supports.autoSettleOptOut
      ? [
          {
            id: "auto-settle" as const,
            label: resolve(msg("Auto-settle behavior")),
            icon: "timer",
            children: [
              {
                id: "auto-settle:enabled" as const,
                label: resolve(msg("Follow settings")),
                checked: state.autoSettleEnabled,
              },
              {
                id: "auto-settle:disabled" as const,
                label: resolve(msg({ context: "auto-settle never" })`Never`),
                checked: !state.autoSettleEnabled,
              },
            ],
          },
        ]
      : []),
    ...(state.backup
      ? [
          {
            id: "backup" as const,
            label: resolve(msg("Backup behavior")),
            icon: "database-backup",
            children: [
              ...threadBackupBehaviorOptions(state.backup.behavior, resolve).map(
                ({ value, label, checked }) => ({
                  id: `backup:${value ?? "follow"}` as const,
                  label,
                  checked,
                }),
              ),
              {
                id: "backup:now" as const,
                label: resolve(msg("Back up now")),
                disabled: state.backup.stored,
                separatorBefore: true,
              },
              { id: "backup:versions" as const, label: resolve(msg("Earlier versions…")) },
            ],
          },
        ]
      : []),
    ...(state.subscriptionLimit
      ? [
          {
            id: "subscription-limit" as const,
            label: resolve(msg("Stop at subscription limit")),
            icon: "gauge",
            children: [
              ...(state.subscriptionLimit.enforcedByApp
                ? [
                    {
                      id: "subscription-limit" as const,
                      label: resolve(msg("On for all threads in Settings")),
                      header: true,
                    },
                  ]
                : []),
              {
                id: "subscription-limit:on" as const,
                label: resolve(msg({ context: "setting state, turned on" })`On`),
                checked: state.subscriptionLimit.enabled,
              },
              {
                id: "subscription-limit:off" as const,
                label: resolve(msg({ context: "setting state, turned off" })`Off`),
                checked: !state.subscriptionLimit.enabled,
              },
            ],
          },
        ]
      : []),
    {
      id: "copy-thread",
      label: resolve(msg("Copy link")),
      icon: "message-square",
      separatorBefore: true,
    },
    {
      id: "copy",
      label: resolve(msg({ context: "submenu of other things to copy" })`Copy other`),
      icon: "copy",
      children: copyChildren(state.branch, resolve),
    },
    { id: "export-transcript", label: resolve(msg("Export transcript…")), icon: "download" },
    {
      id: "link",
      label: resolve(msg({ context: "submenu of things to link to the thread" })`Link`),
      icon: "link",
      children: [
        { id: "link-linear-issue", label: resolve(msg("Linear issue…")), icon: "linear" },
        ...(state.canLinkGitHubIssue
          ? [
              {
                id: "link-github-issue" as const,
                label: resolve(msg("GitHub issue…")),
                icon: "github",
              },
            ]
          : []),
        ...(state.integrations?.slack
          ? [
              {
                id: "link-slack-thread" as const,
                label: resolve(msg("Slack thread…")),
                icon: "slack",
              },
            ]
          : []),
        ...(state.integrations?.discord
          ? [
              {
                id: "link-discord-thread" as const,
                label: resolve(msg("Discord thread…")),
                icon: "discord",
              },
            ]
          : []),
        ...(state.integrations?.notion
          ? [
              {
                id: "link-notion-page" as const,
                label: resolve(msg("Notion page…")),
                icon: "notion",
              },
            ]
          : []),
        ...(state.integrations?.google
          ? [
              {
                id: "link-google-file" as const,
                label: resolve(msg("Google page…")),
                icon: "google",
              },
            ]
          : []),
        ...(state.integrations?.granola
          ? [
              {
                id: "link-granola-note" as const,
                label: resolve(msg("Granola note…")),
                icon: "granola",
              },
            ]
          : []),
      ],
    },
    { id: "project-settings", label: resolve(msg("Project settings")), icon: "settings" },
    ...(state.tabs?.canClose
      ? [
          {
            id: "close-tab" as const,
            label: resolve(msg("Close tab")),
            icon: "x",
            disabled: state.isRunning,
            separatorBefore: true,
          },
        ]
      : []),
    {
      id: "archive",
      label: copyTitle("archive") ?? resolve(msg("Archive thread")),
      icon: "archive",
      disabled: state.isRunning,
      separatorBefore: !state.tabs?.canClose,
    },
    {
      id: "delete",
      label: copyTitle("delete") ?? resolve(msg({ context: "verb, delete the thread" })`Delete`),
      destructive: true,
      icon: "trash",
    },
  ];
  const items = withShortcutDetails(
    menuItems,
    state.shortcutLabel,
    state.canToggleUnread !== false,
  );
  return state.canOperate ? items : lockForReadOnly(items, state.canTriage === true);
}

/**
 * Every sidebar group, sorted for menus: the saved groups, plus any name a thread is in that was
 * never saved (an agent can move a thread into a new name).
 */
export function collectThreadGroupNames(
  threads: Iterable<{ readonly groupName?: string | null }>,
  savedGroupNames: Iterable<string> = [],
): string[] {
  const names = new Set<string>(savedGroupNames);
  for (const thread of threads) if (thread.groupName) names.add(thread.groupName);
  return [...names].toSorted((left, right) => left.localeCompare(right));
}

/**
 * What a Move to group pick does: move into a named group, leave the current one (null), or ask
 * for a new group's name first. Undefined for any other menu id.
 */
export function resolveThreadGroupMenuPick(
  id: ThreadActionMenuId,
): { readonly groupName: string | null } | "new" | undefined {
  if (id === "move-to-group:new") return "new";
  if (id === "move-to-group:remove") return { groupName: null };
  const prefix = "move-to-group:name:";
  return id.startsWith(prefix) ? { groupName: id.slice(prefix.length) } : undefined;
}

/** The destination project id of a Move to project pick, or undefined for any other menu id. */
export function resolveThreadProjectMenuPick(id: ThreadActionMenuId): string | undefined {
  const prefix = "move-to-project:";
  return id.startsWith(prefix) ? id.slice(prefix.length) : undefined;
}

/** Joins groups of items with a separator before each group after the first non-empty one. */
export function joinMenuGroups<T extends string>(
  groups: ReadonlyArray<ReadonlyArray<ContextMenuItem<T>>>,
): ReadonlyArray<ContextMenuItem<T>> {
  return groups
    .filter((group) => group.length > 0)
    .flatMap((group, index) =>
      group.map((item, itemIndex) =>
        index > 0 && itemIndex === 0 ? { ...item, separatorBefore: true } : item,
      ),
    );
}
