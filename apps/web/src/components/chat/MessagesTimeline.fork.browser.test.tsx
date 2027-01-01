import { commands, page, userEvent } from "vite-plus/test/browser";
import {
  ApprovalRequestId,
  EnvironmentId,
  MessageId,
  NodeId,
  ProjectId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import { ComposerContextId } from "@t3tools/contracts/composerContext";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { type OrchestrationV2Subagent } from "@t3tools/contracts/orchestrationV2";
import { type ServerProvider } from "@t3tools/contracts/server";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { type LegendListRef } from "@legendapp/list/react";
import { createRef, type ComponentProps, type ReactElement } from "react";
import * as DateTime from "effect/DateTime";
import * as Atom from "effect/reactivity/Atom";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";

import "~/index.css";
import { environmentProjects } from "../../state/projects";
import { serverEnvironment } from "../../state/server";
import { environmentThreadDetails, environmentThreadShells } from "../../state/threads";
import { act, fakeTimers, render } from "../../../test/render";
import { MessagesTimeline } from "./MessagesTimeline";
import { V2LifecycleRow } from "./V2LifecycleRow";
import { deriveTimelineEntriesFromVisibleTurnItems } from "../../session-logic";
import { TimelineRowCtx } from "./timelineRowContext";
import { __setClientSettingsForTests } from "../../hooks/useSettings";
import { formatComposerContextReference } from "@t3tools/shared/composerContextReferences";

const environmentQuery = vi.hoisted(() => ({
  error: "Pull request not found" as string | null,
  data: null as unknown,
}));
vi.mock(import("~/state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: (() => ({
    data: environmentQuery.data,
    dataUpdatedAt: 0,
    error: environmentQuery.error,
    failure: null,
    isPending: false,
    isSuccess: false,
    refresh: () => {},
  })) as never,
}));

const stubbedAsset = vi.hoisted(() => ({ url: "", failed: false }));
vi.mock(import("~/assets/assetUrls"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    useAssetUrlState: ((...args: Parameters<typeof actual.useAssetUrlState>) =>
      args[1] === null
        ? { _tag: "Loading" }
        : stubbedAsset.failed
          ? { _tag: "Failure" }
          : stubbedAsset.url
            ? { _tag: "Success", url: stubbedAsset.url }
            : actual.useAssetUrlState(...args)) as typeof actual.useAssetUrlState,
    useAssetUrls: ((...args: Parameters<typeof actual.useAssetUrls>) =>
      stubbedAsset.url
        ? args[1].map(() => stubbedAsset.url)
        : actual.useAssetUrls(...args)) as typeof actual.useAssetUrls,
  };
});

const previewAccess = vi.hoisted(() => ({ granted: false }));
vi.mock(import("~/browser/previewRuntime"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    isPreviewAvailableFor: ((...args) =>
      previewAccess.granted ||
      actual.isPreviewAvailableFor(...args)) as typeof actual.isPreviewAvailableFor,
  };
});
vi.mock(import("~/state/session"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    readEnvironmentScope: ((...args) =>
      previewAccess.granted ||
      actual.readEnvironmentScope(...args)) as typeof actual.readEnvironmentScope,
  };
});

const ENVIRONMENT_ID = EnvironmentId.make("environment-local");
const CREATED_AT = "2026-03-17T19:12:28.000Z";

type TimelineProps = ComponentProps<typeof MessagesTimeline>;
type Entry = TimelineProps["timelineEntries"][number];

// The timeline remembers scroll position and open disclosures per thread key,
// so every render gets a fresh thread.
function baseProps(): Omit<TimelineProps, "timelineEntries"> {
  return {
    isWorking: false,
    listRef: createRef<LegendListRef | null>(),
    latestRun: null,
    turnDiffSummaries: [],
    runs: [],
    routeThreadKey: `environment-local:thread-${Math.random().toString(36).slice(2)}`,
    onOpenThread: () => {},
    onForkFromRun: async () => {},
    supportsConversationRollback: false,
    onRevertToTurnCount: () => {},
    isRevertingCheckpoint: false,
    onImageExpand: () => {},
    activeThreadEnvironmentId: ENVIRONMENT_ID,
    markdownCwd: undefined,
    resolvedTheme: "light",
    timestampFormat: "locale",
    workspaceRoot: undefined,
    anchorMessageId: null,
    onAnchorReady: () => {},
    onAnchorSizeChanged: () => {},
    contentInsetEndAdjustment: 0,
    emptyPlaceholderInset: 0,
    liveFollowEnabled: true,
    onIsAtEndChange: () => {},
  };
}

