import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import {
  matchComposerEnvironmentItems,
  matchComposerProjectItems,
  matchComposerThreadItems,
  type ComposerProjectCandidate,
} from "./composerThreadItems.ts";
import { settleComposerSearch } from "./composerEditor/triggerContinuation.ts";
import { makeThreadOpenLedger } from "./state/threadSearch.ts";

const environmentId = EnvironmentId.make("env-composer");

it("references projects by their host folder, leaving out other machines, archives and scratch", () => {
  const project: ComposerProjectCandidate = {
    id: ProjectId.make("common"),
    environmentId,
    title: "Common library",
    workspaceRoot: "/work/Shared code",
  };
  const projects = [
    project,
    { ...project, id: ProjectId.make("remote"), environmentId: EnvironmentId.make("other") },
    { ...project, id: ProjectId.make("archived"), archivedAt: "2026-10-01T00:00:00.000Z" },
    { ...project, id: ProjectId.make("scratch"), isScratch: true as const },
  ];
  const expected = [
    {
      id: "project:env-composer:common",
      type: "path",
      path: "/work/Shared code",
      label: "Common library",
      description: "/work/Shared code",
    },
  ];
  expect(matchComposerProjectItems({ projects, environmentId, query: " COMMON " })).toEqual(
    expected,
  );
  expect(matchComposerProjectItems({ projects, environmentId, query: "shared" })).toEqual(expected);
  expect(matchComposerProjectItems({ projects, environmentId, query: "" })).toEqual([]);
  expect(matchComposerProjectItems({ projects, environmentId, query: "missing" })).toEqual([]);

  const crowded = [
    ...["web-a", "web-b", "web-c", "web-d", "web-e"].map((name) => ({
      ...project,
      id: ProjectId.make(name),
      title: name,
      workspaceRoot: `/work/${name}`,
    })),
    { ...project, id: ProjectId.make("web"), title: "Web", workspaceRoot: "/work/site" },
    { ...project, id: ProjectId.make("folder"), title: "Site", workspaceRoot: "/work/web" },
  ];
  expect(
    matchComposerProjectItems({ projects: crowded, environmentId, query: "web" }).map(
      (item) => item.label,
    ),
  ).toEqual(["Web", "Site", "web-a", "web-b", "web-c"]);
});

const env = EnvironmentId.make("env-1");
const otherEnv = EnvironmentId.make("env-2");
const shell = (
  id: string,
  title: string,
  overrides: Partial<Parameters<typeof matchComposerThreadItems>[0]["shells"][number]> = {},
) => ({
  environmentId: env,
  id: ThreadId.make(id),
  projectId: ProjectId.make("project-1"),
  title,
  branch: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  latestUserMessageAt: null,
  opens: null,
  lineage: { rootThreadId: ThreadId.make(id), parentThreadId: null, relationshipToParent: null },
  updatedAt: "2026-01-01T00:00:00.000Z",
  archivedAt: null,
  ...overrides,
});

describe("matchComposerThreadItems", () => {
  it("lists the most recent threads for a bare @", () => {
    const items = matchComposerThreadItems({
      shells: Array.from({ length: 25 }, (_, index) =>
        shell(`t${index}`, `Thread ${index}`, {
          updatedAt: `2026-01-${String(index + 1).padStart(2, "0")}T00:00:00.000Z`,
        }),
      ),
      environmentId: env,
      excludeThreadId: null,
      now: Date.parse("2026-10-23T00:00:00.000Z"),
      query: "  ",
    });
    expect(items).toHaveLength(20);
    expect(items[0]?.thread.threadId).toBe("t24");
  });

  it("matches titles within the environment, newest first, skipping self and archived", () => {
    const items = matchComposerThreadItems({
      shells: [
        shell("old", "Login flow", { updatedAt: "2026-01-01T00:00:00.000Z" }),
        shell("new", "Login redesign", { updatedAt: "2026-02-01T00:00:00.000Z" }),
        shell("self", "Login self"),
        shell("gone", "Login archived", { archivedAt: "2026-01-02T00:00:00.000Z" }),
        shell("foreign", "Login elsewhere", { environmentId: otherEnv }),
        shell("nope", "Unrelated"),
      ],
      environmentId: env,
      excludeThreadId: ThreadId.make("self"),
      now: Date.parse("2026-10-23T00:00:00.000Z"),
      query: "LOGIN",
    });
    expect(items.map((item) => item.thread.threadId)).toEqual(["new", "old"]);
    expect(items[0]).toMatchObject({ type: "thread", label: "Login redesign" });
  });

  it("describes each thread by its project and branch", () => {
    const items = matchComposerThreadItems({
      shells: [shell("a", "On a branch", { branch: "feat/login" }), shell("b", "Unknown project")],
      environmentId: env,
      excludeThreadId: null,
      now: Date.parse("2026-10-23T00:00:00.000Z"),
      query: "",
      projectTitles: new Map([[ProjectId.make("project-1"), "t3code"]]),
    });
    expect(items.map((item) => item.description)).toEqual(["t3code · feat/login", "t3code"]);
  });
});

