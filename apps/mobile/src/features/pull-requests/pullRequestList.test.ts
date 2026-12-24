import { pullRequestListFacets } from "./pullRequestList";
import { describe, expect, it } from "vite-plus/test";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { PullRequestListEntry, PullRequestListResult } from "@t3tools/contracts/pullRequest";
import { SourceControlProviderKind } from "@t3tools/contracts/sourceControl";
import {
  appendPullRequestListPage,
  DEFAULT_PR_LIST_CONTROLS,
  filterPullRequestList,
  mergePullRequestListEntries,
  mergeEnvironmentPullRequestPages,
  nextPullRequestListInput,
  PR_LIST_PAGE_SIZE,
  pullRequestListCoveredRepositories,
  pullRequestListHead,
  pullRequestListInput,
  scopedPullRequestListKey,
  pullRequestLabelColor,
} from "./pullRequestList";

function entry(number: number, patch: Partial<PullRequestListEntry> = {}): PullRequestListEntry {
  const host = patch.host ?? "github.com";
  const repository = patch.repository ?? "org/repo";
  return {
    number,
    provider: SourceControlProviderKind.make("github"),
    host,
    repository,
    projectId: "project" as PullRequestListEntry["projectId"],
    projectTitle: "Project",
    title: `Change ${number}`,
    url: `https://${host}/${repository}/pull/${number}`,
    author: { login: "octocat", name: null, avatarUrl: null },
    headBranch: `branch-${number}`,
    baseBranch: "main",
    state: "open",
    isDraft: false,
    mergeability: "unknown",
    additions: 0,
    deletions: 0,
    createdAt: "2026-10-01T00:00:00Z",
    updatedAt: `2026-10-${String(number).padStart(2, "0")}T00:00:00Z`,
    observedAt: 1,
    viewerReviewRequested: false,
    labels: [],
    ...patch,
  };
}
function page(
  entries: readonly PullRequestListEntry[],
  nextCursors: PullRequestListResult["nextCursors"] = {},
): PullRequestListResult {
  return {
    entries,
    nextCursors,
    truncated: Object.keys(nextCursors).length > 0,
    viewers: { "github.com": "octocat" },
    providers: [],
    errors: [],
  };
}

describe("mobile PR list pagination", () => {
  it("continues only the repositories that have more, preserving the query and filters", () => {
    const first = pullRequestListHead(
      null,
      page([entry(3)], { "github.com org/repo": "opaque-boundary" }),
    );
    expect(
      nextPullRequestListInput(first, {
        state: "open",
        query: "fix",
        filters: { draft: "hide" },
        limit: 30,
      }),
    ).toEqual({
      state: "open",
      query: "fix",
      filters: { draft: "hide" },
      limit: 30,
      cursors: { "github.com org/repo": "opaque-boundary" },
    });
    const next = appendPullRequestListPage(first, page([entry(2), entry(1)]), {
      state: "open",
      cursors: first.nextCursors,
    });
    expect(next.entries.map((row) => row.number)).toEqual([3, 2, 1]);
    expect(nextPullRequestListInput(next, { state: "open" })).toBeNull();
  });
  it("deduplicates page boundaries and never overwrites a fresh row with an older slice", () => {
    const current = entry(2, { title: "Retitled", observedAt: 20 });
    expect(
      mergePullRequestListEntries([current], [entry(2, { observedAt: 10 }), entry(1)]),
    ).toEqual([current, entry(1)]);
    expect(
      mergePullRequestListEntries([entry(1)], [entry(2, { host: "enterprise.test" }), entry(2)]),
    ).toHaveLength(3);
  });
  it("refreshes the head without dropping older loaded pages or rewinding their cursor", () => {
    const first = pullRequestListHead(null, page([entry(3)], { repo: "first" }));
    const continued = appendPullRequestListPage(first, page([entry(2)], { repo: "second" }), {
      state: "open",
      cursors: first.nextCursors,
    });
    const updated = pullRequestListHead(
      continued,
      page([entry(4), entry(3, { title: "New title", observedAt: 2 })], { repo: "first-new" }),
    );
    expect(updated.entries.map((row) => row.number)).toEqual([4, 3, 2]);
    expect(updated.entries[1]?.title).toBe("New title");
    expect(updated.nextCursors).toEqual({ repo: "second" });
    expect(pullRequestListHead(updated, updated.head)).toBe(updated);
  });
});

