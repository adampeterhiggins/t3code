import { describe, expect, it } from "vite-plus/test";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import {
  COMPOSER_CONTEXT_KINDS,
  ComposerContextRecord,
  OrchestrationMessageContext,
} from "./composerContext.ts";

const decodeRecord = Schema.decodeUnknownOption(ComposerContextRecord);
const decodeContext = Schema.decodeUnknownSync(OrchestrationMessageContext);

const base = { version: 1, contextId: "ctx_1" } as const;

const knownRecords: Record<(typeof COMPOSER_CONTEXT_KINDS)[number], Record<string, unknown>> = {
  image: {
    ...base,
    kind: "image",
    label: "checkout-error.png",
    attachmentId: "att_1",
    name: "checkout-error.png",
    mimeType: "image/png",
    sizeBytes: 1234,
  },
  file: {
    ...base,
    kind: "file",
    label: "notes.txt",
    attachmentId: "att_2",
    name: "notes.txt",
    mimeType: "text/plain",
    sizeBytes: 12,
  },
  terminal: {
    ...base,
    kind: "terminal",
    label: "Terminal 1 lines 509-514",
    terminalId: "term-1",
    terminalLabel: "Terminal 1",
    lineStart: 509,
    lineEnd: 514,
    text: "error: boom\n  at main.ts:1",
  },
  element: {
    ...base,
    kind: "element",
    label: "<Button>",
    pageUrl: "http://localhost:3000/checkout",
    pageTitle: "Checkout",
    tagName: "button",
    selector: "#pay",
    htmlPreview: '<button id="pay">Pay</button>',
    componentName: "Button",
    source: { functionName: "Button", fileName: "Button.tsx", lineNumber: 12, columnNumber: 3 },
    styles: "color: red;",
  },
  "preview-annotation": {
    ...base,
    kind: "preview-annotation",
    label: "Checkout",
    annotationId: "ann_1",
    pageUrl: "http://localhost:3000/checkout",
    pageTitle: "Checkout",
    comment: "Make this bigger",
    targetSummary: "1 selected element",
    styleChanges: ["font-size: 20px"],
    elements: [
      {
        pageUrl: "http://localhost:3000/checkout",
        pageTitle: "Checkout",
        tagName: "button",
        selector: "#pay",
        htmlPreview: "<button>Pay</button>",
        componentName: "Button",
        source: null,
        styles: "",
      },
    ],
    screenshotContextId: "ctx_2",
  },
  "review-comment": {
    ...base,
    kind: "review-comment",
    label: "ChatComposer.tsx L4118",
    sectionId: "diff-1",
    sectionTitle: "Changes",
    filePath: "apps/web/src/ChatComposer.tsx",
    startIndex: 4118,
    endIndex: 4118,
    rangeLabel: "L4118",
    text: "Why is this here?",
    diff: "+ const x = 1;",
    fenceLanguage: "diff",
    pullRequest: {
      number: 42,
      title: "Improve context chips",
      url: "https://github.com/pingdotgg/t3code/pull/42",
      headBranch: "feat/context-chips",
      baseBranch: "main",
      state: "open",
      isDraft: false,
    },
  },
  mention: { ...base, kind: "mention", label: "@src/index.ts", path: "src/index.ts" },
  skill: { ...base, kind: "skill", label: "$pinchtab", name: "pinchtab" },
  "thread-tab": {
    ...base,
    kind: "thread-tab",
    label: "Assistant Identity",
    threadId: "thread-1",
    title: "Assistant Identity",
    summary: "User: who are you?\nAssistant: an agent.",
  },
  "linear-issue": {
    ...base,
    kind: "linear-issue",
    label: "ENG-123",
    issueId: "3f2c9a1e-0000-4000-8000-000000000000",
    identifier: "ENG-123",
    title: "Fix login",
    url: "https://linear.app/acme/issue/ENG-123/fix-login",
    stateName: "In Progress",
    markdown: "# ENG-123: Fix login\n\n## Description\nThe button does nothing.",
  },
  "linear-object": {
    ...base,
    kind: "linear-object",
    label: "Roadmap",
    objectType: "project",
    objectId: "3f2c9a1e-0000-4000-8000-000000000001",
    title: "Roadmap",
    url: "https://linear.app/acme/project/roadmap-bc857ff37b9f",
    status: "In Progress",
    markdown: "# Project: Roadmap\n\nStatus: In Progress",
  },
  "github-issue": {
    ...base,
    kind: "github-issue",
    label: "#42",
    repository: "acme/api",
    number: 42,
    title: "Fix login",
    url: "https://github.com/acme/api/issues/42",
    state: "open",
    markdown: "# acme/api#42: Fix login\n\n## Description\nThe button does nothing.",
  },
  "notion-page": {
    ...base,
    kind: "notion-page",
    label: "Design",
    pageId: "aabbcc",
    title: "Design",
    url: "https://notion.so/aabbcc",
    markdown: "# Design\nDetails",
  },
  "google-file": {
    ...base,
    kind: "google-file",
    fileType: "doc",
    label: "Design",
    fileId: "aabbcc",
    title: "Design",
    url: "https://google.so/aabbcc",
    markdown: "# Design\nDetails",
  },
  "granola-note": {
    ...base,
    kind: "granola-note",
    label: "Weekly sync",
    noteId: "abd3f11c-e46a-4467-bfff-9a06519ef066",
    title: "Weekly sync",
    url: "https://notes.granola.ai/d/abd3f11c-e46a-4467-bfff-9a06519ef066",
    meetingAt: "2026-10-12T09:30:00.000+01:00",
    participants: "Ada, Grace",
    markdown: "# Weekly sync\n\n## Summary\n\nShipped it.",
  },
  "devin-review": {
    ...base,
    kind: "devin-review",
    label: "Devin Review · acme/api#42",
    repository: "acme/api",
    number: 42,
    title: "Add retries",
    url: "https://app.devin.ai/review/acme/api/pull/42",
    pullRequestUrl: "https://github.com/acme/api/pull/42",
    status: "completed",
    openFindingCount: 1,
    markdown: "# Devin Review: acme/api#42\n\n1 open finding.",
  },
  "web-page": {
    ...base,
    kind: "web-page",
    label: "Effect documentation",
    url: "https://effect.website/docs",
    title: "Effect documentation",
    description: "Build production-ready TypeScript applications.",
    siteName: "Effect",
  },
  "slack-thread": {
    ...base,
    kind: "slack-thread",
    label: "#eng · Priya",
    teamId: "T1",
    channelId: "C1",
    channelLabel: "#eng",
    ts: "1727779620.000100",
    threadTs: null,
    url: "https://acme.slack.com/archives/C1/p1727779620000100",
    authorName: "Priya",
    title: "It's the retry",
    replyCount: 0,
    scope: "message",
    markdown: "**Priya** · 2024-10-01 10:47 UTC\nIt's the retry",
  },
  "slack-resource": {
    ...base,
    kind: "slack-resource",
    label: "Launch plan",
    teamId: "T1",
    resourceType: "canvas",
    resourceId: "F0B7B78KZ9T",
    title: "Launch plan",
    url: "https://acme.slack.com/docs/T1/F0B7B78KZ9T",
    markdown: "# Slack canvas: Launch plan",
  },
  "discord-thread": {
    ...base,
    kind: "discord-thread",
    label: "#eng · Priya",
    guildId: "100000000000000001",
    channelId: "100000000000000002",
    channelLabel: "#eng",
    messageId: "100000000000000003",
    threadId: null,
    url: "https://discord.com/channels/100000000000000001/100000000000000002/100000000000000003",
    authorName: "Priya",
    title: "It's the retry",
    replyCount: 0,
    scope: "message",
    markdown: "**Priya** · 2024-10-01 10:47 UTC\nIt's the retry",
  },
  repository: {
    ...base,
    kind: "repository",
    label: "acme/api",
    nameWithOwner: "acme/api",
    remoteUrl: "https://github.com/acme/api",
    directoryName: "api",
    outcome: {
      status: "present",
      path: ".context/api",
      detail: null,
      git: {
        branch: "main",
        headSha: "0123456789abcdef",
        upstream: "origin/main",
        ahead: 0,
        behind: 3,
        changedFiles: 1,
      },
      fetched: true,
    },
  },
  checkout: {
    ...base,
    kind: "checkout",
    label: "forge",
    environmentId: "environment-1",
    path: "/work/forge",
    branch: "feat/adq-rules",
    headSha: "9c04e1d",
    changedFiles: 12,
    ahead: 2,
    access: "read",
  },
  thread: {
    ...base,
    kind: "thread",
    label: "Fix login flow",
    environmentId: "environment-1",
    threadId: "thread-1",
    title: "Fix login flow",
  },
  subagent: {
    ...base,
    kind: "subagent",
    label: "@explore-auth-flow",
    environmentId: "environment-1",
    ownerThreadId: "thread-1",
    subagentId: "node-1",
    childThreadId: "thread-2",
    handle: "explore-auth-flow",
    title: "Explore auth flow",
    origin: "provider_native",
    driver: "claudeAgent",
    nativeAgentId: "agent-1",
    status: "running",
    prompt: "Map the auth flow.",
    result: null,
  },
  "prompt-link": {
    ...base,
    kind: "prompt-link",
    label: "what happened here?",
    url: "https://app.t3.codes/new?prompt=what+happened+here%3F",
    prompt: "what happened here?",
    target: null,
  },
  "github-ref": {
    ...base,
    kind: "github-ref",
    label: "api@v1.2.0",
    repository: "acme/api",
    refType: "release",
    ref: "v1.2.0",
    title: "v1.2.0",
    url: "https://github.com/acme/api/releases/tag/v1.2.0",
    sha: "0123456789abcdef0123456789abcdef01234567",
    markdown: "# acme/api release v1.2.0\n\nFixes the retry.",
  },
  "unread-link": {
    ...base,
    kind: "unread-link",
    label: "ENG-1",
    url: "https://linear.app/acme/issue/ENG-1/fix-it",
    linkKind: "linear-issue",
    reason: "timed-out",
  },
  model: {
    ...base,
    kind: "model",
    label: "Grok 4.7",
    providerInstanceId: "cursor_symphony",
    driver: "cursor",
    instanceName: "symphony",
    model: "grok-4.7",
    modelName: "Grok 4.7",
    options: [
      { id: "effort", value: "high", label: "Effort", valueLabel: "High" },
      { id: "fastMode", value: true, label: "Fast mode", valueLabel: "On" },
    ],
    writtenAt: "2026-10-21T08:12:00.000Z",
  },
  environment: {
    ...base,
    kind: "environment",
    label: "vps",
    environmentId: "environment-vps",
  },
  response: {
    ...base,
    kind: "response",
    label: "Reviewer (search) finished",
    citation: {
      version: 1,
      environmentId: "environment-1",
      threadId: "thread-1",
      messageId: "message-1",
      text: "Reviewer (search) finished and returned blocked on one finding.",
      start: 0,
      end: 63,
      prefix: "",
      suffix: " I read its report",
    },
    itemId: "turn-item-1",
    subagents: [
      { threadId: "thread-2", title: "review pr 412 (search)" },
      { threadId: "thread-3", title: "review pr 413", environmentId: "environment-2" },
    ],
  },
};

