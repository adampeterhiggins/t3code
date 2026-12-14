import type { Msg } from "gt-react-native";
import {
  adjacentGroupMembers,
  groupRowsEqual,
  type ThreadGroupRow,
} from "@t3tools/client-runtime/state/thread-groups";
import { msg, plural, part as gtPart } from "gt-react-native";
import {
  canSnooze,
  effectiveSnoozed,
  pickSnoozePreset,
  resolveSnoozePresets,
  snoozeWakeLabel,
  type SnoozePreset,
} from "@t3tools/client-runtime/state/thread-settled";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  filterSearchableThreads,
  threadSearchMatchKey,
} from "@t3tools/client-runtime/state/thread-search";
import { threadPullRequestSearchTerms } from "@t3tools/client-runtime/thread-pull-requests";
import { foldSearchQuery } from "@t3tools/shared/paletteSearch";
import {
  buildProjectFolderSections,
  createMemoizedSettledThreadSorter,
  deriveThreadListShelves,
  filterVisibleThreadListThreads,
  layoutThreadGroupSection,
  layoutThreadListV2RowMenuActions,
  partitionThreadList,
  threadGroupHeadingsEqual,
  withThreadGroupHeadings,
  type ThreadListSection,
  type ThreadListV2GroupHeading,
  type ThreadListV2GroupHeadingPlacement,
  type ThreadListV2GroupListItem,
  projectFolderListItemsAreEqual,
  resolveThreadListSection,
  searchThreadList,
  spliceProjectFolderListItems,
  THREAD_LIST_SETTLED_PAGE_COUNT,
  type ThreadListV2ProjectFolder,
  type ThreadListV2ProjectFolderListItem,
  type ThreadListV2ProjectFolderMoreListItem,
  type ThreadListV2ProjectFolders,
  type ThreadListV2Variant,
} from "@t3tools/client-runtime/state/thread-list";
import { resolveThreadListV2WokeAt } from "@t3tools/client-runtime/state/thread-list-v2";
import {
  hasUnseenCompletion,
  resolveThreadListRowStatus,
  resolveThreadListStatus,
  type ThreadListStatus,
} from "@t3tools/client-runtime/state/thread-status";
import {
  sortActiveThreadsByOrderKey,
  resolveSettledThreadTimestamp,
  resolveThreadActivityTimestamp,
  sortPinnedThreadsByOrderKey,
} from "@t3tools/client-runtime/state/thread-sort";
import type { EnvironmentId, ProjectIconOverride, ProjectId } from "@t3tools/contracts";
import type { SnoozePresetSetting } from "@t3tools/contracts/settings";

import type { ThreadMoveAvailability } from "./threadOrder";

import { relativeTime } from "../../lib/time";
import type { PendingNewTask } from "../../state/use-pending-new-tasks";
import { m, type MessageResolver } from "../../i18n/messages";

import {
  applyPendingThreadOrder,
  reconcilePendingThreadOrder,
  type PendingThreadOrder,
} from "./threadOrder";

export {
  nextSnoozeWakeAfter,
  resolveThreadListV2ProviderStack,
  resolveThreadListV2SnoozeGateExpiryMs,
  resolveThreadListV2WokeAt,
  THREAD_LIST_V2_SETTLED_INITIAL_COUNT,
  THREAD_LIST_V2_SETTLED_PAGE_COUNT,
  threadListInboxReturns,
  threadListV2LayoutTime,
} from "@t3tools/client-runtime/state/thread-list-v2";

export type ThreadListV2Status = ThreadListStatus;
export type ThreadListV2SwipeAction =
  | "archive"
  | "settle"
  | "unsettle"
  | "snooze"
  | "unsnooze"
  | "unhide";

/**
 * Presets for a row's snooze menu, read at the list's minute instead of the
 * clock: the compiler keys a row's memo on its inputs, so a clock read inside
 * it would keep the times from the row's first render.
 */
export function resolveThreadListV2SnoozePresets(
  input: {
    readonly secondary: "snooze" | null;
    readonly now: string;
    readonly presets: ReadonlyArray<SnoozePresetSetting> | undefined;
  },
  resolve: MessageResolver = m,
): ReadonlyArray<SnoozePreset> {
  return input.secondary === "snooze"
    ? resolveSnoozePresets(new Date(input.now), presetOptions(input.presets), resolve)
    : [];
}

export function resolveThreadListV2SnoozePresetsByEnvironment(
  presetsByEnvironment: ReadonlyMap<EnvironmentId, ReadonlyArray<SnoozePresetSetting> | undefined>,
  now: string,
  resolve: MessageResolver,
  // Keep the memo keyed to the catalog even if its resolver retains its identity.
  _locale: string,
): ReadonlyMap<EnvironmentId, ReadonlyArray<SnoozePreset>> {
  const bySettings = new Map<
    ReadonlyArray<SnoozePresetSetting> | undefined,
    ReadonlyArray<SnoozePreset>
  >();
  const date = new Date(now);
  return new Map(
    Array.from(presetsByEnvironment, ([environmentId, settings]) => {
      let presets = bySettings.get(settings);
      if (!presets) {
        presets = resolveSnoozePresets(date, presetOptions(settings), resolve);
        bySettings.set(settings, presets);
      }
      return [environmentId, presets];
    }),
  );
}

function presetOptions(presets: ReadonlyArray<SnoozePresetSetting> | undefined) {
  return presets ? { presets } : {};
}

export function resolveThreadListV2SnoozeMenuSelection(input: {
  readonly event: string;
  readonly displayedPresets: ReadonlyArray<SnoozePreset>;
  readonly now: Date;
  readonly presets: ReadonlyArray<SnoozePresetSetting> | undefined;
}):
  | { readonly _tag: "selected"; readonly preset: SnoozePreset }
  | { readonly _tag: "expired" }
  | { readonly _tag: "not-snooze" } {
  if (!input.event.startsWith("snooze:")) return { _tag: "not-snooze" };
  const preset = pickSnoozePreset({
    shown: input.displayedPresets,
    id: input.event.slice("snooze:".length),
    now: input.now,
    ...presetOptions(input.presets),
    resolve: m,
  });
  return preset ? { _tag: "selected", preset } : { _tag: "expired" };
}

export function resolveThreadListV2SwipeActions(input: {
  readonly variant: ThreadListV2Variant;
  readonly settlementSupported: boolean;
  readonly snoozeSupported: boolean;
  readonly snoozable: boolean;
  readonly snoozed?: boolean;
  /** Row is on the Hidden page. */
  readonly hidden?: boolean;
}): {
  readonly primary: Exclude<ThreadListV2SwipeAction, "snooze">;
  readonly secondary: "snooze" | null;
} {
  if (input.hidden === true) {
    return { primary: "unhide", secondary: null };
  }
  if (input.snoozed === true) {
    return { primary: "unsnooze", secondary: null };
  }
  const primary = input.settlementSupported
    ? input.variant === "slim"
      ? "unsettle"
      : "settle"
    : "archive";
  return {
    primary,
    secondary: input.snoozeSupported && input.snoozable ? "snooze" : null,
  };
}