function message(
  text: string,
  overrides: Partial<Extract<Entry, { kind: "message" }>["message"]> = {},
  id = "message-1",
): Entry {
  return {
    id: `entry-${id}`,
    kind: "message",
    createdAt: CREATED_AT,
    message: {
      id: MessageId.make(id),
      role: "user",
      text,
      runId: null,
      createdAt: CREATED_AT,
      updatedAt: CREATED_AT,
      streaming: false,
      ...overrides,
    },
  };
}

async function renderElement(element: ReactElement, options: { router?: false } = {}) {
  const container = document.createElement("div");
  container.style.cssText = "height: 1200px; width: 900px; display: flex; flex-direction: column;";
  const screen = await render(element, { container, ...options });
  const buttons = (name: string | RegExp) =>
    [...container.querySelectorAll<HTMLElement>("button, [role=button]")].filter((button) => {
      const label = button.getAttribute("aria-label") ?? button.textContent ?? "";
      return typeof name === "string" ? label === name : name.test(label);
    });
  return Object.assign(screen, {
    text: () => container.textContent ?? "",
    buttons,
    button: (name: string | RegExp) => {
      const [match] = buttons(name);
      if (!match) throw new Error(`Missing button: ${String(name)}`);
      return match;
    },
  });
}

function renderTimeline(entries: ReadonlyArray<Entry>, props: Partial<TimelineProps> = {}) {
  return renderElement(
    <MessagesTimeline {...baseProps()} timelineEntries={entries as Entry[]} {...props} />,
  );
}

async function click(element: HTMLElement) {
  await act(async () => element.click());
}

function work(id: string, entry: Record<string, unknown>): Entry {
  return {
    id,
    kind: "work",
    createdAt: CREATED_AT,
    entry: { id, createdAt: CREATED_AT, ...entry },
  } as Entry;
}

function v2Item(type: string, fields: Record<string, unknown>) {
  const id = (fields.id as string | undefined) ?? type;
  return {
    position: 0,
    visibility: "local",
    sourceThreadId: "thread-1",
    sourceItemId: id,
    item: {
      id,
      threadId: "thread-1",
      runId: "run-1",
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 0,
      status: "completed",
      title: null,
      startedAt: null,
      completedAt: null,
      updatedAt: DateTime.makeUnsafe(CREATED_AT),
      type,
      ...fields,
    },
  } as never;
}

function setup() {
  environmentQuery.error = "Pull request not found";
  environmentQuery.data = { tasks: [] };
}

