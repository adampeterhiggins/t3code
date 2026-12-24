import type { WorkflowOpening } from "@t3tools/client-runtime/state/subagentRuntime";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ReactNode } from "react";
import { expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { getSyntaxHighlighterPromise } from "../../lib/syntaxHighlighting";

import { AppAtomRegistryProvider } from "../../rpc/atomRegistry";
import { MarkdownFindContext } from "./markdownFindContext";
import { useThreadFindHighlights } from "./threadFindHighlights";
import { WorkflowOpeningBlock } from "./WorkflowOpeningBlock";
import { act, render } from "../../../test/render";

vi.mock(import("../../state/server"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  const providers = Atom.make([]).pipe(Atom.keepAlive);
  const noConfig = Atom.make(null);
  return {
    ...actual,
    providersIgnoringCheckedAtAtom: (() => providers) as never,
    serverEnvironment: { ...actual.serverEnvironment, configValueAtom: (() => noConfig) as never },
  };
});
// Loading the real Shiki WASM and grammar can take seconds on a busy runner; the block only
// needs to hand its script to the markdown code block that highlights it.
vi.mock(import("../../lib/syntaxHighlighting"), async (original) => ({
  ...(await original()),
  getSyntaxHighlighterPromise: async () =>
    ({
      codeToHtml: (code: string) =>
        Object.assign(document.createElement("pre"), { textContent: code }).outerHTML,
    }) as never,
}));

const SHORT_SCRIPT =
  "export const meta = { name: 'repo-check' }\nagent('Run SCRIPTONLY with Bash')";
const LONG_SCRIPT = [
  "export const meta = { name: 'repo-check' }",
  ...Array.from({ length: 24 }, (_, index) => `const step${index} = await agent('Step ${index}')`),
  "return 'TAILONLY'",
].join("\n");

const opening = (script: string): WorkflowOpening => ({
  messageId: "message-script",
  script,
  name: "repo-check",
  description: "Two agents each inspect one file",
  driver: null,
  providerInstanceId: null,
  group: null,
});

function Find(props: { readonly container: HTMLElement | null; readonly query: string }) {
  useThreadFindHighlights({
    container: props.container,
    query: props.query,
    activeRowId: "opening",
    activeOccurrence: 0,
    navigationId: 0,
    onActiveRange: () => undefined,
  });
  return null;
}

function block(host: HTMLElement, script: string, query: string): ReactNode {
  return (
    <AppAtomRegistryProvider>
      <MarkdownFindContext value={query.length > 0}>
        <div data-timeline-row-id="opening">
          <WorkflowOpeningBlock
            opening={opening(script)}
            environmentId={EnvironmentId.make("environment-local")}
            ownerThreadId={ThreadId.make("thread-workflow")}
            onOpenThread={() => undefined}
          />
        </div>
      </MarkdownFindContext>
      <Find container={host} query={query} />
    </AppAtomRegistryProvider>
  );
}

async function renderBlock(script: string, query = "") {
  const host = document.createElement("div");
  host.style.width = "720px";
  const screen = await render(block(host, script, query), { container: host, router: false });
  return {
    host,
    rerender: (nextScript: string, nextQuery: string) =>
      screen.rerender(block(host, nextScript, nextQuery)),
    [Symbol.asyncDispose]: async () => {
      await screen[Symbol.asyncDispose]();
      CSS.highlights.clear();
    },
  };
}

const foldToggle = (host: HTMLElement) =>
  [...host.querySelectorAll("button")].find((button) =>
    /Show full script|Show less/.test(button.textContent ?? ""),
  );

it("shows a short script as highlighted code with nothing to open", async () => {
  await using screen = await renderBlock(SHORT_SCRIPT);
  const { host } = screen;
  await act(async () => {
    await getSyntaxHighlighterPromise("javascript");
  });
  expect(host.querySelector('[data-language="javascript"]')?.textContent).toContain("SCRIPTONLY");
  await vi.waitFor(() => expect(host.querySelector(".chat-markdown-shiki")).not.toBeNull());
  expect(foldToggle(host)).toBeUndefined();
});

it("folds a long script until it is opened", async () => {
  await using screen = await renderBlock(LONG_SCRIPT);
  const { host } = screen;
  await vi.waitFor(() => expect(foldToggle(host)?.getAttribute("aria-expanded")).toBe("false"));
  expect(host.querySelector("[data-thread-find-fold]")).not.toBeNull();
  await act(async () => foldToggle(host)?.click());
  expect(foldToggle(host)?.getAttribute("aria-expanded")).toBe("true");
  expect(host.querySelector("[data-thread-find-fold]")).toBeNull();
});

it("finds the workflow's name and opens a folded script on a match below the fold", async () => {
  await using screen = await renderBlock(LONG_SCRIPT, "repo-check");
  const { host } = screen;
  await vi.waitFor(() => {
    expect(CSS.highlights.get("t3-thread-find-active")?.size).toBe(1);
    expect(foldToggle(host)?.getAttribute("aria-expanded")).toBe("false");
  });

  await screen.rerender(LONG_SCRIPT, "TAILONLY");
  await vi.waitFor(() => {
    expect(CSS.highlights.get("t3-thread-find-active")?.size).toBe(1);
    expect(foldToggle(host)?.getAttribute("aria-expanded")).toBe("true");
  });
});