export { layoutThreadListV2RowMenuActions };

export { hasUnseenCompletion as threadHasUnseenCompletion };

export const resolveThreadListV2Status = resolveThreadListStatus;

export function threadListV2ShowMoreAccessibilityLabel(
  hiddenCount: number,
  resolve: MessageResolver = m,
): string {
  const count = Math.min(hiddenCount, THREAD_LIST_SETTLED_PAGE_COUNT);
  return resolve(
    msg`${plural(
      { count },
      {
        one: gtPart`Show ${{ count }} more settled thread`,
        other: gtPart`Show ${{ count }} more settled threads`,
      },
    )}`,
  );
}

export function threadListV2RowAccessibilityLabel(
  input: {
    readonly title: string;
    readonly tabGroupName?: string | null;
    readonly draftCount?: number;
    readonly variant: ThreadListV2Variant;
    readonly woke: boolean;
    readonly statusLabel: string | undefined;
    readonly timeLabel: string;
    readonly snoozeWakeLabel: string | undefined;
    readonly providerNameLabel: string | null;
    readonly hasQueuedMessages: boolean;
    readonly regeneratingTitle: boolean;
  },
  resolve: MessageResolver = m,
): string {
  // Mirrors the row's meta line: a card shows Woke, else its status, else the time.
  const meta =
    input.variant === "slim"
      ? (input.snoozeWakeLabel ?? input.timeLabel)
      : input.woke
        ? resolve(msg({ context: "thread came back from snooze" })`Woke`)
        : (input.statusLabel ?? input.timeLabel);
  // Leaves out empty parts, such as a ready row's time label while its Done is hidden.
  return [
    input.tabGroupName ?? input.title,
    meta,
    input.providerNameLabel,
    input.hasQueuedMessages ? resolve(msg("messages queued to send")) : null,
    input.regeneratingTitle ? resolve(msg("regenerating title")) : null,
    input.draftCount
      ? resolve(
          msg`${plural({ count: input.draftCount }, { one: gtPart`${{ count: input.draftCount }} draft`, other: gtPart`${{ count: input.draftCount }} drafts` })}`,
        )
      : null,
  ]
    .filter(Boolean)
    .join(", ");
}

export const resolveThreadListV2RowStatus = resolveThreadListRowStatus;

export function getThreadListV2OrderedSection(input: {
  readonly threads: readonly EnvironmentThreadShell[];
  readonly section: "pinned" | "active";
  readonly pendingOrder?: PendingThreadOrder | null;
  readonly now: string;
  readonly delegatedUnderParent?: ReadonlySet<string>;
  readonly settlementEnvironmentIds?: ReadonlySet<EnvironmentId>;
  readonly snoozeEnvironmentIds?: ReadonlySet<EnvironmentId>;
  readonly hidingEnvironmentIds?: ReadonlySet<EnvironmentId>;
  readonly groupEnvironmentIds?: ReadonlySet<EnvironmentId>;
  readonly groupsShownInThreads?: ReadonlySet<string>;
  readonly groupsHidingSettled?: ReadonlySet<string>;
  readonly automationsHidingSettledEnvironmentIds?: ReadonlySet<EnvironmentId>;
  readonly queuedThreadKeys?: ReadonlySet<string>;
}): EnvironmentThreadShell[] {
  const queuedThreadKeys = input.queuedThreadKeys?.size ? input.queuedThreadKeys : undefined;
  const visible = filterVisibleThreadListThreads(input.threads, {
    delegatedUnderParent: input.delegatedUnderParent,
  });
  const threads = visible.filter((thread) => {
    if (isThreadListV2Hidden(thread, input.hidingEnvironmentIds)) return false;
    if (isThreadListV2Grouped(thread, input)) return false;
    const snoozed =
      (input.snoozeEnvironmentIds?.has(thread.environmentId) ?? true) &&
      effectiveSnoozed(thread, { now: input.now });
    const settled =
      (input.settlementEnvironmentIds?.has(thread.environmentId) ?? true) &&
      thread.settledOverride === "settled" &&
      queuedThreadKeys?.has(`${thread.environmentId}:${thread.id}`) !== true;
    return (
      resolveThreadListSection({ snoozed, settled, pinned: thread.pinnedAt != null }) ===
      input.section
    );
  });
  const ordered =
    input.section === "pinned"
      ? sortPinnedThreadsByOrderKey(threads)
      : sortActiveThreadsByOrderKey(threads, undefined, visible);
  const pending =
    input.pendingOrder?.section === input.section
      ? reconcilePendingThreadOrder(input.pendingOrder, ordered)
      : null;
  // Moves plan against the visible order, which keeps group members together.
  return [
    ...adjacentGroupMembers(
      applyPendingThreadOrder(ordered, input.section, pending),
      input.section !== "pinned",
    ),
  ];
}

/** Filter-menu pages. Threads covers the pinned, active and working groups;
    each custom thread group is its own `group:<name>` page. Mirrors the web
    sidebar picker. */
export type ThreadListPage =
  | "threads"
  | "automations"
  | "snoozed"
  | "hidden"
  | "settled"
  | `group:${string}`;
export const DEFAULT_THREAD_LIST_PAGES: ReadonlyArray<ThreadListPage> = ["threads", "automations"];

export function threadListGroupPage(groupName: string): ThreadListPage {
  return `group:${groupName}`;
}

const BUILTIN_PAGE_LABEL: Record<string, string | Msg> = {
  threads: msg({ context: "thread list page" })`Threads`,
  automations: msg({ context: "thread list page" })`Automations`,
  snoozed: msg({ context: "thread list page" })`Snoozed`,
  hidden: msg({ context: "thread list page" })`Hidden`,
  settled: msg({ context: "thread list page" })`Settled`,
};

/** Menu title for a page. Native menus cannot draw a group's icon or accent,
    so an emoji icon is prefixed as text and other icons are left out. */
export function threadListPageLabel(
  page: ThreadListPage,
  groups?: Readonly<Record<string, { readonly icon?: ProjectIconOverride | null }>>,
  resolve: MessageResolver = m,
): string {
  if (!page.startsWith("group:")) return resolve(BUILTIN_PAGE_LABEL[page]!);
  const name = page.slice("group:".length);
  const icon = groups?.[name]?.icon;
  return icon?.kind === "emoji" ? `${icon.emoji} ${name}` : name;
}

/** Picker and render order: Threads, groups (alphabetical), Automations, Snoozed, Hidden,
    Settled. Hidden is offered only once an environment supports hiding. */
export function availableThreadListPages(input: {
  readonly hidingSupported: boolean;
  readonly groupNames: ReadonlyArray<string>;
}): ReadonlyArray<ThreadListPage> {
  return [
    "threads",
    ...input.groupNames.map(threadListGroupPage),
    "automations",
    "snoozed",
    ...(input.hidingSupported ? (["hidden"] as const) : []),
    "settled",
  ];
}

/** Picked pages that still exist, in render order. A group whose last thread
    left drops out silently; an emptied selection falls back to Threads. */
