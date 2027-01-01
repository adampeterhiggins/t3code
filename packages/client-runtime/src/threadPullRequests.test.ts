import { visibleThreadPullRequests } from "./threadPullRequests.ts";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  type ThreadPullRequestLink,
  type ThreadPullRequestSnapshot,
} from "@t3tools/contracts/threadPullRequest";
import { beforeEach, describe, expect, it } from "vite-plus/test";
import { threadSearchPullRequests } from "@t3tools/shared/threadPullRequests";

import {
  applyThreadPullRequestLinkUpdate,
  isBranchPullRequestLinkedElsewhere,
  legacyThreadPullRequestKey,
  linkedPullRequestMenuIcon,
  linkedPullRequestMenuTitle,
  openFirstPullRequestListLines,
  selectInlineLinkedPullRequests,
  threadPullRequestSearchTerms,
  pullRequestListLines,
  resolveThreadCurrentPullRequest,
  resolveThreadPullRequestChains,
  resolveThreadPullRequestBadge,
  threadPullRequestKeysEqual,
  truncateEnd,
} from "./threadPullRequests.ts";

// Remove ES2023 array methods to match Hermes on mobile.
beforeEach(() => {
  const methods = ["toSorted", "toReversed", "toSpliced"] as const;
  const descriptors = methods.map((method) =>
    Object.getOwnPropertyDescriptor(Array.prototype, method),
  );
  for (const method of methods) Reflect.deleteProperty(Array.prototype, method);
  return () => {
    for (const [index, method] of methods.entries()) {
      const descriptor = descriptors[index];
      if (descriptor) Reflect.defineProperty(Array.prototype, method, descriptor);
    }
  };
});

function snapshot(input: Partial<ThreadPullRequestSnapshot> = {}): ThreadPullRequestSnapshot {
  return {
    state: "open",
    title: "Change",
    headBranch: "feature",
    baseBranch: "main",
    isDraft: false,
    updatedAt: "2026-01-01T00:00:00.000Z",
    syncedAt: "2026-01-01T00:00:00.000Z",
    ...input,
  };
}

function link(
  number: number,
  input: Partial<Omit<ThreadPullRequestLink, "number">> = {},
): ThreadPullRequestLink {
  return {
    host: "github.com",
    repository: "pingdotgg/t3code",
    number,
    url: `https://github.com/pingdotgg/t3code/pull/${number}`,
    source: "manual",
    linkedAt: `2026-01-01T00:00:${String(number).padStart(2, "0")}.000Z`,
    snapshot: null,
    stack: null,
    ...input,
  };
}

describe("applyThreadPullRequestLinkUpdate", () => {
  it("folds a TanStack Source companion link into its pull request", () => {
    const source = (repository: string) =>
      link(49038, {
        host: "source.tanstack.com",
        repository,
        url: `https://source.tanstack.com/@${repository}/pull/49038`,
      });
    const companion = source("pingdotgg/t3code.private");
    expect(threadPullRequestKeysEqual(companion, source("pingdotgg/t3code"))).toBe(true);
    const updated = { ...source("pingdotgg/t3code"), snapshot: snapshot() };
    const thread = {
      pullRequests: [link(1), companion, source("pingdotgg/t3code")],
    } as unknown as Parameters<typeof applyThreadPullRequestLinkUpdate>[0];
    expect(applyThreadPullRequestLinkUpdate(thread, updated).pullRequests).toEqual([
      link(1),
      updated,
    ]);
  });

  it("keys a Cursor Origin branch pull request under its git host like a pasted link", () => {
    const url = "https://cursor.com/codebase/acme/widgets/pull/42";
    const branch = legacyThreadPullRequestKey({ repository: "acme/widgets", number: 42, url });
    expect(branch).toEqual({ host: "origin.cursor.com", repository: "acme/widgets", number: 42 });
    expect(
      threadPullRequestKeysEqual(branch, {
        host: "origin.cursor.com",
        repository: "acme/widgets",
        number: 42,
        url,
      }),
    ).toBe(true);
  });
});