describe("MessagesTimeline work rows", () => {
  it.each([
    ["Enter", "{Enter}"],
    ["Space", " "],
  ])("opens a nested diff with %s without collapsing the tool row", async (_name, key) => {
    const onOpenTurnDiff = vi.fn();
    await using screen = await renderTimeline(
      [
        work("file-change-1", {
          label: "Updated src/index.ts",
          tone: "tool",
          itemType: "file_change",
          toolLifecycleStatus: "completed",
          projectedItem: v2Item("file_change", { id: "file-change-1", fileName: "src/index.ts" }),
        }),
      ],
      { onOpenTurnDiff },
    );
    const row = screen.container.querySelector<HTMLElement>(
      '[data-v2-item-type="file_change"] [role="button"][aria-expanded]',
    )!;
    const press = async (target: HTMLElement) => {
      await act(async () => target.focus());
      await userEvent.keyboard(key);
    };
    expect(row.getAttribute("aria-expanded")).toBe("false");
    await press(row);
    expect(row.getAttribute("aria-expanded")).toBe("true");
    const openDiff = screen.button("Open diff");
    await press(openDiff);
    expect(onOpenTurnDiff).toHaveBeenCalledWith("run-1", "src/index.ts");
    expect(onOpenTurnDiff).toHaveBeenCalledTimes(1);
    expect(row.getAttribute("aria-expanded")).toBe("true");
    await press(row);
    expect(row.getAttribute("aria-expanded")).toBe("false");
  });

  it("shows dynamic tool input without cached output when the row is expanded", async () => {
    await using screen = await renderTimeline([
      work("tool-with-cached-output", {
        label: "Example tool",
        toolTitle: "Example tool",
        tone: "tool",
        itemType: "dynamic_tool",
        toolLifecycleStatus: "completed",
        toolData: {
          input: { query: "KEEP_TOOL_INPUT" },
          output: { text: "RAW_CACHED_TOOL_OUTPUT" },
        },
      }),
    ]);
    await click(screen.button("Example tool"));
    expect(screen.text()).toContain("KEEP_TOOL_INPUT");
    expect(screen.text()).not.toContain("RAW_CACHED_TOOL_OUTPUT");
    await click(screen.button("Example tool"));
    await vi.waitFor(() => expect(screen.text()).not.toContain("KEEP_TOOL_INPUT"));
  });

  it("expands and collapses a tool call through its header", async () => {
    await using screen = await renderTimeline([
      work("work-standalone", {
        toolCallId: "call-standalone",
        label: "Run lint",
        tone: "tool",
        itemType: "command_execution",
        command: "pnpm lint",
        toolLifecycleStatus: "completed",
      }),
    ]);
    const header = () => screen.container.querySelector<HTMLElement>("[aria-expanded]")!;
    expect(header().getAttribute("aria-expanded")).toBe("false");
    await click(header());
    expect(header().getAttribute("aria-expanded")).toBe("true");
    await click(header());
    expect(header().getAttribute("aria-expanded")).toBe("false");
  });

  it("leads an unanswered question row with the question text", async () => {
    await using screen = await renderTimeline([
      work("question-work", {
        label: "User input requested",
        tone: "tool",
        questionAnswer: {
          requestId: ApprovalRequestId.make("question-request"),
          answers: {},
          questionTextById: { scope: "Which repository?" },
          attachmentsByQuestionId: {},
        },
      }),
    ]);
    const toggle = screen.button("Which repository?");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    const before = screen.text().match(/Which repository\?/g)?.length ?? 0;
    expect(before).toBeGreaterThan(0);
    await click(toggle);
    expect(screen.text().match(/Which repository\?/g)?.length).toBe(before + 1);
  });

  it("shows an answered question with the answer on its own line", async () => {
    await using screen = await renderTimeline([
      work("question-work", {
        label: "User input requested",
        tone: "tool",
        questionAnswer: {
          requestId: ApprovalRequestId.make("question-request"),
          answers: { scope: "Blue" },
          questionTextById: { scope: "Which repository?" },
          attachmentsByQuestionId: {},
        },
      }),
    ]);
    const toggle = screen.button("Which repository?: Blue");
    const leaf = (text: string) =>
      [...toggle.querySelectorAll("span")].find(
        (element) => element.textContent === text && element.querySelector("span") === null,
      );
    const question = leaf("Which repository?");
    const answer = leaf("Blue");
    expect(question).toBeDefined();
    expect(answer).toBeDefined();
    expect(question?.parentElement).not.toBe(answer?.parentElement);
    expect(answer?.parentElement?.querySelector("svg")).not.toBeNull();
  });

  it("collapses settled tool runs behind a generated summary and names a failure", async () => {
    await using screen = await renderTimeline([
      work("work-1", {
        label: "Ran command",
        command: "vp lint",
        tone: "tool",
        itemType: "command_execution",
        toolLifecycleStatus: "completed",
      }),
      work("work-2", {
        label: "Run lint",
        command: "vp test run",
        tone: "tool",
        itemType: "command_execution",
        toolLifecycleStatus: "failed",
      }),
    ]);
    const summary = screen.button(/^Ran 2 commands/);
    expect(summary.getAttribute("aria-label")).toContain("tool call failed");
    expect(screen.text()).not.toContain("vp lint");
    await click(summary);
    await vi.waitFor(() => expect(screen.text()).toContain("vp lint"));
  });

  it("previews a collapsed group's tool calls on hover, each with its own nested preview", async () => {
    await using screen = await renderTimeline([
      work("work-1", {
        label: "Ran command",
        command: "vp lint",
        tone: "tool",
        itemType: "command_execution",
        toolLifecycleStatus: "completed",
      }),
      work("work-2", {
        label: "Ran command",
        command: "vp test run",
        tone: "tool",
        itemType: "command_execution",
        toolLifecycleStatus: "completed",
      }),
    ]);
    const summary = screen.button(/^Ran 2 commands/);
    await userEvent.hover(summary);
    const groupCard = page.getByRole("region", { name: "Tool calls" });
    await expect.element(groupCard.getByText("vp lint")).toBeVisible();
    await expect.element(page.getByText("2 commands", { exact: true })).toBeVisible();
    expect(summary.getAttribute("aria-expanded")).toBe("false");

    await userEvent.hover(groupCard.getByRole("button", { name: /vp test run/ }));
    await expect.element(page.getByText(/View output/)).toBeVisible();
    await expect.element(groupCard).toBeVisible();
  });

  it("keeps mixed work logs neutral after a later tool call succeeds", async () => {
    await using screen = await renderTimeline([
      work("work-failed", {
        label: "Run search",
        tone: "tool",
        itemType: "command_execution",
        toolLifecycleStatus: "failed",
      }),
      work("work-info", { label: "Status updated", tone: "info" }),
      work("work-completed", {
        label: "Run tests",
        tone: "tool",
        itemType: "command_execution",
        toolLifecycleStatus: "completed",
      }),
    ]);
    expect(screen.button("Ran 2 commands and received 1 update")).toBeDefined();
  });

  it("marks a failed tool inside an expanded work log", async () => {
    await using screen = await renderTimeline([
      work("work-info", { label: "Status updated", tone: "info" }),
      work("work-1", {
        label: "Glob",
        tone: "tool",
        toolLifecycleStatus: "failed",
        detail: "No files found",
      }),
    ]);
    await click(screen.button(/^Received 1 update/));
    await vi.waitFor(() =>
      expect(screen.container.querySelector('[aria-label="Tool call failed"]')).not.toBeNull(),
    );
  });

  it("renders context compaction entries in the normal work log", async () => {
    await using screen = await renderTimeline([
      work("work-1", { label: "Context compacted", tone: "info" }),
    ]);
    expect(screen.text()).toContain("Context compacted");
  });

  it("formats changed file paths from the workspace root", async () => {
    await using screen = await renderTimeline(
      [
        work("context-info", { label: "Session started", tone: "info" }),
        work("work-1", {
          label: "Updated files",
          tone: "tool",
          itemType: "file_change",
          toolLifecycleStatus: "completed",
          changedFiles: ["C:/Users/mike/dev-stuff/t3code/apps/web/src/session-logic.ts"],
        }),
      ],
      { workspaceRoot: "C:/Users/mike/dev-stuff/t3code" },
    );
    await click(screen.button(/^Received 1 update/));
    await vi.waitFor(() => expect(screen.text()).toContain("t3code/apps/web/src/session-logic.ts"));
    expect(screen.text()).not.toContain(
      "C:/Users/mike/dev-stuff/t3code/apps/web/src/session-logic.ts",
    );
    expect(
      screen.container.querySelector(
        '[aria-label="Full path: C:/Users/mike/dev-stuff/t3code/apps/web/src/session-logic.ts"]',
      ),
    ).not.toBeNull();
  });

  it("renders T3 MCP dynamic tools with their pretty name", async () => {
    const item = {
      id: "tool-t3-thread-read",
      type: "dynamic_tool",
      toolName: "mcp__t3-code__t3_thread_read",
      input: { threadId: "thread-child" },
      output: { messages: [] },
    };
    await using screen = await renderTimeline([
      work("context-info", { label: "Session started", tone: "info" }),
      work(item.id, {
        runId: null,
        label: item.toolName,
        tone: "tool",
        itemType: item.type,
        toolTitle: item.toolName,
        toolLifecycleStatus: "completed",
        toolData: { input: item.input, output: item.output },
        structuredPayload: v2Item("dynamic_tool", item),
        projectedItem: v2Item("dynamic_tool", item),
      }),
    ]);
    await click(screen.button(/^Received 1 update/));
    await vi.waitFor(() => expect(screen.text()).toContain("Read a T3 thread"));
    expect(screen.text()).not.toContain("mcp__t3-code__t3_thread_read");
  });

  it("keeps a provider retry collapsed in the work log", async () => {
    const retryItem = {
      id: "provider-error",
      status: "running",
      title: "Provider retry",
      failure: {
        class: "transport_error",
        message: "The response stream disconnected.",
        code: "responseStreamDisconnected",
        retryable: true,
      },
      retry: { attempt: 2, maxAttempts: 5, retryDelayMs: null },
    };
    await using screen = await renderTimeline(
      [
        work("provider-error", {
          runId: "run-1",
          label: "Retrying provider (2/5)",
          detail: retryItem.failure.message,
          tone: "info",
          itemType: "error",
          toolLifecycleStatus: "inProgress",
          projectedItem: v2Item("error", retryItem),
        }),
      ],
      {
        isWorking: true,
        latestRun: {
          runId: RunId.make("run-1"),
          status: "running",
          startedAt: CREATED_AT,
          completedAt: null,
        },
      },
    );
    expect(screen.text()).toContain("Retrying provider (2/5)");
    expect(screen.text()).not.toContain("Structured details");
  });

  it.each([
    [
      "**Viewing image first** with *care*, ~~old~~ `code` and [context](https://example.com)",
      "Viewing image first with care, old code and context",
      1,
    ],
    ["first paragraph\n\nsecond paragraph", "first paragraph second paragraph", 0],
    ["- first\n- second", "first second", 0],
    ["first  \nsecond", "first second", 0],
    ["![image description](image.png)", "image description", 0],
    ["![](image.png)", "Thought", 0],
    ["---", "Thought", 0],
  ] as const)(
    "shows plain text for a V2 reasoning preview: %s",
    async (markdown, expected, strongCount) => {
      await using screen = await renderTimeline([
        work("reasoning-preview", {
          label: markdown,
          detail: markdown,
          tone: "thinking",
          itemType: "reasoning",
          toolLifecycleStatus: "completed",
        }),
      ]);
      const row = () =>
        screen.container.querySelector<HTMLElement>("[role=button][aria-expanded]")!;
      const preview = () => row().textContent!.replace(/\s+/g, " ");
      expect(preview()).toContain(expected);
      expect(screen.container.querySelectorAll("strong")).toHaveLength(0);
      await click(row());
      expect(screen.container.querySelectorAll("strong")).toHaveLength(strongCount);
      await click(row());
      expect(preview()).toContain(expected);
      await vi.waitFor(() => expect(screen.container.querySelectorAll("strong")).toHaveLength(0));
    },
  );

  it("previews remote subagents with the remote host's thread, provider and project", async () => {
    setup();
    environmentQuery.data = { threads: [] };
    environmentQuery.error = null;
    const now = DateTime.makeUnsafe(CREATED_AT);
    const parentThreadId = ThreadId.make("thread-1");
    const remoteEnvId = EnvironmentId.make("environment-remote");
    const offlineEnvId = EnvironmentId.make("environment-offline");
    const remoteThreadId = ThreadId.make("remote-child");
    const parentProjectId = ProjectId.make("project-parent");
    const remoteProjectId = ProjectId.make("project-remote");
    const instanceId = ProviderInstanceId.make("codex-work");
    const provider = (
      id: ProviderInstanceId,
      driver: ProviderDriverKind,
      displayName: string,
      modelName: string,
    ): ServerProvider => ({
      instanceId: id,
      driver,
      displayName,
      status: "ready",
      enabled: true,
      installed: true,
      version: null,
      auth: { status: "authenticated" },
      checkedAt: CREATED_AT,
      models: [{ slug: "gpt-5.4", name: modelName, isCustom: false, capabilities: null }],
      slashCommands: [],
      skills: [],
    });

    const providersByEnv = new Map<EnvironmentId, Atom.Atom<ReadonlyArray<ServerProvider>>>([
      [
        ENVIRONMENT_ID,
        Atom.make([
          provider(
            instanceId,
            ProviderDriverKind.make("claudeAgent"),
            "Parent Stub",
            "Wrong Model",
          ),
        ]),
      ],
      [
        remoteEnvId,
        Atom.make([
          provider(
            ProviderInstanceId.make("codex"),
            ProviderDriverKind.make("codex"),
            "Codex",
            "GPT-5.4",
          ),
          provider(instanceId, ProviderDriverKind.make("codex"), "Work Codex", "GPT-5.4"),
        ]),
      ],
    ]);
    const missing = Atom.make(null);
    using _providers = vi
      .spyOn(serverEnvironment, "providersValueAtom")
      .mockImplementation((envId) => (providersByEnv.get(envId) ?? missing) as never);

    const shells = new Map([
      [
        `${ENVIRONMENT_ID}:${parentThreadId}`,
        Atom.make({
          source: {
            id: parentThreadId,
            projectId: parentProjectId,
            title: "Parent thread",
            branch: "main",
            worktreePath: "/workspace/parent",
          },
        }),
      ],
      [
        `${remoteEnvId}:${remoteThreadId}`,
        Atom.make({
          source: {
            id: remoteThreadId,
            projectId: remoteProjectId,
            title: "Verified remote checkout",
            branch: "feat/remote-branch",
            worktreePath: "/workspace/remote-wt",
          },
        }),
      ],
    ]);
    using _threadShell = vi
      .spyOn(environmentThreadShells, "threadShellAtom")
      .mockImplementation(
        (ref) => (shells.get(`${ref.environmentId}:${ref.threadId}`) ?? missing) as never,
      );

    const remoteProject = Atom.make({
      id: remoteProjectId,
      title: "Remote Repo",
      workspaceRoot: "/workspace/remote",
    });
    using _project = vi
      .spyOn(environmentProjects, "projectAtom")
      .mockImplementation(
        (ref) =>
          (ref.environmentId === remoteEnvId && ref.projectId === remoteProjectId
            ? remoteProject
            : missing) as never,
      );

    const makeSubagent = (
      id: string,
      remoteChild: { environmentId: EnvironmentId; threadId: ThreadId; label: string },
    ): OrchestrationV2Subagent => ({
      id: NodeId.make(id),
      threadId: parentThreadId,
      runId: null,
      parentNodeId: NodeId.make("parent-root"),
      origin: "app_owned",
      createdBy: "agent",
      driver: ProviderDriverKind.make("remote"),
      providerInstanceId: instanceId,
      providerThreadId: null,
      childThreadId: null,
      nativeTaskRef: null,
      prompt: "Audit remote checkout",
      title: "Initial prompt title",
      model: "gpt-5.4",
      status: "completed",
      result: "Checked remote files",
      startedAt: now,
      completedAt: now,
      updatedAt: now,
      remoteChild,
    });
    const parentThread = Atom.make({
      projection: {
        thread: { projectId: parentProjectId, worktreePath: "/workspace/parent" },
        subagents: [
          makeSubagent("remote-connected", {
            environmentId: remoteEnvId,
            threadId: remoteThreadId,
            label: "Remote host",
          }),
          makeSubagent("remote-offline", {
            environmentId: offlineEnvId,
            threadId: ThreadId.make("offline-child"),
            label: "Offline host",
          }),
        ],
      },
    });
    const threadFor = (ref: { readonly threadId: ThreadId }) =>
      (ref.threadId === parentThreadId ? parentThread : missing) as never;
    // The row reads the outline; its hover card reads the full thread.
    using _outlineAtom = vi
      .spyOn(environmentThreadDetails, "threadOutlineAtom")
      .mockImplementation(threadFor);
    using _threadAtom = vi
      .spyOn(environmentThreadDetails, "threadAtom")
      .mockImplementation(threadFor);
    const makeItem = (subagentId: string, title: string) =>
      ({
        id: TurnItemId.make(subagentId),
        threadId: parentThreadId,
        runId: null,
        nodeId: null,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 0,
        status: "completed",
        title,
        startedAt: now,
        completedAt: now,
        updatedAt: now,
        type: "subagent",
        subagentId: NodeId.make(subagentId),
        origin: "app_owned",
        driver: ProviderDriverKind.make("remote"),
        providerInstanceId: instanceId,
        childThreadId: null,
        prompt: "Audit remote checkout",
        result: "Checked remote files",
      }) as const;

    await using screen = await render(
      <TimelineRowCtx
        value={
          {
            threadRef: { environmentId: ENVIRONMENT_ID, threadId: ThreadId.make("thread-1") },
          } as never
        }
      >
        <div className="grid gap-24 pt-48">
          <V2LifecycleRow
            environmentId={ENVIRONMENT_ID}
            item={makeItem("remote-connected", "Initial prompt title")}
            runs={[]}
            onOpenThread={() => {}}
          />
          <V2LifecycleRow
            environmentId={ENVIRONMENT_ID}
            item={makeItem("remote-offline", "Offline prompt title")}
            runs={[]}
            onOpenThread={() => {}}
          />
        </div>
      </TimelineRowCtx>,
    );

    const openPopup = () =>
      document.querySelector<HTMLElement>(
        '[data-slot="preview-card-popup"]:not([data-ending-style])',
      );
    const rows = [
      ...screen.container.querySelectorAll<HTMLElement>('[data-v2-item-type="subagent"]'),
    ];
    expect(rows).toHaveLength(2);
    await userEvent.hover(rows[0]!);
    await vi.waitFor(() => {
      const text = openPopup()?.textContent ?? "";
      expect(text).toContain("Verified remote checkout");
      expect(text).toContain("GPT-5.4");
      expect(text).toContain("Work Codex");
      expect(text).toContain("Remote Repo");
      expect(text).toContain("feat/remote-branch");
      expect(text).not.toContain("Wrong Model");
    });

    await commands.resetPointer();
    await vi.waitFor(() => expect(openPopup()).toBeNull());
    await userEvent.hover(rows[1]!);
    await vi.waitFor(() => {
      const popup = openPopup();
      const text = popup?.textContent ?? "";
      expect(text).toContain("Offline prompt title");
      expect(text).not.toContain("Wrong Model");
      expect(text).not.toContain("Parent Stub");
    });
  });

  it("opens a web search result in the thread's Browser when links open in T3 Code", async () => {
    setup();
    previewAccess.granted = true;
    __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, browserLinkTarget: "app" });
    onTestFinished(() => {
      previewAccess.granted = false;
      __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
    });
    await using screen = await renderTimeline([
      work("web-search", {
        label: "https://example.com/",
        tone: "tool",
        itemType: "web_search",
        projectedItem: v2Item("web_search", {
          id: "web-search",
          action: "search",
          patterns: ["https://example.com/"],
          results: [{ url: "https://example.com/", title: "Example Domain" }],
        }),
      }),
    ]);
    await click(screen.button("Web search"));
    const result = screen.getByRole("link", { name: "Example Domain" });
    await expect.element(result).toBeVisible();
    const link = result.element();
    // A _blank click the app leaves to the browser goes to Electron's popup handler, which
    // sends it to the system browser.
    let followedNatively = true;
    await act(async () => {
      followedNatively = link.dispatchEvent(
        new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }),
      );
    });
    expect(followedNatively).toBe(false);
  });
});