export function resolveThreadListPages(
  pages: ReadonlyArray<ThreadListPage>,
  available: ReadonlyArray<ThreadListPage>,
): ReadonlyArray<ThreadListPage> {
  const resolved = available.filter((page) => pages.includes(page));
  return resolved.length === pages.length && resolved.every((page, index) => page === pages[index])
    ? pages
    : resolved.length > 0
      ? resolved
      : DEFAULT_THREAD_LIST_PAGES;
}

/** Multi-select toggle; deselecting the last page is ignored. */
export function toggleThreadListPage(
  pages: ReadonlyArray<ThreadListPage>,
  page: ThreadListPage,
  available: ReadonlyArray<ThreadListPage>,
): ReadonlyArray<ThreadListPage> {
  if (pages.includes(page)) {
    return pages.length === 1 ? pages : pages.filter((candidate) => candidate !== page);
  }
  return available.filter((candidate) => candidate === page || pages.includes(candidate));
}

export function isDefaultThreadListPages(pages: ReadonlyArray<ThreadListPage>): boolean {
  return (
    pages.length === DEFAULT_THREAD_LIST_PAGES.length &&
    DEFAULT_THREAD_LIST_PAGES.every((page, index) => pages[index] === page)
  );
}

/** Every group, alphabetical: the registered ones (even empty) plus any name
    a thread carries on an environment that understands thread.group.set,
    since agents may move threads into unregistered names. */
export function collectThreadGroupNames(
  threads: ReadonlyArray<
    Pick<EnvironmentThreadShell, "environmentId" | "groupName" | "archivedAt">
  >,
  groupEnvironmentIds: ReadonlySet<EnvironmentId>,
  registeredNames: Iterable<string> = [],
): ReadonlyArray<string> {
  const names = new Set<string>(registeredNames);
  for (const thread of threads) {
    const groupName = threadListV2GroupName(thread, groupEnvironmentIds);
    if (thread.archivedAt === null && groupName !== null) names.add(groupName);
  }
  return [...names].sort((left, right) => left.localeCompare(right));
}

/** Hidden threads leave every other group (and arrangement) and show only
    under the Hidden page. Only environments that understand
    thread.hidden.set count; absent = no gating. */
function isThreadListV2Hidden(
  thread: Pick<EnvironmentThreadShell, "environmentId" | "hiddenAt">,
  hidingEnvironmentIds: ReadonlySet<EnvironmentId> | undefined,
): boolean {
  return thread.hiddenAt != null && (hidingEnvironmentIds?.has(thread.environmentId) ?? true);
}

/** The group a thread is in. Same gating contract as hiding. */
function threadListV2GroupName(
  thread: Pick<EnvironmentThreadShell, "environmentId" | "groupName">,
  groupEnvironmentIds: ReadonlySet<EnvironmentId> | undefined,
): string | null {
  return thread.groupName != null && (groupEnvironmentIds?.has(thread.environmentId) ?? true)
    ? thread.groupName
    : null;
}

/** Grouped threads leave the Threads, Snoozed and Settled pages for their
    group's page (hidden still wins), unless the group is shown in Threads.
    A group that hides settled threads leaves those on Settled. */
function isThreadListV2Grouped(
  thread: EnvironmentThreadShell,
  input: ThreadListV2Classification,
): boolean {
  const groupName = threadListV2GroupName(thread, input.groupEnvironmentIds);
  if (groupName === null || settledThreadLeavesGroup(thread, input)) return false;
  return input.groupsShownInThreads?.has(groupName) !== true;
}

/** The thread would be listed on Settled if its group did not take it. */
function isThreadListV2SettledListing(
  thread: EnvironmentThreadShell,
  input: ThreadListV2Classification,
): boolean {
  if (isThreadListV2Hidden(thread, input.hidingEnvironmentIds)) return false;
  if (
    thread.scheduledTaskId != null &&
    input.automationsHidingSettledEnvironmentIds?.has(thread.environmentId) !== true
  ) {
    return false;
  }
  if (
    (input.snoozeEnvironmentIds?.has(thread.environmentId) ?? true) &&
    effectiveSnoozed(thread, { now: input.now })
  ) {
    return false;
  }
  return (
    (input.settlementEnvironmentIds?.has(thread.environmentId) ?? true) &&
    thread.settledOverride === "settled" &&
    input.queuedThreadKeys?.has(`${thread.environmentId}:${thread.id}`) !== true
  );
}

function settledThreadLeavesGroup(
  thread: EnvironmentThreadShell,
  input: ThreadListV2Classification,
): boolean {
  const groupName = threadListV2GroupName(thread, input.groupEnvironmentIds);
  return (
    groupName !== null &&
    input.groupsHidingSettled?.has(groupName) === true &&
    isThreadListV2SettledListing(thread, input)
  );
}

/** Whether a thread matches the list's search: by title, tab group, linked pull request, or a
    server message match (`matchedThreadKeys`). `query` is trimmed and lowercased; empty matches
    everything. */
export function threadListV2MatchesSearch(
  thread: EnvironmentThreadShell,
  query: string,
  matchedThreadKeys: ReadonlySet<string> | undefined,
): boolean {
  return (
    query.length === 0 ||
    thread.title.toLocaleLowerCase().includes(query) ||
    thread.tabGroupName?.toLocaleLowerCase().includes(query) === true ||
    threadPullRequestSearchTerms(thread).some((term) => term.toLocaleLowerCase().includes(query)) ||
    matchedThreadKeys?.has(
      threadSearchMatchKey({ environmentId: thread.environmentId, threadId: thread.id }),
    ) === true
  );
}

type ThreadListV2Classification = Pick<
  Parameters<typeof buildThreadListV2Items>[0],
  | "now"
  | "settlementEnvironmentIds"
  | "snoozeEnvironmentIds"
  | "hidingEnvironmentIds"
  | "groupEnvironmentIds"
  | "groupsShownInThreads"
  | "groupsHidingSettled"
  | "automationsHidingSettledEnvironmentIds"
  | "queuedThreadKeys"
>;

/** The Show pages a thread is listed under: its own page, plus its group's when the group is
    shown in Threads (a hidden thread stays on Hidden alone). */
export function threadListV2Pages(
  thread: EnvironmentThreadShell,
  input: ThreadListV2Classification,
): ReadonlyArray<ThreadListPage> {
  const page = threadListV2Page(thread, input);
  const groupName = threadListV2GroupName(thread, input.groupEnvironmentIds);
  return groupName === null ||
    page === "hidden" ||
    page.startsWith("group:") ||
    settledThreadLeavesGroup(thread, input)
    ? [page]
    : [page, threadListGroupPage(groupName)];
}

/** The page a thread is sorted into by the same rules as buildThreadListV2Items: hidden, then
    its group unless that is shown in Threads, then Automations for a scheduled task's thread,
    then snoozed, then settled, else live threads. */