describe("ComposerContextRecord", () => {
  it("keeps unknown kinds with their payload", () => {
    const decoded = decodeRecord({
      ...base,
      kind: "future-thing",
      label: "Future",
      payload: { anything: [1, 2, 3] },
    });
    expect(Option.getOrThrow(decoded)).toEqual({
      version: 1,
      contextId: "ctx_1",
      kind: "future-thing",
      label: "Future",
      payload: { anything: [1, 2, 3] },
    });
  });

  it("does not let a malformed known kind slide through as unknown", () => {
    expect(Option.isNone(decodeRecord({ ...base, kind: "image", label: "x" }))).toBe(true);
  });

  it("bounds the serialized payload of future context kinds", () => {
    const unknown = { ...base, kind: "future-thing", label: "Future" };
    expect(Option.isSome(decodeRecord({ ...unknown, payload: "x".repeat(63_998) }))).toBe(true);
    expect(Option.isNone(decodeRecord({ ...unknown, payload: "x".repeat(63_999) }))).toBe(true);
    expect(Option.isNone(decodeRecord({ ...unknown, payload: '"'.repeat(32_000) }))).toBe(true);
    expect(
      decodeContext({
        version: 1,
        records: [
          { ...unknown, payload: "x".repeat(64_000) },
          { ...knownRecords.skill, contextId: "ctx_skill" },
        ],
      }).records,
    ).toEqual([{ ...knownRecords.skill, contextId: "ctx_skill" }]);
  });

  it("keeps a repository folder inside the context directory", () => {
    for (const directoryName of ["..", ".", "a/b", "a\\b", ""]) {
      expect(Option.isNone(decodeRecord({ ...knownRecords.repository, directoryName }))).toBe(true);
    }
  });

  it("rejects bad ids and versions", () => {
    expect(Option.isNone(decodeRecord({ ...knownRecords.skill, contextId: "has space" }))).toBe(
      true,
    );
    expect(Option.isNone(decodeRecord({ ...knownRecords.skill, version: 2 }))).toBe(true);
    expect(Option.isNone(decodeRecord({ ...knownRecords.skill, kind: "Bad Kind" }))).toBe(true);
  });

  it("preserves leading and trailing whitespace in review comment and mention paths", () => {
    const encodeContext = Schema.encodeUnknownSync(Schema.toCodecJson(OrchestrationMessageContext));
    const records = [
      {
        ...knownRecords["review-comment"],
        contextId: "ctx_1",
        sectionId: "file:trailing.txt ",
        filePath: " leading.txt",
      },
      { ...knownRecords.mention, contextId: "ctx_2", path: "trailing.txt " },
    ];

    const decoded = decodeContext({ version: 1, records });

    expect(decoded.records).toEqual(records);
    expect(decodeContext(encodeContext(decoded)).records).toEqual(records);
    expect(Option.isNone(decodeRecord({ ...knownRecords["review-comment"], filePath: "" }))).toBe(
      true,
    );
    expect(Option.isNone(decodeRecord({ ...knownRecords.mention, path: "" }))).toBe(true);
  });
});