describe("all-environment PR list", () => {
  const cups = EnvironmentId.make("cups");
  const mbp = EnvironmentId.make("mbp");
  it("combines independent pages, collapses duplicate PRs, and keeps their source for navigation", () => {
    const first = pullRequestListHead(null, page([entry(3), entry(1)], { repo: "cups-next" }));
    const second = pullRequestListHead(null, page([entry(2), entry(1)], { repo: "mbp-next" }));
    const merged = mergeEnvironmentPullRequestPages([
      { environmentId: cups, pages: first },
      { environmentId: mbp, pages: second },
    ]);
    const rows = filterPullRequestList(
      merged.entries,
      DEFAULT_PR_LIST_CONTROLS,
      merged.viewers,
      "",
      merged.localSearchHosts,
    );
    expect(rows.map((row) => [row.number, row.environmentId])).toEqual([
      [3, cups],
      [2, mbp],
      [1, cups],
    ]);
    expect(scopedPullRequestListKey(rows[1]!)).toBe("mbp:github.com:org/repo:2");
    expect(nextPullRequestListInput(first, { state: "open" })?.cursors).toEqual({
      repo: "cups-next",
    });
    expect(nextPullRequestListInput(second, { state: "open" })?.cursors).toEqual({
      repo: "mbp-next",
    });
    const continued = appendPullRequestListPage(first, page([entry(4)]), {
      state: "open",
      cursors: first.nextCursors,
    });
    expect(nextPullRequestListInput(continued, { state: "open" })).toBeNull();
    expect(nextPullRequestListInput(second, { state: "open" })?.cursors).toEqual({
      repo: "mbp-next",
    });
  });
});

