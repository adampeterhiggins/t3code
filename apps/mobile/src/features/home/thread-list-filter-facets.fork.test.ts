import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import { makeThreadShellFixture } from "../../test-fixtures";
import { buildThreadListFilterFacets } from "./thread-list-filter-facets";

const NOW = "2026-06-02T00:00:00.000Z";
const AIR = EnvironmentId.make("air");
const PRO = EnvironmentId.make("pro");

const project = (environmentId: EnvironmentId): EnvironmentProject => ({
  environmentId,
  id: ProjectId.make("shop"),
  title: "shop",
  workspaceRoot: `/workspaces/${environmentId}/shop`,
  repositoryIdentity: null,
  defaultModelSelection: null,
  scripts: [],
  createdAt: NOW,
  updatedAt: NOW,
});
const copy = (environmentId: EnvironmentId, minute: number, changes = {}): EnvironmentThreadShell =>
  makeThreadShellFixture({
    environmentId,
    id: ThreadId.make("copied"),
    projectId: ProjectId.make("shop"),
    latestUserMessageAt: `2026-06-01T00:0${minute}:00.000Z`,
    ...changes,
  });

const facets = (threads: EnvironmentThreadShell[], environmentId: EnvironmentId | null = null) =>
  buildThreadListFilterFacets({
    threads,
    projects: [project(AIR), project(PRO)],
    projectGroupingMode: "separate",
    organisations: [],
    environmentId,
    projectKey: null,
    organisationKeys: [],
    pages: [],
    searchQuery: "",
    copies: {},
    classification: { now: NOW },
  });

describe("counts for a thread two machines hold", () => {
  const threads = [copy(AIR, 1), copy(PRO, 9, { settledOverride: "settled", settledAt: NOW })];

  it("counts it once, on the page its newest copy is on, and for both machines", () => {
    const { pageCounts, environmentCounts } = facets(threads);
    expect(Object.fromEntries(pageCounts)).toEqual({ settled: 1 });
    expect(Object.fromEntries(environmentCounts)).toEqual({ air: 1, pro: 1 });
  });

  it("counts the copy that a machine or project filter leaves", () => {
    expect(Object.fromEntries(facets(threads, AIR).pageCounts)).toEqual({ threads: 1 });
    expect(facets(threads).projects.map(({ count }) => count)).toEqual([1, 1]);
  });
});
