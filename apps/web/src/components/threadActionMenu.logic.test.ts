import { describe, expect, it } from "vite-plus/test";

import {
  buildDraftActionMenuItems,
  buildThreadActionMenuItems,
  collectThreadGroupNames,
  resolveThreadGroupMenuPick,
  resolveThreadProjectMenuPick,
  type ThreadActionMenuState,
} from "./threadActionMenu.logic";

const baseState: ThreadActionMenuState = {
  canOperate: true,
  branch: null,
  projectFilter: null,
  tabs: null,
  isPinned: false,
  isSettled: false,
  autoSettleEnabled: true,
  isSnoozed: false,
  isHidden: false,
  groupName: null,
  groupNames: [],
  canSnoozeNow: true,
  isRegeneratingTitle: false,
  isRunning: false,
  hasCompletedRun: true,
  supports: {
    settlement: true,
    autoSettleOptOut: true,
    snooze: true,
    pinning: true,
    hiding: true,
    groups: true,
    titleRegeneration: true,
  },
  snoozePresets: [
    { id: "hour", label: "In 1 hour", whenLabel: "3:00 PM", snoozedUntil: "2026-08-07T15:00:00Z" },
  ],
};

function ids(state: ThreadActionMenuState): string[] {
  return buildThreadActionMenuItems(state).map((item) => item.id);
}

function allIds(state: ThreadActionMenuState): string[] {
  const flatten = (items: ReturnType<typeof buildThreadActionMenuItems>): string[] =>
    items.flatMap((item) => [item.id, ...(item.children ? flatten(item.children) : [])]);
  return flatten(buildThreadActionMenuItems(state));
}