describe("MessagesTimeline messages", () => {
  it("keeps the visible sentence in a long message when the chat width changes", async () => {
    setup();
    const size = { width: window.innerWidth, height: window.innerHeight };
    onTestFinished(() => page.viewport(size.width, size.height));
    await page.viewport(1200, 1400);
    const props = { ...baseProps(), liveFollowEnabled: false };
    const paragraphs = Array.from(
      { length: 30 },
      (_, index) =>
        `Paragraph ${index + 1}. ${"A side panel should not move the sentence being read out of view. ".repeat(5)}`,
    );
    await using screen = await renderTimeline(
      [message(paragraphs.join("\n\n"), { role: "assistant" })],
      props,
    );
    await document.fonts.ready;
    const viewport = props.listRef.current!.getScrollableNode()!;
    const target = page.getByText(paragraphs[15]!.trim(), { exact: true }).element();
    await vi.waitFor(() => {
      expect(viewport.scrollHeight).toBeGreaterThan(1000);
      expect(viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop).toBeLessThan(2);
    });
    await new Promise<void>((resolve) => {
      const observer = new ResizeObserver(() => {
        observer.disconnect();
        resolve();
      });
      observer.observe(viewport);
    });
    await props.listRef.current!.scrollToOffset({
      offset:
        viewport.scrollTop +
        target.getBoundingClientRect().top -
        viewport.getBoundingClientRect().top -
        24,
      animated: false,
    });
    viewport.dispatchEvent(new Event("scroll"));
    const before = target.getBoundingClientRect().top - viewport.getBoundingClientRect().top;
    expect(Math.abs(before - 24)).toBeLessThan(2);
    for (const width of [500, 900]) {
      screen.container.style.width = `${width}px`;
      await vi.waitFor(() => {
        expect(viewport.getBoundingClientRect().width).toBe(width);
        const after = target.getBoundingClientRect().top - viewport.getBoundingClientRect().top;
        expect(Math.abs(after - before)).toBeLessThan(30);
      });
    }
  });

  it("previews a sent skill chip on hover", async () => {
    const record = {
      version: 1,
      kind: "skill",
      contextId: ComposerContextId.make("skill-eod"),
      label: "EOD brief",
      name: "eod-brief",
    } as const;
    const reference = formatComposerContextReference(record);
    await using screen = await renderTimeline([
      message(`Run ${reference}`, { context: { version: 1, records: [record] } }),
    ]);
    await userEvent.hover(screen.button(/EOD brief/));
    await expect
      .element(page.getByText("No description is available for this skill."))
      .toBeVisible();
  });

  it("forks a user message into a new tab only where tabs exist", async () => {
    const onForkFromMessage = vi.fn();
    {
      await using screen = await renderTimeline([message("Try this")], { onForkFromMessage });
      await click(screen.button("Fork into new tab"));
      expect(onForkFromMessage).toHaveBeenCalledWith(MessageId.make("message-1"));
    }
    await using screen = await renderTimeline([message("Try this")]);
    expect(screen.buttons("Fork into new tab")).toHaveLength(0);
  });

  it("attaches a subagent to its parent chat from the Subagent of divider", async () => {
    const onAttach = vi.fn();
    await using screen = await renderTimeline([message("Work")], {
      parentThreadLink: {
        threadId: "thread-parent" as never,
        title: "Parent",
        handle: "researcher",
        onAttach,
      },
    });
    expect(screen.text()).toContain("@researcher");
    await click(screen.button("Attach to parent chat"));
    expect(onAttach).toHaveBeenCalledOnce();
  });
});

