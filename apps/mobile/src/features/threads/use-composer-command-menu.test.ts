import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import {
  EnvironmentId,
  NodeId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  type OrchestrationV2Subagent,
  type ServerProvider,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

vi.mock("react-native", () => ({ Alert: { alert: vi.fn() } }));

vi.mock("../../state/google", () => ({ googleEnvironment: { getFile: Symbol("getGoogleFile") } }));
vi.mock("../../state/entities", () => ({ useEnvironmentServerConfig: () => null }));
vi.mock("../../state/query", () => ({
  useEnvironmentQuery: () => ({ data: null, error: null, isPending: false }),
}));
vi.mock("../../state/queries", () => ({
  useThreadSearch: () => ({ threads: [], isPending: false }),
  useDebouncedValue: (value: string) => value,
  useComposerPathSearch: () => ({ entries: [], isPending: false }),
  useComposerPullRequestSearch: () => ({ entries: [], isPending: false, error: null }),
}));
vi.mock("../../state/use-composer-drafts", () => ({
  getComposerDraftSnapshot: vi.fn(),
  useComposerDraft: () => ({ text: "", attachments: [] }),
  setComposerDraftContext: vi.fn(),
  useComposerDraftSelection: vi.fn(),
}));
vi.mock("../../state/threads", () => ({
  useEnvironmentThread: () => ({ data: { _tag: "None" } }),
}));
vi.mock("../../lib/uuid", () => ({ uuidv4: () => "context-id" }));
vi.mock("../../state/server", () => ({
  serverEnvironment: {
    providersValueAtom: vi.fn(),
    refreshProviders: Symbol("refreshProviders"),
  },
}));

import { getComposerDraftSnapshot, setComposerDraftContext } from "../../state/use-composer-drafts";
import type { ModelOption } from "../../lib/modelOptions";
import {
  buildComposerModelItems,
  useComposerCommandMenu,
  buildComposerSlashCommandItems,
  detectComposerMenuTrigger,
  resolveComposerCommandSelection,
  resolveComposerMenuSelection,
} from "./use-composer-command-menu";

describe("detectComposerMenuTrigger", () => {
  it.each([
    { text: "`see #4 more`", cursor: 7, suppressed: true },
    { text: "see #4 more", cursor: 6, suppressed: false },
    { text: "`see` #4 more", cursor: 8, suppressed: false },
    { text: "```c\n#4", cursor: 7, suppressed: true },
    { text: "- ```c\n  #4\n\nsee #4", cursor: 11, suppressed: true },
    { text: "- ```c\n  #4\n\nsee #4", cursor: 19, suppressed: false },
  ])("suppresses triggers inside code in $text", ({ text, cursor, suppressed }) => {
    const trigger = detectComposerMenuTrigger(text, cursor);
    expect(trigger === null).toBe(suppressed);
    if (!suppressed) expect(trigger).toMatchObject({ kind: "pull-request", query: "4" });
  });
});

describe("resolveComposerMenuSelection", () => {
  it("prefers the caret an insertion placed in the current draft text", () => {
    expect(
      resolveComposerMenuSelection({
        draftMessage: "hello @chip ",
        ownerKey: "draft-a",
        inserted: { start: 12, end: 12 },
        local: { ownerKey: "draft-a", start: 2, end: 2 },
      }),
    ).toEqual({ start: 12, end: 12 });
  });

  it("clamps the composer's own caret when the draft shrinks", () => {
    expect(
      resolveComposerMenuSelection({
        draftMessage: "hi",
        ownerKey: "draft-a",
        inserted: null,
        local: { ownerKey: "draft-a", start: 5, end: 9 },
      }),
    ).toEqual({ start: 2, end: 2 });
  });

  it("starts at the end of the draft after switching owners", () => {
    expect(
      resolveComposerMenuSelection({
        draftMessage: "other draft",
        ownerKey: "draft-b",
        inserted: null,
        local: { ownerKey: "draft-a", start: 1, end: 1 },
      }),
    ).toEqual({ start: 11, end: 11 });
  });
});

describe("mobile slash commands", () => {
  const antigravity = {
    driver: ProviderDriverKind.make("antigravity"),
    showInteractionModeToggle: false,
    slashCommands: [{ name: "plan", description: "Plan with Antigravity" }],
  };

  it.each([false, true])(
    "keeps native /plan with legacy mode enabled=%s",
    (allowInteractionMode) => {
      const items = buildComposerSlashCommandItems({
        query: "pl",
        atMessageStart: true,
        hasThread: true,
        allowInteractionMode,
        selectedProviderStatus: antigravity,
      });

      expect(items).toHaveLength(1);
      expect(items[0]?.type).toBe("provider-slash-command");
      const item = items[0];
      if (!item) throw new Error("Expected the native plan command");
      expect(
        resolveComposerCommandSelection({
          draftMessage: "/pl",
          trigger: { rangeStart: 0, rangeEnd: 3 },
          item,
          allowInteractionMode,
        }),
      ).toEqual({ text: "/plan ", cursor: 6, interactionMode: null });
    },
  );

  it("offers T3's /clear in place of the provider's, only at the message start", () => {
    const claude = {
      driver: ProviderDriverKind.make("claudeAgent"),
      slashCommands: [{ name: "clear", description: "Clear conversation history" }],
    };
    const build = (offersFreshSession: boolean, atMessageStart = true) =>
      buildComposerSlashCommandItems({
        query: "cle",
        atMessageStart,
        hasThread: true,
        allowInteractionMode: true,
        offersFreshSession,
        selectedProviderStatus: claude,
      }).map((item) => item.id);
    expect(build(true)).toEqual(["cmd:clear"]);
    expect(build(false)).toEqual(["pcmd:clear"]);
    expect(build(true, false)).toEqual([]);
  });

  it("still applies the T3 plan command for supported providers", () => {
    const items = buildComposerSlashCommandItems({
      query: "plan",
      atMessageStart: true,
      hasThread: true,
      allowInteractionMode: true,
      selectedProviderStatus: {
        driver: ProviderDriverKind.make("codex"),
        slashCommands: [],
      },
    });
    const item = items[0];
    if (!item) throw new Error("Expected the T3 plan command");
    expect(
      resolveComposerCommandSelection({
        draftMessage: "/plan",
        trigger: { rangeStart: 0, rangeEnd: 5 },
        item,
        allowInteractionMode: true,
      }),
    ).toEqual({ text: "", cursor: 0, interactionMode: "plan" });

    expect(
      resolveComposerCommandSelection({
        draftMessage: "/plan",
        trigger: { rangeStart: 0, rangeEnd: 5 },
        item,
        allowInteractionMode: false,
      }),
    ).toEqual({ text: "/plan ", cursor: 6, interactionMode: null });
  });
});

describe("mobile model mentions", () => {
  const provider = (
    instanceId: string,
    overrides: Partial<ServerProvider> = {},
  ): ServerProvider => ({
    instanceId: ProviderInstanceId.make(instanceId),
    driver: ProviderDriverKind.make("codex"),
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-01-01T00:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
    ...overrides,
  });
  const option = (key: string, overrides: Partial<ModelOption> = {}): ModelOption => {
    const [instanceId = "", model = ""] = key.split(":");
    return {
      key,
      label: "GPT-6.1",
      subtitle: "",
      providerKey: instanceId,
      providerLabel: "Traex",
      providerDriver: "codex",
      isDefault: false,
      isLegacy: false,
      capabilities: null,
      selection: { instanceId: ProviderInstanceId.make(instanceId), model },
      ...overrides,
    };
  };

  it("offers current, visible models labelled with their provider", () => {
    const items = buildComposerModelItems(
      [
        option("traex:gpt-6.1"),
        option("opencode:traex/gpt-6.1", {
          subtitle: "Traex",
          providerLabel: "OpenCode",
          providerDriver: "opencode",
        }),
        option("hidden:gpt-6.1", { isHidden: true }),
        option("gone:gpt-6.1", { isUnavailable: true }),
        option("old:gpt-5", { label: "GPT-5", isLegacy: true }),
      ],
      "gpt",
      ["traex", "opencode", "hidden", "gone", "old"].map((id) => provider(id)),
    );
    expect(items.map((item) => [item.id, item.description]).toSorted()).toEqual([
      ["model:opencode:traex/gpt-6.1", "OpenCode · Traex"],
      ["model:traex:gpt-6.1", "Traex"],
    ]);
  });

  it.each([
    ["missing", []],
    ["not installed", [provider("traex", { installed: false })]],
    ["signed out", [provider("traex", { auth: { status: "unauthenticated" } })]],
    ["not ready", [provider("traex", { status: "error" })]],
    ["unavailable", [provider("traex", { availability: "unavailable" })]],
  ] as const)("does not suggest a preserved selection whose provider is %s", (_, providers) => {
    expect(buildComposerModelItems([option("traex:gpt-6.1")], "gpt", providers)).toEqual([]);
  });
});

describe("@ menu agents", () => {
  let root: Root;
  const environmentId = EnvironmentId.make("test-environment");
  const threadId = ThreadId.make("parent");
  const subagent = (id: string, title: string): OrchestrationV2Subagent =>
    ({
      id: NodeId.make(id),
      threadId,
      runId: null,
      parentNodeId: NodeId.make("root"),
      origin: "provider_native",
      createdBy: "provider",
      driver: "claudeAgent",
      providerInstanceId: ProviderInstanceId.make("claude"),
      providerThreadId: null,
      childThreadId: null,
      nativeTaskRef: null,
      prompt: `Do ${id}`,
      title,
      model: "claude-haiku",
      status: "running",
      result: null,
      startedAt: DateTime.makeUnsafe(`2026-10-05T10:00:0${id.length}Z`),
      completedAt: null,
      updatedAt: DateTime.makeUnsafe("2026-10-05T10:00:00Z"),
    }) as unknown as OrchestrationV2Subagent;
  const subagents = [subagent("a", "Explore auth"), subagent("bb", "Explore auth")];
  const probe: { menu?: ReturnType<typeof useComposerCommandMenu> } = {};
  const onChangeDraftMessage = vi.fn();

  const capture = (menu: ReturnType<typeof useComposerCommandMenu>) => {
    probe.menu = menu;
  };

  function Probe({ draftMessage }: { draftMessage: string }) {
    const menu = useComposerCommandMenu({
      draftMessage,
      ownerKey: "owner",
      environmentId,
      currentThreadId: threadId,
      threadSubagents: subagents,
      projectCwd: null,
      selectedProviderStatus: null,
      hasThread: true,
      hasCompactableConversation: false,
      onChangeDraftMessage,
      onOpenModelPicker: vi.fn(),
    });
    capture(menu);
    return null;
  }

  beforeEach(() => {
    vi.mocked(getComposerDraftSnapshot).mockReturnValue({ text: "", attachments: [] });
    vi.mocked(setComposerDraftContext).mockReset();
    onChangeDraftMessage.mockReset();
    const document = { nodeType: 9, addEventListener() {}, removeEventListener() {} };
    const container = {
      nodeType: 1,
      tagName: "DIV",
      namespaceURI: "http://www.w3.org/1999/xhtml",
      ownerDocument: document,
      addEventListener() {},
      removeEventListener() {},
    };
    vi.stubGlobal("document", document);
    vi.stubGlobal("window", { document, HTMLIFrameElement: EventTarget });
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    root = createRoot(container as unknown as HTMLElement);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    vi.unstubAllGlobals();
  });

  it("opens on Files unless the query starts a handle", async () => {
    await act(async () => {
      root.render(createElement(Probe, { draftMessage: "see @src" }));
    });
    expect(probe.menu!.pathTab?.active).toBe("files");
    await act(async () => {
      probe.menu!.pathTab?.onChange("agents");
    });
    expect(probe.menu!.pathTab?.active).toBe("agents");
    expect(probe.menu!.items).toEqual([]);

    await act(async () => {
      root.render(createElement(Probe, { draftMessage: "@explore" }));
    });
    expect(probe.menu!.pathTab?.active).toBe("agents");
    expect(probe.menu!.items.map((item) => item.label)).toEqual([
      "@explore-auth",
      "@explore-auth-2",
    ]);
  });

  it("inserts the picked agent as a chip", async () => {
    await act(async () => {
      root.render(createElement(Probe, { draftMessage: "ask @explore-auth-2" }));
    });
    const item = probe.menu!.items[0]!;
    await act(async () => {
      probe.menu!.onSelect(item);
    });
    const record = vi.mocked(setComposerDraftContext).mock.calls[0]?.[1]?.records[0];
    expect(record).toMatchObject({
      kind: "subagent",
      handle: "explore-auth-2",
      subagentId: "bb",
      ownerThreadId: threadId,
      status: "running",
    });
    expect(onChangeDraftMessage).toHaveBeenCalledWith(expect.stringMatching(/^ask \S+ $/));
  });
});
