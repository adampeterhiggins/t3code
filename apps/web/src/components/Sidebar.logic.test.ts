import { resolveListedAncestorThreadRef } from "@t3tools/client-runtime/state/threads";
import { isListedThreadLineage } from "@t3tools/contracts";
import { presentThreadShell } from "@t3tools/client-runtime/state/models";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import { isThreadWorking as isSidebarThreadWorking } from "@t3tools/client-runtime/state/thread-inbox";
import * as DateTime from "effect/DateTime";
import { deriveActiveWorkStartedAt } from "../session-logic.ts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { defaultAnimateLayoutChanges, type AnimateLayoutChanges } from "@dnd-kit/sortable";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import {
  animateSidebarLayoutChanges,
  buildBulkTitleRegenerationContextMenuItem,
  buildBulkUnpinContextMenuItem,
  buildMultiSelectThreadContextMenuItems,
  createThreadJumpHintVisibilityController,
  ADD_PROJECT_SCOPE_ITEM_VALUE,
  filterSidebarProjectScopeItems,
  resolveScopedNewThreadProjectRef,
  deleteSelectedThreadEntries,
  filterSidebarV2VisibleThreads,
  foldedSidebarTabThreads,
  formatWorkingDurationLabel,
  groupSidebarTabThreads,
  isSidebarNestedLinkClick,
  isSidebarTabGroupOpen,
  setSidebarTabGroupOverride,
  sidebarTabGroupRowKey,
  sidebarTabNeighbourKey,
  getFallbackThreadIdAfterDelete,
  getSidebarForkParentThreadId,
  getSidebarThreadIdsToPrewarm,
  hasUnseenCompletion,
  isContextMenuPointerDown,
  isTrailingDoubleClick,
  orderItemsByPreferredIds,
  pinOrderKeyBetween,
  resolveAdjacentThreadId,
  resolveSidebarSweepKeys,
  resolveSidebarStageBadgeLabel,
  resolveSidebarRowAccessibility,
  resolveSidebarRowStatus,
  resolveSidebarThreadStatus,
  resolveSidebarV2TopStatus,
  resolveThreadLastVisitedAt,
  resolveThreadStatusPill,
  resolveWindowTitleThreadStatus,
  resolveWorkingStartedAt,
  pullRequestMatchesSearchQuery,
  searchSidebarThreads,
  shouldClearThreadSelectionOnMouseDown,
  shouldShowSidebarV2Duration,
  shouldRecedeSidebarThread,
  sortLogicalProjectsForSidebar,
  sortInboxThreadsByReturn,
  resolveSidebarDropTarget,
  planSidebarThreadDrop,
  resolveSidebarReorderableThreadKeys,
  sortPinnedThreadsForSidebar,
  sortScopedProjectsForSidebar,
  sortSidebarV2ProjectGroups,
  shouldNavigateAfterThreadPark,
  shouldCreateNewThreadInCurrentProject,
  THREAD_JUMP_HINT_SHOW_DELAY_MS,
  withSidebarTabThreads,
  holdSidebarTabOrder,
  limitSidebarTabs,
  resolveSidebarTabPairTarget,
  sidebarSiblingTabs,
  sidebarTabToggleCount,
  sidebarTabToggleLabel,
  moveSidebarTab,
  sidebarTabSortTimestamp,
  sortSidebarTabs,
  withSidebarTabRanks,
  type SidebarListItem,
  type SidebarListMarker,
  type SidebarSection,
  resolveSidebarDropVerb,
  groupSidebarThreadsByProject,
  resolveSidebarFolderDot,
  sidebarFolderExpansionKeys,
  withoutRemovedCheckout,
} from "./Sidebar.logic";
import { resolveSidebarThreadSection, sidebarThreadShelf } from "./sidebar/organization.logic";
import {
  resolveSidebarPages,
  sidebarPagesAllowDragging,
  buildOrganisationOptions,
  buildSidebarOrganisationOptions,
  NO_ORGANISATION_KEY,
  buildSidebarFilterFacets,
  sidebarScopedMemberKeys,
  type SidebarScope,
  type SidebarPage,
  repositoryOrganisationOf,
} from "./sidebar/organization.logic";
import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  activeThreadSortKey,
  sortActiveThreadsByOrderKey,
  sortPinnedThreadsByOrderKey,
} from "@t3tools/client-runtime/state/thread-sort";
import { resolveProjectExpanded } from "../uiStateStore";
import { threadSearchMatchKey } from "@t3tools/client-runtime/state/thread-search";
import { EnvironmentId, ProjectId, ProviderInstanceId, RunId, ThreadId } from "@t3tools/contracts";

import {
  DEFAULT_INTERACTION_MODE,
  DEFAULT_RUNTIME_MODE,
  type Project,
  type Thread,
} from "../types";
import { makeThreadFixture, type ThreadFixtureOverrides } from "../test-fixtures";
import {
  completeSidebarRouteReveal,
  pendingSidebarRouteReveal,
  resolveSidebarRouteReveal,
} from "./sidebar/routeReveal";

const localEnvironmentId = EnvironmentId.make("environment-local");

describe("resolveSidebarRowAccessibility", () => {
  it.each([
    {
      title: "Can you audit the UI?",
      statusLabel: "Working",
      projectDisplayName: "T3 Code",
      isActive: true,
      expected: { label: "Can you audit the UI?, Working, T3 Code", current: "page" },
    },
    {
      title: "The audit is done",
      statusLabel: null,
      projectDisplayName: "T3 Code",
      isActive: false,
      expected: { label: "The audit is done, T3 Code", current: undefined },
    },
    {
      title: "Untitled task",
      statusLabel: null,
      projectDisplayName: null,
      isActive: false,
      expected: { label: "Untitled task", current: undefined },
    },
    {
      title: "Fix the flaky test",
      statusLabel: "Working",
      projectDisplayName: "T3 Code",
      isActive: false,
      startedByAgent: true,
      expected: {
        label: "Fix the flaky test, Working, Started by an agent, T3 Code",
        current: undefined,
      },
    },
  ])("leads with the title without folding row actions into its name: %j", (input) => {
    const { expected, ...state } = input;
    expect(resolveSidebarRowAccessibility(state)).toEqual(expected);
  });
});

describe("animateSidebarLayoutChanges", () => {
  const baseArgs: Parameters<AnimateLayoutChanges>[0] = {
    active: null,
    containerId: "pinned-threads",
    isDragging: false,
    isSorting: false,
    id: "thread-a",
    index: 1,
    items: ["thread-b", "thread-a"],
    newIndex: 0,
    previousItems: ["thread-a", "thread-b"],
    previousContainerId: "pinned-threads",
    transition: { duration: 200, easing: "ease" },
    wasDragging: true,
  };

  it("does not replay layout movement after the pointer is released", () => {
    expect(defaultAnimateLayoutChanges(baseArgs)).toBe(true);
    expect(animateSidebarLayoutChanges(baseArgs)).toBe(false);
  });

  it("keeps layout movement while the user is sorting", () => {
    expect(animateSidebarLayoutChanges({ ...baseArgs, isSorting: true })).toBe(true);
  });
});

describe("resolveSidebarThreadSection", () => {
  it("keeps a pinned thread in the pinned shelf", () => {
    expect(resolveSidebarThreadSection({ snoozed: false, settled: false, pinned: true })).toBe(
      "pinned",
    );
  });

  it("keeps lifecycle shelves authoritative over a stale pin", () => {
    expect(resolveSidebarThreadSection({ snoozed: true, settled: true, pinned: true })).toBe(
      "snoozed",
    );
    expect(resolveSidebarThreadSection({ snoozed: false, settled: true, pinned: true })).toBe(
      "settled",
    );
  });

  it("files a grouped thread under its group unless it is hidden", () => {
    expect(
      resolveSidebarThreadSection({ grouped: true, snoozed: true, settled: true, pinned: true }),
    ).toBe("grouped");
    expect(
      resolveSidebarThreadSection({
        hidden: true,
        grouped: true,
        snoozed: false,
        settled: false,
        pinned: false,
      }),
    ).toBe("hidden");
  });

  it("files a hidden thread under Hidden whatever else it is", () => {
    expect(
      resolveSidebarThreadSection({ hidden: true, snoozed: true, settled: true, pinned: true }),
    ).toBe("hidden");
  });

  it("files an automation thread under Automations, settled or not, below hiding and groups", () => {
    const parked = { automation: true, snoozed: true, settled: true, pinned: true };
    expect(resolveSidebarThreadSection(parked)).toBe("automations");
    expect(resolveSidebarThreadSection({ ...parked, grouped: true })).toBe("grouped");
    expect(resolveSidebarThreadSection({ ...parked, hidden: true })).toBe("hidden");
  });
});

describe("deleteSelectedThreadEntries", () => {
  const entries = [{ threadKey: "one" }, { threadKey: "two" }, { threadKey: "three" }] as const;
  const success = AsyncResult.success(undefined);
  const failure = AsyncResult.failure(Cause.fail(new Error("Delete failed")));
  const interrupted = AsyncResult.failure(Cause.interrupt());

  it("waits for each delete and excludes only earlier successes from worktree checks", async () => {
    let resolveDelete!: (result: typeof success) => void;
    const pendingDelete = new Promise<typeof success>((resolve) => {
      resolveDelete = resolve;
    });
    const worktreeChecks: { threadKey: string; deletedThreadKeys: string[] }[] = [];
    const deletion = deleteSelectedThreadEntries({
      entries,
      delete: async ({ threadKey }, deletedThreadKeys) => {
        worktreeChecks.push({ threadKey, deletedThreadKeys: [...deletedThreadKeys] });
        return threadKey === "one" ? pendingDelete : success;
      },
    });

    expect(worktreeChecks).toEqual([{ threadKey: "one", deletedThreadKeys: [] }]);
    resolveDelete(success);
    const outcome = await deletion;

    expect(worktreeChecks).toEqual([
      { threadKey: "one", deletedThreadKeys: [] },
      { threadKey: "two", deletedThreadKeys: ["one"] },
      { threadKey: "three", deletedThreadKeys: ["one", "two"] },
    ]);
    expect(outcome).toEqual({
      deletedThreadKeys: new Set(["one", "two", "three"]),
      firstFailure: null,
    });
  });

  it("continues after ordinary failures and keeps the first failure", async () => {
    const laterFailure = AsyncResult.failure(Cause.fail(new Error("Later failure")));
    const deletedKeysAtLastEntry: string[][] = [];
    const outcome = await deleteSelectedThreadEntries({
      entries: [...entries, { threadKey: "four" }],
      delete: async ({ threadKey }, deletedThreadKeys) => {
        if (threadKey === "one") return failure;
        if (threadKey === "three") return laterFailure;
        if (threadKey === "four") deletedKeysAtLastEntry.push([...deletedThreadKeys]);
        return success;
      },
    });

    expect(deletedKeysAtLastEntry).toEqual([["two"]]);
    expect(outcome).toEqual({
      deletedThreadKeys: new Set(["two", "four"]),
      firstFailure: failure,
    });
  });

  it.each([
    { firstResult: success, deletedThreadKeys: new Set(["one"]), firstFailure: null },
    { firstResult: failure, deletedThreadKeys: new Set<string>(), firstFailure: failure },
  ])("stops on interruption and preserves earlier results %#", async (testCase) => {
    const attemptedThreadKeys: string[] = [];
    const outcome = await deleteSelectedThreadEntries({
      entries,
      delete: async ({ threadKey }) => {
        attemptedThreadKeys.push(threadKey);
        return threadKey === "one" ? testCase.firstResult : interrupted;
      },
    });

    expect(attemptedThreadKeys).toEqual(["one", "two"]);
    expect(outcome).toEqual({
      deletedThreadKeys: testCase.deletedThreadKeys,
      firstFailure: testCase.firstFailure,
    });
  });

  it("does not count a skipped entry as deleted", async () => {
    const visibleEntries = new Set(entries.map(({ threadKey }) => threadKey));
    const worktreeChecks: string[][] = [];
    const outcome = await deleteSelectedThreadEntries({
      entries,
      delete: async ({ threadKey }, deletedThreadKeys) => {
        if (!visibleEntries.has(threadKey)) return null;
        worktreeChecks.push([...deletedThreadKeys]);
        visibleEntries.delete("two");
        return success;
      },
    });

    expect(worktreeChecks).toEqual([[], ["one"]]);
    expect(outcome).toEqual({
      deletedThreadKeys: new Set(["one", "three"]),
      firstFailure: null,
    });
  });
});

describe("buildBulkUnpinContextMenuItem", () => {
  it("counts only the pinned rows of a mixed selection", () => {
    expect(buildBulkUnpinContextMenuItem({ pinnedCount: 2 })).toEqual({
      id: "unpin",
      label: "Unpin (2)",
    });
  });

  it("omits the action when nothing selected is pinned", () => {
    expect(buildBulkUnpinContextMenuItem({ pinnedCount: 0 })).toBeNull();
  });
});

describe("buildBulkTitleRegenerationContextMenuItem", () => {
  it("counts only threads that can start a new regeneration", () => {
    expect(
      buildBulkTitleRegenerationContextMenuItem({
        supportedCount: 4,
        actionableCount: 3,
      }),
    ).toEqual({
      id: "regenerate-title",
      label: "Regenerate titles (3)",
    });
  });

  it("shows a disabled progress item when every supported thread is pending", () => {
    expect(
      buildBulkTitleRegenerationContextMenuItem({
        supportedCount: 2,
        actionableCount: 0,
      }),
    ).toEqual({
      id: "regenerate-title",
      label: "Regenerating… (2)",
      disabled: true,
    });
  });

  it("omits the action when no selected environment supports it", () => {
    expect(
      buildBulkTitleRegenerationContextMenuItem({
        supportedCount: 0,
        actionableCount: 0,
      }),
    ).toBeNull();
  });
});

describe("buildMultiSelectThreadContextMenuItems", () => {
  it("offers bulk archive with the selected count", () => {
    expect(
      buildMultiSelectThreadContextMenuItems({ count: 3, hasRunningThread: false }),
    ).toContainEqual({ id: "archive", label: "Archive (3)", disabled: false });
  });

  it("disables bulk archive when a selected thread is running", () => {
    expect(
      buildMultiSelectThreadContextMenuItems({ count: 2, hasRunningThread: true }),
    ).toContainEqual({ id: "archive", label: "Archive (2)", disabled: true });
  });
});

describe("resolveSidebarStageBadgeLabel", () => {
  it("returns Nightly for nightly primary server versions", () => {
    expect(
      resolveSidebarStageBadgeLabel({
        primaryServerVersion: "0.0.28-nightly.20260616.12",
        fallbackStageLabel: "Alpha",
      }),
    ).toBe("Nightly");
  });

  it("returns the fallback label for stable primary server versions", () => {
    expect(
      resolveSidebarStageBadgeLabel({
        primaryServerVersion: "0.0.27",
        fallbackStageLabel: "Alpha",
      }),
    ).toBe("Alpha");
  });

  it("returns the fallback label when the primary server version is missing", () => {
    expect(
      resolveSidebarStageBadgeLabel({
        primaryServerVersion: null,
        fallbackStageLabel: "Dev",
      }),
    ).toBe("Dev");
  });

  it("returns the fallback label for malformed nightly prerelease versions", () => {
    expect(
      resolveSidebarStageBadgeLabel({
        primaryServerVersion: "0.0.28-nightly.20260616",
        fallbackStageLabel: "Alpha",
      }),
    ).toBe("Alpha");
  });
});

