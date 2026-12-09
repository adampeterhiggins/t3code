import { page, userEvent } from "vite-plus/test/browser";
import {
  EnvironmentId,
  MessageId,
  ThreadId,
  ProjectId,
  ProviderInstanceId,
} from "@t3tools/contracts";

import { useImperativeHandle, useRef, useState, type ReactNode } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { type AssistantCitationSourceAnchor } from "~/lib/assistantTextSelection";
import "~/index.css";
import { act, render } from "../../../test/render";

const mocks = vi.hoisted(() => ({
  observeSource: vi.fn(),
  dispose: vi.fn(),
  threads: [] as unknown[],
  projects: [] as unknown[],
  transcribeCalls: 0,
  transcript: null as Promise<string> | null,
}));
vi.mock(import("~/state/entities"), async (importOriginal) => ({
  ...(await importOriginal()),
  useProjects: () => mocks.projects as never,
  useThreadShells: () => mocks.threads as never,
  useThreadShell: (ref) =>
    (ref
      ? mocks.threads.find((thread) => (thread as { id: string }).id === ref.threadId)
      : null) as never,
}));
const environment = vi.hoisted(() => ({
  environmentId: "environment",
  serverConfig: {
    environment: { capabilities: { voiceTranscription: true, cloudVoiceTranscription: false } },
  },
}));
const preparedConnection = vi.hoisted(() => ({
  environmentId: "environment",
  label: "environment",
}));
vi.mock(import("../../state/session"), async (importOriginal) => {
  // One Option, as the real atom-backed hook keeps: a fresh one each render reruns its effects.
  const prepared = Option.some(preparedConnection);
  return {
    ...(await importOriginal()),
    useEnvironmentScope: () => true,
    usePreparedConnection: ((environmentId: string | null) =>
      environmentId === preparedConnection.environmentId ? prepared : Option.none()) as never,
  };
});
vi.mock(import("../../state/environments"), async (importOriginal) => ({
  ...(await importOriginal()),
  useEnvironment: ((environmentId: string | null) =>
    environmentId === environment.environmentId ? environment : null) as never,
}));
vi.mock(import("../../speech/runEnvironmentSpeech"), () => ({
  runEnvironmentSpeech: Effect.runPromise as never,
}));
vi.mock(import("@t3tools/client-runtime/voice-input"), async (importOriginal) => ({
  ...(await importOriginal()),
  getEnvironmentSpeechStatus: (() =>
    Effect.succeed({
      supported: true,
      state: "ready",
      modelId: "test-model",
      model: "Test",
      size: 1,
      supportsStreaming: false,
      supportsTranslation: false,
      acceleration: "auto",
      benchmarkTier: "accelerated",
      modelUnloadTimeout: "min_15",
      gpuDevices: [],
    })) as never,
}));
vi.mock(import("../../speech/browserVoiceInput"), () => ({
  createAppleSpeechVoiceInputPlatform: vi.fn() as never,
  createBrowserVoiceInputPlatform: (() => ({
    recorder: {
      uri: "blob:recording",
      prepareToRecordAsync: async () => {},
      record() {},
      stop: async () => {},
    },
    transcriber: {
      prepare: async () => ({
        locale: "en",
        transcribe: async () => {
          mocks.transcribeCalls += 1;
          return mocks.transcript ?? "dictated comment";
        },
      }),
    },
    cancelRecording() {},
    deleteRecording() {},
  })) as never,
}));
vi.mock(import("./AssistantCitationSource"), async (importOriginal) => ({
  ...(await importOriginal()),
  observeAssistantCitationCommentSource: mocks.observeSource,
}));
vi.mock(import("@tanstack/react-router"), async (importOriginal) => ({
  ...(await importOriginal()),
  useNavigate: () => vi.fn(),
  Link: (({ children }: { children: ReactNode }) => <a>{children}</a>) as never,
}));