describe("resolveThreadCurrentPullRequest", () => {
  it("prefers the single open link over terminal ones", () => {
    const current = resolveThreadCurrentPullRequest([
      link(1, { snapshot: snapshot({ state: "merged" }) }),
      link(2, { snapshot: snapshot({ state: "open" }) }),
      link(3, { snapshot: snapshot({ state: "closed" }) }),
    ]);
    expect(current).toMatchObject({ kind: "single", link: { number: 2 } });
  });

  it("reports a stack when several links are open and puts the highest layer on top", () => {
    const stack = {
      kind: "native" as const,
      id: "s1",
      number: 1,
      url: "https://github.com/pingdotgg/t3code/stacks/1",
      base: "main",
      layers: [
        { number: 10, headBranch: "a", state: "open" as const },
        { number: 11, headBranch: "b", state: "open" as const },
      ],
    };
    const current = resolveThreadCurrentPullRequest([
      link(11, { snapshot: snapshot(), stack }),
      link(10, { snapshot: snapshot(), stack }),
    ]);
    expect(current).toMatchObject({ kind: "stack", top: { number: 11 } });
    if (current?.kind === "stack") {
      expect(current.open.map((entry) => entry.number)).toEqual([11, 10]);
    }
  });
});

describe("resolveThreadPullRequestChains", () => {
  it("chains links by base → head within a repository, bottom to top", () => {
    const chains = resolveThreadPullRequestChains([
      link(3, { snapshot: snapshot({ headBranch: "c", baseBranch: "b" }) }),
      link(1, { snapshot: snapshot({ headBranch: "a", baseBranch: "main" }) }),
      link(2, { snapshot: snapshot({ headBranch: "b", baseBranch: "a" }) }),
      link(9, { snapshot: snapshot({ headBranch: "solo", baseBranch: "main" }) }),
    ]);
    expect(chains.map((chain) => [chain.kind, chain.layers.map((layer) => layer.number)])).toEqual([
      ["derived", [1, 2, 3]],
      ["derived", [9]],
    ]);
  });

  it("uses a later complete native snapshot for layer order and the current pull request", () => {
    const links = [18, 20, 83, 84].map((number) =>
      link(number, {
        linkedAt: "2026-01-01T00:00:00.000Z",
        snapshot: snapshot(),
        stack: {
          kind: "native",
          id: "80",
          number: 80,
          url: "https://github.com/pingdotgg/t3code/stacks/80",
          base: "main",
          layers: (number < 83
            ? [79, 37, 38, 39, 76, 18, 20]
            : [79, 37, 38, 39, 76, 18, 20, 83, 84]
          ).map((number) => ({ number, headBranch: `pr-${number}`, state: "open" })),
        },
      }),
    );
    expect
      .soft(
        resolveThreadPullRequestChains(links).map((chain) =>
          chain.layers.map((layer) => layer.number),
        ),
      )
      .toEqual([[18, 20, 83, 84]]);
    expect(pullRequestListLines(links).map(({ link, depth }) => [link.number, depth])).toEqual([
      [18, 0],
      [20, 1],
      [83, 2],
      [84, 3],
    ]);
    expect(resolveThreadCurrentPullRequest(links)).toMatchObject({
      kind: "stack",
      top: { number: 84 },
      open: [{ number: 84 }, { number: 83 }, { number: 20 }, { number: 18 }],
    });
  });

  it("uses the earliest longest partial snapshot and appends missing members in stored order", () => {
    const links = [
      [3, 2],
      [9, 2, 3],
      [9, 3, 2],
      [9, 3, 2],
    ].map((numbers, index) =>
      link(index + 1, {
        stack: {
          kind: "native",
          id: "s1",
          number: 1,
          url: "https://github.com/pingdotgg/t3code/stacks/1",
          base: "main",
          layers: numbers.map((number) => ({ number, headBranch: `pr-${number}`, state: "open" })),
        },
      }),
    );
    expect(
      resolveThreadPullRequestChains(links).map((chain) =>
        chain.layers.map((layer) => layer.number),
      ),
    ).toEqual([[2, 3, 1, 4]]);
    expect(pullRequestListLines(links).map(({ link, depth }) => [link.number, depth])).toEqual([
      [2, 0],
      [3, 1],
      [1, 2],
      [4, 3],
    ]);
  });

  it("uses the native stack order when the host provides one", () => {
    const stack = {
      kind: "native" as const,
      id: "s1",
      number: 1,
      url: "https://github.com/pingdotgg/t3code/stacks/1",
      base: "main",
      layers: [
        { number: 5, headBranch: "a", state: "merged" as const },
        { number: 6, headBranch: "b", state: "open" as const },
      ],
    };
    const chains = resolveThreadPullRequestChains([
      link(6, { snapshot: snapshot({ headBranch: "b", baseBranch: "main" }), stack }),
      link(5, {
        snapshot: snapshot({ state: "merged", headBranch: "a", baseBranch: "main" }),
        stack,
      }),
      link(8),
    ]);
    expect(chains.map((chain) => [chain.kind, chain.layers.map((layer) => layer.number)])).toEqual([
      ["native", [5, 6]],
      ["derived", [8]],
    ]);
  });

  it("nests a follow-up under the open PR when a closed PR shares its head branch", () => {
    const chains = resolveThreadPullRequestChains([
      link(1, { snapshot: snapshot({ state: "closed", headBranch: "feat", baseBranch: "main" }) }),
      link(2, { snapshot: snapshot({ state: "open", headBranch: "feat", baseBranch: "main" }) }),
      link(3, { snapshot: snapshot({ state: "open", headBranch: "feat2", baseBranch: "feat" }) }),
    ]);
    expect(chains.map((chain) => [chain.kind, chain.layers.map((layer) => layer.number)])).toEqual([
      ["derived", [1]],
      ["derived", [2, 3]],
    ]);
  });

  it("keeps a follow-up flat when two open PRs share its base branch", () => {
    const chains = resolveThreadPullRequestChains([
      link(1, { snapshot: snapshot({ state: "open", headBranch: "feat", baseBranch: "main" }) }),
      link(2, { snapshot: snapshot({ state: "open", headBranch: "feat", baseBranch: "main" }) }),
      link(3, { snapshot: snapshot({ state: "open", headBranch: "feat2", baseBranch: "feat" }) }),
    ]);
    expect(chains.map((chain) => chain.layers.map((layer) => layer.number))).toEqual([
      [1],
      [2],
      [3],
    ]);
  });
});