describe("sidebar thread lineage helpers", () => {
  it("keeps only top-level, unarchived threads in the Sidebar V2 project scope", () => {
    const parentId = ThreadId.make("thread-parent");
    const projectId = ProjectId.make("project-visible");
    const environmentId = EnvironmentId.make("environment-visible");
    const root = makeThreadFixture({
      id: parentId,
      environmentId,
      projectId,
    });
    const subagent = makeThreadFixture({
      id: ThreadId.make("thread-subagent"),
      environmentId,
      projectId,
      lineage: {
        rootThreadId: parentId,
        parentThreadId: parentId,
        relationshipToParent: "subagent",
      },
    });
    const fork = makeThreadFixture({
      id: ThreadId.make("thread-fork"),
      environmentId,
      projectId,
      lineage: {
        rootThreadId: parentId,
        parentThreadId: parentId,
        relationshipToParent: "fork",
      },
    });
    const archived = makeThreadFixture({
      id: ThreadId.make("thread-archived"),
      environmentId,
      projectId,
      archivedAt: "2026-01-02T00:00:00.000Z",
    });
    const otherProject = makeThreadFixture({
      id: ThreadId.make("thread-other-project"),
      environmentId,
      projectId: ProjectId.make("project-other"),
    });

    expect(
      filterSidebarV2VisibleThreads(
        [root, subagent, fork, archived, otherProject],
        new Set([`${environmentId}:${projectId}`]),
      ).map((thread) => thread.id),
    ).toEqual([parentId, fork.id]);
  });

  it("identifies subagent threads so the sidebar can hide them", () => {
    const parentId = ThreadId.make("thread-parent");
    const subagent = makeThreadFixture({
      lineage: {
        rootThreadId: parentId,
        parentThreadId: parentId,
        relationshipToParent: "subagent",
      },
    });

    expect(!isListedThreadLineage(subagent.lineage)).toBe(true);
    expect(!isListedThreadLineage(makeThreadFixture().lineage)).toBe(false);
  });

  it("maps an open subagent to its nearest visible ancestor's sidebar row", () => {
    const environmentId = EnvironmentId.make("environment-row");
    const otherEnvironmentId = EnvironmentId.make("environment-other");
    const subagentOf = (id: string, parentId: ThreadId, environment = environmentId) =>
      makeThreadFixture({
        id: ThreadId.make(id),
        environmentId: environment,
        lineage: {
          rootThreadId: parentId,
          parentThreadId: parentId,
          relationshipToParent: "subagent",
        },
      });
    const root = makeThreadFixture({ id: ThreadId.make("thread-root"), environmentId });
    const fork = makeThreadFixture({
      id: ThreadId.make("thread-fork"),
      environmentId,
      lineage: {
        rootThreadId: root.id,
        parentThreadId: root.id,
        relationshipToParent: "fork",
      },
    });
    const child = subagentOf("thread-child", root.id);
    const grandchild = subagentOf("thread-grandchild", child.id);
    const forkChild = subagentOf("thread-fork-child", fork.id);
    const orphan = subagentOf("thread-orphan", ThreadId.make("thread-missing"));
    const elsewhere = subagentOf("thread-elsewhere", root.id, otherEnvironmentId);
    const threads = [root, fork, child, grandchild, forkChild, orphan, elsewhere];

    expect(
      resolveListedAncestorThreadRef({ threadId: child.id, environmentId: environmentId }, threads)
        .threadId,
    ).toBe(root.id);
    expect(
      resolveListedAncestorThreadRef(
        { threadId: grandchild.id, environmentId: environmentId },
        threads,
      ).threadId,
    ).toBe(root.id);
    expect(
      resolveListedAncestorThreadRef(
        { threadId: forkChild.id, environmentId: environmentId },
        threads,
      ).threadId,
    ).toBe(fork.id);
    expect(
      resolveListedAncestorThreadRef(
        { threadId: elsewhere.id, environmentId: otherEnvironmentId },
        threads,
      ).threadId,
    ).toBe(elsewhere.id);
    expect(
      resolveListedAncestorThreadRef({ threadId: orphan.id, environmentId: environmentId }, threads)
        .threadId,
    ).toBe(orphan.id);
    const loopA = subagentOf("thread-loop-a", ThreadId.make("thread-loop-b"));
    const loopB = subagentOf("thread-loop-b", loopA.id);
    expect(
      resolveListedAncestorThreadRef({ threadId: loopA.id, environmentId: environmentId }, [
        loopA,
        loopB,
      ]).threadId,
    ).toBe(loopA.id);
  });

  it("resolves the parent thread for fork sidebar affordances", () => {
    const parentId = ThreadId.make("thread-parent");
    const fallbackParentId = ThreadId.make("thread-fallback-parent");
    const runFork = makeThreadFixture({
      forkedFrom: { type: "run", threadId: parentId, runId: "run-1" as never },
      lineage: {
        rootThreadId: parentId,
        parentThreadId: fallbackParentId,
        relationshipToParent: "fork",
      },
    });
    const lineageFork = makeThreadFixture({
      lineage: {
        rootThreadId: parentId,
        parentThreadId: fallbackParentId,
        relationshipToParent: "fork",
      },
    });

    expect(getSidebarForkParentThreadId(runFork)).toBe(parentId);
    expect(getSidebarForkParentThreadId(lineageFork)).toBe(fallbackParentId);
    expect(getSidebarForkParentThreadId(makeThreadFixture())).toBeNull();
  });
});

function makeLatestRun(overrides?: {
  completedAt?: string | null;
  startedAt?: string | null;
}): NonNullable<Thread["latestRun"]> {
  return {
    runId: "turn-1" as never,
    status: "completed",
    assistantMessageId: null,
    requestedAt: "2026-03-09T10:00:00.000Z",
    startedAt:
      overrides?.startedAt !== undefined ? overrides.startedAt : "2026-03-09T10:00:00.000Z",
    completedAt:
      overrides?.completedAt !== undefined ? overrides.completedAt : "2026-03-09T10:05:00.000Z",
  };
}

describe("hasUnseenCompletion", () => {
  it("returns true when a thread completed after its last visit", () => {
    expect(
      hasUnseenCompletion({
        hasActionableProposedPlan: false,
        hasPendingApprovals: false,
        hasPendingUserInput: false,
        interactionMode: "default",
        latestRun: makeLatestRun(),
        lastVisitedAt: "2026-03-09T10:04:00.000Z",
        runtime: null,
      }),
    ).toBe(true);
  });

  it("treats a missing client visit marker as read", () => {
    expect(
      hasUnseenCompletion({
        hasActionableProposedPlan: false,
        hasPendingApprovals: false,
        hasPendingUserInput: false,
        interactionMode: "default",
        latestRun: makeLatestRun(),
        lastVisitedAt: undefined,
        runtime: null,
      }),
    ).toBe(false);
  });
});

describe("shouldRecedeSidebarThread", () => {
  it.each(["working", "waiting"] as const)(
    "recedes an inactive %s thread even when it is unread and woke",
    (status) => {
      expect(
        shouldRecedeSidebarThread({
          status,
          isUnread: true,
          isWoke: true,
          isActive: false,
          isSelected: false,
        }),
      ).toBe(true);
    },
  );

  it.each(["ready", "approval", "input"] as const)(
    "keeps an unread %s thread prominent",
    (status) => {
      expect(
        shouldRecedeSidebarThread({
          status,
          isUnread: true,
          isWoke: false,
          isActive: false,
          isSelected: false,
        }),
      ).toBe(false);
    },
  );

  it("keeps active and selected working threads prominent", () => {
    const input = {
      status: "working" as const,
      isUnread: true,
      isWoke: true,
      isActive: false,
      isSelected: false,
    };

    expect(shouldRecedeSidebarThread({ ...input, isActive: true })).toBe(false);
    expect(shouldRecedeSidebarThread({ ...input, isSelected: true })).toBe(false);
  });

  it.each([false, true])("keeps input-required threads prominent with unread=%s", (isUnread) => {
    expect(
      shouldRecedeSidebarThread({
        status: "input",
        isUnread,
        isWoke: false,
        isActive: false,
        isSelected: false,
      }),
    ).toBe(false);
  });
});

describe("createThreadJumpHintVisibilityController", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("delays showing jump hints until the configured delay elapses", () => {
    const visibilityChanges: boolean[] = [];
    const controller = createThreadJumpHintVisibilityController({
      delayMs: THREAD_JUMP_HINT_SHOW_DELAY_MS,
      onVisibilityChange: (visible) => {
        visibilityChanges.push(visible);
      },
    });

    controller.sync(true);
    vi.advanceTimersByTime(THREAD_JUMP_HINT_SHOW_DELAY_MS - 1);

    expect(visibilityChanges).toEqual([]);

    vi.advanceTimersByTime(1);

    expect(visibilityChanges).toEqual([true]);
  });

  it("hides immediately when the modifiers are released", () => {
    const visibilityChanges: boolean[] = [];
    const controller = createThreadJumpHintVisibilityController({
      delayMs: THREAD_JUMP_HINT_SHOW_DELAY_MS,
      onVisibilityChange: (visible) => {
        visibilityChanges.push(visible);
      },
    });

    controller.sync(true);
    vi.advanceTimersByTime(THREAD_JUMP_HINT_SHOW_DELAY_MS);
    controller.sync(false);

    expect(visibilityChanges).toEqual([true, false]);
  });

  it("cancels a pending reveal when the modifier is released early", () => {
    const visibilityChanges: boolean[] = [];
    const controller = createThreadJumpHintVisibilityController({
      delayMs: THREAD_JUMP_HINT_SHOW_DELAY_MS,
      onVisibilityChange: (visible) => {
        visibilityChanges.push(visible);
      },
    });

    controller.sync(true);
    vi.advanceTimersByTime(Math.floor(THREAD_JUMP_HINT_SHOW_DELAY_MS / 2));
    controller.sync(false);
    vi.advanceTimersByTime(THREAD_JUMP_HINT_SHOW_DELAY_MS);

    expect(visibilityChanges).toEqual([]);
  });
});

describe("getSidebarThreadIdsToPrewarm", () => {
  it("returns only the first visible thread ids up to the prewarm limit", () => {
    expect(getSidebarThreadIdsToPrewarm(["t1", "t2", "t3"], 2)).toEqual(["t1", "t2"]);
  });

  it("returns all visible thread ids when they fit within the limit", () => {
    expect(getSidebarThreadIdsToPrewarm(["t1", "t2"], 10)).toEqual(["t1", "t2"]);
  });

  it("returns no thread ids when the limit is zero", () => {
    expect(getSidebarThreadIdsToPrewarm(["t1", "t2"], 0)).toEqual([]);
  });
});

describe("shouldClearThreadSelectionOnMouseDown", () => {
  it("preserves selection for thread items", () => {
    const child = {
      closest: (selector: string) =>
        selector.includes("[data-thread-item]") ? ({} as Element) : null,
    } as unknown as HTMLElement;

    expect(shouldClearThreadSelectionOnMouseDown(child)).toBe(false);
  });

  it("preserves selection for thread list toggle controls", () => {
    const selectionSafe = {
      closest: (selector: string) =>
        selector.includes("[data-thread-selection-safe]") ? ({} as Element) : null,
    } as unknown as HTMLElement;

    expect(shouldClearThreadSelectionOnMouseDown(selectionSafe)).toBe(false);
  });

  it("clears selection for unrelated sidebar clicks", () => {
    const unrelated = {
      closest: () => null,
    } as unknown as HTMLElement;

    expect(shouldClearThreadSelectionOnMouseDown(unrelated)).toBe(true);
  });
});

describe("isTrailingDoubleClick", () => {
  it("treats a single click as a normal activation", () => {
    expect(isTrailingDoubleClick(1)).toBe(false);
  });

  it("treats synthetic/keyboard activations (detail 0) as a normal activation", () => {
    expect(isTrailingDoubleClick(0)).toBe(false);
  });

  it("ignores the second click of a double-click so it does not navigate", () => {
    expect(isTrailingDoubleClick(2)).toBe(true);
  });

  it("ignores further clicks of a triple-click", () => {
    expect(isTrailingDoubleClick(3)).toBe(true);
  });
});

describe("isSidebarNestedLinkClick", () => {
  const linkTarget = {
    closest: (selector: string) => (selector === "a[href]" ? ({} as Element) : null),
  } as unknown as EventTarget;

  it("ignores row clicks that originated on a nested link", () => {
    expect(isSidebarNestedLinkClick(linkTarget)).toBe(true);
  });

  it("walks up from a text node to the enclosing link", () => {
    expect(isSidebarNestedLinkClick({ parentElement: linkTarget } as unknown as EventTarget)).toBe(
      true,
    );
  });

  it("leaves ordinary row clicks alone", () => {
    expect(isSidebarNestedLinkClick({ closest: () => null } as unknown as EventTarget)).toBe(false);
    expect(isSidebarNestedLinkClick(null)).toBe(false);
  });
});

describe("sidebar tab rows", () => {
  const threadByKey = new Map(
    ["local:a", "local:a2", "local:a3", "local:b", "local:c", "local:c2"].map((key) => [key, key]),
  );
  const hiddenTabThreads = new Map([
    ["local:a3", "local:a"],
    ["local:c2", "local:c"],
    ["local:a2", "local:a"],
    ["local:gone", "local:c"],
  ]);

  it("lists each group's tabs under its row in tab order, skipping unknown threads", () => {
    const tabsByRowKey = groupSidebarTabThreads(threadByKey, hiddenTabThreads);
    expect([...tabsByRowKey]).toEqual([
      ["local:a", ["local:a3", "local:a2"]],
      ["local:c", ["local:c2"]],
    ]);
    expect(
      withSidebarTabThreads(["local:b", "local:a", "local:c"], (key) => key, tabsByRowKey),
    ).toEqual(["local:b", "local:a", "local:a3", "local:a2", "local:c", "local:c2"]);
  });

  it("leaves tabs out when their group's row is not listed", () => {
    const tabsByRowKey = groupSidebarTabThreads(threadByKey, hiddenTabThreads);
    expect(withSidebarTabThreads(["local:b", "local:c"], (key) => key, tabsByRowKey)).toEqual([
      "local:b",
      "local:c",
      "local:c2",
    ]);
  });

  it("hands a closing tab's place to the next tab, else the previous one", () => {
    const tabs = new Map([
      ["local:a2", "local:a"],
      ["local:a3", "local:a"],
    ]);
    expect(sidebarTabNeighbourKey("local:a", tabs)).toBe("local:a2");
    expect(sidebarTabNeighbourKey("local:a2", tabs)).toBe("local:a3");
    expect(sidebarTabNeighbourKey("local:a3", tabs)).toBe("local:a2");
    expect(sidebarTabNeighbourKey("local:b", tabs)).toBeNull();
  });

  it("lists a card's sorted tabs in place of its row, even with the row's thread folded away", () => {
    const tabsByRowKey = new Map([
      ["local:a", ["local:a2", "local:a", "local:a3"]],
      ["local:c", ["local:c2"]],
    ]);
    const isCard = (key: string) => key === "local:a" || key === "local:c";
    expect(
      withSidebarTabThreads(["local:b", "local:a", "local:c"], (key) => key, tabsByRowKey, isCard),
    ).toEqual(["local:b", "local:a2", "local:a", "local:a3", "local:c2"]);
  });
});