import { AssistantCitationChip } from "./AssistantCitationChip";
import {
  type AssistantCitationDestinations,
  type CitationCommentInputProps,
} from "./AssistantCitationCommentEditor";

const citation = {
  version: 1 as const,
  environmentId: EnvironmentId.make("environment"),
  threadId: ThreadId.make("thread"),
  messageId: MessageId.make("source"),
  text: "hello",
  start: 0,
  end: 5,
  prefix: "",
  suffix: "",
};

// The mocked source observer is shared, so every test starts by resetting it.
function setup() {
  mocks.observeSource.mockReset().mockReturnValue(mocks.dispose);
  mocks.dispose.mockClear();
  mocks.threads = [];
  mocks.projects = [];
  const source = document.createElement("p");
  source.textContent = "hello";
  document.body.append(source);
  const range = document.createRange();
  range.selectNodeContents(source);
  const sourceAnchor = { source, range, viewport: document.body } as AssistantCitationSourceAnchor;
  return { sourceAnchor, [Symbol.dispose]: () => source.remove() };
}

// The composer supplies its editor as the field; these tests drive the panel around it.
function CommentTextarea(props: CitationCommentInputProps) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useImperativeHandle(props.inputRef, () => ({ focus: () => ref.current?.focus() }));
  return (
    <textarea
      ref={ref}
      aria-label={props.ariaLabel}
      aria-invalid={props.invalid || undefined}
      value={props.value}
      onChange={(event) => props.onChange(event.currentTarget.value)}
      onKeyDown={(event) => {
        if (event.key === "Enter" && !event.shiftKey && props.onEnter(event.nativeEvent)) {
          event.preventDefault();
        }
      }}
    />
  );
}

function mount(
  sourceAnchor: AssistantCitationSourceAnchor | undefined,
  onSave: (comment: string) => boolean,
  onSaveAndSend?: (comment: string) => boolean,
  destinations?: AssistantCitationDestinations,
) {
  function Composer() {
    const [open, setOpen] = useState(true);
    return (
      <AssistantCitationChip
        citation={citation}
        composer
        commentEditor={{
          open,
          sourceAnchor,
          onOpenChange: setOpen,
          onSave,
          renderInput: (input) => <CommentTextarea {...input} />,
          ...(onSaveAndSend ? { onSaveAndSend } : {}),
          ...(destinations ? { destinations } : {}),
        }}
      />
    );
  }
  return render(
    <>
      <Composer />
      <button type="button">Outside</button>
    </>,
  );
}

const textarea = () =>
  document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Comment on selected text"]');

async function typeComment(value: string) {
  const input = textarea()!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
      input,
      value,
    );
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function removeSource() {
  const { onUnavailable } = mocks.observeSource.mock.lastCall![0];
  await act(async () => onUnavailable());
}

async function clickButton(label: string) {
  const button = [...document.querySelectorAll("button")].find(
    (element) => element.textContent?.trim() === label,
  );
  expect(button, `button ${label}`).toBeDefined();
  await act(async () => button!.click());
}

async function pressEnter(modifier = false) {
  await act(async () =>
    textarea()!.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", metaKey: modifier, bubbles: true }),
    ),
  );
}

describe("citation comment source disappearance", () => {
  it("keeps a draft open and unsaved when the cited row unmounts mid-typing", async () => {
    using source = setup();
    const onSave = vi.fn(() => true);
    await using _screen = await mount(source.sourceAnchor, onSave);
    await typeComment("if it's a good bug rep");
    await removeSource();

    expect(onSave).not.toHaveBeenCalled();
    expect(textarea()?.value).toBe("if it's a good bug rep");

    await typeComment("if it's a good bug report");
    await clickButton("Save");
    expect(onSave).toHaveBeenCalledExactlyOnceWith("if it's a good bug report");
  });
});