describe("mobile PR scan and filters", () => {
  it("matches local-search rows typed without their accents", () => {
    const rows = [entry(1, { title: "Fix Ren\u00e9e" }), entry(2)];
    const filtered = filterPullRequestList(
      rows,
      DEFAULT_PR_LIST_CONTROLS,
      {},
      "Renee",
      new Set(["github.com"]),
    );
    expect(filtered.map((row) => row.number)).toEqual([1]);
  });
  it("resolves authored and author:me per host rather than mixing account identities", () => {
    const rows = [entry(1), entry(2, { host: "enterprise.test" })];
    const viewers = { "github.com": "Octocat", "enterprise.test": "someone-else" };
    expect(
      filterPullRequestList(
        rows,
        { ...DEFAULT_PR_LIST_CONTROLS, involvement: "authored" },
        viewers,
        "",
        new Set(),
      ).map((row) => row.number),
    ).toEqual([1]);
    expect(
      filterPullRequestList(
        rows,
        { ...DEFAULT_PR_LIST_CONTROLS, filters: { author: "me" } },
        viewers,
        "",
        new Set(),
      ).map((row) => row.number),
    ).toEqual([1]);
    expect(
      filterPullRequestList(rows, DEFAULT_PR_LIST_CONTROLS, viewers, "author:@me", new Set()).map(
        (row) => row.number,
      ),
    ).toEqual([1]);
  });
  it("reads a typed draft qualifier as a filter and searches only the text left over", () => {
    expect(pullRequestListInput(DEFAULT_PR_LIST_CONTROLS, "draft:false fix")).toEqual({
      state: "open",
      involvement: "all",
      filters: { draft: "hide" },
      limit: PR_LIST_PAGE_SIZE,
      query: "fix",
    });
    const rows = [
      entry(1, { title: "Fix parser" }),
      entry(2, { title: "Fix drafts", isDraft: true }),
      entry(3),
    ];
    expect(
      filterPullRequestList(
        rows,
        DEFAULT_PR_LIST_CONTROLS,
        {},
        "draft:false fix",
        new Set(["github.com"]),
      ).map((row) => row.number),
    ).toEqual([1]);
  });
  it("lists a shared repository's row from a connected environment over an offline one", () => {
    const rows = [
      { ...entry(1), environmentId: "laptop" },
      { ...entry(1), environmentId: "server" },
    ];
    const pick = (connected: ReadonlySet<string>) =>
      filterPullRequestList(rows, DEFAULT_PR_LIST_CONTROLS, {}, "", new Set(), connected).map(
        (row) => row.environmentId,
      );
    expect(pick(new Set(["server"]))).toEqual(["server"]);
    expect(pick(new Set(["laptop", "server"]))).toEqual(["laptop"]);
    expect(pick(new Set())).toEqual(["laptop"]);

    // An offline environment's cached rows for a repository a connected environment listed are
    // stale (merged or closed PRs linger). Repositories that failed, live only offline, or sit in
    // another Azure DevOps organization under the same short name keep their offline rows.
    const connected = new Set(["desktop"]);
    const covered = pullRequestListCoveredRepositories(
      [
        {
          environmentId: "desktop",
          head: {
            viewers: { "github.com": "alice" },
            providers: [
              {
                host: "github.com",
                kind: SourceControlProviderKind.make("github"),
                searchesOnHost: true,
                projectCount: 2,
                configured: true,
                detail: null,
              },
              {
                host: "dev.azure.com",
                kind: SourceControlProviderKind.make("azure-devops"),
                searchesOnHost: false,
                projectCount: 1,
                configured: true,
                detail: null,
              },
            ],
            errors: [
              {
                projectId: "desktop-errored" as PullRequestListEntry["projectId"],
                projectTitle: "Errored",
                message: "Rate limited",
              },
            ],
          },
        },
      ],
      [
        {
          id: "desktop-shared",
          environmentId: "desktop",
          repositoryIdentity: { canonicalKey: "github.com/org/shared" },
        },
        {
          id: "desktop-errored",
          environmentId: "desktop",
          repositoryIdentity: { canonicalKey: "github.com/org/errored" },
        },
        {
          id: "desktop-azure",
          environmentId: "desktop",
          repositoryIdentity: { canonicalKey: "dev.azure.com/org-a/project/_git/web" },
        },
      ],
      connected,
    );
    const azure = (number: number, organization: string) => ({
      ...entry(number, {
        provider: SourceControlProviderKind.make("azure-devops"),
        host: "dev.azure.com",
        repository: "web",
        url: `https://dev.azure.com/${organization}/project/_git/web/pullrequest/${number}`,
      }),
      environmentId: "laptop",
    });
    const mixedRows = [
      { ...entry(1, { repository: "org/shared" }), environmentId: "desktop" },
      { ...entry(2, { repository: "org/shared" }), environmentId: "laptop" },
      { ...entry(3, { repository: "org/errored" }), environmentId: "laptop" },
      { ...entry(4, { repository: "org/only-laptop" }), environmentId: "laptop" },
      azure(5, "org-a"),
      azure(6, "org-b"),
    ];
    expect(
      filterPullRequestList(
        mixedRows,
        DEFAULT_PR_LIST_CONTROLS,
        {},
        "",
        new Set(),
        connected,
        covered,
      ).map((row) => row.number),
    ).toEqual([6, 4, 3, 1]);

    // "Authored by me" depends on who the offline environment is signed in as: only rows for the
    // same viewer are covered by the connected environment's answer.
    const authored = (number: number, login: string, environmentId: string) => ({
      ...entry(number, {
        repository: "org/shared",
        author: { login, name: null, avatarUrl: null },
      }),
      environmentId,
    });
    expect(
      filterPullRequestList(
        [authored(10, "alice", "laptop"), authored(11, "bob", "other-laptop")],
        { ...DEFAULT_PR_LIST_CONTROLS, involvement: "authored" },
        { "laptop github.com": "alice", "other-laptop github.com": "bob" },
        "",
        new Set(),
        connected,
        covered,
      ).map((row) => row.number),
    ).toEqual([11]);
  });

  it("sorts loaded rows", () => {
    const rows = [
      entry(1, { labels: [{ name: "bug", color: null }] }),
      entry(2, {
        labels: [
          { name: "bug", color: null },
          { name: "feature", color: null },
        ],
      }),
    ];
    expect(
      filterPullRequestList(
        rows,
        { ...DEFAULT_PR_LIST_CONTROLS, sort: "oldest" },
        {},
        "",
        new Set(),
      ).map((row) => row.number),
    ).toEqual([1, 2]);
    expect(pullRequestLabelColor("ffab00")).toBe("#ffab00");
    expect(pullRequestLabelColor("not-a-color")).toBeNull();
  });
});