describe("chain selection and badge state", () => {
  it.each(["open", "merged"] as const)(
    "targets the top of a derived %s chain despite a later bottom update and link",
    (state) => {
      const bottom = link(2, {
        snapshot: snapshot({ state, headBranch: "base", updatedAt: "2026-02-01T00:00:00.000Z" }),
      });
      const top = link(1, {
        snapshot: snapshot({ state, headBranch: "top", baseBranch: "base" }),
      });
      expect(resolveThreadCurrentPullRequest([bottom, top])).toMatchObject(
        state === "open"
          ? { kind: "stack", top: { number: 1 }, open: [top, bottom] }
          : { kind: "single", link: { number: 1 } },
      );
      expect(resolveThreadPullRequestBadge([bottom, top])).toEqual({
        kind: "stack",
        layers: 2,
        state,
      });
    },
  );

  it("shows open when all visible PRs are open unless every one is a draft", () => {
    const draft = link(1, { snapshot: snapshot({ isDraft: true }) });
    const ready = link(2, { snapshot: snapshot() });

    expect(resolveThreadPullRequestBadge([draft, ready])?.state).toBe("open");
    expect(resolveThreadPullRequestBadge([ready, draft])?.state).toBe("open");
    expect(
      resolveThreadPullRequestBadge([draft, ready], () => snapshot({ isDraft: true }))?.state,
    ).toBe("draft");
  });

  it("keeps mixed or missing PR states neutral", () => {
    const merged = link(1, { snapshot: snapshot({ state: "merged" }) });
    const other = link(2, { snapshot: snapshot({ state: "merged" }) });
    const draft = link(3, { snapshot: snapshot({ isDraft: true }) });
    const ready = link(4, { snapshot: snapshot() });

    expect(resolveThreadPullRequestBadge([draft, merged, other])?.state).toBeNull();
    expect(resolveThreadPullRequestBadge([ready, draft, merged])?.state).toBeNull();
    expect(resolveThreadPullRequestBadge([ready, link(5)])?.state).toBeNull();
    expect(resolveThreadPullRequestBadge([merged, other])?.state).toBe("merged");
  });

  it("keeps mixed states neutral for both stacks and unrelated links", () => {
    const bottom = link(1, { snapshot: snapshot({ state: "merged", headBranch: "base" }) });
    const top = link(2, { snapshot: snapshot({ state: "closed", baseBranch: "base" }) });
    expect(resolveThreadPullRequestBadge([bottom, top])).toEqual({
      kind: "stack",
      layers: 2,
      state: null,
    });
    expect(resolveThreadPullRequestBadge([bottom, top, link(3)])).toEqual({
      kind: "pull-request",
      others: 2,
      state: null,
    });
    expect(resolveThreadPullRequestBadge([link(3, { source: "stack-dismissed" })])).toBeNull();
  });
});