describe("sidebar tab order", () => {
  type LatestRun = Parameters<typeof sidebarTabSortTimestamp>[0]["latestRun"];
  const tab = (key: string, createdAt: string, latestRun: LatestRun = null) => ({
    key,
    createdAt,
    latestRun,
  });
  const turn = (requestedAt: string, completedAt: string | null): LatestRun => ({
    runId: RunId.make(`run-${requestedAt}`),
    status: completedAt === null ? "running" : "completed",
    requestedAt,
    startedAt: requestedAt,
    completedAt,
    assistantMessageId: null,
  });
  const tabs = [
    tab(
      "a",
      "2026-01-01T00:00:00.000Z",
      turn("2026-01-05T00:00:00.000Z", "2026-01-05T00:01:00.000Z"),
    ),
    tab("b", "2026-01-02T00:00:00.000Z", turn("2026-01-09T00:00:00.000Z", null)),
    tab("c", "2026-01-03T00:00:00.000Z"),
    tab("d", "2026-01-10T00:00:00.000Z"),
  ];
  const openedAt: Record<string, number> = { a: 3, c: 9, d: 12 };
  const sort = (
    order: Parameters<typeof sortSidebarTabs>[1]["order"],
    direction: "desc" | "asc" = "desc",
    manualRanks: Record<string, number> = {},
  ) =>
    sortSidebarTabs(tabs, {
      order,
      direction,
      manualRanks,
      getKey: (t) => t.key,
      getTimestamp: (t, by) => sidebarTabSortTimestamp(t, by, openedAt[t.key]),
    }).map((t) => t.key);

  it("orders by creation either way", () => {
    expect(sort("created_at")).toEqual(["d", "c", "b", "a"]);
    expect(sort("created_at", "asc")).toEqual(["a", "b", "c", "d"]);
  });

  it("orders by latest response, counting a running turn from when it was sent", () => {
    // A tab that never had a turn counts from its creation, so a new tab sorts as the newest.
    expect(sort("latest_response")).toEqual(["d", "b", "a", "c"]);
    expect(sort("latest_response", "asc")).toEqual(["c", "a", "b", "d"]);
  });

  it("orders by when each tab was last opened here, unopened tabs last", () => {
    expect(sort("last_opened")).toEqual(["d", "c", "a", "b"]);
    expect(sort("last_opened", "asc")).toEqual(["a", "c", "d", "b"]);
  });

  it("follows dragged ranks in manual order, with undragged tabs after in opening order", () => {
    expect(sort("manual")).toEqual(["a", "b", "c", "d"]);
    expect(sort("manual", "desc", { c: 0, a: 1 })).toEqual(["c", "a", "b", "d"]);
  });

  it("holds the order under the pointer, adding new tabs after it", () => {
    expect(holdSidebarTabOrder(["b", "a", "d", "c"], ["a", "b", "gone", "c"], (k) => k)).toEqual([
      "a",
      "b",
      "c",
      "d",
    ]);
  });

  it("counts the tabs a hide or show control lists, capped by the sidebar limit", () => {
    expect(sidebarTabToggleCount({ listed: 19, limit: 4, expanded: false })).toBe(4);
    expect(sidebarTabToggleCount({ listed: 19, limit: null, expanded: false })).toBe(19);
    expect(sidebarTabToggleCount({ listed: 3, limit: 4, expanded: false })).toBe(3);
    expect(sidebarTabToggleCount({ listed: 19, limit: 4, expanded: true })).toBe(19);
    expect(sidebarTabToggleCount({ listed: 1, limit: 4, expanded: false })).toBe(1);
    expect(sidebarTabToggleLabel(true, 4)).toBe("Hide 4 tabs");
    expect(sidebarTabToggleLabel(false, 4)).toBe("Show 4 tabs");
    expect(sidebarTabToggleLabel(true, 1)).toBe("Hide 1 tab");
  });

  it("limits a group to N rows, the open tab taking the last slot when it would be hidden", () => {
    const keys = ["a", "b", "c", "d", "e"];
    expect(limitSidebarTabs(keys, null, ["e"], (k) => k)).toEqual({ shown: keys, hidden: [] });
    expect(limitSidebarTabs(keys, 5, ["e"], (k) => k)).toEqual({ shown: keys, hidden: [] });
    expect(limitSidebarTabs(keys, 3, ["b"], (k) => k)).toEqual({
      shown: ["a", "b", "c"],
      hidden: ["d", "e"],
    });
    expect(limitSidebarTabs(keys, 3, ["e"], (k) => k)).toEqual({
      shown: ["a", "b", "e"],
      hidden: ["c", "d"],
    });
    // A split keeps both of its chats listed.
    expect(limitSidebarTabs(keys, 3, ["e", "d"], (k) => k)).toEqual({
      shown: ["a", "d", "e"],
      hidden: ["b", "c"],
    });
  });

  it("pairs a dragged tab with the row it rests on, and sorts once it passes the middle", () => {
    // Rows a, b, c, d are 10px tall at 0, 10, 20, 30.
    const keys = ["a", "b", "c", "d"];
    const slots = keys.map((_, index) => ({ top: index * 10, height: 10 }));
    const target = (activeKey: string, overKey: string | null, centerY: number) =>
      resolveSidebarTabPairTarget({ keys, slots, activeKey, overKey, centerY });
    // Dragging a down: the top of b aims at b, its lower half sorts.
    expect(target("a", "a", 5)).toBeNull();
    expect(target("a", "a", 12)).toBe("b");
    expect(target("a", "a", 16)).toBeNull();
    // After sorting a past b, b sits in the first slot and c is next below.
    expect(target("a", "b", 22)).toBe("c");
    expect(target("a", "b", 8)).toBe("b");
    expect(target("a", "b", 3)).toBeNull();
    // Dragging d up enters c from below.
    expect(target("d", null, 28)).toBe("c");
    expect(target("d", null, 23)).toBeNull();
  });

  it("lists a group's other tabs where the sidebar shows them, split at its more row", () => {
    const tabs = ["a", "b", "c", "d", "e", "f"];
    const siblings = (input: { listsRow: boolean; openKey: string }) =>
      sidebarSiblingTabs(tabs, {
        ...input,
        order: "manual",
        direction: "asc",
        getKey: (k) => k,
        getTimestamp: () => null,
        manualRanks: { f: 0, e: 1 },
        limit: 3,
      });
    // A card sorts every tab; the open one keeps its slot and leaves the list.
    expect(siblings({ listsRow: true, openKey: "b" })).toEqual({
      shown: ["f", "e"],
      hidden: ["a", "c", "d"],
    });
    // Open past the limit, it takes the last slot as in the sidebar.
    expect(siblings({ listsRow: true, openKey: "d" })).toEqual({
      shown: ["f", "e"],
      hidden: ["a", "b", "c"],
    });
    // A slim row stands for the first tab and limits only the rest.
    expect(siblings({ listsRow: false, openKey: "f" })).toEqual({
      shown: ["a", "e", "b"],
      hidden: ["c", "d"],
    });
  });

  it("places a dropped tab beside the shown tab it lands next to", () => {
    const order = ["a", "b", "c", "d", "e"];
    // Shown a, b, e (e is open past the limit); hidden c, d keep their places.
    expect(moveSidebarTab(order, ["a", "b", "e"], "a", "b")).toEqual(["b", "a", "c", "d", "e"]);
    expect(moveSidebarTab(order, ["a", "b", "e"], "e", "a")).toEqual(["e", "a", "b", "c", "d"]);
    expect(moveSidebarTab(order, ["a", "b", "e"], "a", "e")).toEqual(["b", "c", "d", "e", "a"]);
    expect(moveSidebarTab(order, ["a", "b", "e"], "a", "a")).toEqual(order);
  });

  it("stores a group's ranks, dropping ranks for threads that are gone", () => {
    expect(
      withSidebarTabRanks({ x: 0, gone: 1, a: 4 }, ["b", "a"], new Set(["x", "a", "b"])),
    ).toEqual({ x: 0, a: 1, b: 0 });
  });
});

describe("withoutRemovedCheckout", () => {
  const worktree = { branch: "t3/task", worktreePath: "/worktrees/task" };
  const local = { branch: "main", worktreePath: null };
  const removed = { branch: null, worktreePath: null };
  const tracking = { trackedFolders: [{ path: "/work/wrapper/api" }] };

  it.each([
    {
      why: "status still loading",
      thread: worktree,
      isRepo: undefined,
      project: null,
      to: worktree,
    },
    { why: "a live checkout", thread: worktree, isRepo: true, project: null, to: worktree },
    { why: "a removed worktree", thread: worktree, isRepo: false, project: null, to: removed },
    {
      why: "a removed worktree of a project tracking nothing",
      thread: worktree,
      isRepo: false,
      project: { trackedFolders: [] },
      to: removed,
    },
    {
      why: "a plain task folder of a project with tracked folders",
      thread: worktree,
      isRepo: false,
      project: tracking,
      to: worktree,
    },
    {
      why: "a local thread whose project folder is not a repository",
      thread: local,
      isRepo: false,
      project: tracking,
      to: removed,
    },
  ])("$why", ({ thread, isRepo, project, to }) => {
    expect(withoutRemovedCheckout(thread, { isRepo }, project)).toEqual(to);
  });
});

describe("orderItemsByPreferredIds", () => {
  it("keeps preferred ids first, skips stale ids, and preserves the relative order of remaining items", () => {
    const ordered = orderItemsByPreferredIds({
      items: [
        { id: ProjectId.make("project-1"), name: "One" },
        { id: ProjectId.make("project-2"), name: "Two" },
        { id: ProjectId.make("project-3"), name: "Three" },
      ],
      preferredIds: [
        ProjectId.make("project-3"),
        ProjectId.make("project-missing"),
        ProjectId.make("project-1"),
      ],
      getId: (project) => project.id,
    });

    expect(ordered.map((project) => project.id)).toEqual([
      ProjectId.make("project-3"),
      ProjectId.make("project-1"),
      ProjectId.make("project-2"),
    ]);
  });

  it("does not duplicate items when preferred ids repeat", () => {
    const ordered = orderItemsByPreferredIds({
      items: [
        { id: ProjectId.make("project-1"), name: "One" },
        { id: ProjectId.make("project-2"), name: "Two" },
      ],
      preferredIds: [
        ProjectId.make("project-2"),
        ProjectId.make("project-1"),
        ProjectId.make("project-2"),
      ],
      getId: (project) => project.id,
    });

    expect(ordered.map((project) => project.id)).toEqual([
      ProjectId.make("project-2"),
      ProjectId.make("project-1"),
    ]);
  });

  it("honors projectOrder physical keys via getProjectOrderKey", async () => {
    const { getProjectOrderKey } = await import("@t3tools/client-runtime/state/project-grouping");
    const projects = [
      {
        environmentId: EnvironmentId.make("environment-local"),
        id: ProjectId.make("id-alpha"),
        workspaceRoot: "/work/alpha",
      },
      {
        environmentId: EnvironmentId.make("environment-local"),
        id: ProjectId.make("id-beta"),
        workspaceRoot: "/work/beta",
      },
      {
        environmentId: EnvironmentId.make("environment-local"),
        id: ProjectId.make("id-gamma"),
        workspaceRoot: "/work/gamma",
      },
    ];
    const ordered = orderItemsByPreferredIds({
      items: projects,
      preferredIds: [getProjectOrderKey(projects[2]!), getProjectOrderKey(projects[0]!)],
      getId: getProjectOrderKey,
    });

    expect(ordered.map((project) => project.workspaceRoot)).toEqual([
      "/work/gamma",
      "/work/alpha",
      "/work/beta",
    ]);
  });

  it("resolves legacy preference aliases without materializing project state", () => {
    const ordered = orderItemsByPreferredIds({
      items: [
        { id: "physical-a", cwd: "/work/a" },
        { id: "physical-b", cwd: "/work/b" },
        { id: "physical-c", cwd: "/work/c" },
      ],
      preferredIds: ["legacy:/work/c", "legacy:/work/a"],
      getId: (project) => project.id,
      getPreferenceIds: (project) => [project.id, `legacy:${project.cwd}`],
    });

    expect(ordered.map((project) => project.id)).toEqual([
      "physical-c",
      "physical-a",
      "physical-b",
    ]);
  });
});

describe("resolveAdjacentThreadId", () => {
  it("resolves adjacent thread ids in ordered sidebar traversal", () => {
    const threads = [
      ThreadId.make("thread-1"),
      ThreadId.make("thread-2"),
      ThreadId.make("thread-3"),
    ];

    expect(
      resolveAdjacentThreadId({
        threadIds: threads,
        currentThreadId: threads[1] ?? null,
        direction: "previous",
      }),
    ).toBe(threads[0]);
    expect(
      resolveAdjacentThreadId({
        threadIds: threads,
        currentThreadId: threads[1] ?? null,
        direction: "next",
      }),
    ).toBe(threads[2]);
    expect(
      resolveAdjacentThreadId({
        threadIds: threads,
        currentThreadId: null,
        direction: "next",
      }),
    ).toBe(threads[0]);
    expect(
      resolveAdjacentThreadId({
        threadIds: threads,
        currentThreadId: null,
        direction: "previous",
      }),
    ).toBe(threads[2]);
    expect(
      resolveAdjacentThreadId({
        threadIds: threads,
        currentThreadId: threads[0] ?? null,
        direction: "previous",
      }),
    ).toBeNull();
  });
});

describe("isContextMenuPointerDown", () => {
  it("treats secondary-button presses as context menu gestures on all platforms", () => {
    expect(
      isContextMenuPointerDown({
        button: 2,
        ctrlKey: false,
        isMac: false,
      }),
    ).toBe(true);
  });

  it("treats ctrl+primary-click as a context menu gesture on macOS", () => {
    expect(
      isContextMenuPointerDown({
        button: 0,
        ctrlKey: true,
        isMac: true,
      }),
    ).toBe(true);
  });

  it("does not treat ctrl+primary-click as a context menu gesture off macOS", () => {
    expect(
      isContextMenuPointerDown({
        button: 0,
        ctrlKey: true,
        isMac: false,
      }),
    ).toBe(false);
  });
});

describe("resolveSidebarThreadStatus", () => {
  const runtime = {
    status: "running" as const,
    activeRunId: null,
    providerInstanceId: ProviderInstanceId.make("codex"),
    providerName: "Codex",
    lastError: null,
    updatedAt: "2026-03-09T10:00:00.000Z",
  };

  const idle = { hasPendingApprovals: false, hasPendingUserInput: false, runtime: null };

  it("prioritizes approval over a running runtime", () => {
    expect(
      resolveSidebarThreadStatus({
        ...idle,
        hasPendingApprovals: true,
        runtime,
        blockedOnThreadWait: true,
      }),
    ).toBe("approval");
  });

  it("prioritizes awaiting input over a running runtime, below approval", () => {
    expect(
      resolveSidebarThreadStatus({
        ...idle,
        hasPendingUserInput: true,
        runtime,
        blockedOnThreadWait: true,
      }),
    ).toBe("input");
    expect(
      resolveSidebarThreadStatus({
        ...idle,
        hasPendingApprovals: true,
        hasPendingUserInput: true,
        blockedOnThreadWait: true,
        runtime,
      }),
    ).toBe("approval");
  });

  it("reports working for running and starting runtimes", () => {
    expect(resolveSidebarThreadStatus({ ...idle, runtime })).toBe("working");
    expect(
      resolveSidebarThreadStatus({
        ...idle,
        runtime: { ...runtime, status: "starting" as const },
        blockedOnThreadWait: true,
      }),
    ).toBe("working");
  });

  it("shows a waiting guest message as a Request, below the agent's own requests", () => {
    expect(resolveSidebarThreadStatus({ ...idle, pendingGuestMessageCount: 1, runtime })).toBe(
      "request",
    );
    expect(
      resolveSidebarThreadStatus({
        ...idle,
        hasPendingUserInput: true,
        pendingGuestMessageCount: 1,
      }),
    ).toBe("input");
  });

  it("keeps usage-limit stops Limited and visible until the thread recovers", () => {
    const limited = {
      ...runtime,
      status: "failed" as const,
      lastError: "Plan limit reached",
      lastErrorClass: "usage_limit" as const,
    };
    expect(resolveSidebarThreadStatus({ ...idle, runtime: limited })).toBe("limited");
    expect(
      resolveSidebarThreadStatus({ ...idle, runtime: { ...limited, status: "running" } }),
    ).toBe("working");
    expect(
      resolveSidebarThreadStatus({ ...idle, runtime: { ...limited, status: "completed" } }),
    ).toBe("ready");
    expect(
      shouldRecedeSidebarThread({
        status: "limited",
        isUnread: false,
        isWoke: false,
        isActive: false,
        isSelected: false,
      }),
    ).toBe(false);
  });

  it("reports worktree setup as preparing, and failed only while the latest run failed", () => {
    expect(
      resolveSidebarThreadStatus({
        ...idle,
        runtime: { ...runtime, status: "preparing" as const },
      }),
    ).toBe("preparing");
    expect(
      resolveSidebarThreadStatus({
        ...idle,
        runtime: { ...runtime, status: "failed" as const, lastError: "boom" },
      }),
    ).toBe("failed");
    expect(
      resolveSidebarThreadStatus({
        ...idle,
        runtime: { ...runtime, status: "completed" as const, lastError: "persisted" },
      }),
    ).toBe("ready");
    expect(
      resolveSidebarThreadStatus({
        ...idle,
        runtime: { ...runtime, status: "idle" as const, lastError: "persisted" },
      }),
    ).toBe("waiting");
  });

  it("titles the window with live work and requests only", () => {
    const cases = [
      [{ ...idle, hasPendingApprovals: true, runtime }, "Needs approval"],
      [{ ...idle, hasPendingUserInput: true }, "Needs your input"],
      [{ ...idle, runtime: { ...runtime, status: "preparing" as const } }, "Working"],
      [{ ...idle, runtime }, "Working"],
      [{ ...idle, runtime, pendingGuestMessageCount: 1 }, "Working"],
      [{ ...idle, runtime, blockedOnThreadWait: true }, "Working"],
      [{ ...idle, runtime: { ...runtime, status: "idle" as const } }, null],
      [{ ...idle, runtime: { ...runtime, status: "failed" as const } }, null],
      [{ ...idle, runtime: { ...runtime, status: "completed" as const } }, null],
      [idle, null],
    ] as const;
    for (const [thread, title] of cases) {
      expect(resolveWindowTitleThreadStatus(thread)).toBe(title);
    }
  });
  it("defaults to ready with no runtime", () => {
    expect(resolveSidebarThreadStatus(idle)).toBe("ready");
  });

  it("keeps a waiting runtime visible ahead of unread and woke presentation", () => {
    expect(resolveSidebarV2TopStatus({ status: "waiting", isUnread: true, isWoke: true })).toBe(
      "waiting",
    );
  });

  it("keeps Waiting static while Working shows elapsed duration", () => {
    expect(shouldShowSidebarV2Duration("waiting")).toBe(false);
    expect(shouldShowSidebarV2Duration("working")).toBe(true);
  });
});