describe("buildThreadActionMenuItems", () => {
  it.each([false, true])(
    "disables both lifecycle directions without permission (reversed: %s)",
    (reversed) => {
      const items = buildThreadActionMenuItems({
        ...baseState,
        canOperate: false,
        isPinned: reversed,
        isSettled: reversed,
        isSnoozed: reversed,
      });
      const expected = reversed
        ? [
            "unpin",
            "unsettle",
            "unsnooze",
            "hide",
            "move-to-group",
            "rename",
            "regenerate-title",
            "auto-settle",
            "link",
            "archive",
            "delete",
          ]
        : [
            "pin",
            "settle",
            "snooze",
            "hide",
            "move-to-group",
            "rename",
            "regenerate-title",
            "auto-settle",
            "link",
            "archive",
            "delete",
          ];
      expect(items.filter((item) => item.disabled).map((item) => item.id)).toEqual(expected);
      expect(
        items.find((item) => item.id === "snooze")?.children?.every((child) => child.disabled) ??
          true,
      ).toBe(true);
    },
  );

  it("preserves local actions and restores mutations after a grant", () => {
    const denied = buildThreadActionMenuItems({ ...baseState, canOperate: false, branch: "main" });
    expect(denied.filter((item) => !item.disabled).map((item) => item.id)).toEqual([
      "new-thread-on-branch",
      "mark-unread",
      "copy",
      "export-transcript",
      "project-settings",
    ]);
    const allowed = buildThreadActionMenuItems({ ...baseState, canOperate: true });
    expect(allowed.every((item) => !item.disabled)).toBe(true);
  });

  it("hides lifecycle items when the environment lacks the capabilities", () => {
    expect(
      ids({
        ...baseState,
        supports: {
          settlement: false,
          autoSettleOptOut: false,
          snooze: false,
          pinning: false,
          hiding: false,
          groups: false,
          titleRegeneration: false,
        },
      }),
    ).toEqual([
      "rename",
      "mark-unread",
      "copy",
      "export-transcript",
      "link",
      "project-settings",
      "archive",
      "delete",
    ]);
  });

  it("offers Hide on a visible thread and Unhide on a hidden one", () => {
    expect(ids(baseState)).toContain("hide");
    expect(ids(baseState)).not.toContain("unhide");
    expect(ids({ ...baseState, isHidden: true })).toContain("unhide");
    expect(ids({ ...baseState, isHidden: true })).not.toContain("hide");
  });

  it("offers existing groups, a new group, and leaving the current one", () => {
    const groupIds = (state: ThreadActionMenuState) =>
      buildThreadActionMenuItems(state)
        .find((item) => item.id === "move-to-group")
        ?.children?.map((item) => item.id);
    expect(groupIds({ ...baseState, groupNames: ["Later", "Research"] })).toEqual([
      "move-to-group:name:Later",
      "move-to-group:name:Research",
      "move-to-group:new",
    ]);
    expect(groupIds({ ...baseState, groupName: "Later", groupNames: ["Later"] })).toEqual([
      "move-to-group:name:Later",
      "move-to-group:new",
      "move-to-group:remove",
    ]);
  });

  it("groups project settings with utility actions before archive", () => {
    const items = buildThreadActionMenuItems(baseState);
    const copyIndex = items.findIndex((item) => item.id === "copy");
    expect(items[copyIndex + 1]?.id).toBe("export-transcript");
    expect(items[copyIndex + 2]).toMatchObject({ id: "link", label: "Link" });
    expect(items[copyIndex + 3]).toMatchObject({
      id: "project-settings",
      label: "Project settings",
      icon: "settings",
    });
    expect(items[copyIndex + 4]?.id).toBe("archive");
  });

  it("offers linking Slack, Discord, Notion, and Granola only where the integration is on", () => {
    expect(allIds(baseState)).not.toContain("link-slack-thread");
    expect(allIds(baseState)).not.toContain("link-discord-thread");
    expect(allIds(baseState)).not.toContain("link-notion-page");
    expect(allIds(baseState)).not.toContain("link-granola-note");
    const linkIds = allIds({
      ...baseState,
      integrations: { slack: true, discord: true, notion: true, granola: true },
    });
    const linearIndex = linkIds.indexOf("link-linear-issue");
    expect(linkIds.slice(linearIndex, linearIndex + 5)).toEqual([
      "link-linear-issue",
      "link-slack-thread",
      "link-discord-thread",
      "link-notion-page",
      "link-granola-note",
    ]);
  });

  it("offers linking a GitHub issue only for threads in a GitHub project", () => {
    expect(allIds(baseState)).not.toContain("link-github-issue");
    const linkIds = allIds({ ...baseState, canLinkGitHubIssue: true });
    expect(linkIds.indexOf("link-github-issue")).toBe(linkIds.indexOf("link-linear-issue") + 1);
    expect(
      buildThreadActionMenuItems({
        ...baseState,
        canOperate: false,
        canLinkGitHubIssue: true,
      })
        .find((item) => item.id === "link")
        ?.children?.find((item) => item.id === "link-github-issue")?.disabled,
    ).toBe(true);
  });

  it("offers every enabled issue and document link together, disabled on read-only connections", () => {
    const items = buildThreadActionMenuItems({
      ...baseState,
      canOperate: false,
      canLinkGitHubIssue: true,
      integrations: { slack: true, discord: true, notion: true, granola: true },
    });
    const submenu = items.find((item) => item.id === "link");
    expect(submenu?.disabled).toBe(true);
    const links = submenu?.children ?? [];
    expect(items.some((item) => item.id.startsWith("link-"))).toBe(false);
    expect(links.map((item) => item.id)).toEqual([
      "link-linear-issue",
      "link-github-issue",
      "link-slack-thread",
      "link-discord-thread",
      "link-notion-page",
      "link-granola-note",
    ]);
    expect(links.every((item) => item.disabled)).toBe(true);
  });

  it("offers project filtering only for surfaces with a scoped thread list", () => {
    expect(ids(baseState)).not.toContain("filter-by-project");
    expect(
      buildThreadActionMenuItems({
        ...baseState,
        projectFilter: { label: "Beta Project", isActive: false },
      }).find((item) => item.id === "filter-by-project"),
    ).toMatchObject({ label: "Filter by Beta Project", icon: "folder-tree" });
  });

  it("offers the way back to all projects once the list is scoped", () => {
    const items = buildThreadActionMenuItems({
      ...baseState,
      projectFilter: { label: "Beta Project", isActive: true },
    });
    const filterIndex = items.findIndex((candidate) => candidate.id === "filter-by-project");
    expect(items[filterIndex]).toMatchObject({ label: "Show all projects", icon: "folder-tree" });
    expect(items[filterIndex - 1]?.id).toBe("mark-unread");
    expect(items[filterIndex + 1]?.id).toBe("auto-settle");
  });

  it("offers new tab where tabs exist, and close tab only beside a sibling tab", () => {
    expect(ids({ ...baseState, tabs: null })).not.toContain("new-tab");
    const lone = ids({ ...baseState, tabs: { canClose: false } });
    expect(lone[0]).toBe("new-tab");
    expect(lone).not.toContain("close-tab");
    const grouped = ids({ ...baseState, tabs: { canClose: true } });
    expect(grouped.slice(-3)).toEqual(["close-tab", "archive", "delete"]);
  });

  it("includes branch items only for threads with a branch", () => {
    const withBranch = allIds({ ...baseState, branch: "feat/menu" });
    expect(withBranch).toContain("new-thread-on-branch");
    expect(withBranch).toContain("copy-branch");
    expect(allIds(baseState)).not.toContain("new-thread-on-branch");
    expect(allIds(baseState)).not.toContain("copy-branch");
  });

  it("flips lifecycle labels with thread state", () => {
    expect(ids({ ...baseState, isPinned: true, isSettled: true, isSnoozed: true })).toEqual(
      expect.arrayContaining(["unpin", "unsettle", "unsnooze"]),
    );
    expect(ids(baseState)).toEqual(expect.arrayContaining(["pin", "settle", "snooze"]));
  });

  it("offers auto-settle as a submenu with the current option checked", () => {
    const find = (state: ThreadActionMenuState) =>
      buildThreadActionMenuItems(state).find((item) => item.id === "auto-settle");
    const on = find(baseState);
    expect(on?.label).toBe("Auto-settle behavior");
    expect(on?.children?.map((child) => [child.id, child.checked])).toEqual([
      ["auto-settle:enabled", true],
      ["auto-settle:disabled", false],
    ]);
    const off = find({ ...baseState, autoSettleEnabled: false });
    expect(off?.children?.map((child) => child.checked)).toEqual([false, true]);
    const items = buildThreadActionMenuItems(baseState);
    expect(items[items.findIndex((item) => item.id === "mark-unread") + 1]?.id).toBe("auto-settle");
    expect(
      ids({ ...baseState, supports: { ...baseState.supports, autoSettleOptOut: false } }),
    ).not.toContain("auto-settle");
  });

  it("offers Stop at subscription limit only where the provider supports it", () => {
    const find = (state: ThreadActionMenuState) =>
      buildThreadActionMenuItems(state).find((item) => item.id === "subscription-limit");
    expect(find(baseState)).toBeUndefined();
    const off = find({
      ...baseState,
      subscriptionLimit: { enabled: false, enforcedByApp: false },
    });
    expect(off?.children?.map((child) => [child.id, child.checked])).toEqual([
      ["subscription-limit:on", false],
      ["subscription-limit:off", true],
    ]);
    const enforced = find({
      ...baseState,
      subscriptionLimit: { enabled: false, enforcedByApp: true },
    });
    expect(enforced?.children?.[0]).toMatchObject({
      label: "On for all threads in Settings",
      header: true,
    });
    expect(enforced?.children?.slice(1).map((child) => child.checked)).toEqual([false, true]);
    const readOnly = find({
      ...baseState,
      canOperate: false,
      subscriptionLimit: { enabled: true, enforcedByApp: false },
    });
    expect(readOnly?.disabled).toBe(true);
  });

  it("disables snooze when the thread cannot snooze, keeping presets visible", () => {
    const snooze = buildThreadActionMenuItems({ ...baseState, canSnoozeNow: false }).find(
      (item) => item.id === "snooze",
    );
    expect(snooze?.disabled).toBe(true);
    expect(snooze?.children?.map((child) => child.id)).toEqual(["snooze:hour", "snooze:custom"]);
  });

  it("disables title regeneration while one is in flight", () => {
    const item = buildThreadActionMenuItems({ ...baseState, isRegeneratingTitle: true }).find(
      (candidate) => candidate.id === "regenerate-title",
    );
    expect(item).toMatchObject({ label: "Regenerating…", disabled: true });
  });

  it("marks delete as destructive and keeps it last", () => {
    const items = buildThreadActionMenuItems({ ...baseState, branch: "main" });
    expect(items.at(-1)).toMatchObject({ id: "delete", destructive: true });
  });
  it("offers archive as a non-destructive action right before delete", () => {
    const items = buildThreadActionMenuItems(baseState);
    const archiveItem = items.at(-2);
    expect(archiveItem?.id).toBe("archive");
    expect(archiveItem?.icon).toBe("archive");
    expect(archiveItem?.separatorBefore).toBe(true);
    expect(archiveItem?.destructive).toBeFalsy();
    expect(items.at(-1)?.id).toBe("delete");
  });

  it("keeps archive available even when the environment lacks every other capability", () => {
    expect(
      ids({
        ...baseState,
        supports: {
          settlement: false,
          autoSettleOptOut: false,
          snooze: false,
          pinning: false,
          hiding: false,
          groups: false,
          titleRegeneration: false,
        },
      }),
    ).toContain("archive");
  });

  it("disables archive and turning into a project while the thread is running", () => {
    const items = buildThreadActionMenuItems({
      ...baseState,
      isRunning: true,
      canTurnIntoProject: true,
      canContinueElsewhere: true,
    });
    expect(items.find((item) => item.id === "archive")?.disabled).toBe(true);
    expect(items.find((item) => item.id === "turn-into-project")?.disabled).toBe(true);
    expect(items.find((item) => item.id === "continue-elsewhere")?.disabled).toBe(true);
  });

  it.each([
    ["while the thread is running", { isRunning: true }],
    ["before any run has completed", { hasCompletedRun: false }],
  ])("omits mark unread %s", (_, overrides) => {
    const items = buildThreadActionMenuItems({ ...baseState, ...overrides });
    expect(items.map((item) => item.id)).not.toContain("mark-unread");
  });

  it("disables only rename where no inline title editor exists", () => {
    const items = buildThreadActionMenuItems({ ...baseState, canRename: false });
    expect(items.filter((item) => item.disabled).map((item) => item.id)).toEqual(["rename"]);
  });
});

