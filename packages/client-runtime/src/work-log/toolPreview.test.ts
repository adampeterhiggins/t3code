import { MessageId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import {
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { latestThreadPreviewItems, resolveToolPreview } from "./toolPreview.ts";

function tool(toolName: string, input: unknown, output?: unknown): OrchestrationV2TurnItem {
  const at = DateTime.makeUnsafe("2026-10-09T15:00:00.000Z");
  return {
    id: TurnItemId.make("tool"),
    threadId: ThreadId.make("thread"),
    runId: null,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 0,
    status: "completed",
    title: null,
    startedAt: at,
    completedAt: at,
    updatedAt: at,
    type: "dynamic_tool",
    toolName,
    input,
    ...(output === undefined ? {} : { output }),
  };
}

const threadRead = {
  thread: {
    threadId: "child-thread",
    title: "K01 G10 stored-number reachability",
    status: "cancelled",
    model: "claude-haiku-5-5",
    branch: "task/K01-g10",
  },
  items: [
    { itemId: "a", type: "user_message", text: "Check reachability", title: null },
    { itemId: "b", type: "reasoning", text: "Reading seams.py", title: null },
    { itemId: "c", type: "dynamic_tool", text: null, title: "Read seams.py" },
    { itemId: "d", type: "assistant_message", text: "Reachable.", title: null },
    { itemId: "e", type: "assistant_message", text: "Done.", title: null },
  ],
};

describe("resolveToolPreview", () => {
  it("keeps rich previews when tools consolidate actions", () => {
    for (const [name, action, input, output] of [
      ["preview_press", "press", { key: "Enter" }, {}],
      ["preview_type", "type", { text: "hello" }, {}],
      ["t3_thread_fork", "fork", { title: "Fork" }, { targetThreadId: "child" }],
      ["t3_thread_merge_back", "merge_back", {}, { targetThreadId: "parent" }],
      ["t3_thread_transfers", "status", {}, { transfers: [] }],
      ["t3_queue_list", "list", {}, { items: [{ text: "next" }] }],
      ["t3_queue_edit", "edit", { text: "changed" }, {}],
      ["t3_pending_request_read", "read", {}, { questions: [{ question: "Which?" }] }],
      ["t3_pending_request_respond", "respond", { answers: { q: "Yes" } }, {}],
    ] as const) {
      const consolidated = name.startsWith("preview_")
        ? "preview_act"
        : name.startsWith("t3_thread_")
          ? "t3_thread_transfer"
          : name.startsWith("t3_queue_")
            ? "t3_queue"
            : "t3_pending_request";
      const legacy = resolveToolPreview(tool(name, input, output));
      expect(legacy, name).not.toBeNull();
      expect(resolveToolPreview(tool(consolidated, { ...input, action }, output)), name).toEqual(
        legacy,
      );
    }
    expect(
      resolveToolPreview(
        tool(
          "t3_thread_configure",
          {},
          {
            modelSelection: { instanceId: "codex", model: "gpt-6.1-sol" },
          },
        ),
      ),
    ).toMatchObject({ kind: "thread-action", headline: "gpt-6.1-sol" });
  });

  it("reads a thread from each provider's result shape", () => {
    const json = JSON.stringify(threadRead);
    const codex = tool("t3-code.t3_thread_read", { threadId: "child-thread" }, threadRead);
    const claude = tool(
      "mcp__t3-code__t3_thread_read",
      { threadId: "child-thread" },
      {
        content: json,
      },
    );
    const cursor = tool(
      "mcp__t3-code__t3_thread_read",
      { providerIdentifier: "t3-code", toolName: "t3_thread_read", args: { threadId: "x" } },
      { content: [{ text: { text: json } }], isError: false },
    );
    const expected = {
      kind: "thread",
      threadId: "child-thread",
      title: "K01 G10 stored-number reachability",
      status: "cancelled",
      model: "claude-haiku-5-5",
      branch: "task/K01-g10",
      items: [
        { key: "b", label: "Thinking", text: "Reading seams.py", activity: false },
        { key: "c", label: "Tool", text: "Read seams.py", activity: true },
        { key: "d", label: "Agent", text: "Reachable.", activity: false },
        { key: "e", label: "Agent", text: "Done.", activity: false },
      ],
      moreItems: 1,
    };
    expect(resolveToolPreview(codex)).toEqual(expected);
    expect(resolveToolPreview(claude)).toEqual(expected);
    expect(resolveToolPreview(cursor)).toEqual(expected);
  });

  it("summarizes a read thread's tool calls, commands and edits to one line", () => {
    const read = {
      thread: { threadId: "child-thread", title: "Hover previews" },
      items: [
        {
          itemId: "t3",
          type: "dynamic_tool",
          // Truncated mid-value, as `maxCharsPerItem` leaves it.
          text: '{\n  "toolName": "mcp__t3-code__t3_thread_read",\n  "input": { "threadId": "1f4b',
          title: null,
        },
        {
          itemId: "other",
          type: "dynamic_tool",
          text: '{ "toolName": "mcp__slack__slack_read_thread", "input": {} }',
          title: null,
        },
        { itemId: "cmd", type: "command_execution", text: "$ vp test run\nok", title: null },
        { itemId: "edit", type: "file_change", text: "src/a.ts\n+3 -1\n@@ diff", title: null },
      ],
    };
    const preview = resolveToolPreview(
      tool("mcp__t3-code__t3_thread_read", { threadId: "child-thread" }, read),
    );
    expect(preview?.kind === "thread" ? preview.items : null).toEqual([
      { key: "t3", label: "Tool", text: "Read a T3 thread", activity: true },
      { key: "other", label: "Tool", text: "slack_read_thread", activity: true },
      { key: "cmd", label: "Command", text: "vp test run", activity: true },
      { key: "edit", label: "Edit", text: "src/a.ts +3 -1", activity: true },
    ]);
  });

  it("shows a delegated task's state and the brief's title", () => {
    const preview = resolveToolPreview(
      tool(
        "t3-code.delegate_task",
        { title: "G10 reachability", task: "Long brief" },
        {
          childThreadId: "child",
          status: "running",
          workState: "working",
          model: "claude-haiku-5-5",
          summary: null,
          latestTerminalSummary: null,
        },
      ),
    );
    expect(preview).toEqual({
      kind: "task",
      threadId: "child",
      title: "G10 reachability",
      status: "working",
      model: "claude-haiku-5-5",
      summary: null,
    });
  });

  it("lists pull requests and says what a link or watch call did", () => {
    const listed = resolveToolPreview(
      tool(
        "t3-code.list_thread_pull_requests",
        {},
        {
          pullRequests: [
            {
              url: "https://github.com/o/r/pull/306",
              repository: "o/r",
              number: 306,
              title: "Plan the layer",
              state: "open",
              isDraft: true,
              headBranch: "docs/plan",
            },
          ],
        },
      ),
    );
    expect(listed).toEqual({
      kind: "pull-requests",
      pullRequests: [
        {
          url: "https://github.com/o/r/pull/306",
          repository: "o/r",
          number: 306,
          title: "Plan the layer",
          state: "open",
          isDraft: true,
          headBranch: "docs/plan",
          note: null,
        },
      ],
    });
    const watched = resolveToolPreview(
      tool(
        "mcp__t3-code__unwatch_pull_request",
        { url: "https://github.com/o/r/pull/7" },
        {
          content: "{}",
          structuredContent: {
            url: "https://github.com/o/r/pull/7",
            repository: "o/r",
            number: 7,
            watching: false,
            wasWatching: true,
          },
        },
      ),
    );
    expect(watched?.kind === "pull-requests" && watched.pullRequests[0]?.note).toBe(
      "Stopped watching",
    );
  });

  it("names a browser action's target and the page it ran on", () => {
    const pressed = resolveToolPreview(
      tool(
        "t3-code.preview_press",
        { key: "ArrowLeft", modifiers: ["Alt"] },
        { toolIcon: { _tag: "website", pageUrl: "http://localhost:7356/pair" } },
      ),
    );
    expect(pressed).toEqual({
      kind: "browser",
      snapshot: null,
      target: "Alt+ArrowLeft",
      text: null,
      detail: null,
      expression: null,
      value: null,
      page: { url: "http://localhost:7356/pair", title: null },
    });
    const evaluated = resolveToolPreview(
      tool(
        "mcp__t3-code__preview_evaluate",
        { expression: "document.title" },
        { content: JSON.stringify({ toolIcon: { pageUrl: "http://x" }, value: false }) },
      ),
    );
    expect(evaluated).toMatchObject({ expression: "document.title", value: "false" });
    const navigated = resolveToolPreview(
      tool(
        "t3-code.preview_navigate",
        { url: "http://127.0.0.1:1427/" },
        { url: "http://127.0.0.1:1427/", title: "Usage Monitor" },
      ),
    );
    expect(navigated).toMatchObject({
      target: "http://127.0.0.1:1427/",
      page: { url: "http://127.0.0.1:1427/", title: "Usage Monitor" },
    });
  });

  it("marks the options a user picked, and a free-text answer", () => {
    const preview = resolveToolPreview(
      tool(
        "AskUserQuestion",
        {
          questions: [
            {
              question: "Which ticket?",
              options: [{ label: "No ticket" }, { label: "I'll give one" }],
            },
            { question: "Description okay?", options: [{ label: "Looks good" }] },
          ],
        },
        { answers: { "Which ticket?": "No ticket", "Description okay?": "Shorten it" } },
      ),
    );
    expect(preview).toEqual({
      kind: "questions",
      questions: [
        {
          question: "Which ticket?",
          options: [
            { label: "No ticket", selected: true },
            { label: "I'll give one", selected: false },
          ],
          otherAnswer: null,
        },
        {
          question: "Description okay?",
          options: [{ label: "Looks good", selected: false }],
          otherAnswer: "Shorten it",
        },
      ],
    });
  });

  it("splits a Slack thread into its messages", () => {
    const messages = [
      "=== THREAD PARENT MESSAGE ===",
      "From: Matt Gill (U0BQY01G45Q)",
      "Time: 2026-10-09 09:19:44 BST",
      "Message TS: 1791533984.327329",
      "Can you invite me to dbt cloud?",
      "",
      "=== THREAD REPLIES (1 total) ===",
      "",
      "--- Reply 1 of 1 ---",
      "From: Adam (U06F5V4996F)",
      "Time: 2026-10-09 09:24:47 BST",
      "Message TS: 1791534287.463029",
      "We only have <https://slack.com/x|one shared account>.",
    ].join("\n");
    const preview = resolveToolPreview(
      tool("mcp__claude_ai_Slack__slack_read_thread", { channel_id: "D1" }, [
        { type: "text", text: JSON.stringify({ messages, pagination_info: "No more." }) },
      ]),
    );
    expect(preview).toEqual({
      kind: "slack-messages",
      messages: [
        {
          author: "Matt Gill",
          time: "2026-10-09 09:19:44 BST",
          channel: null,
          url: null,
          text: "Can you invite me to dbt cloud?",
        },
        {
          author: "Adam",
          time: "2026-10-09 09:24:47 BST",
          channel: null,
          url: null,
          text: "We only have one shared account.",
        },
      ],
    });
  });

  it("previews Claude's own tools from their arguments", () => {
    expect(
      resolveToolPreview(
        tool(
          "ToolSearch",
          { query: "select:Monitor" },
          {
            matches: ["Monitor", "mcp__t3-code__preview_open"],
          },
        ),
      ),
    ).toEqual({ kind: "loaded-tools", names: ["Monitor", "preview_open"] });
    expect(
      resolveToolPreview(
        tool("SendMessage", { to: "a7257", summary: "Reword", message: "Replace the comment." }),
      ),
    ).toEqual({
      kind: "agent-message",
      recipient: "a7257",
      threadId: null,
      summary: "Reword",
      message: "Replace the comment.",
    });
    expect(
      resolveToolPreview(
        tool("ScheduleWakeup", { reason: "CI", prompt: "Check CI" }, { scheduledFor: 0 }),
      ),
    ).toEqual({ kind: "wakeup", at: "1970-01-01T00:00:00.000Z", reason: "CI", prompt: "Check CI" });
  });

  it("reads a concise Slack thread", () => {
    const messages =
      "THREAD: *v1.4 status*\n\nAll green on <https://example.com/p|the pack>.\n> Jo Patel: Thanks!\n> Sam Rivera: Shipping at 2pm.";
    expect(
      resolveToolPreview(
        tool("mcp__slack__slack_read_thread", { response_format: "concise" }, [
          { type: "text", text: JSON.stringify({ messages }) },
        ]),
      ),
    ).toEqual({
      kind: "slack-messages",
      messages: [
        {
          author: "Thread",
          time: null,
          channel: null,
          url: null,
          text: "*v1.4 status*\n\nAll green on the pack.",
        },
        { author: "Jo Patel", time: null, channel: null, url: null, text: "Thanks!" },
        { author: "Sam Rivera", time: null, channel: null, url: null, text: "Shipping at 2pm." },
      ],
    });
  });

  it("splits Slack search results in both formats", () => {
    const detailed = [
      "# Search Results for: ",
      "",
      "## Messages (1 results)",
      "### Result 1 of 1",
      "Channel: DM (ID: D06FJMPFDUZ)",
      "From: Adam Higgins (ID: U06F5V4996F) ",
      "Time: 2026-09-09 17:00:37 BST",
      "Message_ts: 1788969637.553269",
      "Permalink: [link](https://focaldata.slack.com/archives/D06/p1)",
      "Text: ",
      "Here is what I did today:",
      "• Raised a <https://github.com/o/r/pull/1|PR>",
      "",
      "---",
    ].join("\n");
    expect(
      resolveToolPreview(
        tool("mcp__slack__slack_search_public_and_private", { keywords: ["x"] }, [
          { type: "text", text: JSON.stringify({ results: detailed, pagination_info: "End." }) },
        ]),
      ),
    ).toEqual({
      kind: "slack-messages",
      messages: [
        {
          author: "Adam Higgins",
          time: "2026-09-09 17:00:37 BST",
          channel: "DM",
          url: "https://focaldata.slack.com/archives/D06/p1",
          text: "Here is what I did today:\n• Raised a PR",
        },
      ],
    });
    const concise = [
      "# Search Results for: ",
      "",
      "## Messages (2 results)",
      "1. #canary-release - Adam Higgins: v3.188.5 is on canary &amp; fixed 2026-10-07 15:44:14 BST",
      "2. #general - Matt Gill: Thanks!",
      "3. DM with Sam Rivera, Jo Patel - Sam Rivera: Can you review the checklist?",
    ].join("\n");
    const preview = resolveToolPreview(
      tool("mcp__slack__slack_search_public_and_private", {}, [
        { type: "text", text: JSON.stringify({ results: concise }) },
      ]),
    );
    expect(preview?.kind === "slack-messages" && preview.messages).toEqual([
      {
        author: "Adam Higgins",
        time: "2026-10-07 15:44:14 BST",
        channel: "#canary-release",
        url: null,
        text: "v3.188.5 is on canary & fixed",
      },
      { author: "Matt Gill", time: null, channel: "#general", url: null, text: "Thanks!" },
      {
        author: "Sam Rivera",
        time: null,
        channel: "DM with Sam Rivera, Jo Patel",
        url: null,
        text: "Can you review the checklist?",
      },
    ]);
  });

  it("shows a Slack search that found nothing as an empty message list", () => {
    expect(
      resolveToolPreview(
        tool("mcp__slack__slack_search_public_and_private", {}, [
          { type: "text", text: JSON.stringify({ results: "# Search Results for: \n" }) },
        ]),
      ),
    ).toEqual({ kind: "slack-messages", messages: [] });
    expect(
      resolveToolPreview(
        tool("mcp__slack__slack_search_public", {}, [
          {
            type: "text",
            text: JSON.stringify({ results: "# Search Results for: \n\nNo results found.\n" }),
          },
        ]),
      ),
    ).toEqual({ kind: "slack-messages", messages: [] });
  });

  it("shows a cancellation's reason and a launched thread's title and branch", () => {
    expect(
      resolveToolPreview(
        tool(
          "mcp__t3-code__task_cancel",
          { taskId: "t", reason: "User chose ingress JWT validation." },
          { structuredContent: { taskId: "t", status: "cancel_requested" } },
        ),
      ),
    ).toEqual({
      kind: "task",
      threadId: null,
      title: null,
      status: "cancel_requested",
      model: null,
      summary: "User chose ingress JWT validation.",
    });
    expect(
      resolveToolPreview(
        tool(
          "mcp__t3-code__t3_thread_launch",
          {
            title: "Cut v3.188.6",
            workspaceStrategy: { type: "existing_worktree", branch: "release/v3.188.6" },
            message: "Cut the release.",
          },
          {
            structuredContent: {
              threadId: "mcp:43df",
              modelSelection: { instanceId: "claudeAgent", model: "claude-opus-5-5" },
              status: null,
            },
          },
        ),
      ),
    ).toEqual({
      kind: "thread",
      threadId: "mcp:43df",
      title: "Cut v3.188.6",
      status: null,
      model: "claude-opus-5-5",
      branch: "release/v3.188.6",
      items: [{ key: "message", label: "Message", text: "Cut the release.", activity: false }],
      moreItems: 0,
    });
  });

  it("lists threads, messages sent to a thread, and scheduled tasks", () => {
    expect(
      resolveToolPreview(
        tool(
          "t3-code.t3_thread_list",
          {},
          {
            threads: [{ threadId: "a", title: "Fix order", status: "running", model: "grok-4.7" }],
          },
        ),
      ),
    ).toEqual({
      kind: "threads",
      threads: [{ threadId: "a", title: "Fix order", status: "running", model: "grok-4.7" }],
    });
    expect(
      resolveToolPreview(
        tool(
          "t3-code.t3_thread_send",
          { threadId: "a", message: "Rebase it." },
          {
            delivery: "queued",
          },
        ),
      ),
    ).toEqual({
      kind: "agent-message",
      recipient: null,
      threadId: "a",
      summary: "Queued",
      message: "Rebase it.",
    });
    expect(
      resolveToolPreview(
        tool(
          "t3-code.list_scheduled_tasks",
          {},
          {
            tasks: [
              {
                scheduledTaskId: "s1",
                title: "Review the stack",
                enabled: true,
                schedule: { type: "interval", everyMs: 600000 },
              },
              {
                scheduledTaskId: "s2",
                title: "Morning brief",
                enabled: false,
                schedule: { type: "fixed_time", timeOfDay: "09:00", weekdays: [1, 2, 3, 4, 5] },
              },
            ],
          },
        ),
      ),
    ).toEqual({
      kind: "scheduled-tasks",
      tasks: [
        {
          id: "s1",
          title: "Review the stack",
          enabled: true,
          schedule: { type: "interval", everyMs: 600000 },
        },
        {
          id: "s2",
          title: "Morning brief",
          enabled: false,
          schedule: { type: "fixed_time", timeOfDay: "09:00", weekdays: [1, 2, 3, 4, 5] },
        },
      ],
    });
  });

  it("previews a browser snapshot by its page, leaving the image to the output", () => {
    expect(
      resolveToolPreview(
        tool(
          "mcp__t3-code__preview_snapshot",
          { includeImage: true, save: true },
          {
            content: [{ type: "image", source: { type: "base64", media_type: "image/png" } }],
          },
        ),
      ),
    ).toMatchObject({ kind: "browser", target: null, page: null });
  });

  it.each(["structured", "text blocks", "text"])(
    "shows captured snapshot content from %s results",
    (shape) => {
      const page = {
        url: "https://example.test",
        title: "Example",
        visibleText: "Welcome\nSave",
        screenshotPath: "/tmp/browser-screenshot.png",
      };
      const blocks = [
        { type: "text", text: JSON.stringify({ url: page.url }) },
        { type: "text", text: JSON.stringify(page) },
      ];
      const output =
        shape === "structured"
          ? { structuredContent: page, content: blocks }
          : shape === "text blocks"
            ? { content: blocks }
            : blocks.map((block) => block.text).join("\n");
      expect(resolveToolPreview(tool("mcp__t3-code__preview_snapshot", {}, output))).toMatchObject({
        kind: "browser",
        page: { url: page.url, title: page.title },
        snapshot: { screenshotPath: page.screenshotPath, visibleText: page.visibleText },
      });
    },
  );

  it("shows snapshot text when capture was skipped and handles old snapshots", () => {
    expect(
      resolveToolPreview(
        tool(
          "t3-code.preview_snapshot",
          { includeImage: false },
          { url: "https://example.test", visibleText: "Text only" },
        ),
      ),
    ).toMatchObject({
      snapshot: { screenshotPath: null, visibleText: "Text only" },
    });
    expect(
      resolveToolPreview(tool("t3-code.preview_snapshot", {}, { url: "https://example.test" })),
    ).toMatchObject({
      snapshot: { screenshotPath: null, visibleText: null },
    });
  });

  it("lists threads created in a batch", () => {
    expect(
      resolveToolPreview(
        tool(
          "t3-code.create_threads",
          { threads: [{ title: "A" }] },
          {
            threads: [{ threadId: "a", title: "A", status: "starting", model: "gpt-6.1-sol" }],
          },
        ),
      ),
    ).toEqual({
      kind: "threads",
      threads: [{ threadId: "a", title: "A", status: "starting", model: "gpt-6.1-sol" }],
    });
  });

  it("names what a thread action did", () => {
    const action = (toolName: string, input: unknown, output?: unknown) =>
      resolveToolPreview(tool(`t3-code.${toolName}`, input, output));
    expect(
      action(
        "t3_thread_wait",
        { threadId: "a" },
        {
          threadId: "a",
          status: "running",
          timedOut: true,
        },
      ),
    ).toEqual({
      kind: "thread-action",
      headline: "Stopped waiting",
      status: "running",
      details: ["The wait timed out"],
      threadId: "a",
    });
    expect(
      action(
        "t3_thread_interrupt",
        { threadId: "a", reason: "Wrong branch" },
        {
          threadId: "a",
          status: "interrupt_requested",
        },
      ),
    ).toMatchObject({
      headline: "Interrupt requested",
      status: "interrupt_requested",
      details: ["Wrong branch"],
    });
    expect(
      action(
        "t3_thread_rollback",
        { threadId: "a", runOrdinal: 2, restoreFiles: false },
        { threadId: "a", runOrdinal: 2, restoreFiles: false, status: "rollback_requested" },
      ),
    ).toMatchObject({
      headline: "Requested a checkpoint rollback",
      status: "rollback_requested",
      threadId: "a",
      details: ["Keep through run 2", "Keep workspace files"],
    });
    expect(
      action(
        "t3_thread_usage_limit_resume",
        { threadId: "a" },
        { threadId: "a", messageId: "m", runId: "r", status: "queued" },
      ),
    ).toMatchObject({
      headline: "Resumed after the usage limit",
      status: "queued",
      threadId: "a",
    });
    expect(
      action(
        "t3_thread_configuration",
        {},
        {
          threadId: "a",
          modelSelection: {
            instanceId: "codex",
            model: "gpt-6.1-sol",
            options: [{ id: "reasoningEffort", value: "high" }],
          },
          runtimeMode: "full-access",
          interactionMode: "default",
        },
      ),
    ).toMatchObject({
      headline: "gpt-6.1-sol",
      details: ["codex", "reasoningEffort high", "full-access · default"],
      threadId: null,
    });
    expect(
      action("t3_thread_configure", {
        modelSelection: { instanceId: "claudeAgent", model: "claude-opus-5-5" },
      }),
    ).toMatchObject({ headline: "Switched to claude-opus-5-5", details: ["claudeAgent"] });
    expect(
      action(
        "t3_thread_fork",
        { title: "Try B", sourcePoint: { type: "latest_stable" } },
        {
          sequence: 4,
          targetThreadId: "fork",
        },
      ),
    ).toMatchObject({
      headline: "Forked as “Try B”",
      details: ["From the latest stable point"],
      threadId: "fork",
    });
    expect(
      action("t3_thread_merge_back", {
        targetThreadId: "parent",
        sourcePoint: { type: "run", runId: "r" },
      }),
    ).toMatchObject({ headline: "Merged context back", threadId: "parent" });
    expect(
      action(
        "t3_thread_organize",
        { action: "move_to_group", groupName: "Release" },
        {
          sequence: 1,
        },
      ),
    ).toMatchObject({ headline: "Moved to “Release”", threadId: null });
    expect(
      action("t3_thread_organize", { action: "settle" }, { settlesWhenTurnEnds: true }),
    ).toMatchObject({ headline: "Settled", details: ["Takes effect when this turn ends"] });
    expect(
      action(
        "t3_thread_group_name",
        { name: "Release" },
        {
          groupId: "g",
          name: "Release",
          tabs: [{ threadId: "a", title: "Cut RC" }],
        },
      ),
    ).toMatchObject({ headline: "Named the group “Release”", details: ["Cut RC"] });
    expect(
      action(
        "t3_thread_tab_open",
        { fork: {}, title: "Review", modelSelection: { instanceId: "claude", model: "opus" } },
        { threadId: "t", group: { groupId: "g", tabs: [] }, runId: null },
      ),
    ).toMatchObject({ headline: "Forked into a tab “Review”", threadId: "t", details: ["opus"] });
    expect(
      action("t3_thread_tabs", {}, { groupId: "g", tabs: [{ threadId: "a", title: "Cut RC" }] }),
    ).toMatchObject({ headline: "1 tab", details: ["Cut RC"] });
    expect(
      action(
        "t3_thread_update",
        { action: "rename", title: "Fix order" },
        {
          threadId: "a",
          title: "Fix order",
        },
      ),
    ).toMatchObject({ headline: "Renamed to “Fix order”", threadId: "a" });
    expect(
      action("t3_thread_update", {
        action: "link_pull_request",
        pullRequest: { repository: "o/r", number: 7 },
      }),
    ).toMatchObject({ headline: "Linked o/r#7" });
  });

  it("lists thread search matches and context transfers", () => {
    expect(
      resolveToolPreview(
        tool(
          "t3-code.t3_thread_search",
          { query: "parity" },
          {
            matches: [{ threadId: "a", source: "assistant", snippet: "parity is green" }],
          },
        ),
      ),
    ).toEqual({
      kind: "thread-search",
      query: "parity",
      matches: [{ threadId: "a", source: "assistant", snippet: "parity is green" }],
    });
    expect(
      resolveToolPreview(
        tool(
          "t3-code.t3_thread_transfers",
          {},
          {
            transfers: [{ id: "t", sourceThreadId: "a", targetThreadId: "b", status: "completed" }],
          },
        ),
      ),
    ).toEqual({
      kind: "context-transfers",
      transfers: [{ id: "t", sourceThreadId: "a", targetThreadId: "b", status: "completed" }],
    });
  });

  it("counts the attachments sent to a thread", () => {
    expect(
      resolveToolPreview(
        tool(
          "t3-code.t3_thread_send_attachments",
          { attachments: [{}, {}] },
          {
            threadId: "a",
            status: "running",
          },
        ),
      ),
    ).toEqual({
      kind: "agent-message",
      recipient: null,
      threadId: "a",
      summary: "Sent 2 attachments",
      message: "",
    });
  });

  it("says a stop or scheduled run was requested, not that it finished", () => {
    expect(
      resolveToolPreview(tool("t3-code.t3_workflow_stop", { threadId: "a", subagentId: "wf" }, {})),
    ).toMatchObject({ kind: "thread-action", headline: "Stop requested", threadId: "a" });
    expect(
      resolveToolPreview(
        tool(
          "t3-code.run_scheduled_task_now",
          { scheduledTaskId: "s" },
          { lastRunStatus: "running", runCount: 3 },
        ),
      ),
    ).toMatchObject({ headline: "Scheduled run requested", status: "running", details: ["Run 3"] });
  });

  it("shows a deleted thread and message drafts", () => {
    expect(
      resolveToolPreview(tool("t3-code.t3_thread_delete", { threadId: "a" }, { sequence: 9 })),
    ).toMatchObject({ kind: "thread-action", headline: "Deleted a thread" });
    expect(
      resolveToolPreview(
        tool(
          "t3-code.t3_draft_list",
          {},
          {
            drafts: [
              { id: "d1", threadId: "a", text: "Ship it\nAfter the checks pass" },
              { id: "d2", threadId: "b", text: "Rebase" },
            ],
          },
        ),
      ),
    ).toMatchObject({
      kind: "records",
      summary: "2 drafts",
      items: [
        { key: "d1", title: "Ship it", body: "Ship it\nAfter the checks pass", threadId: "a" },
        { key: "d2", title: "Rebase", body: null, threadId: "b" },
      ],
    });
    expect(
      resolveToolPreview(
        tool("t3-code.t3_draft_create", { text: "Rebase" }, { id: "d", text: "Rebase" }),
      ),
    ).toMatchObject({ kind: "document", title: "Saved a draft", markdown: "Rebase" });
    expect(
      resolveToolPreview(
        tool("t3-code.t3_draft_send", { draftId: "d" }, { threadId: "b", messageId: "m" }),
      ),
    ).toMatchObject({ headline: "Sent a draft", threadId: "b" });
  });

  it("lists every browser tab a server host reports, with the saved profiles", () => {
    expect(
      resolveToolPreview(
        tool(
          "t3-code.preview_status",
          {},
          {
            available: true,
            url: null,
            title: null,
            tabs: [
              { tabId: "t1", url: "http://localhost:5173/", owner: "agent", ownedByCaller: true },
              { tabId: "t2", url: null, owner: "human", visible: true },
            ],
            profiles: [{ id: "p", name: "Work" }],
          },
        ),
      ),
    ).toMatchObject({
      kind: "records",
      notes: ["Profiles: Work"],
      items: [
        { key: "t1", title: "http://localhost:5173/", subtitle: "agent", meta: ["yours"] },
        { key: "t2", title: "Blank tab", subtitle: "human", meta: ["visible"] },
      ],
    });
    expect(
      resolveToolPreview(
        tool("t3-code.preview_status", {}, { available: true, url: "https://a.test", title: "A" }),
      ),
    ).toMatchObject({ kind: "browser", page: { url: "https://a.test", title: "A" } });
  });

  it("leaves a T3 result's ids to the raw call", () => {
    expect(
      resolveToolPreview(
        tool(
          "t3-code.t3_thread_move",
          { threadId: "a", projectId: "p" },
          { threadId: "a", projectId: "p", projectTitle: "Web", workspaceRoot: "/code/web" },
        ),
      ),
    ).toMatchObject({
      kind: "properties",
      rows: [
        ["Project Title", "Web"],
        ["Workspace Root", "/code/web"],
      ],
    });
  });

  it("leaves failed calls and unknown tools on the generic body", () => {
    expect(resolveToolPreview(tool("mcp__notion__notion-fetch", { id: "x" }, {}))).toBeNull();
    expect(
      resolveToolPreview({
        ...tool("t3-code.task_status", { taskId: "t" }, "Error: no such task"),
        status: "failed",
      }),
    ).toBeNull();
  });
});

function message(
  id: string,
  role: OrchestrationV2ConversationMessage["role"],
  text: string,
  overrides: Partial<OrchestrationV2ConversationMessage> = {},
): OrchestrationV2ConversationMessage {
  const at = DateTime.makeUnsafe("2026-10-20T22:00:00.000Z");
  return {
    id: MessageId.make(id),
    threadId: ThreadId.make("thread-preview"),
    runId: null,
    nodeId: null,
    role,
    text,
    attachments: [],
    streaming: false,
    createdAt: at,
    updatedAt: at,
    createdBy: role === "user" ? "user" : "agent",
    creationSource: "web",
    ...overrides,
  };
}

describe("latestThreadPreviewItems", () => {
  it("shows the newest conversation messages, oldest first, as a read of the thread would", () => {
    const items = latestThreadPreviewItems([
      message("m1", "user", "First ask"),
      message("m2", "assistant", "First answer"),
      message("m3", "system", "Context handoff"),
      message("m4", "user", "  Second ask  "),
      message("m5", "assistant", "   "),
      message("m6", "assistant", "const run = workflow();", { workflowScript: true }),
      message("m7", "assistant", "Second answer"),
      message("m8", "user", "Third ask"),
    ]);
    expect(items).toEqual([
      { key: "m2", label: "Agent", text: "First answer", activity: false },
      { key: "m4", label: "User", text: "Second ask", activity: false },
      { key: "m7", label: "Agent", text: "Second answer", activity: false },
      { key: "m8", label: "User", text: "Third ask", activity: false },
    ]);
  });
});
