import {
  adjacentGroupMembers,
  placePinnedGroups,
} from "@t3tools/client-runtime/state/thread-groups";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  type createInboxReturnTracker,
  isThreadWorking,
} from "@t3tools/client-runtime/state/thread-inbox";
import { supersededThreadCopyKeys } from "@t3tools/client-runtime/state/thread-copies";
import {
  captainsFirst,
  createMemoizedSettledThreadSorter,
} from "@t3tools/client-runtime/state/thread-list";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ServerConfig } from "@t3tools/contracts/server";
import type { ThreadGroup } from "@t3tools/contracts/orchestrationV2";
import {
  applySidebarThreadDrop,
  filterSidebarVisibleThreads,
  firstValidTimestampMs,
  orderItemsByPreferredIds,
  sortInboxThreadsByReturn,
  sortPinnedThreadsForSidebar,
  sortThreadsForSidebar,
  sortWorkingThreadsBySend,
  type SidebarSection,
} from "../Sidebar.logic";
import {
  sidebarThreadShelf,
  sidebarShelfPage,
  type SidebarThreadShelf,
} from "./organization.logic";
import { sidebarGroupPage, type SidebarPage, type SidebarFacetThread } from "./organization.logic";

export type SidebarOptimisticDrop = {
  readonly key: string;
  readonly sourceSection: SidebarSection;
  readonly section: "pinned" | "active" | "settled";
  readonly occurredAt: string;
  readonly clearsSnooze: boolean;
  readonly order: readonly string[] | null;
  readonly keysAtDrop: ReadonlyMap<string, string | null>;
  readonly assignedKeys: ReadonlyMap<string, string>;
  readonly group?: { readonly from: string | null; readonly to: ThreadGroup | null };
};

const sortSettledThreads = createMemoizedSettledThreadSorter<EnvironmentThreadShell>();