describe("pullRequestMatchesSearchQuery", () => {
  const branchPullRequest = {
    projectId: ProjectId.make("project"),
    repository: "pingdotgg/t3code",
    number: 123,
    url: "https://github.com/pingdotgg/t3code/pull/123",
  };

  it("matches when every query token appears in the PR's terms", () => {
    expect(pullRequestMatchesSearchQuery({ branchPullRequest }, "123")).toBe(true);
    expect(pullRequestMatchesSearchQuery({ branchPullRequest }, "pingdotgg/t3code #123")).toBe(
      true,
    );
  });

  it("rejects queries with a token the PR does not carry, and blank queries", () => {
    expect(pullRequestMatchesSearchQuery({ branchPullRequest }, "rebase 123")).toBe(false);
    expect(pullRequestMatchesSearchQuery({ branchPullRequest }, "   ")).toBe(false);
  });
});

describe("resolveSidebarRowStatus", () => {
  const failedRuntime = {
    status: "failed" as const,
    activeRunId: null,
    providerInstanceId: ProviderInstanceId.make("codex"),
    providerName: "Codex",
    lastError: "Provider turn failed.",
    updatedAt: "2026-03-09T10:05:00.000Z",
  };
  const failed = {
    hasActionableProposedPlan: false,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    interactionMode: "default" as const,
    runtime: failedRuntime,
    latestRun: { ...makeLatestRun(), status: "failed" as const },
  };

  it("settles a failure the user opened to ready, without showing Done", () => {
    expect(resolveSidebarRowStatus({ ...failed, lastVisitedAt: undefined })).toBe("failed");

    const opened = { ...failed, lastVisitedAt: "2026-03-09T10:06:00.000Z" };
    expect(resolveSidebarRowStatus(opened)).toBe("ready");
    expect(hasUnseenCompletion(opened)).toBe(false);
    // A runtime failure without a failed run has no date, so a visit cannot settle it.
    expect(resolveSidebarRowStatus({ ...opened, latestRun: null })).toBe("failed");
  });

  it("does not show a stopped run as an unseen completion", () => {
    for (const status of ["interrupted", "cancelled"] as const) {
      const stopped = {
        ...failed,
        runtime: { ...failedRuntime, status, lastError: null },
        latestRun: { ...makeLatestRun(), status },
        lastVisitedAt: "2026-03-09T10:01:00.000Z",
      };
      expect(hasUnseenCompletion(stopped)).toBe(false);
      expect(resolveThreadStatusPill({ thread: stopped })).toBeNull();
    }
  });
});

describe("searchSidebarThreads", () => {
  const searchThread = (id: string, title: string, latestUserMessageAt: string) => ({
    environmentId: localEnvironmentId,
    id: ThreadId.make(id),
    title,
    branch: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: latestUserMessageAt,
    latestUserMessageAt,
    opens: null,
  });
  const threads = [
    searchThread("thread-1", "Fix workspace search", "2026-10-20T00:00:00.000Z"),
    searchThread("thread-2", "Review providers", "2026-10-22T00:00:00.000Z"),
    searchThread("thread-3", "WORKTREE cleanup", "2026-09-01T00:00:00.000Z"),
    searchThread("thread-4", "Homework notes", "2026-10-22T00:00:00.000Z"),
  ];
  const now = Date.parse("2026-10-23T00:00:00.000Z");
  const contentKeys = (...ids: ReadonlyArray<string>) =>
    new Set(
      ids.map((id) =>
        threadSearchMatchKey({ environmentId: localEnvironmentId, threadId: ThreadId.make(id) }),
      ),
    );

  it("ranks word matches by recent use, then lists message matches once", () => {
    expect(searchSidebarThreads(threads, "work", contentKeys("thread-1", "thread-2"), now)).toEqual(
      {
        titleMatches: [threads[0], threads[2], threads[3]],
        contentMatches: [threads[1]],
      },
    );
  });

  it("matches an independent tab group name without losing tab title search", () => {
    const names = new Map([[`${localEnvironmentId}:thread-2`, "Search project"]]);
    expect(
      searchSidebarThreads(threads, "search project", new Set(), now, names).titleMatches,
    ).toEqual([threads[1]]);
    expect(searchSidebarThreads(threads, "providers", new Set(), now, names).titleMatches).toEqual([
      threads[1],
    ]);
  });

  it("ignores content matches outside the sidebar collection", () => {
    expect(
      searchSidebarThreads(threads, "work", contentKeys("thread-missing"), now).contentMatches,
    ).toEqual([]);
  });
});

describe("resolveWorkingStartedAt", () => {
  const runtime = {
    status: "running" as const,
    providerName: "Codex",
    providerInstanceId: ProviderInstanceId.make("codex"),
    activeRunId: RunId.make("turn-1"),
    lastError: null,
    updatedAt: "2026-03-09T10:02:00.000Z",
  };

  it("uses the running run's start time", () => {
    expect(
      resolveWorkingStartedAt({
        latestRun: makeLatestRun({ completedAt: null }),
        runtime,
      }),
    ).toBe("2026-03-09T10:00:00.000Z");
  });

  it("uses the request time while a run awaits adoption", () => {
    expect(
      resolveWorkingStartedAt({
        latestRun: makeLatestRun({ startedAt: null, completedAt: null }),
        runtime,
      }),
    ).toBe("2026-03-09T10:00:00.000Z");
  });

  it("does not invent a start from activity updates when the newest run completed", () => {
    expect(
      resolveWorkingStartedAt({
        latestRun: makeLatestRun(),
        runtime,
      }),
    ).toBeNull();
  });

  it("skips a malformed startedAt instead of returning it", () => {
    expect(
      resolveWorkingStartedAt({
        latestRun: makeLatestRun({ startedAt: "not-a-date", completedAt: null }),
        runtime,
      }),
    ).toBe("2026-03-09T10:00:00.000Z");
  });

  it.each(["queued", "cancelled"] as const)(
    "shares the detail timer when a newer run is %s",
    (status) => {
      const activityStartedAt = "2026-03-09T10:00:00.000Z";
      const latestRun = {
        ...makeLatestRun(),
        runId: RunId.make("newer-run"),
        status,
        startedAt: null,
        completedAt: status === "queued" ? null : "2026-03-09T10:05:00.000Z",
      };
      for (const updatedAt of ["2026-03-09T10:30:00.000Z", "2026-03-09T10:50:00.000Z"]) {
        const activeRuntime = { ...runtime, updatedAt, activityStartedAt };
        expect(resolveWorkingStartedAt({ latestRun, runtime: activeRuntime })).toBe(
          activityStartedAt,
        );
        expect(deriveActiveWorkStartedAt(latestRun, activeRuntime, updatedAt)).toBe(
          activityStartedAt,
        );
      }
      expect(
        deriveActiveWorkStartedAt(
          latestRun,
          { ...runtime, activityStartedAt: null },
          "2026-03-09T10:50:00.000Z",
        ),
      ).toBeNull();
    },
  );

  it("returns null with neither a running run nor a runtime", () => {
    expect(resolveWorkingStartedAt({ latestRun: null, runtime: null })).toBeNull();
  });
});

describe("formatWorkingDurationLabel", () => {
  it("formats seconds, minutes, and hours", () => {
    expect(formatWorkingDurationLabel(0)).toBe("0s");
    expect(formatWorkingDurationLabel(42_000)).toBe("42s");
    expect(formatWorkingDurationLabel(5 * 60_000)).toBe("5m");
    expect(formatWorkingDurationLabel(90 * 60_000)).toBe("1h 30m");
  });

  it("clamps negative and non-finite elapsed values to zero", () => {
    expect(formatWorkingDurationLabel(-5_000)).toBe("0s");
    expect(formatWorkingDurationLabel(Number.NaN)).toBe("0s");
  });
});

describe("resolveThreadStatusPill", () => {
  const baseThread = {
    hasActionableProposedPlan: false,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    interactionMode: "plan" as const,
    latestRun: null,
    lastVisitedAt: undefined,
    runtime: {
      status: "running" as const,
      providerName: "Codex",
      providerInstanceId: ProviderInstanceId.make("codex"),
      activeRunId: "turn-1" as never,
      lastError: null,
      updatedAt: "2026-03-09T10:00:00.000Z",
    },
  };

  it("shows pending approval before all other statuses", () => {
    expect(
      resolveThreadStatusPill({
        thread: {
          ...baseThread,
          hasPendingApprovals: true,
          hasPendingUserInput: true,
          blockedOnThreadWait: true,
        },
      }),
    ).toMatchObject({ label: "Pending Approval", pulse: false });
  });

  it("shows awaiting input when plan mode is blocked on user answers", () => {
    expect(
      resolveThreadStatusPill({
        thread: {
          ...baseThread,
          hasPendingUserInput: true,
          blockedOnThreadWait: true,
        },
      }),
    ).toMatchObject({ label: "Awaiting Input", pulse: false });
  });

  it("falls back to working when the thread is actively running without blockers", () => {
    expect(
      resolveThreadStatusPill({
        thread: baseThread,
      }),
    ).toMatchObject({ label: "Working", pulse: true });
  });

  it.each([
    ["connecting", "connecting", "Connecting"],
    ["reconnecting", "reconnecting", "Reconnecting"],
    ["offline", "offline", "Offline"],
    ["error", "offline", "Offline"],
    ["unsupported", "offline", "Offline"],
    ["available", "offline", "Offline"],
    ["connected", "working", "Working"],
    [undefined, "working", "Working"],
  ] as const)(
    "presents cached running work with connection phase %s",
    (connectionPhase, status, label) => {
      const thread = { ...baseThread, connectionPhase };
      expect(resolveSidebarThreadStatus(thread)).toBe(status);
      expect(resolveThreadStatusPill({ thread })).toMatchObject({
        label,
        pulse: status === "working",
      });
      expect(thread.runtime.status).toBe("running");
    },
  );

  it("keeps cached requests and terminal outcomes when the connection is lost", () => {
    const thread = { ...baseThread, connectionPhase: "reconnecting" as const };
    expect(
      resolveThreadStatusPill({ thread: { ...thread, hasPendingApprovals: true } })?.label,
    ).toBe("Pending Approval");
    expect(
      resolveThreadStatusPill({ thread: { ...thread, hasPendingUserInput: true } })?.label,
    ).toBe("Awaiting Input");
    for (const status of ["failed", "completed", "cancelled", "interrupted", "idle"] as const) {
      const online = {
        ...baseThread,
        runtime: { ...baseThread.runtime, status, activeRunId: null },
      };
      const disconnected = { ...online, connectionPhase: "reconnecting" as const };
      expect(resolveSidebarThreadStatus(disconnected)).toBe(resolveSidebarThreadStatus(online));
      expect(resolveThreadStatusPill({ thread: disconnected })).toEqual(
        resolveThreadStatusPill({ thread: online }),
      );
    }
  });

  it("shows an active thread wait without a pulse and resumes Working when it ends", () => {
    const blocked = { ...baseThread, blockedOnThreadWait: true };
    expect(resolveSidebarThreadStatus(blocked)).toBe("waiting");
    expect(resolveThreadStatusPill({ thread: blocked })).toMatchObject({
      label: "Waiting",
      pulse: false,
    });

    const resumed = { ...blocked, blockedOnThreadWait: false };
    expect(resolveSidebarThreadStatus(resumed)).toBe("working");
    expect(resolveThreadStatusPill({ thread: resumed })).toMatchObject({
      label: "Working",
      pulse: true,
    });
  });

  it("shows waiting for an idle thread with pending background tasks", () => {
    expect(
      resolveThreadStatusPill({
        thread: {
          ...baseThread,
          pendingBackgroundTasks: [
            { taskId: "bg-1", description: "Watch build", kind: "monitor", awaited: true },
          ],
          runtime: {
            ...baseThread.runtime,
            status: "idle",
            activeRunId: null,
          },
        },
      }),
    ).toMatchObject({
      label: "Waiting",
      colorClass: "text-sidebar-muted-foreground",
      dotClass: "bg-sidebar-muted-foreground",
      pulse: false,
    });
  });

  it("keeps an active turn working when background tasks are also present", () => {
    expect(
      resolveThreadStatusPill({
        thread: {
          ...baseThread,
          pendingBackgroundTasks: [{ taskId: "bg-1", description: "sleep 20", kind: "command" }],
        },
      }),
    ).toMatchObject({ label: "Working", pulse: true });
  });

  it("does not show waiting after the background task roster clears", () => {
    expect(
      resolveThreadStatusPill({
        thread: {
          ...baseThread,
          pendingBackgroundTasks: [],
          runtime: {
            ...baseThread.runtime,
            status: "idle",
            activeRunId: null,
          },
        },
      }),
    ).toBeNull();
  });

  it("shows plan ready when a settled plan turn has a proposed plan ready for follow-up", () => {
    expect(
      resolveThreadStatusPill({
        thread: {
          ...baseThread,
          hasActionableProposedPlan: true,
          latestRun: makeLatestRun(),
          runtime: {
            ...baseThread.runtime,
            status: "completed",
            activeRunId: null,
          },
        },
      }),
    ).toMatchObject({ label: "Plan Ready", pulse: false });
  });

  it("does not manufacture completed state without a client visit marker", () => {
    expect(
      resolveThreadStatusPill({
        thread: {
          ...baseThread,
          latestRun: makeLatestRun(),
          runtime: {
            ...baseThread.runtime,
            status: "completed",
            activeRunId: null,
          },
        },
      }),
    ).toBeNull();
  });

  it("shows completed when there is an unseen completion and no active blocker", () => {
    expect(
      resolveThreadStatusPill({
        thread: {
          ...baseThread,
          interactionMode: "default",
          latestRun: makeLatestRun(),
          lastVisitedAt: "2026-03-09T10:04:00.000Z",
          runtime: {
            ...baseThread.runtime,
            status: "completed",
            activeRunId: null,
          },
        },
      }),
    ).toMatchObject({ label: "Completed", pulse: false });
  });

  it("shows failed, not completed, when the unseen run failed", () => {
    const failed = {
      ...baseThread,
      interactionMode: "default" as const,
      latestRun: { ...makeLatestRun(), status: "failed" as const },
      lastVisitedAt: "2026-03-09T10:04:00.000Z",
      runtime: {
        ...baseThread.runtime,
        status: "failed" as const,
        activeRunId: null,
        lastError: "Provider turn failed.",
      },
    };
    expect(resolveThreadStatusPill({ thread: failed })).toMatchObject({
      label: "Failed",
      pulse: false,
    });
    // The failure sends the thread to the inbox, so its pill must not say it is still waiting.
    const watching = {
      ...failed,
      pendingBackgroundTasks: [
        {
          taskId: "pr-watch",
          description: "Watching pull request #7",
          kind: "monitor" as const,
          awaited: true as const,
        },
      ],
    };
    expect(isSidebarThreadWorking(watching)).toBe(false);
    expect(resolveThreadStatusPill({ thread: watching })).toMatchObject({ label: "Failed" });
    // A run blocked on another thread is still waiting, as its sidebar row says.
    const blocked = {
      ...watching,
      runtime: { ...failed.runtime, status: "running" as const },
      blockedOnThreadWait: true,
    };
    expect(resolveSidebarThreadStatus(blocked)).toBe("waiting");
    expect(resolveThreadStatusPill({ thread: blocked })).toMatchObject({ label: "Waiting" });
  });

  it("shows failed for a thread nobody has opened yet", () => {
    expect(
      resolveThreadStatusPill({
        thread: {
          ...baseThread,
          interactionMode: "default",
          latestRun: { ...makeLatestRun(), status: "failed" },
          lastVisitedAt: null,
          runtime: { ...baseThread.runtime, status: "failed", activeRunId: null },
        },
      }),
    ).toMatchObject({ label: "Failed" });
  });

  it("shows failed, not plan ready, when a plan run proposed a plan and then failed", () => {
    expect(
      resolveThreadStatusPill({
        thread: {
          ...baseThread,
          hasActionableProposedPlan: true,
          latestRun: { ...makeLatestRun(), status: "failed" },
          lastVisitedAt: "2026-03-09T10:04:00.000Z",
          runtime: { ...baseThread.runtime, status: "failed", activeRunId: null },
        },
      }),
    ).toMatchObject({ label: "Failed" });
  });

  it("drops the failed pill once the failure has been seen", () => {
    expect(
      resolveThreadStatusPill({
        thread: {
          ...baseThread,
          interactionMode: "default",
          latestRun: { ...makeLatestRun(), status: "failed" },
          lastVisitedAt: "2026-03-09T10:06:00.000Z",
          runtime: { ...baseThread.runtime, status: "failed", activeRunId: null },
        },
      }),
    ).toBeNull();
  });
});