describe("threadSearchPullRequests", () => {
  const branchPullRequest = {
    projectId: ProjectId.make("project"),
    repository: "PingDotGG/T3Code",
    number: 42,
    url: "https://github.com/pingdotgg/t3code/pull/42",
  };

  it("drops a branch PR that duplicates a titled link", () => {
    expect(
      threadSearchPullRequests({
        branchPullRequest,
        pullRequests: [
          link(42, {
            source: "created",
            snapshot: snapshot({ title: "Fix login crash" }),
          }),
        ],
      }),
    ).toEqual([
      {
        number: 42,
        title: "Fix login crash",
        references: ["pingdotgg/t3code#42", "https://github.com/pingdotgg/t3code/pull/42"],
      },
    ]);
  });

  it("keeps a branch PR the links do not include", () => {
    expect(
      threadSearchPullRequests({
        branchPullRequest,
        pullRequests: [link(7, { snapshot: snapshot({ title: "Other change" }) })],
      }).map((entry) => [entry.number, entry.title]),
    ).toEqual([
      [42, null],
      [7, "Other change"],
    ]);
  });
});

describe("isBranchPullRequestLinkedElsewhere", () => {
  const thread = (
    pullRequests: ReadonlyArray<ThreadPullRequestLink>,
    worktreePath: string | null = null,
  ) => ({ projectId: "project", worktreePath, pullRequests });
  const elsewhere = (
    target: ReturnType<typeof thread>,
    ...others: ReadonlyArray<ReturnType<typeof thread>>
  ) =>
    isBranchPullRequestLinkedElsewhere([target, ...others], target, {
      url: "https://github.com/pingdotgg/t3code/pull/42",
      number: 42,
    });

  it("leaves a shared checkout's branch pull request to the thread that linked it", () => {
    const owner = thread([link(42)]);
    const bystander = thread([]);
    expect(elsewhere(bystander, owner)).toBe(true);
    expect(elsewhere(owner, bystander)).toBe(false);
    expect(elsewhere(bystander)).toBe(false);
    expect(elsewhere(thread([], "/worktrees/feature"), owner)).toBe(false);
    expect(elsewhere(bystander, { ...owner, projectId: "other" })).toBe(false);
    expect(elsewhere(bystander, thread([link(42, { source: "stack" })]))).toBe(false);
    expect(elsewhere(bystander, thread([link(42, { source: "stack-dismissed" })]))).toBe(false);
  });
});

describe("threadPullRequestSearchTerms", () => {
  it("includes completed and unsynced links but excludes dismissed links", () => {
    const terms = threadPullRequestSearchTerms({
      pullRequests: [
        link(12, { snapshot: snapshot({ title: "Fix login", state: "merged" }) }),
        link(34),
        link(56, { source: "stack-dismissed" }),
      ],
    });
    expect(terms).toContain("#12");
    expect(terms).toContain("pingdotgg/t3code#12");
    expect(terms).toContain("https://github.com/pingdotgg/t3code/pull/12");
    expect(terms).toContain("Fix login");
    expect(terms).toContain("#34");
    expect(terms.join(" ")).not.toContain("56");
  });
});