export function partitionSidebarThreads(input: {
  renamingRow?: { readonly key: string; readonly section: SidebarSection } | null;
  threads: ReadonlyArray<EnvironmentThreadShell>;
  tabThreadGroups: ReadonlyMap<string, string>;
  groupsShownInThreads: ReadonlySet<string>;
  groupsHidingSettled: ReadonlySet<string>;
  /** Environments whose settled automation threads list under Settled. */
  automationsHidingSettledEnvironmentIds: ReadonlySet<EnvironmentId>;
  serverConfigs: ReadonlyMap<EnvironmentId, Pick<ServerConfig, "environment">>;
  scopedProjectKeys: ReadonlySet<string> | null;
  optimisticDrop: SidebarOptimisticDrop | null;
  workingShelfEnabled: boolean;
  /** Boring mode: folders list active threads by the user's latest message. */
  sortActiveBySend: boolean;
  clockKey: string;
  delegatedUnderParent?: ReadonlySet<string>;
  /** The row of the open thread, when another environment holds a copy of it. */
  openCopyKey?: string | null;
  connectedEnvironmentIds?: ReadonlyArray<EnvironmentId>;
  primaryEnvironmentId?: EnvironmentId | null;
  tabsByRowKey?: ReadonlyMap<string, ReadonlyArray<EnvironmentThreadShell>>;
  inboxReturns: ReturnType<typeof createInboxReturnTracker>;
}) {
  const {
    threads,
    tabThreadGroups,
    groupsShownInThreads,
    groupsHidingSettled,
    automationsHidingSettledEnvironmentIds,
    serverConfigs,
    scopedProjectKeys,
    optimisticDrop,
    workingShelfEnabled,
    sortActiveBySend,
    inboxReturns,
    delegatedUnderParent,
  } = input;
  const preciseNow = new Date().toISOString();
  // sidebar roster (v2 models them as real threads with lineage). Chat tabs
  // list under their group's row instead of as rows of their own.
  // Every project's threads are classified, so the filter menu can count the ones outside
  // the current scope; only scoped threads reach the shelves.
  const visible = filterSidebarVisibleThreads(threads, null, delegatedUnderParent, null).filter(
    (thread) => !tabThreadGroups.has(`${thread.environmentId}:${thread.id}`),
  );
  const isInScope = (thread: EnvironmentThreadShell) =>
    scopedProjectKeys === null ||
    scopedProjectKeys.has(`${thread.environmentId}:${thread.projectId}`);
  const copies = {
    openThreadKey: input.openCopyKey,
    connectedEnvironmentIds:
      input.connectedEnvironmentIds && new Set(input.connectedEnvironmentIds),
    primaryEnvironmentId: input.primaryEnvironmentId,
    tabsByRowKey: input.tabsByRowKey,
  };
  // Picked among the rows in scope, so a machine the filter leaves out never hides another's copy.
  const supersededCopies = supersededThreadCopyKeys(visible.filter(isInScope), copies);
  const supersededThreads: EnvironmentThreadShell[] = [];
  const inboxObservation = inboxReturns.observe(workingShelfEnabled ? threads : null);
  const pinned: EnvironmentThreadShell[] = [];
  const active: EnvironmentThreadShell[] = [];
  const working: EnvironmentThreadShell[] = [];
  const inbox = (thread: EnvironmentThreadShell) =>
    workingShelfEnabled && !thread.group && !thread.captain && isThreadWorking(thread)
      ? "working"
      : "active";
  const snoozed: EnvironmentThreadShell[] = [];
  const hidden: EnvironmentThreadShell[] = [];
  const grouped: EnvironmentThreadShell[] = [];
  const automations: EnvironmentThreadShell[] = [];
  // Members of groups shown in Threads, which keep their own shelf too.
  const shownGrouped: Array<{
    thread: EnvironmentThreadShell;
    page: SidebarPage;
  }> = [];
  const settled: EnvironmentThreadShell[] = [];
  const facetThreads: SidebarFacetThread[] = [];
  const draggable = new Set<string>();
  const activeReorderable = new Set<string>();
  for (const thread of visible) {
    const capabilities = serverConfigs.get(thread.environmentId)?.environment.capabilities;
    const threadKey = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
    const assignedPinKey =
      optimisticDrop?.section === "pinned" ? optimisticDrop.assignedKeys.get(threadKey) : undefined;
    let row = thread;
    let shelf: SidebarThreadShelf;
    if (input.renamingRow?.key === threadKey) {
      shelf = input.renamingRow.section;
    } else if (optimisticDrop?.key === threadKey) {
      const projected = applySidebarThreadDrop(
        thread,
        optimisticDrop.section,
        optimisticDrop.occurredAt,
        optimisticDrop.assignedKeys.get(threadKey),
      );
      shelf =
        optimisticDrop.section === "pinned"
          ? "pinned"
          : optimisticDrop.section === "settled"
            ? "settled"
            : inbox(
                optimisticDrop.group ? { ...projected, group: optimisticDrop.group.to } : projected,
              );
      const groupedRow = optimisticDrop.group
        ? { ...projected, group: optimisticDrop.group.to }
        : projected;
      row = optimisticDrop.clearsSnooze
        ? groupedRow
        : {
            ...groupedRow,
            snoozedAt: thread.snoozedAt,
            snoozedUntil: thread.snoozedUntil,
          };
    } else if (assignedPinKey !== undefined && thread.pinnedAt == null && optimisticDrop) {
      row = { ...thread, pinnedAt: optimisticDrop.occurredAt, pinOrderKey: assignedPinKey };
      shelf = "pinned";
    } else {
      shelf = sidebarThreadShelf(thread, {
        workingShelfEnabled,
        now: preciseNow,
        groupsShownInThreads,
        groupsHidingSettled,
        automationsHidingSettled: automationsHidingSettledEnvironmentIds.has(thread.environmentId),
        working: !thread.group && !thread.captain && inboxObservation.isWorking(thread),
      });
    }
    const page = sidebarShelfPage(shelf, row.groupName);
    const alsoGroupedIn =
      shelf !== "grouped" &&
      shelf !== "hidden" &&
      row.groupName != null &&
      !(shelf === "settled" && groupsHidingSettled.has(row.groupName))
        ? row.groupName
        : null;
    facetThreads.push({
      environmentId: thread.environmentId,
      projectId: thread.projectId,
      pages: alsoGroupedIn === null ? [page] : [page, sidebarGroupPage(alsoGroupedIn)],
      thread,
    });
    if (!isInScope(thread)) continue;
    if (supersededCopies.has(threadKey)) {
      supersededThreads.push(thread);
      continue;
    }
    if (capabilities?.threadActiveReorder === true) activeReorderable.add(threadKey);
    // Older servers retain their existing drag actions. Active placement
    // additionally requires its own ordering capability at the drop target.
    if (capabilities?.threadPinning === true && capabilities.threadPinReorder === true) {
      draggable.add(threadKey);
    }
    ({ hidden, grouped, automations, snoozed, settled, pinned, working, active })[shelf].push(row);
    if (alsoGroupedIn !== null) shownGrouped.push({ thread: row, page });
  }
  // Server capability only gates DRAGGING — it must not influence the
  // sort, or mixed-version fleets would render different pinned orders on
  // web and mobile from the same data.
  placePinnedGroups(pinned, active);
  const sortedPinned = adjacentGroupMembers(sortPinnedThreadsForSidebar(pinned));
  const sortedActive = captainsFirst(
    adjacentGroupMembers(
      sortActiveBySend
        ? sortWorkingThreadsBySend(active)
        : workingShelfEnabled
          ? sortInboxThreadsByReturn(active, inboxObservation.returnedAt, visible)
          : sortThreadsForSidebar(active, undefined, visible),
    ),
    true,
  );
  return {
    pinnedThreads:
      optimisticDrop?.section !== "pinned" || optimisticDrop.order === null
        ? sortedPinned
        : orderItemsByPreferredIds({
            items: sortedPinned,
            preferredIds: optimisticDrop.order,
            getId: (thread) => scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
          }),
    draggableThreadKeys: draggable,
    activeReorderableThreadKeys: activeReorderable,
    activeThreads:
      optimisticDrop?.section !== "active" || optimisticDrop.order === null
        ? sortedActive
        : orderItemsByPreferredIds({
            items: sortedActive,
            preferredIds: optimisticDrop.order,
            getId: (thread) => scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
          }),
    workingThreads: adjacentGroupMembers(sortWorkingThreadsBySend(working)),
    snoozedThreads: snoozed.toSorted(
      (left, right) =>
        firstValidTimestampMs(left.snoozedUntil ?? null) -
        firstValidTimestampMs(right.snoozedUntil ?? null),
    ),
    // Most recently hidden first.
    hiddenThreads: hidden.toSorted(
      (left, right) =>
        firstValidTimestampMs(right.hiddenAt ?? null) -
        firstValidTimestampMs(left.hiddenAt ?? null),
    ),
    // Each group keeps the same order the active list uses.
    groupedThreads: sortThreadsForSidebar(grouped),
    shownGroupThreads: shownGrouped,
    automationThreads: sortThreadsForSidebar(automations),
    settledThreads: sortSettledThreads(settled),
    /** Copies another row stands for. Search still looks in them. */
    supersededThreads,
    facetThreads,
    copies,
    snoozeNow: preciseNow,
  };
}