function makeProject(overrides: Partial<Project> = {}): Project {
  const { defaultModelSelection, ...rest } = overrides;
  return {
    id: ProjectId.make("project-1"),
    environmentId: localEnvironmentId,
    title: "Project",
    workspaceRoot: "/tmp/project",
    repositoryIdentity: null,
    defaultModelSelection: {
      instanceId: ProviderInstanceId.make("codex"),
      model: "gpt-5.4",
      ...defaultModelSelection,
    },
    createdAt: "2026-03-09T10:00:00.000Z",
    updatedAt: "2026-03-09T10:00:00.000Z",
    scripts: [],
    ...rest,
  };
}

function makeThread(overrides: ThreadFixtureOverrides = {}): Thread {
  return makeThreadFixture({
    id: ThreadId.make("thread-1"),
    environmentId: localEnvironmentId,
    projectId: ProjectId.make("project-1"),
    title: "Thread",
    modelSelection: {
      instanceId: ProviderInstanceId.make("codex"),
      model: "gpt-5.4",
      ...overrides?.modelSelection,
    },
    runtimeMode: DEFAULT_RUNTIME_MODE,
    interactionMode: DEFAULT_INTERACTION_MODE,
    runtime: null,
    messages: [],
    proposedPlans: [],
    createdAt: "2026-03-09T10:00:00.000Z",
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    deletedAt: null,
    updatedAt: "2026-03-09T10:00:00.000Z",
    latestRun: null,
    branch: null,
    worktreePath: null,
    ...overrides,
  });
}

describe("getFallbackThreadIdAfterDelete", () => {
  it("returns the top remaining thread in the deleted thread's project sidebar order", () => {
    const fallbackThreadId = getFallbackThreadIdAfterDelete({
      delegatedUnderParent: new Set(),
      now: "2026-03-09T10:30:00.000Z",
      threads: [
        makeThread({
          id: ThreadId.make("thread-oldest"),
          projectId: ProjectId.make("project-1"),
          createdAt: "2026-03-09T10:00:00.000Z",
          messages: [],
        }),
        makeThread({
          id: ThreadId.make("thread-active"),
          projectId: ProjectId.make("project-1"),
          createdAt: "2026-03-09T10:05:00.000Z",
          messages: [],
        }),
        makeThread({
          id: ThreadId.make("thread-newest"),
          projectId: ProjectId.make("project-1"),
          createdAt: "2026-03-09T10:10:00.000Z",
          messages: [],
        }),
        makeThread({
          id: ThreadId.make("thread-other-project"),
          projectId: ProjectId.make("project-2"),
          createdAt: "2026-03-09T10:20:00.000Z",
          messages: [],
        }),
      ],
      deletedThreadId: ThreadId.make("thread-active"),
      sortOrder: "created_at",
    });

    expect(fallbackThreadId).toBe(ThreadId.make("thread-newest"));
  });

  it("skips other threads being deleted in the same action", () => {
    const fallbackThreadId = getFallbackThreadIdAfterDelete({
      threads: [
        makeThread({
          id: ThreadId.make("thread-active"),
          projectId: ProjectId.make("project-1"),
          createdAt: "2026-03-09T10:05:00.000Z",
          messages: [],
        }),
        makeThread({
          id: ThreadId.make("thread-newest"),
          projectId: ProjectId.make("project-1"),
          createdAt: "2026-03-09T10:10:00.000Z",
          messages: [],
        }),
        makeThread({
          id: ThreadId.make("thread-next"),
          projectId: ProjectId.make("project-1"),
          createdAt: "2026-03-09T10:07:00.000Z",
          messages: [],
        }),
      ],
      deletedThreadId: ThreadId.make("thread-active"),
      deletedThreadIds: new Set([ThreadId.make("thread-active"), ThreadId.make("thread-newest")]),
      sortOrder: "created_at",
      now: "2026-03-09T10:10:00.000Z",
      delegatedUnderParent: new Set(),
    });

    expect(fallbackThreadId).toBe(ThreadId.make("thread-next"));
  });

  it.each([
    [
      "snoozed",
      { snoozedUntil: "2099-01-01T00:00:00.000Z", snoozedAt: "2026-03-09T10:06:00.000Z" },
    ],
    ["delegated", { id: ThreadId.make("thread-delegated") }],
    ["settled", { settledOverride: "settled", settledAt: "2026-03-09T10:06:00.000Z" }],
    [
      "side chat",
      {
        lineage: {
          rootThreadId: ThreadId.make("thread-visible"),
          parentThreadId: ThreadId.make("thread-visible"),
          relationshipToParent: "fork",
          sideChat: true,
        },
      },
    ],
    [
      "subagent",
      {
        lineage: {
          rootThreadId: ThreadId.make("thread-visible"),
          parentThreadId: ThreadId.make("thread-visible"),
          relationshipToParent: "subagent",
        },
      },
    ],
  ] as const)("skips a %s thread the sidebar does not list", (_state, parked) => {
    const fallbackThreadId = getFallbackThreadIdAfterDelete({
      threads: [
        makeThread({
          id: ThreadId.make("thread-visible"),
          createdAt: "2026-03-09T10:01:00.000Z",
          updatedAt: "2026-03-09T10:01:00.000Z",
        }),
        makeThread({
          id: ThreadId.make("thread-parked"),
          createdAt: "2026-03-09T10:02:00.000Z",
          updatedAt: "2026-03-09T10:06:00.000Z",
          ...parked,
        }),
        makeThread({
          id: ThreadId.make("thread-active"),
          createdAt: "2026-03-09T10:03:00.000Z",
          updatedAt: "2026-03-09T10:03:00.000Z",
        }),
      ],
      deletedThreadId: ThreadId.make("thread-active"),
      sortOrder: "created_at",
      now: "2026-03-09T10:10:00.000Z",
      delegatedUnderParent: new Set([
        threadKey({
          environmentId: localEnvironmentId,
          threadId: ThreadId.make("thread-delegated"),
        }),
      ]),
    });

    expect(fallbackThreadId).toBe(ThreadId.make("thread-visible"));
  });
});
describe("sortScopedProjectsForSidebar", () => {
  it("keeps identical project ids in different environments separate", () => {
    const remoteEnvironmentId = EnvironmentId.make("environment-remote");
    const sharedProjectId = ProjectId.make("shared-project");
    const projects = [
      makeProject({
        environmentId: localEnvironmentId,
        id: sharedProjectId,
        title: "Local project",
      }),
      makeProject({
        environmentId: remoteEnvironmentId,
        id: sharedProjectId,
        title: "Remote project",
      }),
    ];
    const threads = [
      makeThread({
        environmentId: localEnvironmentId,
        projectId: sharedProjectId,
        updatedAt: "2026-03-09T10:02:00.000Z",
      }),
      makeThread({
        environmentId: remoteEnvironmentId,
        projectId: sharedProjectId,
        updatedAt: "2026-03-09T10:10:00.000Z",
      }),
    ];

    const sorted = sortScopedProjectsForSidebar(projects, threads, "updated_at");

    expect(sorted.map((project) => project.title)).toEqual(["Remote project", "Local project"]);
  });

  it("does not use archived threads as project activity", () => {
    const projects = [
      makeProject({
        id: ProjectId.make("project-visible"),
        title: "Visible project",
        updatedAt: "2026-03-09T10:01:00.000Z",
      }),
      makeProject({
        id: ProjectId.make("project-archived"),
        title: "Archived-only project",
        updatedAt: "2026-03-09T10:00:00.000Z",
      }),
    ];
    const threads = [
      makeThread({
        id: ThreadId.make("thread-visible"),
        projectId: ProjectId.make("project-visible"),
        updatedAt: "2026-03-09T10:02:00.000Z",
      }),
      makeThread({
        id: ThreadId.make("thread-archived"),
        projectId: ProjectId.make("project-archived"),
        updatedAt: "2026-03-09T10:10:00.000Z",
        archivedAt: "2026-03-09T10:11:00.000Z",
      }),
    ];

    const sorted = sortScopedProjectsForSidebar(projects, threads, "updated_at");

    expect(sorted.map((project) => project.title)).toEqual([
      "Visible project",
      "Archived-only project",
    ]);
  });
});

describe("sortLogicalProjectsForSidebar", () => {
  it("uses saved order only in manual mode and activity order otherwise", () => {
    const olderProjectId = ProjectId.make("project-older");
    const newerProjectId = ProjectId.make("project-newer");
    const projects = [
      {
        ...makeProject({ id: olderProjectId, title: "Older project" }),
        projectKey: "logical-older",
        memberProjectRefs: [{ environmentId: localEnvironmentId, projectId: olderProjectId }],
      },
      {
        ...makeProject({ id: newerProjectId, title: "Newer project" }),
        projectKey: "logical-newer",
        memberProjectRefs: [{ environmentId: localEnvironmentId, projectId: newerProjectId }],
      },
    ];
    const threads = [
      makeThread({
        projectId: olderProjectId,
        updatedAt: "2026-03-09T10:01:00.000Z",
      }),
      makeThread({
        id: ThreadId.make("thread-newer"),
        projectId: newerProjectId,
        updatedAt: "2026-03-09T10:05:00.000Z",
      }),
    ];

    expect(sortLogicalProjectsForSidebar(projects, threads, "manual")).toEqual(projects);
    expect(
      sortLogicalProjectsForSidebar(projects, threads, "updated_at").map(
        (project) => project.projectKey,
      ),
    ).toEqual(["logical-newer", "logical-older"]);
  });
});

describe("sortSidebarV2ProjectGroups", () => {
  it("does not let a hidden subagent thread reorder projects", () => {
    const olderProjectId = ProjectId.make("project-older");
    const newerProjectId = ProjectId.make("project-newer");
    const olderRootThreadId = ThreadId.make("thread-older-root");
    const projects = [
      {
        ...makeProject({ id: olderProjectId, title: "A older project" }),
        projectKey: "logical-older",
        memberProjectRefs: [{ environmentId: localEnvironmentId, projectId: olderProjectId }],
      },
      {
        ...makeProject({ id: newerProjectId, title: "Z newer project" }),
        projectKey: "logical-newer",
        memberProjectRefs: [{ environmentId: localEnvironmentId, projectId: newerProjectId }],
      },
    ];
    const threads = [
      makeThread({
        id: olderRootThreadId,
        projectId: olderProjectId,
        updatedAt: "2026-03-09T10:01:00.000Z",
      }),
      makeThread({
        id: ThreadId.make("thread-newer-root"),
        projectId: newerProjectId,
        updatedAt: "2026-03-09T10:05:00.000Z",
      }),
      makeThread({
        id: ThreadId.make("thread-hidden-subagent"),
        projectId: olderProjectId,
        updatedAt: "2026-03-09T10:10:00.000Z",
        lineage: {
          rootThreadId: olderRootThreadId,
          parentThreadId: olderRootThreadId,
          relationshipToParent: "subagent",
        },
      }),
    ];

    expect(
      sortSidebarV2ProjectGroups(projects, threads, "updated_at", new Set()).map(
        (project) => project.projectKey,
      ),
    ).toEqual(["logical-newer", "logical-older"]);
  });
});

describe("resolveThreadLastVisitedAt", () => {
  it("uses the local watermark when the server does not track visits", () => {
    expect(resolveThreadLastVisitedAt(undefined, "2026-07-30T10:00:00.000Z")).toBe(
      "2026-07-30T10:00:00.000Z",
    );
    expect(resolveThreadLastVisitedAt(undefined, undefined)).toBeUndefined();
  });

  it("keeps the server watermark authoritative when visited tracking exists", () => {
    expect(resolveThreadLastVisitedAt("2026-07-30T10:00:00.000Z", "2026-07-30T10:00:05.000Z")).toBe(
      "2026-07-30T10:00:00.000Z",
    );
    expect(resolveThreadLastVisitedAt("2026-07-30T10:00:00.000Z", undefined)).toBe(
      "2026-07-30T10:00:00.000Z",
    );
  });

  it("treats an explicit server-side null as never visited", () => {
    expect(resolveThreadLastVisitedAt(null, "2026-07-30T10:00:00.000Z")).toBeUndefined();
  });
});

describe("pinOrderKeyBetween", () => {
  it("produces keys that sort between their bounds", () => {
    const middle = pinOrderKeyBetween(null, null)!;
    const top = pinOrderKeyBetween(null, middle)!;
    const bottom = pinOrderKeyBetween(middle, null)!;
    expect(top < middle).toBe(true);
    expect(middle < bottom).toBe(true);

    const between = pinOrderKeyBetween(top, middle)!;
    expect(top < between && between < middle).toBe(true);
  });

  it("extends into new digits when bounds are adjacent", () => {
    const key = pinOrderKeyBetween("g", "h")!;
    expect("g" < key && key < "h").toBe(true);
  });

  it("stays strictly ordered under repeated top insertion", () => {
    let head: string | null = null;
    const keys: string[] = [];
    for (let i = 0; i < 100; i += 1) {
      const key: string = pinOrderKeyBetween(null, head)!;
      expect(key).not.toBeNull();
      if (head !== null) expect(key < head).toBe(true);
      keys.push(key);
      head = key;
    }
    expect(new Set(keys).size).toBe(100);
  });

  it("stays strictly ordered under repeated middle insertion", () => {
    let low = pinOrderKeyBetween(null, null)!;
    let high = pinOrderKeyBetween(low, null)!;
    for (let i = 0; i < 100; i += 1) {
      const key: string = pinOrderKeyBetween(low, high)!;
      expect(low < key && key < high).toBe(true);
      if (i % 2 === 0) low = key;
      else high = key;
    }
  });

  it("returns null for corrupt or out-of-order bounds instead of throwing", () => {
    expect(pinOrderKeyBetween("z", "a")).toBeNull();
    expect(pinOrderKeyBetween("A!", null)).toBeNull();
    expect(pinOrderKeyBetween(null, "ma")).toBeNull();
    expect(pinOrderKeyBetween("m", "m")).toBeNull();
  });
});

describe("sortPinnedThreadsForSidebar", () => {
  const pinnable = (input: { id: string; createdAt: string; pinOrderKey?: string | null }) => ({
    id: input.id,
    createdAt: input.createdAt,
    pinOrderKey: input.pinOrderKey ?? null,
  });

  it("sorts keyed threads by key ahead of keyless threads in creation order", () => {
    const sorted = sortPinnedThreadsForSidebar([
      pinnable({ id: "keyless-old", createdAt: "2026-03-09T08:00:00.000Z" }),
      pinnable({ id: "second", createdAt: "2026-03-09T09:00:00.000Z", pinOrderKey: "t" }),
      pinnable({ id: "keyless-new", createdAt: "2026-03-09T12:00:00.000Z" }),
      pinnable({ id: "first", createdAt: "2026-03-09T07:00:00.000Z", pinOrderKey: "g" }),
    ]);

    expect(sorted.map((thread) => thread.id)).toEqual([
      "first",
      "second",
      "keyless-new",
      "keyless-old",
    ]);
  });

  it("breaks equal keys by id so raced writes render identically everywhere", () => {
    const sorted = sortPinnedThreadsForSidebar([
      pinnable({ id: "b", createdAt: "2026-03-09T10:00:00.000Z", pinOrderKey: "m" }),
      pinnable({ id: "a", createdAt: "2026-03-09T11:00:00.000Z", pinOrderKey: "m" }),
    ]);

    expect(sorted.map((thread) => thread.id)).toEqual(["a", "b"]);
  });
});

describe("resolveSidebarSweepKeys", () => {
  const ordered = ["a", "b", "c", "d", "blocked"];
  const canSettle = (key: string) => key !== "blocked";

  it("covers every row between the pressed row and the pointer, in either direction", () => {
    expect(resolveSidebarSweepKeys(ordered, "b", "b", canSettle)).toEqual(["b"]);
    expect(resolveSidebarSweepKeys(ordered, "b", "d", canSettle)).toEqual(["b", "c", "d"]);
    expect(resolveSidebarSweepKeys(ordered, "d", "a", canSettle)).toEqual(["a", "b", "c", "d"]);
  });

  it("leaves out rows that cannot settle and rows that left the list", () => {
    expect(resolveSidebarSweepKeys(ordered, "c", "blocked", canSettle)).toEqual(["c", "d"]);
    expect(resolveSidebarSweepKeys(ordered, "gone", "a", canSettle)).toEqual([]);
  });
});