it("ranks thread mentions like the palette and leaves out subagent, remote-delegate, and departed threads", () => {
  const delegatedFrom = {
    environmentId: EnvironmentId.make("env-parent"),
    threadId: ThreadId.make("parent"),
    title: "Model task",
  };
  const items = matchComposerThreadItems({
    threadOpens: makeThreadOpenLedger(),
    shells: [
      shell("newer-mid-word", "Remodel the settings page", {
        updatedAt: "2026-10-20T00:00:00.000Z",
      }),
      shell("word", "Fix model picker"),
      shell("subagent", "Model review", {
        lineage: {
          rootThreadId: ThreadId.make("word"),
          parentThreadId: ThreadId.make("word"),
          relationshipToParent: "subagent",
        },
      }),
      shell("remote-delegate", "Model task", { delegatedFrom }),
      shell("left-by-parent", "Remodel the kitchen", { delegatedFrom, parentMoved: true }),
      shell("settled-left-by-parent", "Model kitchen", {
        delegatedFrom,
        parentMoved: true,
        settledOverride: "settled",
      }),
      shell("departed", "Model handoff", {
        handoff: {
          handoffId: "h-1",
          state: "departed",
          environmentId: EnvironmentId.make("env-dest"),
          label: "Dest",
          threadId: ThreadId.make("dest"),
        },
      }),
      shell("other-environment", "Model docs", { environmentId: EnvironmentId.make("env-other") }),
    ],
    environmentId: env,
    linkedEnvironments: new Map(),
    excludeThreadId: null,
    query: "model",
    now: Date.parse("2026-10-23T00:00:00.000Z"),
  });
  expect(items.map((item) => item.thread.threadId)).toEqual([
    "word",
    "newer-mid-word",
    "left-by-parent",
  ]);
});

it("offers the composer thread's own used side chats, but not other threads' side chats", () => {
  const sideChatOf = (parent: string) => ({
    rootThreadId: ThreadId.make(parent),
    parentThreadId: ThreadId.make(parent),
    relationshipToParent: "fork" as const,
    sideChat: true,
  });
  const latestUserMessageAt = "2026-10-22T00:00:00.000Z";
  const items = matchComposerThreadItems({
    shells: [
      shell("mine", "Why is the build slow?", { lineage: sideChatOf("main"), latestUserMessageAt }),
      shell("unused", "Slow side chat", { lineage: sideChatOf("main") }),
      shell("theirs", "Why is the test slow?", {
        lineage: sideChatOf("other"),
        latestUserMessageAt,
      }),
    ],
    environmentId: env,
    linkedEnvironments: new Map(),
    excludeThreadId: ThreadId.make("main"),
    query: "slow",
    now: Date.parse("2026-10-23T00:00:00.000Z"),
  });
  expect(items.map(({ thread, description }) => ({ id: thread.threadId, description }))).toEqual([
    { id: "mine", description: "Side chat" },
  ]);
});