describe("pullRequestListLines", () => {
  function row(number: number, depth: number, stack: number | "native" | null = null) {
    return [number, depth, stack];
  }

  function listed(links: Parameters<typeof pullRequestListLines>[0]) {
    return pullRequestListLines(links).map((line) => [
      line.link.number,
      line.depth,
      line.stack === null ? null : line.stack.kind === "native" ? "native" : line.stack.size,
    ]);
  }

  it("floats a linear stack by its newest layer and reads it base then tip", () => {
    expect(
      listed([
        link(1, {
          snapshot: snapshot({
            headBranch: "a",
            baseBranch: "main",
            updatedAt: "2026-01-01T10:00:00Z",
          }),
        }),
        link(2, {
          snapshot: snapshot({
            headBranch: "b",
            baseBranch: "a",
            updatedAt: "2026-01-01T12:00:00Z",
          }),
        }),
        link(9, {
          snapshot: snapshot({
            headBranch: "solo",
            baseBranch: "main",
            updatedAt: "2026-01-01T11:00:00Z",
          }),
        }),
        link(5, {
          snapshot: snapshot({
            headBranch: "old",
            baseBranch: "main",
            updatedAt: "2026-01-01T09:00:00Z",
          }),
        }),
      ]),
    ).toEqual([row(1, 0, 2), row(2, 1), row(9, 0), row(5, 0)]);
  });

  it("nests every child under the pull request it targets, newer branch first", () => {
    expect(
      listed([
        link(1, {
          snapshot: snapshot({
            headBranch: "base",
            baseBranch: "main",
            updatedAt: "2026-01-01T09:00:00Z",
          }),
        }),
        link(4, {
          snapshot: snapshot({
            headBranch: "early",
            baseBranch: "base",
            updatedAt: "2026-01-01T10:00:00Z",
          }),
        }),
        link(5, {
          snapshot: snapshot({
            headBranch: "later",
            baseBranch: "base",
            updatedAt: "2026-01-01T12:00:00Z",
          }),
        }),
        link(6, {
          snapshot: snapshot({
            headBranch: "leaf",
            baseBranch: "later",
            updatedAt: "2026-01-01T13:00:00Z",
          }),
        }),
      ]),
    ).toEqual([row(1, 0), row(5, 1), row(6, 2), row(4, 1)]);
  });

  it("marks a native stack on its base layer and keeps the host order", () => {
    const stack = {
      kind: "native" as const,
      id: "1",
      number: 1,
      url: "https://github.com/pingdotgg/t3code/stacks/1",
      base: "main",
      layers: [
        { number: 3, headBranch: "x", state: "open" as const },
        { number: 4, headBranch: "y", state: "open" as const },
      ],
    };
    expect(
      listed([
        link(4, { snapshot: snapshot({ headBranch: "y", baseBranch: "x" }), stack }),
        link(3, { snapshot: snapshot({ headBranch: "x", baseBranch: "main" }), stack }),
      ]),
    ).toEqual([row(3, 0, "native"), row(4, 1)]);
  });

  it("does not nest under a head branch that more than one pull request uses", () => {
    expect(
      listed([
        link(1, {
          snapshot: snapshot({ headBranch: "reused", updatedAt: "2026-01-01T10:00:00Z" }),
        }),
        link(2, {
          snapshot: snapshot({ headBranch: "reused", updatedAt: "2026-01-01T11:00:00Z" }),
        }),
        link(3, {
          snapshot: snapshot({
            headBranch: "top",
            baseBranch: "reused",
            updatedAt: "2026-01-01T12:00:00Z",
          }),
        }),
      ]),
    ).toEqual([row(3, 0), row(2, 0), row(1, 0)]);
  });

  it("does not invent an order for a cycle", () => {
    expect(
      listed([
        link(1, {
          snapshot: snapshot({
            headBranch: "a",
            baseBranch: "b",
            updatedAt: "2026-01-01T10:00:00Z",
          }),
        }),
        link(2, {
          snapshot: snapshot({
            headBranch: "b",
            baseBranch: "a",
            updatedAt: "2026-01-01T11:00:00Z",
          }),
        }),
      ]),
    ).toEqual([row(2, 0), row(1, 0)]);
  });

  it("attaches a pull request that targets one branch of a cycle", () => {
    expect(
      listed([
        link(1, {
          snapshot: snapshot({
            headBranch: "a",
            baseBranch: "b",
            updatedAt: "2026-01-01T10:00:00Z",
          }),
        }),
        link(2, {
          snapshot: snapshot({
            headBranch: "b",
            baseBranch: "a",
            updatedAt: "2026-01-01T11:00:00Z",
          }),
        }),
        link(3, {
          snapshot: snapshot({
            headBranch: "c",
            baseBranch: "b",
            updatedAt: "2026-01-01T12:00:00Z",
          }),
        }),
      ]),
    ).toEqual([row(2, 0, 2), row(3, 1), row(1, 0)]);
  });

  it("omits dismissed links", () => {
    expect(
      listed([
        link(1, { source: "stack-dismissed", snapshot: snapshot({ headBranch: "a" }) }),
        link(2, { snapshot: snapshot({ headBranch: "b", baseBranch: "a" }) }),
      ]),
    ).toEqual([row(2, 0)]);
  });
});