describe("OrchestrationMessageContext", () => {
  it("rejects aggregate context size even when each record is valid", () => {
    const record = {
      ...knownRecords["preview-annotation"],
      styleChangeDetails: Array.from({ length: 200 }, () => ({
        targetId: "target",
        selector: null,
        property: "content",
        previousValue: "x".repeat(8_000),
        value: "y".repeat(8_000),
      })),
    };
    expect(Option.isSome(decodeRecord(record))).toBe(true);
    expect(() => decodeContext({ version: 1, records: [record] })).not.toThrow();
    expect(() =>
      decodeContext({
        version: 1,
        records: Array.from({ length: 6 }, (_, index) => ({
          ...record,
          contextId: `ctx_${index}`,
        })),
      }),
    ).toThrow();
  });

  it("sends a message without the records the wire cannot carry", () => {
    const encodeOrchestrationMessageContext = Schema.encodeUnknownSync(
      Schema.toCodecJson(OrchestrationMessageContext),
    );

    const wire = encodeOrchestrationMessageContext({
      version: 1,
      records: [
        decodeContext({ version: 1, records: [knownRecords.terminal] }).records[0],
        {
          ...base,
          contextId: "ctx_2",
          kind: "future-kind",
          label: "x",
          payload: { count: Number.NaN },
        },
        { ...knownRecords["review-comment"], contextId: "ctx_3", fenceLanguage: undefined },
        { ...base, contextId: "ctx_4", kind: "future-kind", label: "y", payload: { n: 1n } },
      ],
    });
    expect(decodeContext(wire).records.map((record) => record.contextId)).toEqual(["ctx_1"]);
  });

  it("rejects oversized arrays before dropping malformed records", () => {
    expect(() =>
      decodeContext({ version: 1, records: Array.from({ length: 201 }, () => ({})) }),
    ).toThrow();
  });

  it("drops undecodable records and keeps valid siblings", () => {
    const context = decodeContext({
      version: 1,
      records: [
        knownRecords.skill,
        { version: 1, kind: "image" },
        { ...knownRecords.terminal, contextId: "ctx_2" },
      ],
    });
    expect(context.records.map((record) => record.kind)).toEqual(["skill", "terminal"]);
  });

  it("rejects duplicate normalized context identities", () => {
    expect(() =>
      decodeContext({
        version: 1,
        records: [knownRecords.skill, { ...knownRecords.terminal, contextId: " ctx_1 " }],
      }),
    ).toThrow();
  });
});