function threadListV2Page(
  thread: EnvironmentThreadShell,
  input: ThreadListV2Classification,
): ThreadListPage {
  if (isThreadListV2Hidden(thread, input.hidingEnvironmentIds)) return "hidden";
  if (isThreadListV2Grouped(thread, input)) {
    return threadListGroupPage(thread.groupName!);
  }
  if (thread.scheduledTaskId != null && !isThreadListV2SettledListing(thread, input)) {
    return "automations";
  }
  if (
    (input.snoozeEnvironmentIds?.has(thread.environmentId) ?? true) &&
    effectiveSnoozed(thread, { now: input.now })
  ) {
    return "snoozed";
  }
  return (input.settlementEnvironmentIds?.has(thread.environmentId) ?? true) &&
    thread.settledOverride === "settled" &&
    input.queuedThreadKeys?.has(`${thread.environmentId}:${thread.id}`) !== true
    ? "settled"
    : "threads";
}

export interface ThreadListV2Item {
  readonly outline?: ThreadGroupRow | undefined;
  /** The last row its group's heading lists. */
  readonly groupEnd?: boolean;
  /** Its group holds the selected thread. */
  readonly groupActive?: boolean;
  readonly thread: EnvironmentThreadShell;
  readonly variant: ThreadListV2Variant;
  readonly snoozed: boolean;
  readonly pinned: boolean;
  /** Hidden-page row: offers Unhide. */
  readonly hidden: boolean;
  /** Group-section row: never part of an arrangeable section. */
  readonly grouped: boolean;
  readonly wokeAt: string | null;
  readonly isLast: boolean;
}

export interface ThreadListV2GroupSection {
  readonly name: string;
  readonly headerIndex: number;
  /** Rows in the section; zero draws the title with an Empty line. */
  readonly count: number;
}

export interface ThreadListV2Layout {
  readonly items: ThreadListV2Item[];
  readonly projectFolders?: ReadonlyArray<ThreadListV2ProjectFolder> | null;
  readonly hiddenSettledCount: number;
  /** The settled rows the shelf may list, before its visible limit. */
  readonly listedSettledThreads: ReadonlyArray<EnvironmentThreadShell>;
  readonly workingCount: number;
  readonly workingShelfHeaderIndex: number | null;
  readonly snoozedCount: number;
  readonly snoozedShelfHeaderIndex: number | null;
  readonly settledCount: number;
  readonly settledShelfHeaderIndex: number | null;
  /** Index in `items` where the Automations section title belongs, when it has rows. */
  readonly automationsSectionHeaderIndex: number | null;
  /** Hidden threads shown (only when the Hidden page is picked). */
  readonly hiddenCount: number;
  /** Index in `items` where the Hidden section title belongs. */
  readonly hiddenSectionHeaderIndex: number | null;
  /** Picked group sections with rows, in render order, each with the index
      in `items` where its title belongs. */
  readonly groupSections: ReadonlyArray<ThreadListV2GroupSection>;
  /** Soonest wake time among snoozed threads, or null. Callers arm
      a timeout at this boundary so the list re-partitions the moment a
      snooze expires instead of on the next minute tick. */
  readonly nextSnoozeWakeAt: string | null;
  /** Threads listed only because their messages match the search. */
  readonly contentOnlyThreadKeys: ReadonlySet<string>;
  /** In list order. */
  readonly groupHeadings?: ReadonlyArray<ThreadListV2GroupHeadingPlacement>;
}

export interface ThreadListV2ThreadListItem {
  readonly type: "v2-thread";
  readonly key: string;
  readonly item: ThreadListV2Item;
  readonly snoozeWakeLabelText: string | undefined;
  readonly timeLabel: string;
  readonly snoozePresetMinute: string | undefined;
  readonly showTrailingDivider: boolean;
  /** Include queued state in item equality; outbox writes do not update thread shells. */
  readonly hasQueuedMessages: boolean;
  /** Server-side message drafts, carried like the queue flag for the same reason. */
  readonly draftCount: number;
  readonly reorderSupported: boolean;
  readonly canMoveUp: boolean;
  readonly canMoveDown: boolean;
}

export interface ThreadListV2PendingListItem {
  readonly type: "v2-pending";
  readonly key: string;
  readonly pendingTask: PendingNewTask;
  readonly showPendingDivider: boolean;
  readonly showTrailingDivider: boolean;
}

export interface ThreadListV2WorkingShelfListItem {
  readonly type: "v2-working-shelf";
  readonly key: "v2-working-shelf";
  readonly count: number;
  readonly expanded: boolean;
  readonly disabled: boolean;
}

export interface ThreadListV2SnoozedShelfListItem {
  readonly type: "v2-snoozed-shelf";
  readonly key: "v2-snoozed-shelf";
  readonly count: number;
  readonly expanded: boolean;
  /** Include disabled state in item equality; recycled cells ignore render-closure updates. */
  readonly disabled: boolean;
}

export interface ThreadListV2SettledShelfListItem {
  readonly type: "v2-settled-shelf";
  readonly key: "v2-settled-shelf";
  readonly count: number;
  readonly expanded: boolean;
  readonly disabled: boolean;
}

export interface ThreadListV2GroupSectionListItem {
  readonly type: "v2-group-section";
  readonly key: string;
  readonly name: string;
  readonly empty: boolean;
}

export interface ThreadListV2HiddenSectionListItem {
  readonly type: "v2-hidden-section";
  readonly key: "v2-hidden-section";
}

export interface ThreadListV2AutomationsSectionListItem {
  readonly type: "v2-automations-section";
  readonly key: "v2-automations-section";
}

export type ThreadListV2ListItem =
  | ThreadListV2ThreadListItem
  | ThreadListV2GroupListItem
  | ThreadListV2PendingListItem
  | ThreadListV2ProjectFolderListItem
  | ThreadListV2ProjectFolderMoreListItem
  | ThreadListV2WorkingShelfListItem
  | ThreadListV2GroupSectionListItem
  | ThreadListV2AutomationsSectionListItem
  | ThreadListV2SnoozedShelfListItem
  | ThreadListV2HiddenSectionListItem
  | ThreadListV2SettledShelfListItem;

export function isThreadListV2ListItem(value: {
  readonly type: string;
}): value is ThreadListV2ListItem {
  return (
    value.type === "v2-thread" ||
    value.type === "v2-group" ||
    value.type === "v2-pending" ||
    value.type === "v2-project-folder" ||
    value.type === "v2-project-folder-more" ||
    value.type === "v2-working-shelf" ||
    value.type === "v2-snoozed-shelf" ||
    value.type === "v2-group-section" ||
    value.type === "v2-automations-section" ||
    value.type === "v2-hidden-section" ||
    value.type === "v2-settled-shelf"
  );
}