describe("MessagesTimeline attachments", () => {
  it("shows one image in the Read details when its output holds the same image", async () => {
    setup();
    stubbedAsset.url =
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";
    environmentQuery.error = null;
    onTestFinished(() => {
      stubbedAsset.url = "";
      environmentQuery.data = null;
    });
    const fields = {
      id: "read-shot",
      runId: null,
      toolName: "Read",
      input: { file_path: "/repo/shot.png" },
      viewedImagePath: "/repo/shot.png",
      updatedAt: DateTime.makeUnsafe(CREATED_AT),
    };
    const fetched = v2Item("dynamic_tool", {
      ...fields,
      output: {
        content: [
          { type: "image", source: { type: "base64", media_type: "image/png", sizeBytes: 68 } },
        ],
        structuredContent: {
          type: "image",
          file: { type: "image/png", originalSize: 68, sizeBytes: 68 },
        },
      },
    }) as { item: unknown };
    environmentQuery.data = { item: fetched.item };
    await using screen = await renderTimeline(
      deriveTimelineEntriesFromVisibleTurnItems({
        visibleTurnItems: [v2Item("dynamic_tool", { ...fields, outputOmitted: true })],
        optimisticMessages: [],
      }),
      { workspaceRoot: "/repo" },
    );
    await click(screen.button(/^Read/));
    await vi.waitFor(() =>
      expect(
        Array.from(screen.container.querySelectorAll('img[alt="shot.png"]')).filter(
          (image) => !image.closest("[data-image-gallery]"),
        ),
      ).toHaveLength(1),
    );
    expect(screen.container.querySelector('img[alt="Tool output image"]')).toBeNull();
    expect(screen.text()).not.toContain("originalSize");
    expect(screen.text()).not.toContain("No output.");
  });
});

it("opens adjacent subagent previews without repeating the hover delay", async () => {
  const entries = ["Review implementation", "Check edge cases"].map((title, index) => ({
    kind: "event" as const,
    id: `hover-agent-${index}`,
    createdAt: CREATED_AT,
    projectedItem: v2Item("subagent", {
      id: `hover-item-${index}`,
      subagentId: `hover-agent-${index}`,
      title,
      providerInstanceId: "codex",
      driver: "codex",
      origin: "app_owned",
      childThreadId: `child-${index}`,
      result: `Result for ${title}`,
    }),
  }));
  await using screen = await renderTimeline(entries);
  await screen.getByRole("button", { name: /Worked for/ }).click();
  using _timers = fakeTimers();
  const first = screen.getByRole("button", { name: "Open Review implementation" });
  const second = screen.getByRole("button", { name: "Open Check edge cases" });
  await userEvent.hover(first);
  await act(() => vi.advanceTimersByTime(350));
  expect(first.element()).toHaveAttribute("data-popup-open");
  await userEvent.hover(second);
  await act(() => vi.advanceTimersByTime(1));
  expect(second.element()).toHaveAttribute("data-popup-open");
});