describe("pull request list facets", () => {
  const bug = { name: "bug", color: null };
  const docs = { name: "docs", color: null };
  const ada = { login: "ada", name: null, avatarUrl: null };
  const rows = [
    entry(1, { author: ada, labels: [bug] }),
    entry(2, { author: ada, labels: [docs], isDraft: true }),
    entry(3, { labels: [bug, docs], state: "merged" }),
    entry(4, { labels: [bug], viewerReviewRequested: true }),
  ];
  const facets = (controls: Partial<typeof DEFAULT_PR_LIST_CONTROLS>, entries = rows) =>
    pullRequestListFacets(
      entries,
      { ...DEFAULT_PR_LIST_CONTROLS, ...controls },
      { "github.com": "octocat" },
      "",
      new Set(),
    );
  const byValue = (choices: readonly { value: string; count: number }[]) =>
    Object.fromEntries(choices.map((choice) => [choice.value, choice.count]));

  it("counts each menu under the other filters but never its own", () => {
    const result = facets({ filters: { labels: [["bug"]], author: "ada" } });
    expect(byValue(result.labels)).toEqual({ bug: 1, docs: 1 });
    expect(byValue(result.authors)).toEqual({ ada: 1, octocat: 1 });
    expect(facets({ filters: { labels: [["bug"]] } }).state).toMatchObject({
      all: 3,
      open: 2,
      merged: 1,
    });
  });

  it("keeps a picked value the other filters exclude, at zero", () => {
    const result = facets({ filters: { labels: [["docs"]], draft: "hide" } });
    expect(byValue(result.labels)).toMatchObject({ docs: 0 });
    expect(byValue(facets({ filters: { author: "grace" } }).authors)).toMatchObject({ grace: 0 });
  });

  it("counts the fixed menus and the involvement the viewer has", () => {
    const result = facets({});
    expect(result.loaded).toBe(4);
    expect(result.draft).toMatchObject({ all: 3, only: 1, hide: 2 });
    expect(result.involvement).toMatchObject({ all: 3, reviewing: 1, authored: 1 });
    // `me` narrows the other menus but is no login of its own to list.
    const mine = facets({ filters: { author: "me" } });
    expect(byValue(mine.authors)).toEqual({ ada: 2, octocat: 1 });
    expect(byValue(mine.labels)).toEqual({ bug: 1 });
  });

  it("counts a row read by both the list and the broad page once", () => {
    expect(facets({}, [...rows, ...rows]).loaded).toBe(4);
  });
});

describe("filter menu values ignore case", () => {
  const label = (name: string) => ({ name, color: null });

  it("lists each loaded author and label once whatever its case", () => {
    const facets = pullRequestListFacets(
      [
        entry(1, {
          author: { login: "Octocat", name: null, avatarUrl: null },
          labels: [label("Bug")],
        }),
        entry(2, { labels: [label("bug"), label("docs")] }),
      ],
      { ...DEFAULT_PR_LIST_CONTROLS, filters: { author: "octocat", labels: [["Bug"]] } },
      {},
      "",
      new Set(),
    );
    expect(facets.authors).toEqual([{ value: "octocat", count: 2 }]);
    expect(facets.labels).toEqual([
      { value: "Bug", count: 2 },
      { value: "docs", count: 1 },
    ]);
  });
});