describe("buildDraftActionMenuItems", () => {
  it("offers only the copy values the draft has", () => {
    const items = buildDraftActionMenuItems({ hasPath: false, hasBranch: true, hasProject: true });
    expect(items[0]).toMatchObject({ id: "copy", disabled: false });
    expect(items[0]?.children?.map((item) => item.id)).toEqual(["copy-branch"]);

    const noCopy = buildDraftActionMenuItems({
      hasPath: false,
      hasBranch: false,
      hasProject: true,
    });
    expect(noCopy[0]).toMatchObject({ id: "copy", disabled: true, children: [] });
  });

  it("drops project settings without a project and keeps discard last", () => {
    const items = buildDraftActionMenuItems({ hasPath: true, hasBranch: false, hasProject: false });
    expect(items.map((item) => item.id)).toEqual(["copy", "discard"]);
    expect(items.at(-1)).toMatchObject({ label: "Discard draft", destructive: true });
  });
});

describe("thread groups", () => {
  it("lists saved groups even with no threads in them", () => {
    expect(collectThreadGroupNames([{ groupName: "Research" }], ["Later", "Research"])).toEqual([
      "Later",
      "Research",
    ]);
  });

  it("collects each group name once, sorted", () => {
    expect(
      collectThreadGroupNames([
        { groupName: "Research" },
        { groupName: null },
        {},
        { groupName: "Later" },
        { groupName: "Research" },
      ]),
    ).toEqual(["Later", "Research"]);
  });

  it("tells a group named new apart from New group", () => {
    expect(resolveThreadGroupMenuPick("move-to-group:new")).toBe("new");
    expect(resolveThreadGroupMenuPick("move-to-group:name:new")).toEqual({ groupName: "new" });
    expect(resolveThreadGroupMenuPick("move-to-group:remove")).toEqual({ groupName: null });
    expect(resolveThreadGroupMenuPick("rename")).toBeUndefined();
  });
});