describe("pullRequestListLines and derived caching", () => {
  it("orders trees by latest layer update and breaks ties by pull request number", () => {
    const base = link(1, {
      snapshot: snapshot({
        headBranch: "a",
        baseBranch: "main",
        updatedAt: "2026-01-01T00:00:00.000Z",
      }),
    });
    const top = link(2, {
      snapshot: snapshot({
        headBranch: "b",
        baseBranch: "a",
        updatedAt: "2026-03-01T00:00:00.000Z",
      }),
    });
    const tiedFirst = link(3, {
      snapshot: snapshot({ headBranch: "c", updatedAt: "2026-02-01T00:00:00.000Z" }),
    });
    const tiedSecond = link(4, {
      snapshot: snapshot({ headBranch: "d", updatedAt: "2026-02-01T00:00:00.000Z" }),
    });
    const invalid = link(5, {
      snapshot: snapshot({ headBranch: "e", updatedAt: "invalid" }),
    });
    const lines = pullRequestListLines([invalid, tiedFirst, base, top, tiedSecond]);

    expect(lines.map((line) => [line.link.number, line.depth, line.stack])).toEqual([
      [1, 0, { kind: "derived", size: 2 }],
      [2, 1, null],
      [4, 0, null],
      [3, 0, null],
      [5, 0, null],
    ]);
  });

  it("reuses cached derived results for the same immutable links array", () => {
    const links = [
      link(1, { snapshot: snapshot({ headBranch: "a", baseBranch: "main" }) }),
      link(2, { snapshot: snapshot({ headBranch: "b", baseBranch: "a" }) }),
      link(3, { source: "stack-dismissed" }),
    ];

    const undismissed = links.slice(0, 2);
    expect(visibleThreadPullRequests(undismissed)).toBe(undismissed);
    const chains = resolveThreadPullRequestChains(links);
    expect(resolveThreadPullRequestChains(links)).toBe(chains);
    expect(pullRequestListLines(links)).toBe(pullRequestListLines(links));
    expect(resolveThreadCurrentPullRequest(links)).toBe(resolveThreadCurrentPullRequest(links));
    expect(resolveThreadPullRequestBadge(links)).toBe(resolveThreadPullRequestBadge(links));

    const updated = [...links.slice(0, 2), link(4)];
    expect(resolveThreadPullRequestChains(updated)).not.toBe(chains);
    expect(resolveThreadPullRequestBadge(updated)).toEqual({
      kind: "pull-request",
      others: 2,
      state: "open",
    });
  });
});