/** Compare rebuilt items by content so minute ticks and partition runs do not re-render every mounted row. */
export function threadListV2ListItemsAreEqual(
  previous: ThreadListV2ListItem,
  item: ThreadListV2ListItem,
): boolean {
  switch (item.type) {
    case "v2-thread":
      return (
        previous.type === "v2-thread" &&
        previous.key === item.key &&
        previous.item.thread === item.item.thread &&
        groupRowsEqual(previous.item.outline, item.item.outline) &&
        previous.item.groupEnd === item.item.groupEnd &&
        previous.item.groupActive === item.item.groupActive &&
        previous.item.variant === item.item.variant &&
        previous.item.snoozed === item.item.snoozed &&
        previous.item.pinned === item.item.pinned &&
        previous.item.hidden === item.item.hidden &&
        previous.item.grouped === item.item.grouped &&
        previous.item.wokeAt === item.item.wokeAt &&
        previous.snoozeWakeLabelText === item.snoozeWakeLabelText &&
        previous.timeLabel === item.timeLabel &&
        previous.snoozePresetMinute === item.snoozePresetMinute &&
        previous.showTrailingDivider === item.showTrailingDivider &&
        previous.hasQueuedMessages === item.hasQueuedMessages &&
        previous.draftCount === item.draftCount &&
        previous.reorderSupported === item.reorderSupported &&
        previous.canMoveUp === item.canMoveUp &&
        previous.canMoveDown === item.canMoveDown
      );
    case "v2-group":
      return (
        previous.type === "v2-group" &&
        previous.sharedWakeLabelText === item.sharedWakeLabelText &&
        threadGroupHeadingsEqual(previous.heading, item.heading)
      );
    case "v2-pending":
      return (
        previous.type === "v2-pending" &&
        previous.key === item.key &&
        previous.pendingTask === item.pendingTask &&
        previous.showPendingDivider === item.showPendingDivider &&
        previous.showTrailingDivider === item.showTrailingDivider
      );
    case "v2-project-folder":
    case "v2-project-folder-more":
      return projectFolderListItemsAreEqual(previous, item);
    case "v2-working-shelf":
      return (
        previous.type === "v2-working-shelf" &&
        previous.count === item.count &&
        previous.expanded === item.expanded &&
        previous.disabled === item.disabled
      );
    case "v2-snoozed-shelf":
      return (
        previous.type === "v2-snoozed-shelf" &&
        previous.count === item.count &&
        previous.expanded === item.expanded &&
        previous.disabled === item.disabled
      );
    case "v2-group-section":
      return (
        previous.type === "v2-group-section" &&
        previous.name === item.name &&
        previous.empty === item.empty
      );
    case "v2-automations-section":
      return previous.type === "v2-automations-section";
    case "v2-hidden-section":
      return previous.type === "v2-hidden-section";
    case "v2-settled-shelf":
      return (
        previous.type === "v2-settled-shelf" &&
        previous.count === item.count &&
        previous.expanded === item.expanded &&
        previous.disabled === item.disabled
      );
  }
}

function resolveThreadListV2ItemTimeLabel(
  item: ThreadListV2Item,
  showSnoozeWakeLabel: boolean,
  resolve: MessageResolver,
): string {
  const { thread, variant, snoozed } = item;
  if (showSnoozeWakeLabel) return "";
  if (
    variant !== "slim" &&
    (resolveThreadListV2RowStatus(thread) !== "ready" ||
      item.wokeAt !== null ||
      hasUnseenCompletion(thread))
  )
    return "";
  const settledTimestamp =
    variant === "slim" && !snoozed ? resolveSettledThreadTimestamp(thread) : null;
  return relativeTime(
    settledTimestamp ?? resolveThreadActivityTimestamp(thread) ?? thread.createdAt,
    undefined,
    resolve,
  );
}

/**
 * Builds the shared mobile order: active → pending → working shelf (beta) →
 * groups → automations → snoozed → hidden → settled. Pending tasks are waiting rather than
 * asking, and busy or parked work remains reachable without competing with
 * either the inbox or settled history.
 */