export function isOptimisticDropReleased({
  threads,
  optimisticDrop,
  snoozeNow,
  groupsShownInThreads,
  groupsHidingSettled,
  automationsHidingSettledEnvironmentIds,
  pinnedKeys,
  activeKeys,
  groupsEnabled,
}: Pick<
  Parameters<typeof partitionSidebarThreads>[0],
  | "threads"
  | "optimisticDrop"
  | "groupsShownInThreads"
  | "groupsHidingSettled"
  | "automationsHidingSettledEnvironmentIds"
> & {
  snoozeNow: string;
  pinnedKeys: readonly string[];
  activeKeys: readonly string[];
  groupsEnabled: (id: EnvironmentId) => boolean;
}) {
  if (optimisticDrop === null) return false;
  const canonicalByKey = new Map(
    threads.map((thread) => [
      scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
      thread,
    ]),
  );
  const thread = canonicalByKey.get(optimisticDrop.key);
  if (thread === undefined || thread.archivedAt !== null) {
    return true;
  }
  // A drop waits for the server fields, independent of shelf visibility and the Working overlay.
  const canonicalSection = sidebarThreadShelf(thread, {
    workingShelfEnabled: false,
    now: snoozeNow,
    groupsShownInThreads,
    groupsHidingSettled,
    automationsHidingSettled: automationsHidingSettledEnvironmentIds.has(thread.environmentId),
  });
  if (
    canonicalSection !== optimisticDrop.sourceSection &&
    canonicalSection !== optimisticDrop.section
  ) {
    return true;
  }
  if (
    optimisticDrop.group &&
    (thread.group?.id ?? null) === optimisticDrop.group.from &&
    groupsEnabled(thread.environmentId)
  )
    return false;
  if (canonicalSection !== optimisticDrop.section) return false;
  if (optimisticDrop.clearsSnooze && thread.snoozedUntil != null) return false;
  // Settlement and unpinning can arrive as separate events.
  if (optimisticDrop.order === null) return thread.pinnedAt == null;
  const destinationKeys = optimisticDrop.section === "pinned" ? pinnedKeys : activeKeys;
  const orderKey = (key: string) => {
    const canonical = canonicalByKey.get(key);
    if (!canonical) return undefined;
    return (
      (optimisticDrop.section === "pinned" ? canonical.pinOrderKey : canonical.activeOrderKey) ??
      null
    );
  };
  const heldKeys = new Set(optimisticDrop.order);
  if (
    destinationKeys.length !== optimisticDrop.order.length ||
    destinationKeys.some((key) => !heldKeys.has(key))
  )
    return true;
  const foreignKeyLanded = destinationKeys.some((threadKey) => {
    const currentKey = orderKey(threadKey) ?? null;
    if (currentKey === (optimisticDrop.keysAtDrop.get(threadKey) ?? null)) return false;
    return currentKey !== optimisticDrop.assignedKeys.get(threadKey);
  });
  const allAssignmentsLanded = [...optimisticDrop.assignedKeys].every(
    ([threadKey, assigned]) => orderKey(threadKey) === assigned,
  );
  return foreignKeyLanded || allAssignmentsLanded;
}