describe("citation comment Enter", () => {
  async function mountWithChoice(storedChoice: "send" | "save" | null) {
    localStorage.clear();
    if (storedChoice) {
      localStorage.setItem("t3code:citation-comment-submit:v1", JSON.stringify(storedChoice));
    }
    const source = setup();
    const onSave = vi.fn((_comment: string) => true);
    const onSaveAndSend = vi.fn((_comment: string) => true);
    const screen = await mount(source.sourceAnchor, onSave, onSaveAndSend);
    await typeComment("comment");
    return { source, screen, onSave, onSaveAndSend };
  }

  it("sends when the split button shows Send", async () => {
    const mounted = await mountWithChoice(null);
    using _source = mounted.source;
    await using _screen = mounted.screen;
    await pressEnter();
    expect(mounted.onSaveAndSend).toHaveBeenCalledWith("comment");
    expect(mounted.onSave).not.toHaveBeenCalled();
  });

  it("saves when the split button shows Save", async () => {
    const mounted = await mountWithChoice("save");
    using _source = mounted.source;
    await using _screen = mounted.screen;
    await pressEnter();
    expect(mounted.onSave).toHaveBeenCalledWith("comment");
    expect(mounted.onSaveAndSend).not.toHaveBeenCalled();
  });

  it("does the other choice with Command/Ctrl", async () => {
    const mounted = await mountWithChoice("save");
    using _source = mounted.source;
    await using _screen = mounted.screen;
    await pressEnter(true);
    expect(mounted.onSaveAndSend).toHaveBeenCalledWith("comment");
    expect(mounted.onSave).not.toHaveBeenCalled();
  });
});

const destinationDefaults = {
  environmentId: citation.environmentId,
  threadId: citation.threadId,
  projectId: ProjectId.make("current-project"),
  modelSelection: {
    instanceId: ProviderInstanceId.make("codex"),
    model: "gpt-5.4",
    options: [{ id: "reasoningEffort", value: "high" }],
  },
};

function project(id: string, title: string) {
  return {
    environmentId: citation.environmentId,
    id: ProjectId.make(id),
    title,
    workspaceRoot: `/repo/${id}`,
    faviconPath: null,
    projectIcon: { kind: "monogram", text: title[0], color: "blue" },
  };
}

async function clickItem(text: string) {
  const item = await vi.waitFor(() => {
    const match = [...document.querySelectorAll("[data-slot=command-item]")].find((element) =>
      element.textContent?.includes(text),
    );
    expect(match, `item ${text}`).toBeDefined();
    return match as HTMLElement;
  });
  await act(async () => item.click());
}