describe("navigation after parking a thread", () => {
  it.each([
    ["settle", "settled", null, "thread", true],
    ["settle", "active", null, "thread", false],
    ["settle", "settled", null, "other-thread", false],
    ["snooze", null, "2099-01-01T00:00:00.000Z", "thread", true],
    ["snooze", null, null, "thread", false],
    ["snooze", null, "2026-09-12T09:00:00.000Z", "thread", false],
    ["snooze", null, "2099-01-01T00:00:00.000Z", "thread", false, true],
    ["snooze", null, "2099-01-01T00:00:00.000Z", "other-thread", false],
  ] as const)(
    "%s with state %s / %s on %s navigates: %s",
    (
      action,
      settledOverride,
      snoozedUntil,
      currentThreadKey,
      expected,
      hasPendingApprovals: boolean = false,
    ) => {
      expect(
        shouldNavigateAfterThreadPark({
          threadKey: "thread",
          currentThreadKey,
          action,
          now: "2026-09-12T10:00:00.000Z",
          thread: {
            settledOverride,
            snoozedUntil,
            snoozedAt: null,
            session: null,
            latestTurn: null,
            hasPendingApprovals,
            hasPendingUserInput: false,
          },
        }),
      ).toBe(expected);
    },
  );
});

describe("sidebar tab group row", () => {
  it("hides the group's row when the menu was opened on another tab", () => {
    const groups = new Map([
      ["env:child", "env:root"],
      ["env:other", "env:elsewhere"],
    ]);
    expect(sidebarTabGroupRowKey("env:child", groups)).toBe("env:root");
    expect(sidebarTabGroupRowKey("env:root", groups)).toBe("env:root");
    expect(sidebarTabGroupRowKey("env:plain", groups)).toBe("env:plain");
  });
});

describe("sidebar tab group overrides", () => {
  const groups = new Map([
    ["env:b", "env:a"],
    ["env:c", "env:a"],
    ["env:y", "env:x"],
  ]);

  it("folds every group into its row when tabs are hidden and nothing is overridden", () => {
    expect(foldedSidebarTabThreads(groups, {}, false)).toBe(groups);
    expect(foldedSidebarTabThreads(groups, {}, true).size).toBe(0);
  });

  it("opens one group while the rest follow the sidebar-wide setting", () => {
    const overrides = setSidebarTabGroupOverride({}, "env:a", true, false);
    expect(isSidebarTabGroupOpen("env:a", overrides, false)).toBe(true);
    expect(isSidebarTabGroupOpen("env:x", overrides, false)).toBe(false);
    expect([...foldedSidebarTabThreads(groups, overrides, false)]).toEqual([["env:y", "env:x"]]);
  });

  it("folds one group while tabs are shown everywhere else", () => {
    const overrides = setSidebarTabGroupOverride({}, "env:x", false, true);
    expect([...foldedSidebarTabThreads(groups, overrides, true)]).toEqual([["env:y", "env:x"]]);
  });

  it("drops a choice once it matches the sidebar-wide setting again", () => {
    const opened = setSidebarTabGroupOverride({}, "env:a", true, false);
    expect(setSidebarTabGroupOverride(opened, "env:a", false, false)).toEqual({});
  });
});

describe("unseen completion with background work", () => {
  it.each([
    {
      roster: "dev server",
      task: { kind: "command" },
      status: "ready",
      receded: false,
      pill: "Completed",
    },
    {
      roster: "dev server watchdog",
      task: { kind: "monitor" },
      status: "ready",
      receded: false,
      pill: "Completed",
    },
    {
      roster: "awaited command",
      task: { kind: "command", awaited: true },
      status: "waiting",
      receded: true,
      pill: "Waiting",
    },
  ] as const)("presents a completed thread with a $roster roster", (expected) => {
    const thread = presentThreadShell(localEnvironmentId, {
      ...makeThreadFixture().source,
      latestRunId: RunId.make("run-background-completion"),
      status: "completed",
      latestRunCompletedAt: DateTime.makeUnsafe("2026-06-20T01:00:00.000Z"),
      lastVisitedAt: DateTime.makeUnsafe("2026-06-20T00:59:00.000Z"),
      pendingBackgroundTasks: [{ taskId: "background-work", ...expected.task }],
    });
    const status = resolveSidebarThreadStatus(thread);
    const isUnread = hasUnseenCompletion(thread);

    expect(isUnread).toBe(true);
    expect(status).toBe(expected.status);
    expect(
      shouldRecedeSidebarThread({
        status,
        isUnread,
        isWoke: false,
        isActive: false,
        isSelected: false,
      }),
    ).toBe(expected.receded);
    expect(isSidebarThreadWorking(thread)).toBe(expected.receded);
    expect(resolveThreadStatusPill({ thread })).toMatchObject({ label: expected.pill });
  });
});

describe("Working shelf (beta)", () => {
  const runtime = {
    status: "running" as const,
    activeRunId: null,
    providerInstanceId: ProviderInstanceId.make("codex"),
    providerName: "Codex",
    lastError: null,
    updatedAt: "2026-03-09T10:00:00.000Z",
  };
  const backgroundTask = {
    taskId: "bg-1",
    description: "Watch build",
    kind: "monitor" as const,
    awaited: true as const,
  };
  const idle = {
    hasActionableProposedPlan: false,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    interactionMode: "default" as const,
    latestRun: makeLatestRun(),
    runtime: null,
  };
  const waiting = {
    ...idle,
    runtime: { ...runtime, status: "idle" as const },
    pendingBackgroundTasks: [backgroundTask],
  };

  it("folds away running threads and threads waiting on background work only", () => {
    expect(isSidebarThreadWorking({ ...idle, runtime })).toBe(true);
    expect(isSidebarThreadWorking(waiting)).toBe(true);
    expect(isSidebarThreadWorking(idle)).toBe(false);
    expect(isSidebarThreadWorking({ ...idle, runtime, hasPendingApprovals: true })).toBe(false);
    expect(isSidebarThreadWorking({ ...idle, runtime, hasPendingUserInput: true })).toBe(false);
    expect(
      isSidebarThreadWorking({
        ...waiting,
        runtime: { ...runtime, status: "failed" as const, lastError: "boom" },
      }),
    ).toBe(false);
  });

  it("keeps a ready plan in the inbox while background work runs", () => {
    expect(
      isSidebarThreadWorking({
        ...waiting,
        interactionMode: "plan",
        hasActionableProposedPlan: true,
      }),
    ).toBe(false);
  });

  describe("sortInboxThreadsByReturn", () => {
    const thread = (
      id: string,
      input: { createdAt: string; completedAt?: string | null; unsettledAt?: string },
    ) => ({
      id: ThreadId.make(id),
      environmentId: localEnvironmentId,
      createdAt: input.createdAt,
      unsettledAt: input.unsettledAt ?? null,
      latestRun:
        input.completedAt === undefined
          ? null
          : { ...makeLatestRun({ completedAt: input.completedAt }), requestedAt: input.createdAt },
    });

    it("puts the thread that finished last on top, whatever its age", () => {
      const sorted = sortInboxThreadsByReturn([
        thread("new", { createdAt: "2026-03-09T11:00:00.000Z" }),
        thread("old-finished-now", {
          createdAt: "2026-03-01T09:00:00.000Z",
          completedAt: "2026-03-09T12:00:00.000Z",
        }),
        thread("reopened", {
          createdAt: "2026-03-02T09:00:00.000Z",
          unsettledAt: "2026-03-09T11:30:00.000Z",
        }),
      ]);
      expect(sorted.map((entry) => entry.id)).toEqual(["old-finished-now", "reopened", "new"]);
    });

    it("counts a return the server does not stamp, like an approval request", () => {
      const waiting = thread("asks-approval", {
        createdAt: "2026-03-09T09:00:00.000Z",
        completedAt: null,
      });
      const finished = thread("finished", {
        createdAt: "2026-03-09T09:30:00.000Z",
        completedAt: "2026-03-09T11:00:00.000Z",
      });
      expect(sortInboxThreadsByReturn([finished, waiting]).map((entry) => entry.id)).toEqual([
        "finished",
        "asks-approval",
      ]);
      expect(
        sortInboxThreadsByReturn([finished, waiting], (entry) =>
          entry === waiting ? Date.parse("2026-03-09T11:05:00.000Z") : undefined,
        ).map((entry) => entry.id),
      ).toEqual(["asks-approval", "finished"]);
    });
  });

  describe("dragging", () => {
    const marker = (name: SidebarListMarker): SidebarListItem => ({ kind: "marker", marker: name });
    const row = (key: string, section: SidebarSection): SidebarListItem => ({
      kind: "thread",
      key,
      section,
    });
    const items: readonly SidebarListItem[] = [
      marker("pinned-header"),
      row("p1", "pinned"),
      marker("pinned-divider"),
      row("a1", "active"),
      row("a2", "active"),
      marker("working-header"),
      row("w1", "working"),
      marker("settled-header"),
      row("s1", "settled"),
    ];

    it("never drops into the Working shelf, and keeps it out of the inbox order", () => {
      expect(resolveSidebarDropTarget(items, "a1", "w1")).toBeNull();
      expect(resolveSidebarDropTarget(items, "p1", "a2")).toEqual({
        section: "active",
        pinnedOrder: [],
        activeOrder: ["a1", "a2", "p1"],
      });
      expect(resolveSidebarDropVerb("active", "working")).toBeNull();
      expect(resolveSidebarDropVerb("active", "hidden")).toBeNull();
    });

    it("never drops into Automations, and keeps its rows out of the active order", () => {
      const withAutomations: readonly SidebarListItem[] = [
        marker("pinned-header"),
        row("p1", "pinned"),
        marker("pinned-divider"),
        row("a1", "active"),
        marker("automations-header"),
        row("r1", "automations"),
        row("r2", "automations"),
      ];
      expect(resolveSidebarDropTarget(withAutomations, "a1", "r2")).toBeNull();
      expect(resolveSidebarDropTarget(withAutomations, "p1", "a1")).toEqual({
        section: "active",
        pinnedOrder: [],
        activeOrder: ["a1", "p1"],
      });
    });

    it.each([
      ["pinned", "p1"],
      ["active", "a2"],
      ["settled", "s1"],
    ] as const)(
      "does not move a Working thread into %s when its reference drag ends in the sidebar",
      (section, overKey) => {
        const target = resolveSidebarDropTarget(items, "w1", overKey);
        expect(target?.section).toBe(section);
        expect(
          planSidebarThreadDrop({
            activeKey: "w1",
            activeSection: "working",
            target: target!,
            pinnedOrder: ["p1"],
            pinnedKeysById: new Map([["p1", "m"]]),
            activeOrder: ["a1", "a2"],
            activeKeysById: new Map([
              ["a1", "f"],
              ["a2", "t"],
            ]),
            activeTimeOrdered: true,
          }),
        ).toEqual({ kind: "none" });
      },
    );

    it("arranges the rows it can write when another row's server cannot store an order", () => {
      const plan = planSidebarThreadDrop({
        activeKey: "a2",
        activeSection: "active",
        target: {
          section: "active",
          pinnedOrder: [],
          activeOrder: ["offline", "a2", "a1"],
        },
        pinnedOrder: [],
        pinnedKeysById: new Map(),
        activeOrder: ["offline", "a1", "a2"],
        activeKeysById: new Map([
          ["offline", null],
          ["a1", null],
          ["a2", null],
        ]),
        activeReorderableKeys: new Set(["a1", "a2"]),
      });
      expect(plan.kind).toBe("move-active");
      if (plan.kind !== "move-active") return;
      expect(plan.assignments.map(({ id }) => id)).toEqual(["a2", "a1"]);
      const [a2, a1] = plan.assignments.map(({ orderKey }) => orderKey);
      expect(a2! < a1!).toBe(true);

      const above = planSidebarThreadDrop({
        activeKey: "a2",
        activeSection: "active",
        target: { section: "active", pinnedOrder: [], activeOrder: ["a2", "offline"] },
        pinnedOrder: [],
        pinnedKeysById: new Map(),
        activeOrder: ["offline", "a2"],
        activeKeysById: new Map([
          ["offline", "m"],
          ["a2", "t"],
        ]),
        activeReorderableKeys: new Set(["a2"]),
      });
      expect(above.kind === "move-active" && above.assignments[0]!.orderKey < "m").toBe(true);
    });

    describe("reordering with cached offline configuration", () => {
      const onlineEnvironmentId = EnvironmentId.make("online");
      const offlineEnvironmentId = EnvironmentId.make("offline");
      const capabilities = {
        repositoryIdentity: true,
        threadPinning: true,
        threadPinReorder: true,
        threadActiveReorder: true,
      };
      const config = (environmentId: EnvironmentId) => ({
        environment: {
          environmentId,
          label: environmentId,
          platform: { os: "linux" as const, arch: "x64" as const },
          serverVersion: "0.1.1",
          capabilities,
        },
      });
      const serverConfigs = new Map([
        [onlineEnvironmentId, config(onlineEnvironmentId)],
        [offlineEnvironmentId, config(offlineEnvironmentId)],
      ]);
      const thread = (
        id: string,
        environmentId = onlineEnvironmentId,
        key: string | null = null,
      ) => ({
        id: ThreadId.make(id),
        environmentId,
        createdAt: `2026-03-09T${id === "offline" ? "12" : id === "online" ? "11" : "10"}:00:00.000Z`,
        activeOrderKey: key,
        pinOrderKey: key,
      });
      const keyOf = (entry: ReturnType<typeof thread>) =>
        scopedThreadKey(scopeThreadRef(entry.environmentId, entry.id));
      const online = thread("online");
      const offline = thread("offline", offlineEnvironmentId);
      const membership = (connectedEnvironmentIds = [onlineEnvironmentId]) =>
        resolveSidebarReorderableThreadKeys({
          threads: [online, offline],
          serverConfigs,
          connectedEnvironmentIds,
        });
      const planDrop = (input: {
        section: "active" | "pinned";
        rows: ReturnType<typeof thread>[];
        moved: ReturnType<typeof thread>;
        order: ReturnType<typeof thread>[];
        from?: "active" | "pinned";
        connectedEnvironmentIds?: EnvironmentId[];
      }) => {
        const writable = resolveSidebarReorderableThreadKeys({
          threads: input.rows,
          serverConfigs,
          connectedEnvironmentIds: input.connectedEnvironmentIds ?? [onlineEnvironmentId],
        });
        const sort = (rows: typeof input.rows) =>
          input.section === "active"
            ? sortActiveThreadsByOrderKey(rows)
            : sortPinnedThreadsByOrderKey(rows);
        const originalOrder = sort(input.rows).map(keyOf);
        const targetOrder = input.order.map(keyOf);
        const keysById = new Map(
          input.rows.map((entry) => [
            keyOf(entry),
            input.section === "active" ? activeThreadSortKey(entry) : entry.pinOrderKey,
          ]),
        );
        const plan = planSidebarThreadDrop({
          activeKey: keyOf(input.moved),
          activeSection: input.from ?? input.section,
          target: { section: input.section, pinnedOrder: targetOrder, activeOrder: targetOrder },
          pinnedOrder: originalOrder,
          activeOrder: originalOrder,
          pinnedKeysById: keysById,
          activeKeysById: keysById,
          reorderableKeys: writable.draggableThreadKeys,
          activeReorderableKeys: writable.activeReorderableThreadKeys,
        });
        const assignments =
          plan.kind === "move-active" || plan.kind === "reorder-pinned"
            ? plan.assignments
            : plan.kind === "pin"
              ? [
                  ...plan.extraAssignments,
                  ...(plan.orderKey === undefined
                    ? []
                    : [{ id: keyOf(input.moved), orderKey: plan.orderKey }]),
                ]
              : [];
        const assignedKeys = new Map(assignments.map(({ id, orderKey }) => [id, orderKey]));
        const actualOrder = sort(
          input.rows.map((entry) => ({
            ...entry,
            activeOrderKey: assignedKeys.get(keyOf(entry)) ?? entry.activeOrderKey,
            pinOrderKey: assignedKeys.get(keyOf(entry)) ?? entry.pinOrderKey,
          })),
        ).map(keyOf);

        return { plan, assignments, actualOrder, targetOrder };
      };

      it("excludes cached capable offline rows from both writable sets", () => {
        const writable = membership();

        expect([...writable.draggableThreadKeys]).toEqual([keyOf(online)]);
        expect([...writable.activeReorderableThreadKeys]).toEqual([keyOf(online)]);
        expect(serverConfigs.has(offlineEnvironmentId)).toBe(true);
      });

      it("updates membership through disconnect, reconnect, and missing configuration", () => {
        expect(membership([]).draggableThreadKeys.size).toBe(0);
        const connected = membership([onlineEnvironmentId, offlineEnvironmentId]);
        expect(connected.draggableThreadKeys.size).toBe(2);
        expect(connected.activeReorderableThreadKeys.size).toBe(2);

        const changed = resolveSidebarReorderableThreadKeys({
          threads: [online, offline],
          connectedEnvironmentIds: [onlineEnvironmentId, offlineEnvironmentId],
          serverConfigs: new Map([[onlineEnvironmentId, config(onlineEnvironmentId)]]),
        });
        expect([...changed.draggableThreadKeys]).toEqual([keyOf(online)]);
        expect([...changed.activeReorderableThreadKeys]).toEqual([keyOf(online)]);
      });

      it.each(["active", "pinned"] as const)(
        "replans a disconnected drag source in %s",
        (section) => {
          const bound = thread("offline", offlineEnvironmentId, "m");
          const moved = thread("online", onlineEnvironmentId, "t");
          const input = { section, rows: [bound, moved], moved, order: [moved, bound] };
          expect(planDrop(input).plan.kind).toBe(
            section === "active" ? "move-active" : "reorder-pinned",
          );

          const disconnected = planDrop({ ...input, connectedEnvironmentIds: [] });

          expect(disconnected.plan).toEqual({ kind: "none" });
          expect(disconnected.assignments).toEqual([]);
        },
      );

      it.each(["active", "pinned"] as const)("preserves a keyed offline bound in %s", (section) => {
        const bound = thread("offline", offlineEnvironmentId, "m");
        const moved = thread("online", onlineEnvironmentId, "t");
        const result = planDrop({ section, rows: [bound, moved], moved, order: [moved, bound] });

        expect(result.plan.kind).toBe(section === "active" ? "move-active" : "reorder-pinned");
        expect(result.assignments.map(({ id }) => id)).toEqual([keyOf(moved)]);
        expect(result.actualOrder).toEqual(result.targetOrder);
      });

      it("rejects rebalancing a keyed offline bound in pinned", () => {
        const bound = thread("offline", offlineEnvironmentId, "m");
        const neighbor = thread("neighbor");
        const result = planDrop({
          section: "pinned",
          rows: [bound, online, neighbor],
          moved: online,
          order: [bound, neighbor, online],
        });

        expect(result.plan).toEqual({ kind: "none" });
        expect(result.assignments).toEqual([]);
      });

      it("rejects crossing the frozen keyless boundary in pinned", () => {
        const bound = { ...offline, createdAt: "2026-03-09T10:00:00.000Z" };
        const result = planDrop({
          section: "pinned",
          rows: [bound, online],
          moved: online,
          order: [bound, online],
        });

        expect(result.plan).toEqual({ kind: "none" });
        expect(result.assignments).toEqual([]);
      });

      it.each([
        ["an unarranged", null],
        ["an arranged", "m"],
      ] as const)("moves %s thread anywhere around an offline one in active", (_, key) => {
        const neighbor = thread("neighbor");
        const moved = {
          ...thread("moved", onlineEnvironmentId, key),
          createdAt: "2026-03-09T09:00:00.000Z",
        };
        const rows = [offline, neighbor, moved];
        for (const order of [
          [moved, offline, neighbor],
          [offline, moved, neighbor],
        ]) {
          const result = planDrop({ section: "active", rows, moved, order });
          expect(result.assignments.map(({ id }) => id)).toEqual([keyOf(moved)]);
          expect(result.actualOrder).toEqual(result.targetOrder);
        }
      });

      it.each(["active", "pinned"] as const)(
        "allows realizable moves beside a frozen keyless row in %s",
        (section) => {
          const neighbor = thread("neighbor");
          const order =
            section === "active" ? [offline, neighbor, online] : [online, neighbor, offline];
          const result = planDrop({
            section,
            rows: [offline, online, neighbor],
            moved: online,
            order,
          });

          expect(result.plan.kind).toBe(section === "active" ? "move-active" : "reorder-pinned");
          expect(result.assignments.length).toBeGreaterThan(0);
          expect(result.assignments.every(({ id }) => id !== keyOf(offline))).toBe(true);
          expect(result.actualOrder).toEqual(result.targetOrder);
        },
      );

      it("checks fallback assignments to other rows at the pinned boundary", () => {
        const neighbor = thread("neighbor");
        const result = planDrop({
          section: "pinned",
          rows: [offline, online, neighbor],
          moved: online,
          order: [online, offline, neighbor],
        });

        expect(result.plan).toEqual({ kind: "none" });
      });

      it("rejects impossible pin placement across the pinned boundary", () => {
        const result = planDrop({
          section: "pinned",
          rows: [offline, online],
          moved: online,
          order: [offline, online],
          from: "active",
        });

        expect(result.plan).toEqual({ kind: "none" });
      });

      it("unpins a thread above an offline one in active", () => {
        const result = planDrop({
          section: "active",
          rows: [offline, online],
          moved: online,
          order: [online, offline],
          from: "pinned",
        });

        expect(result.assignments.map(({ id }) => id)).toEqual([keyOf(online)]);
        expect(result.actualOrder).toEqual(result.targetOrder);
      });
    });

    it("only changes lifecycle when the inbox is time-ordered", () => {
      const base = {
        pinnedOrder: ["p1"],
        pinnedKeysById: new Map([["p1", "m"]]),
        activeOrder: ["a1", "a2"],
        activeKeysById: new Map([
          ["a1", "f"],
          ["a2", "t"],
        ]),
        activeTimeOrdered: true,
      };
      expect(
        planSidebarThreadDrop({
          ...base,
          activeKey: "a1",
          activeSection: "active",
          target: { section: "active", pinnedOrder: ["p1"], activeOrder: ["a2", "a1"] },
        }),
      ).toEqual({ kind: "none" });
      expect(
        planSidebarThreadDrop({
          ...base,
          activeKey: "p1",
          activeSection: "pinned",
          target: { section: "active", pinnedOrder: [], activeOrder: ["a1", "p1", "a2"] },
        }),
      ).toEqual({
        kind: "move-active",
        order: null,
        assignments: [],
        unpin: true,
        unsettle: false,
        unsnooze: false,
      });
    });
  });
});