export function buildThreadListV2ListItems(input: {
  readonly items: ReadonlyArray<ThreadListV2Item>;
  readonly pendingTasks: ReadonlyArray<PendingNewTask>;
  readonly projectFolders?: ThreadListV2Layout["projectFolders"];
  readonly workingCount?: number;
  readonly workingShelfExpanded?: boolean;
  readonly workingShelfHeaderIndex?: number | null;
  readonly snoozedCount?: number;
  readonly snoozedShelfExpanded?: boolean;
  readonly snoozedShelfHeaderIndex?: number | null;
  readonly settledCount?: number;
  readonly settledShelfExpanded?: boolean;
  readonly settledShelfHeaderIndex?: number | null;
  readonly hiddenSectionHeaderIndex?: number | null;
  readonly automationsSectionHeaderIndex?: number | null;
  readonly groupSections?: ReadonlyArray<ThreadListV2GroupSection>;
  readonly snoozeLabelNow?: string;
  readonly snoozeEnvironmentIds?: ReadonlySet<EnvironmentId>;
  readonly pinReorderEnvironmentIds?: ReadonlySet<EnvironmentId>;
  readonly activeReorderEnvironmentIds?: ReadonlySet<EnvironmentId>;
  readonly workingShelfEnabled?: boolean;
  readonly queuedThreadKeys?: ReadonlySet<string>;
  readonly draftCounts?: ReadonlyMap<string, number>;
  readonly moveAvailability?: ReadonlyMap<string, ThreadMoveAvailability>;
  readonly shelfPreferencesLoading?: boolean;
  readonly groupHeadings?: ThreadListV2Layout["groupHeadings"];
  readonly resolve?: MessageResolver;
}): ThreadListV2ListItem[] {
  const resolve = input.resolve ?? m;
  const queuedThreadKeys = input.queuedThreadKeys?.size ? input.queuedThreadKeys : undefined;
  const headings = input.groupHeadings ?? [];
  // A Snoozed heading that shows one wake time for its rows replaces their own labels.
  const sharedWakeGroups = new Set(
    headings.flatMap(({ heading }) => (heading.sharedWakeAt !== null ? [heading.group.id] : [])),
  );
  const threadItems = input.items.map((item): ThreadListV2ListItem => {
    const snoozeWakeLabelText =
      item.snoozed &&
      item.thread.snoozedUntil != null &&
      input.snoozeLabelNow !== undefined &&
      !(item.thread.group && sharedWakeGroups.has(item.thread.group.id))
        ? snoozeWakeLabel(item.thread.snoozedUntil, { now: input.snoozeLabelNow }, resolve)
        : undefined;
    // Put the clock on items so recycler equality limits ticks to rows displaying snooze preset times.
    const snoozePresetMinute =
      !item.snoozed &&
      input.snoozeLabelNow !== undefined &&
      (input.snoozeEnvironmentIds?.has(item.thread.environmentId) ?? true) &&
      canSnooze(item.thread, { now: input.snoozeLabelNow })
        ? input.snoozeLabelNow
        : undefined;
    const move =
      item.variant === "card"
        ? input.moveAvailability?.get(`${item.thread.environmentId}:${item.thread.id}`)
        : undefined;
    const reorderSupported =
      !item.snoozed &&
      (item.pinned
        ? input.pinReorderEnvironmentIds?.has(item.thread.environmentId) === true
        : input.workingShelfEnabled !== true &&
          input.activeReorderEnvironmentIds?.has(item.thread.environmentId) === true);
    return {
      type: "v2-thread",
      key: `v2-thread:${item.thread.environmentId}:${item.thread.id}`,
      item,
      snoozeWakeLabelText,
      timeLabel: resolveThreadListV2ItemTimeLabel(item, snoozeWakeLabelText !== undefined, resolve),
      snoozePresetMinute,
      showTrailingDivider: false,
      hasQueuedMessages:
        queuedThreadKeys?.has(`${item.thread.environmentId}:${item.thread.id}`) === true,
      draftCount: input.draftCounts?.get(`${item.thread.environmentId}:${item.thread.id}`) ?? 0,
      reorderSupported,
      canMoveUp: move?.canMoveUp === true,
      canMoveDown: move?.canMoveDown === true,
    };
  });
  const pendingItems = input.pendingTasks.map((pendingTask, index): ThreadListV2ListItem => ({
    type: "v2-pending",
    key: `v2-${pendingTask.key}`,
    pendingTask,
    showPendingDivider: index === 0,
    showTrailingDivider: false,
  }));
  const workingCount = input.workingCount ?? 0;
  const workingShelfHeaderIndex = input.workingShelfHeaderIndex ?? null;
  const snoozedCount = input.snoozedCount ?? 0;
  const snoozedShelfHeaderIndex = input.snoozedShelfHeaderIndex ?? null;
  const settledCount = input.settledCount ?? 0;
  const settledShelfHeaderIndex = input.settledShelfHeaderIndex ?? null;
  const hiddenSectionHeaderIndex = input.hiddenSectionHeaderIndex ?? null;
  const hiddenEnd = settledShelfHeaderIndex ?? threadItems.length;
  const snoozedEnd = hiddenSectionHeaderIndex ?? hiddenEnd;
  const automationsEnd = snoozedShelfHeaderIndex ?? snoozedEnd;
  const automationsSectionHeaderIndex = input.automationsSectionHeaderIndex ?? null;
  const groupsEnd = automationsSectionHeaderIndex ?? automationsEnd;
  const groupSections = input.groupSections ?? [];
  const workingEnd = groupSections[0]?.headerIndex ?? groupsEnd;
  const activeEnd = workingShelfHeaderIndex ?? workingEnd;
  const shelfDisabled = input.shelfPreferencesLoading === true;
  const toGroupItem = (heading: ThreadListV2GroupHeading): ThreadListV2GroupListItem => ({
    type: "v2-group",
    key: `v2-${heading.key}`,
    heading,
    sharedWakeLabelText:
      heading.sharedWakeAt !== null && input.snoozeLabelNow !== undefined
        ? snoozeWakeLabel(heading.sharedWakeAt, { now: input.snoozeLabelNow }, resolve)
        : undefined,
  });
  const section = (start: number, end: number, sections: ReadonlyArray<ThreadListSection>) =>
    withThreadGroupHeadings(threadItems, start, end, headings, sections, toGroupItem);
  const folders = input.projectFolders;
  // Folders list only the active section, whose rows have no headings.
  const pinnedEnd = folders?.[0]?.startIndex ?? activeEnd;
  const result: ThreadListV2ListItem[] = [
    ...pendingItems,
    ...(folders != null
      ? [
          ...section(0, pinnedEnd, ["pinned"]),
          ...spliceProjectFolderListItems(threadItems, activeEnd, folders, shelfDisabled).slice(
            pinnedEnd,
          ),
        ]
      : section(0, activeEnd, ["pinned", "active"])),
  ];
  if (workingShelfHeaderIndex !== null && workingCount > 0) {
    result.push({
      type: "v2-working-shelf",
      key: "v2-working-shelf",
      count: workingCount,
      expanded: input.workingShelfExpanded === true,
      disabled: shelfDisabled,
    });
    result.push(...section(workingShelfHeaderIndex, workingEnd, ["working"]));
  }
  groupSections.forEach((section, index) => {
    result.push({
      type: "v2-group-section",
      key: `v2-group-section:${section.name}`,
      name: section.name,
      empty: section.count === 0,
    });
    result.push(
      ...threadItems.slice(section.headerIndex, groupSections[index + 1]?.headerIndex ?? groupsEnd),
    );
  });
  if (automationsSectionHeaderIndex !== null) {
    result.push({ type: "v2-automations-section", key: "v2-automations-section" });
    result.push(...threadItems.slice(automationsSectionHeaderIndex, automationsEnd));
  }
  if (snoozedShelfHeaderIndex !== null && snoozedCount > 0) {
    result.push({
      type: "v2-snoozed-shelf",
      key: "v2-snoozed-shelf",
      count: snoozedCount,
      expanded: input.snoozedShelfExpanded === true,
      disabled: shelfDisabled,
    });
    result.push(...section(snoozedShelfHeaderIndex, snoozedEnd, ["snoozed"]));
  }
  if (hiddenSectionHeaderIndex !== null) {
    result.push({ type: "v2-hidden-section", key: "v2-hidden-section" });
    result.push(...threadItems.slice(hiddenSectionHeaderIndex, hiddenEnd));
  }
  if (settledShelfHeaderIndex !== null && settledCount > 0) {
    result.push({
      type: "v2-settled-shelf",
      key: "v2-settled-shelf",
      count: settledCount,
      expanded: input.settledShelfExpanded !== false,
      disabled: shelfDisabled,
    });
    result.push(...section(settledShelfHeaderIndex, threadItems.length, ["settled"]));
  }
  return result.map((entry, index) => {
    if (entry.type !== "v2-thread" && entry.type !== "v2-pending") return entry;
    const next = result[index + 1];
    const showTrailingDivider =
      next?.type === "v2-thread" || (next?.type === "v2-pending" && !next.showPendingDivider);
    return showTrailingDivider === entry.showTrailingDivider
      ? entry
      : { ...entry, showTrailingDivider };
  });
}

const sortSettledThreadsReusingLast = createMemoizedSettledThreadSorter<EnvironmentThreadShell>();