describe("citation comment destinations", () => {
  it("starts a new thread in the picked project with this thread's model", async () => {
    localStorage.clear();
    using source = setup();
    mocks.projects = [project("current-project", "t3code"), project("website", "website")];
    const onSubmit = vi.fn(() => true);
    await using _screen = await mount(
      source.sourceAnchor,
      vi.fn(() => true),
      vi.fn(() => true),
      {
        ...destinationDefaults,
        followUpBehavior: "queue",
        onSubmit,
      },
    );
    await typeComment("try it there");

    await act(async () =>
      document
        .querySelector<HTMLButtonElement>('button[aria-label="Send citation to: This thread"]')!
        .click(),
    );
    await clickItem("New thread");
    await clickItem("website");

    await expect
      .element(page.getByRole("button", { name: /^Send citation to: New thread in website with/ }))
      .toBeInTheDocument();
    await clickButton("Start thread");
    expect(onSubmit).toHaveBeenCalledWith(
      {
        kind: "new-thread",
        projectId: "website",
        modelSelection: destinationDefaults.modelSelection,
      },
      "send",
      "try it there",
    );
  });

  it("sends the quote to the chosen thread, queueing behind its running turn", async () => {
    localStorage.clear();
    using source = setup();
    mocks.threads = [
      {
        environmentId: citation.environmentId,
        id: ThreadId.make("target"),
        projectId: "project",
        title: "Fix WS reconnect backoff",
        runtime: { status: "running", activeRunId: "run" },
        archivedAt: null,
        hiddenAt: null,
        updatedAt: "2026-10-01T00:00:00.000Z",
      },
    ];
    const onSave = vi.fn(() => true);
    const onSaveAndSend = vi.fn(() => true);
    const onSubmit = vi.fn(() => true);
    await using _screen = await mount(source.sourceAnchor, onSave, onSaveAndSend, {
      ...destinationDefaults,
      followUpBehavior: "queue",
      onSubmit,
    });
    await typeComment("fix it there");

    const picker = document.querySelector<HTMLButtonElement>(
      'button[aria-label="Send citation to: This thread"]',
    );
    await act(async () => picker!.click());
    const target = await vi.waitFor(() => {
      const item = [...document.querySelectorAll("[data-slot=command-item]")].find((element) =>
        element.textContent?.includes("Fix WS reconnect backoff"),
      );
      expect(item).toBeDefined();
      return item as HTMLElement;
    });
    await act(async () => target.click());

    await clickButton("Add to queue");
    expect(onSubmit).toHaveBeenCalledWith(
      { kind: "thread", threadId: "target", title: "Fix WS reconnect backoff" },
      "send",
      "fix it there",
    );
    expect(onSaveAndSend).not.toHaveBeenCalled();
    expect(textarea()).toBeNull();
  });

  it("tabs through voice input to save a comment with Enter", async () => {
    using source = setup();
    const onSave = vi.fn(() => true);
    await using _screen = await mount(source.sourceAnchor, onSave);
    await vi.waitFor(() => expect(document.activeElement).toBe(textarea()));

    await userEvent.keyboard("agreed");
    await userEvent.keyboard("{Tab}");
    await expect.element(page.getByRole("button", { name: "Start voice input" })).toHaveFocus();
    await userEvent.keyboard("{Tab}");
    await expect.element(page.getByRole("button", { name: "Save", exact: true })).toHaveFocus();
    await userEvent.keyboard("{Enter}");

    expect(onSave).toHaveBeenCalledWith("agreed");
  });
});

describe("citation comment Enter shortcuts", () => {
  it("does not save on Alt+Enter or Ctrl+Alt+Enter", async () => {
    using source = setup();
    const onSave = vi.fn(() => true);
    await using _screen = await mount(source.sourceAnchor, onSave);
    await typeComment("draft");

    const press = (init: KeyboardEventInit) =>
      act(async () => {
        textarea()!.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, ...init }),
        );
      });
    await press({ altKey: true });
    await press({ altKey: true, ctrlKey: true });
    expect(onSave).not.toHaveBeenCalled();

    await press({});
    expect(onSave).toHaveBeenCalledExactlyOnceWith("draft");
  });
});

describe("citation comment discard confirmation", () => {
  const pressEscape = (target: Element) =>
    act(async () => {
      target.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      );
    });

  it("asks before Escape or Cancel discards a typed comment", async () => {
    using source = setup();
    const onSave = vi.fn(() => true);
    await using _screen = await mount(source.sourceAnchor, onSave);
    await typeComment("Check the second source");
    textarea()!.focus();
    textarea()!.setSelectionRange(2, 8);

    await pressEscape(textarea()!);
    expect(textarea()?.value).toBe("Check the second source");
    expect(document.activeElement?.textContent).toBe("Keep editing");

    await pressEscape(document.activeElement!);
    expect(document.activeElement).toBe(textarea());
    expect([textarea()!.selectionStart, textarea()!.selectionEnd]).toEqual([2, 8]);

    await clickButton("Cancel");
    await clickButton("Keep editing");
    expect(document.activeElement).toBe(textarea());

    await clickButton("Cancel");
    await clickButton("Discard");
    expect(textarea()).toBeNull();
    expect(onSave).not.toHaveBeenCalled();
  });
});