describe("resolveSidebarPages", () => {
  it("keeps picked pages in list order, groups by name between threads and shelves", () => {
    expect(
      resolveSidebarPages(
        ["settled", "group:Research", "threads", "group:Later"],
        ["Later", "Research"],
      ),
    ).toEqual(["threads", "group:Later", "group:Research", "settled"]);
  });

  it("drops groups that no longer have threads and falls back to live threads", () => {
    expect(resolveSidebarPages(["group:Gone", "hidden"], [])).toEqual(["hidden"]);
    expect(resolveSidebarPages(["group:Gone", "nonsense"], [])).toEqual(["threads"]);
  });

  it("shows every page but the exclusions, ignoring picks, until no exclusion resolves", () => {
    expect(
      resolveSidebarPages(["threads"], ["Docs", "New"], ["automations", "group:Docs"]),
    ).toEqual(["threads", "group:New", "snoozed", "hidden", "settled"]);
    expect(resolveSidebarPages(["hidden"], [], ["group:Gone"])).toEqual(["hidden"]);
  });

  it("lists Automations after groups and before the parked shelves", () => {
    expect(resolveSidebarPages(["snoozed", "automations", "group:Docs"], ["Docs"])).toEqual([
      "group:Docs",
      "automations",
      "snoozed",
    ]);
  });
});

describe("sidebarPagesAllowDragging", () => {
  it("allows dragging with Automations below the threads, but not with other pages", () => {
    expect(sidebarPagesAllowDragging(["threads"])).toBe(true);
    expect(sidebarPagesAllowDragging(["threads", "automations"])).toBe(true);
    expect(sidebarPagesAllowDragging(["automations"])).toBe(false);
    expect(sidebarPagesAllowDragging(["threads", "automations", "settled"])).toBe(false);
    expect(sidebarPagesAllowDragging(["threads", "group:Docs"])).toBe(false);
  });
});

describe("repositoryOrganisationOf", () => {
  const identity = (canonicalKey: string, origin?: string) =>
    ({
      canonicalKey,
      locator: { source: "git-remote", remoteName: "origin", remoteUrl: `https://${canonicalKey}` },
      ...(origin ? { origin: { canonicalKey: origin } } : {}),
    }) as Parameters<typeof repositoryOrganisationOf>[0];

  it("keys an organisation by host and owner", () => {
    expect(repositoryOrganisationOf(identity("github.com/pingdotgg/t3code"))).toEqual({
      key: "github.com/pingdotgg",
      label: "pingdotgg",
    });
  });

  it("files a fork under its own owner, and a checkout without a remote under none", () => {
    expect(
      repositoryOrganisationOf(identity("github.com/pingdotgg/t3code", "github.com/me/t3code")),
    ).toEqual({ key: "github.com/me", label: "me" });
    expect(repositoryOrganisationOf(null)).toBeNull();
  });
});

describe("buildOrganisationOptions", () => {
  const identity = (canonicalKey: string) =>
    ({ canonicalKey }) as Parameters<typeof repositoryOrganisationOf>[0];

  it("labels by chosen name, else owner, showing the host when two hosts share an owner", () => {
    const icon = { kind: "emoji", emoji: "🏢" } as const;
    expect(
      buildOrganisationOptions(
        [
          identity("github.com/zed/one"),
          identity("github.com/acme/two"),
          identity("gitlab.com/acme/three"),
          identity("github.com/zed/four"),
          null,
        ],
        { "github.com/zed": { name: "Zed Industries", icon }, "github.com/gone": { name: "Gone" } },
      ),
    ).toEqual([
      {
        key: "github.com/acme",
        label: "github.com/acme",
        defaultLabel: "github.com/acme",
        organisation: undefined,
      },
      {
        key: "gitlab.com/acme",
        label: "gitlab.com/acme",
        defaultLabel: "gitlab.com/acme",
        organisation: undefined,
      },
      {
        key: "github.com/zed",
        label: "Zed Industries",
        defaultLabel: "zed",
        organisation: { name: "Zed Industries", icon },
      },
    ]);
  });

  it("keeps offering a picked organisation that has no checkout left", () => {
    expect(
      buildOrganisationOptions([identity("github.com/zed/one")], {}, ["github.com/gone"]).map(
        (option) => option.label,
      ),
    ).toEqual(["gone", "zed"]);
  });

  it("offers No organisation last in the sidebar when a checkout has no remote owner or it is picked", () => {
    const labels = (
      identities: Parameters<typeof repositoryOrganisationOf>[0][],
      picked: string[],
    ) => buildSidebarOrganisationOptions(identities, {}, picked).map((option) => option.key);
    expect(labels([identity("github.com/zed/one"), null], [])).toEqual([
      "github.com/zed",
      NO_ORGANISATION_KEY,
    ]);
    expect(labels([identity("github.com/zed/one")], [])).toEqual(["github.com/zed"]);
    expect(labels([identity("github.com/zed/one")], [NO_ORGANISATION_KEY])).toEqual([
      "github.com/zed",
      NO_ORGANISATION_KEY,
    ]);
  });
});

describe("buildSidebarFilterFacets", () => {
  const identity = (canonicalKey: string) =>
    ({ canonicalKey }) as Parameters<typeof repositoryOrganisationOf>[0];
  const project = (projectKey: string, ...members: Array<[id: string, repository: string]>) => ({
    projectKey,
    memberProjects: members.map(([id, repository]) => ({
      environmentId: "env",
      id,
      repositoryIdentity: identity(repository),
    })),
  });
  // t3code holds a fork and its upstream, which belong to different organisations.
  const projects = [
    project("t3code", ["t3-fork", "github.com/me/t3code"], ["t3-up", "github.com/ping/t3code"]),
    project("site", ["site", "github.com/me/site"]),
    project("lib", ["lib", "github.com/ping/lib"]),
  ];
  const thread = (projectId: string, ...pages: SidebarPage[]) => ({
    environmentId: "env",
    projectId,
    pages: pages.length > 0 ? pages : (["threads"] as SidebarPage[]),
  });
  const threads = [
    thread("t3-fork"),
    thread("t3-fork", "settled"),
    thread("t3-up"),
    thread("site"),
    thread("site", "snoozed"),
    thread("lib", "group:Ops"),
  ];
  const facets = (input: {
    pages?: SidebarPage[];
    projects?: string[];
    organisations?: string[];
    excludedProjects?: string[];
    excludedOrganisations?: string[];
  }) =>
    buildSidebarFilterFacets({
      threads,
      projects,
      pages: input.pages ?? ["threads"],
      projectScope: { picked: input.projects ?? [], excluded: input.excludedProjects ?? [] },
      organisationScope: {
        picked: input.organisations ?? [],
        excluded: input.excludedOrganisations ?? [],
      },
    });

  it("counts each dimension under the others but not itself", () => {
    const result = facets({ pages: ["threads"], organisations: ["github.com/me"] });
    // Show follows the organisation, and every page stays countable.
    expect(Object.fromEntries(result.pageCounts)).toEqual({ threads: 2, settled: 1, snoozed: 1 });
    // Projects follow Show and the organisation.
    expect(Object.fromEntries(result.projectCounts)).toEqual({ t3code: 1, site: 1 });
    // Organisations follow Show only, so another one can be added.
    expect(Object.fromEntries(result.organisationCounts)).toEqual({
      "github.com/me": 2,
      "github.com/ping": 1,
    });
  });

  it("offers projects in a picked organisation and organisations of picked projects", () => {
    expect(
      facets({ organisations: ["github.com/ping"] }).projects.map((p) => p.projectKey),
    ).toEqual(["t3code", "lib"]);
    expect([...facets({ projects: ["site"] }).organisationKeys]).toEqual(["github.com/me"]);
    expect(facets({}).projects).toHaveLength(3);
  });

  it("keeps a pick the other filters exclude, with a count of 0", () => {
    const result = facets({ projects: ["site"], organisations: ["github.com/ping"] });
    expect(result.projects.map((p) => p.projectKey)).toEqual(["t3code", "site", "lib"]);
    expect(result.projectCounts.get("site")).toBe(0);
    expect(result.organisationKeys.has("github.com/ping")).toBe(true);
    expect(result.organisationCounts.get("github.com/ping")).toBe(0);
  });

  it("counts and narrows to checkouts without an organisation", () => {
    const local = { projectKey: "local", memberProjects: [{ environmentId: "env", id: "local" }] };
    const result = buildSidebarFilterFacets({
      threads: [...threads, thread("local"), thread("local")],
      projects: [...projects, local],
      pages: ["threads"],
      projectScope: { picked: [], excluded: [] },
      organisationScope: { picked: [NO_ORGANISATION_KEY], excluded: [] },
    });
    expect(result.organisationCounts.get(NO_ORGANISATION_KEY)).toBe(2);
    expect(result.projectCounts.get("local")).toBe(2);
    expect(result.projectCounts.get("site")).toBeUndefined();
    expect(result.projects.map((p) => p.projectKey)).toEqual(["local"]);
  });

  it("counts under exclusions and keeps excluded choices offered", () => {
    const result = facets({ excludedOrganisations: ["github.com/ping"] });
    // Projects follow the exclusion; lib has no other organisation, so it leaves the list.
    expect(Object.fromEntries(result.projectCounts)).toEqual({ t3code: 1, site: 1 });
    expect(result.projects.map((p) => p.projectKey)).toEqual(["t3code", "site"]);
    // The excluded organisation still counts what bringing it back would add.
    expect(result.organisationCounts.get("github.com/ping")).toBe(1);
    expect(result.organisationKeys.has("github.com/ping")).toBe(true);

    const withoutSite = facets({ excludedProjects: ["site"] });
    expect(Object.fromEntries(withoutSite.organisationCounts)).toEqual({
      "github.com/me": 1,
      "github.com/ping": 1,
    });
    expect(withoutSite.projects.map((p) => p.projectKey)).toContain("site");
  });

  it("scopes checkouts to picks or to everything but exclusions", () => {
    const scoped = (input: { projects?: SidebarScope; organisations?: SidebarScope }) => {
      const keys = sidebarScopedMemberKeys({
        projects,
        projectScope: input.projects ?? { picked: [], excluded: [] },
        organisationScope: input.organisations ?? { picked: [], excluded: [] },
      });
      return keys === null ? null : [...keys];
    };
    expect(scoped({})).toBeNull();
    expect(scoped({ projects: { picked: [], excluded: ["t3code"] } })).toEqual([
      "env:site",
      "env:lib",
    ]);
    expect(scoped({ organisations: { picked: [], excluded: ["github.com/me"] } })).toEqual([
      "env:t3-up",
      "env:lib",
    ]);
    expect(
      scoped({
        projects: { picked: ["t3code"], excluded: [] },
        organisations: { picked: [], excluded: ["github.com/ping"] },
      }),
    ).toEqual(["env:t3-fork"]);
  });

  it("counts a thread in a group shown in Threads on both pages", () => {
    const result = buildSidebarFilterFacets({
      threads: [thread("site", "threads", "group:Docs"), thread("site", "group:Ops")],
      projects,
      pages: ["group:Docs"],
      projectScope: { picked: [], excluded: [] },
      organisationScope: { picked: [], excluded: [] },
    });
    expect(Object.fromEntries(result.pageCounts)).toEqual({
      threads: 1,
      "group:Docs": 1,
      "group:Ops": 1,
    });
    expect(result.projectCounts.get("site")).toBe(1);
  });
});