describe("move to project", () => {
  const moveTargets = [
    { id: "api", label: "API" },
    { id: "web", label: "Web" },
  ];

  it("offers no move where the surface passes no destinations", () => {
    expect(ids(baseState)).not.toContain("move-to-project");
  });

  it("offers each destination, disabled while the thread runs or has nowhere to go", () => {
    const find = (state: ThreadActionMenuState) =>
      buildThreadActionMenuItems(state).find((item) => item.id === "move-to-project");
    const item = find({ ...baseState, moveTargets });
    expect(item?.disabled).toBe(false);
    expect(item?.children?.map((child) => child.id)).toEqual([
      "move-to-project:api",
      "move-to-project:web",
    ]);
    expect(find({ ...baseState, moveTargets, isRunning: true })?.disabled).toBe(true);
    expect(find({ ...baseState, moveTargets: [] })?.disabled).toBe(true);
    expect(find({ ...baseState, moveTargets, canOperate: false })?.disabled).toBe(true);
  });

  it("reads the destination project from a pick", () => {
    expect(resolveThreadProjectMenuPick("move-to-project:api")).toBe("api");
    expect(resolveThreadProjectMenuPick("move-to-project")).toBeUndefined();
    expect(resolveThreadProjectMenuPick("move-to-group:name:api")).toBeUndefined();
  });
});