describe("selectInlineLinkedPullRequests", () => {
  it("orders open chains ahead of done-only chains, caps inline at 3, and ignores dismissed tombstones", () => {
    const openChainBase = link(10, {
      snapshot: snapshot({
        state: "merged",
        headBranch: "stack-a",
        baseBranch: "main",
        updatedAt: "2026-01-01T00:00:00.000Z",
      }),
    });
    const openChainTip = link(11, {
      snapshot: snapshot({
        state: "open",
        headBranch: "stack-b",
        baseBranch: "stack-a",
        updatedAt: "2026-01-02T00:00:00.000Z",
      }),
    });
    const newerMerged = link(12, {
      snapshot: snapshot({
        state: "merged",
        headBranch: "solo-merged",
        updatedAt: "2026-03-01T00:00:00.000Z",
      }),
    });
    const newerClosed = link(13, {
      snapshot: snapshot({
        state: "closed",
        headBranch: "solo-closed",
        updatedAt: "2026-02-01T00:00:00.000Z",
      }),
    });
    const dismissed = link(14, {
      source: "stack-dismissed",
      snapshot: snapshot({ state: "open", headBranch: "dismissed" }),
    });

    const allLinks = [newerMerged, newerClosed, openChainBase, openChainTip, dismissed];
    expect(openFirstPullRequestListLines(allLinks).map((line) => line.link.number)).toEqual([
      10, 11, 12, 13,
    ]);

    const plan = selectInlineLinkedPullRequests(
      allLinks,
      "https://github.com/pingdotgg/t3code/pull/11/",
      "open_pr",
    );
    expect(plan.inline.map((line) => line.link.number)).toEqual([11, 10, 12]);
    expect(plan.openCount).toBe(1);
    expect(plan.totalCount).toBe(4);
    expect(plan.hasOverflow).toBe(true);
    expect(plan.quickActionDuplicatesLinkedPr).toBe(true);

    expect(
      selectInlineLinkedPullRequests(allLinks, openChainTip.url, "run_action")
        .quickActionDuplicatesLinkedPr,
    ).toBe(false);
    expect(selectInlineLinkedPullRequests([dismissed], null, "open_pr")).toMatchObject({
      inline: [],
      openCount: 0,
      totalCount: 0,
      hasOverflow: false,
      quickActionDuplicatesLinkedPr: false,
    });
  });

  it("keeps an open stack tip inline after three merged layers", () => {
    const links = [20, 21, 22, 23].map((number) =>
      link(number, {
        snapshot: snapshot({
          state: number === 23 ? "open" : "merged",
          headBranch: `change-${number}`,
          baseBranch: number === 20 ? "main" : `change-${number - 1}`,
        }),
      }),
    );
    const plan = selectInlineLinkedPullRequests(links, links[3]!.url, "open_pr");
    expect(plan.inline.map((line) => line.link.number)).toEqual([23, 20, 21]);
    expect(plan.openCount).toBe(1);
    expect(plan.totalCount).toBe(4);
    expect(plan.hasOverflow).toBe(true);
    expect(plan.quickActionDuplicatesLinkedPr).toBe(true);
  });

  it.each(["#discussion_r123", "/files"])("deduplicates a linked PR ending in %s", (suffix) => {
    const entry = link(10, { snapshot: snapshot() });
    const suffixed = { ...entry, url: `${entry.url}${suffix}` };
    expect(
      selectInlineLinkedPullRequests([suffixed], entry.url, "open_pr")
        .quickActionDuplicatesLinkedPr,
    ).toBe(true);
    for (const url of [
      "https://github.example.com/pingdotgg/t3code/pull/10",
      "https://github.com/other/repo/pull/10",
      "https://github.com/pingdotgg/t3code/pull/11",
    ]) {
      expect(
        selectInlineLinkedPullRequests([suffixed], url, "open_pr").quickActionDuplicatesLinkedPr,
      ).toBe(false);
    }
  });
});

describe("linkedPullRequestMenuIcon, linkedPullRequestMenuTitle, and truncateEnd", () => {
  it("maps PR states to native Apple SF Symbols and formats short labels", () => {
    expect(linkedPullRequestMenuTitle(link(42))).toBe("PR #42");
    expect(linkedPullRequestMenuIcon(link(42, { snapshot: snapshot({ state: "open" }) }))).toBe(
      "arrow.triangle.pull",
    );
    expect(
      linkedPullRequestMenuIcon(link(43, { snapshot: snapshot({ state: "open", isDraft: true }) })),
    ).toBe("pencil.circle");
    expect(linkedPullRequestMenuIcon(link(44, { snapshot: snapshot({ state: "merged" }) }))).toBe(
      "arrow.triangle.merge",
    );
    expect(
      linkedPullRequestMenuIcon(
        link(45, { snapshot: snapshot({ state: "closed", isDraft: true }) }),
      ),
    ).toBe("xmark.circle");
    expect(linkedPullRequestMenuIcon(link(46, { snapshot: null }))).toBe("arrow.triangle.pull");
  });

  it("truncates long strings without splitting surrogate pairs, combining marks, or flags", () => {
    expect(truncateEnd("short", 10)).toBe("short");
    expect(truncateEnd("hello world", 0)).toBe("");
    expect(truncateEnd("hello world", 6)).toBe("hello…");
    expect(truncateEnd("abc👩‍👩‍👧‍👦xyz", 7)).toBe("abc…");
    expect(truncateEnd("abc🇺🇸def", 6)).toBe("abc…");
    expect(truncateEnd("cafe\u0301 test", 5)).toBe("caf…");
  });
});