describe("sidebarThreadShelf groups", () => {
  const base = {
    supportsSnooze: true,
    supportsSettlement: true,
    workingShelfEnabled: false,
    now: "2026-06-01T12:00:00.000Z",
  };
  const thread = (overrides: Partial<Parameters<typeof sidebarThreadShelf>[0]>) =>
    ({
      settledOverride: null,
      pinnedAt: null,
      hiddenAt: null,
      groupName: "Docs",
      ...overrides,
    }) as Parameters<typeof sidebarThreadShelf>[0];

  it("keeps a group shown in Threads on its usual shelf, and hidden still wins", () => {
    const shown = new Set(["Docs"]);
    expect(sidebarThreadShelf(thread({}), base)).toBe("grouped");
    expect(sidebarThreadShelf(thread({}), { ...base, groupsShownInThreads: shown })).toBe("active");
    expect(
      sidebarThreadShelf(thread({ settledOverride: "settled" }), {
        ...base,
        groupsShownInThreads: shown,
      }),
    ).toBe("settled");
    expect(
      sidebarThreadShelf(thread({ hiddenAt: base.now }), { ...base, groupsShownInThreads: shown }),
    ).toBe("hidden");
  });

  it("files a scheduled task's thread under Automations unless the user grouped it", () => {
    const automation = { scheduledTaskId: "scheduled-task:daily" };
    expect(sidebarThreadShelf(thread({ ...automation, groupName: null }), base)).toBe(
      "automations",
    );
    expect(
      sidebarThreadShelf(thread({ ...automation, groupName: null, pinnedAt: base.now }), base),
    ).toBe("automations");
    expect(sidebarThreadShelf(thread(automation), base)).toBe("grouped");
    expect(
      sidebarThreadShelf(thread(automation), { ...base, groupsShownInThreads: new Set(["Docs"]) }),
    ).toBe("automations");
  });

  it("sends settled threads of a group that hides them to Settled", () => {
    const hiding = new Set(["Docs"]);
    expect(
      sidebarThreadShelf(thread({ settledOverride: "settled" }), {
        ...base,
        groupsHidingSettled: hiding,
      }),
    ).toBe("settled");
    expect(
      sidebarThreadShelf(thread({ settledOverride: "settled" }), {
        ...base,
        groupsShownInThreads: new Set(["Docs"]),
        groupsHidingSettled: hiding,
      }),
    ).toBe("settled");
    expect(sidebarThreadShelf(thread({}), { ...base, groupsHidingSettled: hiding })).toBe(
      "grouped",
    );
    expect(
      sidebarThreadShelf(
        thread({
          snoozedUntil: "2026-06-03T00:00:00.000Z",
          snoozedAt: base.now,
          hasPendingApprovals: false,
          hasPendingUserInput: false,
        }),
        { ...base, groupsHidingSettled: hiding },
      ),
    ).toBe("grouped");
    expect(
      sidebarThreadShelf(thread({ hiddenAt: base.now, settledOverride: "settled" }), {
        ...base,
        groupsHidingSettled: hiding,
      }),
    ).toBe("hidden");
    expect(
      sidebarThreadShelf(
        thread({ scheduledTaskId: "scheduled-task:daily", settledOverride: "settled" }),
        { ...base, groupsHidingSettled: hiding },
      ),
    ).toBe("grouped");
  });
});

describe("pendingSidebarRouteReveal", () => {
  it("keeps a revealed thread settled across a mount that reads no route params", () => {
    const reveal = { observedKey: null, pendingKey: null };
    expect(pendingSidebarRouteReveal(reveal, "env:a1")).toBe("env:a1");
    completeSidebarRouteReveal(reveal);

    // Back from Settings: location commits before the thread match does.
    expect(pendingSidebarRouteReveal(reveal, null)).toBeNull();
    expect(pendingSidebarRouteReveal(reveal, "env:a1")).toBeNull();

    expect(pendingSidebarRouteReveal(reveal, "env:b1")).toBe("env:b1");
  });

  it("keeps a pending reveal through a render without route params", () => {
    const reveal = { observedKey: null, pendingKey: null };
    pendingSidebarRouteReveal(reveal, "env:a1");
    expect(pendingSidebarRouteReveal(reveal, null)).toBeNull();
    expect(pendingSidebarRouteReveal(reveal, "env:a1")).toBe("env:a1");
  });
});

describe("resolveSidebarRouteReveal", () => {
  const scopedProjectKeys = new Set(["environment-test:project-scoped"]);
  const hidden = makeThreadFixture({ projectId: ProjectId.make("project-other") });
  const hiddenKey = "environment-test:thread-test";
  const findThread = (key: string) => (key === hiddenKey ? hidden : undefined);

  it("widens the scope for a newly opened thread the scope hides", () => {
    expect(
      resolveSidebarRouteReveal({
        reveal: { observedKey: "environment-test:other", pendingKey: null },
        routeKey: hiddenKey,
        routeKeyInPlace: false,
        isSearching: false,
        scopedProjectKeys,
        delegatedUnderParent: new Set(),
        findThread,
      }),
    ).toEqual({ pendingKey: hiddenKey, widensScope: true });
  });

  it("never widens for a thread whose reveal already completed", () => {
    // A remount's once-per-mount scroll must keep the scope the user chose.
    expect(
      resolveSidebarRouteReveal({
        reveal: { observedKey: hiddenKey, pendingKey: null },
        routeKey: hiddenKey,
        routeKeyInPlace: false,
        isSearching: false,
        scopedProjectKeys,
        delegatedUnderParent: new Set(),
        findThread,
      }),
    ).toEqual({ pendingKey: null, widensScope: false });
  });

  it("widens again for a thread reopened before the thread between them listed its row", () => {
    // The user scoped away from the open thread, then went to a thread whose row
    // never mounted, then came back.
    const reveal = { observedKey: hiddenKey, pendingKey: null };
    const resolve = (routeKey: string) =>
      resolveSidebarRouteReveal({
        reveal,
        routeKey,
        routeKeyInPlace: false,
        isSearching: false,
        scopedProjectKeys,
        delegatedUnderParent: new Set(),
        findThread,
      });
    resolve("environment-test:unlisted");
    expect(resolve(hiddenKey)).toEqual({ pendingKey: hiddenKey, widensScope: true });
  });

  it("holds a pending reveal without widening while searching", () => {
    expect(
      resolveSidebarRouteReveal({
        reveal: { observedKey: hiddenKey, pendingKey: hiddenKey },
        routeKey: hiddenKey,
        routeKeyInPlace: false,
        isSearching: true,
        scopedProjectKeys,
        delegatedUnderParent: new Set(),
        findThread,
      }),
    ).toEqual({ pendingKey: hiddenKey, widensScope: false });
  });
});

describe("sidebarFolderExpansionKeys", () => {
  it("honors a collapse the legacy sidebar saved under a member's cwd", () => {
    const keys = sidebarFolderExpansionKeys({
      projectKey: "github.com/pingdotgg/t3code",
      memberProjects: [{ physicalProjectKey: "local:/code/t3code", workspaceRoot: "/code/t3code" }],
    });
    const cwdKey = keys.at(-1)!;

    expect(resolveProjectExpanded({}, keys)).toBe(true);
    expect(resolveProjectExpanded({ [cwdKey]: false }, keys)).toBe(false);
    expect(resolveProjectExpanded({ [keys[0]!]: true, [cwdKey]: false }, keys)).toBe(true);
  });
});

describe("groupSidebarThreadsByProject", () => {
  it("puts each thread in its project's folder and drops empty projects unless kept", () => {
    const remoteEnvironmentId = EnvironmentId.make("environment-remote");
    const t3code = ProjectId.make("t3code");
    const t3codeRemote = ProjectId.make("t3code-remote");
    const fleet = ProjectId.make("fleet");
    const thread = (id: string, environmentId: EnvironmentId, projectId: ProjectId) => ({
      id,
      environmentId,
      projectId,
    });
    const groups = [
      {
        projectKey: "t3code",
        memberProjectRefs: [
          { environmentId: localEnvironmentId, projectId: t3code },
          { environmentId: remoteEnvironmentId, projectId: t3codeRemote },
        ],
      },
      {
        projectKey: "fleet",
        memberProjectRefs: [{ environmentId: localEnvironmentId, projectId: fleet }],
      },
      {
        projectKey: "notes",
        memberProjectRefs: [
          { environmentId: localEnvironmentId, projectId: ProjectId.make("notes") },
        ],
      },
    ];

    const threads = [
      thread("a", localEnvironmentId, t3code),
      thread("orphan", localEnvironmentId, ProjectId.make("deleted")),
      thread("b", remoteEnvironmentId, t3codeRemote),
    ];
    const summarize = (keepEmpty: (group: (typeof groups)[number]) => boolean) =>
      groupSidebarThreadsByProject(groups, threads, keepEmpty).map((folder) => ({
        projectKey: folder.group.projectKey,
        threads: folder.threads.map((entry) => entry.id),
      }));

    expect(summarize(() => true)).toEqual([
      { projectKey: "t3code", threads: ["a", "b"] },
      { projectKey: "fleet", threads: [] },
      { projectKey: "notes", threads: [] },
    ]);
    expect(summarize(() => false)).toEqual([{ projectKey: "t3code", threads: ["a", "b"] }]);
    // A pinned project keeps its empty folder while other empty projects drop out.
    expect(summarize((group) => group.projectKey === "fleet")).toEqual([
      { projectKey: "t3code", threads: ["a", "b"] },
      { projectKey: "fleet", threads: [] },
    ]);
  });
});

describe("resolveSidebarFolderDot", () => {
  it("flags the most urgent hidden thread and stays quiet otherwise", () => {
    const idle = {
      hasActionableProposedPlan: false,
      hasPendingApprovals: false,
      hasPendingUserInput: false,
      interactionMode: "default" as const,
      latestRun: makeLatestRun(),
      lastVisitedAt: "2026-03-09T10:06:00.000Z",
      runtime: null,
    };
    const runtime = {
      status: "running" as const,
      activeRunId: null,
      providerInstanceId: ProviderInstanceId.make("codex"),
      providerName: "Codex",
      lastError: null,
      updatedAt: "2026-03-09T10:00:00.000Z",
    };
    const working = { ...idle, runtime };
    const unread = { ...idle, lastVisitedAt: "2026-03-09T10:04:00.000Z" };
    const limited = {
      ...idle,
      runtime: { ...runtime, status: "failed" as const, lastErrorClass: "usage_limit" as const },
    };

    expect(resolveSidebarFolderDot([idle])).toBeNull();
    // A waiting thread stays quiet even with an unread completion, like its row.
    expect(
      resolveSidebarFolderDot([{ ...unread, runtime: { ...runtime, status: "idle" as const } }]),
    ).toBeNull();
    expect(resolveSidebarFolderDot([idle, working])).toBe("working");
    expect(resolveSidebarFolderDot([working, unread])).toBe("unread");
    expect(resolveSidebarFolderDot([unread, limited])).toBe("attention");
  });
});

describe("shouldCreateNewThreadInCurrentProject", () => {
  it("opens the picker when several projects are open, or only archived ones exist", () => {
    expect(shouldCreateNewThreadInCurrentProject(false, 2, 3)).toBe(false);
    expect(shouldCreateNewThreadInCurrentProject(false, 0, 2)).toBe(false);
    expect(shouldCreateNewThreadInCurrentProject(false, 1, 3)).toBe(true);
    expect(shouldCreateNewThreadInCurrentProject(false, 0, 0)).toBe(true);
    expect(shouldCreateNewThreadInCurrentProject(true, 2, 2)).toBe(true);
  });
});

describe("resolveScopedNewThreadProjectRef", () => {
  const local = { environmentId: "env-local", projectId: "api" };
  const remote = { environmentId: "env-remote", projectId: "api-remote" };
  const api = { environmentId: "env-local", id: "api", memberProjectRefs: [local, remote] };
  const web = {
    environmentId: "env-local",
    id: "web",
    memberProjectRefs: [{ environmentId: "env-local", projectId: "web" }],
  };
  const viewedWeb = { environmentId: "env-local", projectId: "web" };

  it("starts in the one scoped project even while another project's thread is open", () => {
    expect(
      resolveScopedNewThreadProjectRef({
        shiftKey: false,
        scopedProjectGroups: [api],
        viewed: viewedWeb,
      }),
    ).toBe(local);
    expect(
      resolveScopedNewThreadProjectRef({
        shiftKey: false,
        scopedProjectGroups: [api],
        viewed: null,
      }),
    ).toBe(local);
  });

  it("keeps the viewed thread's environment when that thread is in the scoped project", () => {
    expect(
      resolveScopedNewThreadProjectRef({
        shiftKey: false,
        scopedProjectGroups: [api],
        viewed: { environmentId: "env-remote", projectId: "api-remote" },
      }),
    ).toBe(remote);
  });

  it("leaves Shift+click, no scope and several scoped projects to the existing rule", () => {
    expect(
      resolveScopedNewThreadProjectRef({
        shiftKey: true,
        scopedProjectGroups: [api],
        viewed: viewedWeb,
      }),
    ).toBeNull();
    expect(
      resolveScopedNewThreadProjectRef({
        shiftKey: false,
        scopedProjectGroups: [],
        viewed: viewedWeb,
      }),
    ).toBeNull();
    expect(
      resolveScopedNewThreadProjectRef({
        shiftKey: false,
        scopedProjectGroups: [api, web],
        viewed: viewedWeb,
      }),
    ).toBeNull();
  });
});

describe("filterSidebarProjectScopeItems", () => {
  it("hides Add project and All projects while searching", () => {
    const items = [
      { value: ADD_PROJECT_SCOPE_ITEM_VALUE, label: "Add project" },
      { value: "all", label: "All projects" },
      { value: "p1", label: "project" },
    ];
    const filter = (query: string) =>
      filterSidebarProjectScopeItems({
        items,
        query,
        matches: (item, q) => item.label.includes(q),
      }).map((item) => item.value);

    expect(filter("")).toEqual([ADD_PROJECT_SCOPE_ITEM_VALUE, "all", "p1"]);
    expect(filter("project")).toEqual(["p1"]);
  });
});

describe("filterSidebarV2VisibleThreads", () => {
  it("lists a moved thread once, where it continues", () => {
    const here = EnvironmentId.make("environment-here");
    const there = EnvironmentId.make("environment-there");
    const thread = (environmentId: EnvironmentId, id: string) => ({
      environmentId,
      id: ThreadId.make(id),
      projectId: "project",
      archivedAt: null,
      lineage: {
        rootThreadId: ThreadId.make(id),
        parentThreadId: null,
        relationshipToParent: null,
      },
    });
    const visible = filterSidebarV2VisibleThreads(
      [
        {
          ...thread(here, "thread-left-behind"),
          handoff: {
            state: "departed" as const,
            environmentId: there,
            handoffId: "handoff-1",
            label: "There",
            threadId: ThreadId.make("thread-continues"),
          },
        },
        thread(there, "thread-continues"),
      ],
      null,
      new Set(),
    );
    expect(visible.map((entry) => entry.id)).toEqual(["thread-continues"]);

    // An archived continuation is not listed, so the copy left behind still is.
    const left = {
      ...thread(here, "thread-left"),
      handoff: {
        state: "departed" as const,
        environmentId: there,
        handoffId: "handoff-2",
        label: "There",
        threadId: ThreadId.make("thread-archived-there"),
      },
    };
    const archived = { ...thread(there, "thread-archived-there"), archivedAt: "2026-01-01" };
    expect(
      filterSidebarV2VisibleThreads([left, archived], null, new Set()).map((entry) => entry.id),
    ).toEqual(["thread-left"]);
  });
});