it("also offers threads on linked machines, naming the machine, but no other machine's", () => {
  const vps = EnvironmentId.make("env-vps");
  const items = matchComposerThreadItems({
    threadOpens: makeThreadOpenLedger(),
    shells: [
      shell("here", "Deploy script"),
      shell("there", "Deploy script", { environmentId: vps }),
      shell("unlinked", "Deploy notes", { environmentId: EnvironmentId.make("env-unlinked") }),
    ],
    environmentId: env,
    linkedEnvironments: new Map([[vps, "Hetzner VPS"]]),
    excludeThreadId: null,
    query: "deploy",
    now: Date.parse("2026-10-23T00:00:00.000Z"),
  });
  expect(items.map(({ thread, label, description }) => ({ thread, label, description }))).toEqual([
    {
      thread: { environmentId: env, threadId: "here" },
      label: "Deploy script",
      description: "Thread",
    },
    {
      thread: { environmentId: vps, threadId: "there" },
      label: "Deploy script",
      description: "Hetzner VPS",
    },
  ]);

  const sameIdItems = matchComposerThreadItems({
    threadOpens: makeThreadOpenLedger(),
    shells: [
      shell("same", "Deploy script"),
      shell("same", "Deploy script", { environmentId: vps }),
    ],
    environmentId: env,
    linkedEnvironments: new Map([[vps, "Hetzner VPS"]]),
    excludeThreadId: ThreadId.make("same"),
    query: "deploy",
    now: Date.parse("2026-10-23T00:00:00.000Z"),
  });
  expect(sameIdItems.map(({ thread, description }) => ({ thread, description }))).toEqual([
    {
      thread: { environmentId: vps, threadId: "same" },
      description: "Hetzner VPS",
    },
  ]);
});

it("offers a thread found by a typo only when no other result holds the typed text", () => {
  const offered = (query: string, others: ReadonlyArray<{ label: string; path?: string }>) => {
    const threads = matchComposerThreadItems({
      threadOpens: makeThreadOpenLedger(),
      shells: [shell("attract", "Trial attract demos"), shell("remodel", "Remodel settings")],
      environmentId: env,
      linkedEnvironments: new Map(),
      excludeThreadId: null,
      query,
      now: Date.parse("2026-10-23T00:00:00.000Z"),
    });
    return settleComposerSearch({
      trigger: { kind: "path", query, rangeStart: 0, rangeEnd: query.length + 1 },
      results: [...threads, ...others],
      isPending: false,
    }).items.map((item) => item.label);
  };
  const file = { label: "index.ts", path: "src/astra/index.ts" };
  const unrelated = { label: "aStreamReader.ts", path: "src/aStreamReader.ts" };
  expect(offered("astra", [file])).toEqual(["index.ts"]);
  expect(offered("astra", [unrelated])).toEqual(["Trial attract demos", "aStreamReader.ts"]);
  // The typo pass also finds text inside a word, which is a real match.
  expect(offered("model", [{ label: "model.ts" }])).toEqual(["Remodel settings", "model.ts"]);
});

describe("matchComposerEnvironmentItems", () => {
  const environments = [
    { environmentId: EnvironmentId.make("env-here"), label: "Laptop", machine: "laptop" },
    { environmentId: EnvironmentId.make("env-vps"), label: "Hetzner VPS", machine: "cloud" },
    { environmentId: EnvironmentId.make("env-mini"), label: "Mac mini", machine: "mac-mini" },
  ] as const;

  it("offers the other machines matching the query, never the composer's own", () => {
    expect(
      matchComposerEnvironmentItems({
        environments,
        linkedEnvironments: new Map(),
        environmentId: EnvironmentId.make("env-here"),
        query: "  vps ",
      }),
    ).toEqual([
      {
        id: "environment:env-vps",
        type: "environment",
        environmentId: "env-vps",
        machine: "cloud",
        label: "Hetzner VPS",
        description: "Machine",
      },
    ]);
    expect(
      matchComposerEnvironmentItems({
        environments,
        linkedEnvironments: new Map(),
        environmentId: EnvironmentId.make("env-here"),
        query: "lap",
      }),
    ).toEqual([]);
    expect(
      matchComposerEnvironmentItems({
        environments,
        linkedEnvironments: new Map(),
        environmentId: EnvironmentId.make("env-here"),
        query: "",
      }),
    ).toEqual([]);
    const labelsFor = (label: string, query: string) =>
      matchComposerEnvironmentItems({
        environments: [
          { environmentId: EnvironmentId.make("env-other"), label, machine: "laptop" },
        ],
        linkedEnvironments: new Map(),
        environmentId: EnvironmentId.make("env-here"),
        query,
      }).map((item) => item.label);
    expect(labelsFor("Ada’s MacBook Pro", "ada's")).toEqual(["Ada’s MacBook Pro"]);
    expect(labelsFor("Café Mac", "cafe")).toEqual(["Café Mac"]);
  });
});
