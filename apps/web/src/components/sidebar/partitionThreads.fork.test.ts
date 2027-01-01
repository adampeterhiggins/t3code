import { createInboxReturnTracker } from "@t3tools/client-runtime/state/thread-inbox";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import { makeThreadFixture } from "../../test-fixtures";
import { buildSidebarFilterFacets, type SidebarScope } from "./organization.logic";
import { partitionSidebarThreads } from "./partitionThreads";

const AIR = EnvironmentId.make("air");
const PRO = EnvironmentId.make("pro");
const ANY: SidebarScope = { picked: [], excluded: [] };
const copy = (environmentId: EnvironmentId, minute: number, changes = {}) =>
  makeThreadFixture({
    environmentId,
    id: ThreadId.make("copied"),
    projectId: ProjectId.make("shop"),
    latestUserMessageAt: `2026-01-01T00:0${minute}:00.000Z`,
    ...changes,
  });

const partition = (
  threads: ReturnType<typeof copy>[],
  input: Partial<Parameters<typeof partitionSidebarThreads>[0]> = {},
) =>
  partitionSidebarThreads({
    threads,
    tabThreadGroups: new Map(),
    groupsShownInThreads: new Set(),
    groupsHidingSettled: new Set(),
    automationsHidingSettledEnvironmentIds: new Set(),
    serverConfigs: new Map(),
    scopedProjectKeys: null,
    optimisticDrop: null,
    workingShelfEnabled: false,
    sortActiveBySend: false,
    clockKey: "fixture",
    inboxReturns: createInboxReturnTracker(),
    ...input,
  });

const countsOf = (
  result: ReturnType<typeof partition>,
  scopes: Partial<Parameters<typeof buildSidebarFilterFacets>[0]> = {},
) => {
  const facets = buildSidebarFilterFacets({
    threads: result.facetThreads,
    projects: [],
    pages: [],
    projectScope: ANY,
    organisationScope: ANY,
    machineScope: ANY,
    copies: result.copies,
    ...scopes,
  });
  return {
    pages: Object.fromEntries(facets.pageCounts),
    machines: Object.fromEntries(facets.machineCounts),
    projects: Object.fromEntries(facets.projectCounts),
  };
};

describe("a thread two machines hold", () => {
  const settled = { settledOverride: "settled", settledAt: "2026-01-02T00:00:00.000Z" };

  it("is listed and counted where its newest copy is filed, and kept for search", () => {
    const older = copy(AIR, 1);
    const newest = copy(PRO, 9, settled);
    const result = partition([older, newest]);
    expect(result.activeThreads).toEqual([]);
    expect(result.settledThreads).toEqual([newest]);
    expect(result.supersededThreads).toEqual([older]);
    expect(countsOf(result)).toMatchObject({ pages: { settled: 1 }, machines: { air: 1, pro: 1 } });
  });

  it("shows the other copy when the Machines filter leaves the newest one out", () => {
    const older = copy(AIR, 1);
    const machineScope = { picked: [], excluded: ["pro"] };
    const result = partition([older, copy(PRO, 9, settled)], {
      scopedProjectKeys: new Set(["air:shop"]),
    });
    expect(result.activeThreads).toEqual([older]);
    expect(result.settledThreads).toEqual([]);
    expect(countsOf(result, { machineScope }).pages).toEqual({ threads: 1 });
  });

  it("counts the copy a project filter leaves on the page that lists it", () => {
    const snoozed = copy(AIR, 1, {
      projectId: ProjectId.make("separate"),
      snoozedAt: "2026-01-02T00:00:00.000Z",
      snoozedUntil: "2999-01-01T00:00:00.000Z",
    });
    const newest = copy(PRO, 9);
    const projects = [
      { projectKey: "A", memberProjects: [{ environmentId: "air", id: "separate" }] },
      { projectKey: "P", memberProjects: [{ environmentId: "pro", id: "shop" }] },
    ];
    const result = partition([snoozed, newest], { scopedProjectKeys: new Set(["air:separate"]) });
    expect(result.snoozedThreads).toEqual([snoozed]);
    const counts = countsOf(result, { projects, projectScope: { picked: ["A"], excluded: [] } });
    expect(counts.pages).toEqual({ snoozed: 1 });
    expect(counts.projects).toEqual({ A: 1, P: 1 });
    expect(countsOf(partition([snoozed, newest]), { projects }).pages).toEqual({ threads: 1 });
  });

  it("counts work in the tabs a row stands for", () => {
    const tab = { ...copy(AIR, 9), id: ThreadId.make("tab") };
    const row = copy(AIR, 1);
    const result = partition([row, tab, copy(PRO, 5)], {
      tabThreadGroups: new Map([["air:tab", "air:copied"]]),
      tabsByRowKey: new Map([["air:copied", [tab]]]),
    });
    expect(result.activeThreads).toEqual([row]);
  });
});