export function buildThreadListV2Items(input: {
  readonly pendingOrder?: PendingThreadOrder | null;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly environmentId: EnvironmentId | null;
  readonly projectRefs?: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly projectId: ProjectId;
  }> | null;
  readonly delegatedUnderParent?: ReadonlySet<string>;
  readonly searchQuery: string;
  readonly matchedThreadKeys?: ReadonlySet<string>;
  readonly projectTitleByKey?: ReadonlyMap<string, string>;
  readonly environmentLabelById?: ReadonlyMap<EnvironmentId, string>;
  readonly settlementEnvironmentIds?: ReadonlySet<EnvironmentId>;
  readonly snoozeEnvironmentIds?: ReadonlySet<EnvironmentId>;
  /** Environments whose server supports thread.hidden.set. Same contract as
      settlementEnvironmentIds. */
  readonly hidingEnvironmentIds?: ReadonlySet<EnvironmentId>;
  /** Environments whose server supports thread.group.set. Same contract as
      settlementEnvironmentIds. */
  readonly groupEnvironmentIds?: ReadonlySet<EnvironmentId>;
  /** Groups whose threads keep their Threads, Snoozed or Settled place and also list under
      the group's page when that place isn't picked. */
  readonly groupsShownInThreads?: ReadonlySet<string>;
  /** Groups whose settled threads stay on Settled instead of the group's page. */
  readonly groupsHidingSettled?: ReadonlySet<string>;
  /** Environments whose settled automation threads list under Settled instead of Automations. */
  readonly automationsHidingSettledEnvironmentIds?: ReadonlySet<EnvironmentId>;
  /** Pages picked in the filter menu. Absent = Threads, Snoozed and Settled
      (tests). */
  readonly pages?: ReadonlyArray<ThreadListPage>;
  /** Max settled rows to render; the rest are counted, not built. */
  readonly settledLimit?: number;
  readonly now: string;
  readonly workingShelfEnabled?: boolean;
  readonly workingShelfExpanded?: boolean;
  readonly projectFolders?: ThreadListV2ProjectFolders | null;
  readonly isWorking?: (thread: EnvironmentThreadShell) => boolean;
  readonly inboxReturnAt?: (thread: EnvironmentThreadShell) => number | undefined;
  readonly snoozedShelfExpanded?: boolean;
  readonly settledShelfExpanded?: boolean;
  readonly selectedThreadKey?: string | null;
  readonly queuedThreadKeys?: ReadonlySet<string>;
  /** Whether the shelf may list a settled row yet; older settled rows load in pages. */
  readonly isListedSettled?: (thread: EnvironmentThreadShell) => boolean;
  /** Settled threads in scope that are not local (older settled threads not loaded). */
  readonly unloadedSettledCount?: number;
  /** Groups toggled away from how their section starts (see threadGroupCollapseKey). */
  readonly toggledGroupKeys?: ReadonlySet<string>;
}): ThreadListV2Layout {
  const now = input.now;
  const pending =
    input.pendingOrder == null
      ? null
      : reconcilePendingThreadOrder(
          input.pendingOrder,
          getThreadListV2OrderedSection({
            ...input,
            section: input.pendingOrder.section,
            pendingOrder: null,
          }),
        );
  const scopedProjectKeys = input.projectRefs
    ? new Set(input.projectRefs.map((ref) => `${ref.environmentId}:${ref.projectId}`))
    : null;
  const projectFolders = input.projectFolders ?? null;
  const workingShelfEnabled = input.workingShelfEnabled === true && projectFolders === null;
  const showPage = (page: ThreadListPage) =>
    input.pages?.includes(page) ?? (page !== "hidden" && !page.startsWith("group:"));
  const searchActive = foldSearchQuery(input.searchQuery).length > 0;
  const pageByThread = new Map<EnvironmentThreadShell, ThreadListPage>();
  for (const thread of input.threads) {
    const page = threadListV2Pages(thread, input).find(showPage);
    if (page !== undefined) pageByThread.set(thread, page);
  }
  const visible = filterVisibleThreadListThreads([...pageByThread.keys()], {
    environmentId: input.environmentId,
    scopedProjectKeys,
    delegatedUnderParent: input.delegatedUnderParent,
  });
  const shelfThreads: EnvironmentThreadShell[] = [];
  const hidden: EnvironmentThreadShell[] = [];
  const automations: EnvironmentThreadShell[] = [];
  const grouped = new Map<string, EnvironmentThreadShell[]>();
  const searchThreads: EnvironmentThreadShell[] = [];
  const groupedSearchThreads = new Set<EnvironmentThreadShell>();
  for (const thread of visible) {
    const page = pageByThread.get(thread)!;
    if (searchActive) searchThreads.push(thread);
    if (page === "hidden") {
      hidden.push(thread);
    } else if (page === "automations") {
      automations.push(thread);
      if (searchActive) groupedSearchThreads.add(thread);
    } else if (page.startsWith("group:")) {
      const name = page.slice("group:".length);
      const members = grouped.get(name);
      if (members === undefined) grouped.set(name, [thread]);
      else members.push(thread);
      if (searchActive) groupedSearchThreads.add(thread);
    } else {
      shelfThreads.push(thread);
    }
  }
  const partition = partitionThreadList({
    threads: shelfThreads,
    now,
    settlementEnvironmentIds: input.settlementEnvironmentIds,
    snoozeEnvironmentIds: input.snoozeEnvironmentIds,
    queuedThreadKeys: input.queuedThreadKeys,
    workingShelfEnabled,
    sortActiveBySend: projectFolders !== null,
    isWorking: input.isWorking,
    inboxReturnAt: input.inboxReturnAt,
    sortSettled: sortSettledThreadsReusingLast,
  });

  if (searchActive) {
    // Searching lists every match by rank across shelves, as the palette and
    // the web sidebar do, then threads listed for their messages in the
    // server's order. Each row keeps its shelf's look.
    const { titleMatches, contentMatches } = searchThreadList(
      filterSearchableThreads(searchThreads),
      input.searchQuery,
      input.matchedThreadKeys,
      Date.parse(now),
      {
        ...(input.projectTitleByKey === undefined
          ? {}
          : {
              projectTitleOf: (thread) =>
                input.projectTitleByKey?.get(`${thread.environmentId}:${thread.projectId}`) ?? null,
            }),
        ...(input.environmentLabelById === undefined
          ? {}
          : {
              environmentLabelOf: (thread) =>
                input.environmentLabelById?.get(thread.environmentId) ?? null,
            }),
      },
    );
    const contentOnlyThreadKeys = new Set(
      contentMatches.map((thread) =>
        threadSearchMatchKey({ environmentId: thread.environmentId, threadId: thread.id }),
      ),
    );
    const slim = new Set([...partition.snoozedThreads, ...partition.settledThreads]);
    const snoozedThreads = new Set(partition.snoozedThreads);
    const pinnedThreads = new Set(partition.pinnedThreads);
    const hiddenThreads = new Set(hidden);
    const results = [...titleMatches, ...contentMatches];
    return {
      items: results.map((thread, index) => ({
        thread,
        variant: slim.has(thread) ? "slim" : "card",
        snoozed: snoozedThreads.has(thread),
        pinned: pinnedThreads.has(thread),
        hidden: hiddenThreads.has(thread),
        grouped: groupedSearchThreads.has(thread),
        wokeAt: slim.has(thread) ? null : resolveThreadListV2WokeAt(thread, { now }),
        isLast: index === results.length - 1,
      })),
      hiddenSettledCount: 0,
      hiddenCount: results.filter((thread) => hiddenThreads.has(thread)).length,
      hiddenSectionHeaderIndex: null,
      automationsSectionHeaderIndex: null,
      groupSections: [],
      listedSettledThreads: [],
      workingCount: 0,
      workingShelfHeaderIndex: null,
      snoozedCount: 0,
      snoozedShelfHeaderIndex: null,
      settledCount: 0,
      settledShelfHeaderIndex: null,
      nextSnoozeWakeAt: partition.nextSnoozeWakeAt,
      contentOnlyThreadKeys,
    };
  }

  // A pending reorder can split a group, so its members are put back together.
  const orderedPinned = adjacentGroupMembers(
    applyPendingThreadOrder(partition.pinnedThreads, "pinned", pending),
  );
  const orderedActive =
    projectFolders !== null || workingShelfEnabled
      ? partition.activeThreads
      : adjacentGroupMembers(
          applyPendingThreadOrder(partition.activeThreads, "active", pending),
          true,
        );
  const selectedThreadKey = input.selectedThreadKey ?? null;
  const shelves = deriveThreadListShelves({
    workingThreads: partition.workingThreads,
    snoozedThreads: partition.snoozedThreads,
    settledThreads: partition.settledThreads,
    workingShelfExpanded: input.workingShelfExpanded === true,
    snoozedShelfExpanded: input.snoozedShelfExpanded === true,
    settledShelfExpanded: input.settledShelfExpanded !== false,
    workingRouteThreadKey: selectedThreadKey,
    parkedRouteThreadKey: selectedThreadKey,
    settledLimit: input.settledLimit ?? Number.POSITIVE_INFINITY,
    isListedSettled: input.isListedSettled,
    unloadedSettledCount: showPage("settled") ? input.unloadedSettledCount : undefined,
  });

  const items: ThreadListV2Item[] = [];
  const groupHeadings: ThreadListV2GroupHeadingPlacement[] = [];
  const push = (
    section: ThreadListSection,
    listed: ReadonlyArray<EnvironmentThreadShell>,
    shape: Pick<ThreadListV2Item, "variant" | "snoozed" | "pinned">,
    loaded: ReadonlyArray<EnvironmentThreadShell> | null = listed,
  ) => {
    // A closed shelf keeps only the open thread. Its group cannot expand until the shelf opens.
    const grouped =
      loaded === null || shape.variant === "folder"
        ? { threads: listed, outlines: null, headings: [], ends: null, activeIds: null }
        : layoutThreadGroupSection({
            threads: listed,
            loaded,
            section,
            startIndex: items.length,
            toggledGroupKeys: input.toggledGroupKeys,
            selectedThreadKey,
          });
    groupHeadings.push(...grouped.headings);
    for (const thread of grouped.threads) {
      items.push({
        thread,
        outline: grouped.outlines?.get(thread),
        ...(grouped.ends?.has(thread) ? { groupEnd: true } : {}),
        ...(thread.group && grouped.activeIds?.has(thread.group.id) ? { groupActive: true } : {}),
        ...shape,
        hidden: false,
        grouped: false,
        // A pinned group brings its unpinned members into Pinned.
        pinned: shape.pinned && thread.pinnedAt != null,
        wokeAt: shape.variant !== "slim" ? resolveThreadListV2WokeAt(thread, { now }) : null,
        isLast: false,
      });
    }
  };
  push("pinned", orderedPinned, { variant: "card", snoozed: false, pinned: true });
  const builtFolders =
    projectFolders === null
      ? null
      : buildProjectFolderSections({
          projectFolders,
          activeThreads: orderedActive,
          startIndex: items.length,
          selectedThreadKey,
        });
  if (builtFolders) {
    push("active", builtFolders.visibleThreads, {
      variant: "folder",
      snoozed: false,
      pinned: false,
    });
  } else {
    push("active", orderedActive, { variant: "card", snoozed: false, pinned: false });
  }
  const workingShelfHeaderIndex = shelves.workingCount > 0 ? items.length : null;
  push(
    "working",
    shelves.visibleWorkingThreads,
    { variant: "card", snoozed: false, pinned: false },
    input.workingShelfExpanded ? partition.workingThreads : null,
  );
  const groupSections: ThreadListV2GroupSection[] = [];
  // Picked groups render even when empty, as a title with an Empty line.
  const pickedGroupNames = (input.pages ?? [])
    .filter((page) => page.startsWith("group:"))
    .map((page) => page.slice("group:".length))
    .sort((left, right) => left.localeCompare(right));
  for (const groupName of pickedGroupNames) {
    const members = sortActiveThreadsByOrderKey(grouped.get(groupName) ?? []);
    groupSections.push({ name: groupName, headerIndex: items.length, count: members.length });
    for (const thread of members) {
      items.push({
        thread,
        // Settled members keep the slim row and its Un-settle action.
        variant:
          (input.settlementEnvironmentIds?.has(thread.environmentId) ?? true) &&
          thread.settledOverride === "settled"
            ? "slim"
            : "card",
        snoozed: false,
        pinned: false,
        hidden: false,
        grouped: true,
        wokeAt: resolveThreadListV2WokeAt(thread, { now }),
        isLast: false,
      });
    }
  }
  const orderedAutomations = sortActiveThreadsByOrderKey(automations);
  const automationsSectionHeaderIndex = orderedAutomations.length > 0 ? items.length : null;
  for (const thread of orderedAutomations) {
    items.push({
      thread,
      variant:
        (input.settlementEnvironmentIds?.has(thread.environmentId) ?? true) &&
        thread.settledOverride === "settled"
          ? "slim"
          : "card",
      snoozed: false,
      pinned: false,
      hidden: false,
      // Like a group's rows, never part of an arrangeable section.
      grouped: true,
      wokeAt: resolveThreadListV2WokeAt(thread, { now }),
      isLast: false,
    });
  }
  const snoozedShelfHeaderIndex = shelves.snoozedCount > 0 ? items.length : null;
  push(
    "snoozed",
    shelves.visibleSnoozedThreads,
    { variant: "slim", snoozed: true, pinned: false },
    input.snoozedShelfExpanded ? partition.snoozedThreads : null,
  );
  // Most recently hidden first.
  const orderedHidden = [...hidden].sort(
    (left, right) =>
      (Date.parse(right.hiddenAt ?? "") || 0) - (Date.parse(left.hiddenAt ?? "") || 0),
  );
  const hiddenSectionHeaderIndex = orderedHidden.length > 0 ? items.length : null;
  for (const thread of orderedHidden) {
    items.push({
      thread,
      variant: "slim",
      snoozed: false,
      pinned: false,
      hidden: true,
      grouped: false,
      wokeAt: null,
      isLast: false,
    });
  }
  const settledShelfHeaderIndex = shelves.settledCount > 0 ? items.length : null;
  push(
    "settled",
    shelves.renderedSettledThreads,
    { variant: "slim", snoozed: false, pinned: false },
    input.settledShelfExpanded !== false ? partition.settledThreads : null,
  );
  const last = items.at(-1);
  if (last) {
    items[items.length - 1] = { ...last, isLast: true };
  }
  return {
    items,
    projectFolders: builtFolders?.folders ?? null,
    hiddenSettledCount: shelves.hiddenSettledCount,
    listedSettledThreads: shelves.listedSettledThreads,
    workingCount: shelves.workingCount,
    workingShelfHeaderIndex,
    snoozedCount: shelves.snoozedCount,
    snoozedShelfHeaderIndex,
    settledCount: shelves.settledCount,
    settledShelfHeaderIndex,
    automationsSectionHeaderIndex,
    hiddenCount: orderedHidden.length,
    hiddenSectionHeaderIndex,
    groupSections,
    nextSnoozeWakeAt: partition.nextSnoozeWakeAt,
    contentOnlyThreadKeys: new Set<string>(),
    groupHeadings,
  };
}
