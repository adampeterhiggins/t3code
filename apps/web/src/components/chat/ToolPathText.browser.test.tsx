import "~/index.css";

import { RegistryContext } from "@effect/atom-react";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { describe, expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";

vi.mock(import("~/state/toolPaths"), async () => {
  const { Atom } = await import("effect/reactivity");
  const roots = Atom.make([]);
  return { toolPathRootsAtom: () => roots };
});

import { ToolPathText } from "./ToolPathText";
import { WorkLogRow } from "./WorkLog";

const environmentId = EnvironmentId.make("environment");

async function renderRow(text: string, relativePath: string, width: number) {
  const registry = AtomRegistry.make();
  const host = document.createElement("div");
  host.style.width = `${width}px`;
  const screen = await render(
    <RegistryContext.Provider value={registry}>
      <WorkLogRow
        label={
          <ToolPathText
            text={text}
            targets={[`/repo/${relativePath}`]}
            environmentId={environmentId}
            workspaceRoot="/repo"
            singleLine
          />
        }
      />
    </RegistryContext.Provider>,
    { container: host, router: false },
  );
  return {
    host,
    [Symbol.asyncDispose]: async () => {
      await screen[Symbol.asyncDispose]();
      registry.dispose();
    },
  };
}

function verbSpan(host: HTMLElement, text: string) {
  const span = [...host.querySelectorAll("span")].find((element) => element.textContent === text);
  expect(span, text).toBeInstanceOf(HTMLElement);
  return span!;
}

function pathButton(host: HTMLElement, filename: string) {
  const button = [...host.querySelectorAll("button")].find((element) =>
    element.textContent?.endsWith(`/${filename}`),
  );
  expect(button, filename).toBeInstanceOf(HTMLButtonElement);
  return button!;
}

/** Width of one slice of a label's own text, so a collapsed space measures as zero. */
function sliceWidth(element: HTMLElement, start: number, end: number) {
  const node = element.firstChild;
  expect(node).toBeInstanceOf(Text);
  const range = document.createRange();
  range.setStart(node!, start);
  range.setEnd(node!, end);
  return range.getBoundingClientRect().width;
}

describe("single-line tool paths", () => {
  it("keeps a space between the verb and the file, and before a trailing count", async () => {
    const relativePath = "src/index.css";
    await using row = await renderRow(`Read repo/${relativePath} +1 more`, relativePath, 640);
    const { host } = row;

    const verb = verbSpan(host, "Read ");
    const suffix = verbSpan(host, " +1 more");
    expect(sliceWidth(verb, 4, 5)).toBeGreaterThan(2);
    expect(sliceWidth(suffix, 0, 1)).toBeGreaterThan(2);
    expect(pathButton(host, "index.css").textContent).toBe(`repo/${relativePath}`);
  });

  it("keeps a long directory on one line and leaves the file name in view", async () => {
    const relativePath = "apps/web/src/components/chat/MessagesTimeline.tsx";
    await using rendered = await renderRow(`Read repo/${relativePath}`, relativePath, 280);
    const { host } = rendered;

    const row = host.firstElementChild;
    expect(row).toBeInstanceOf(HTMLElement);
    expect(row!.getBoundingClientRect().height).toBeLessThan(40);

    const button = pathButton(host, "MessagesTimeline.tsx");
    const filename = [...button.querySelectorAll("span")].find(
      (element) => element.textContent === "/MessagesTimeline.tsx",
    );
    expect(filename).toBeInstanceOf(HTMLElement);
    const fileBox = filename!.getBoundingClientRect();
    const hostBox = host.getBoundingClientRect();
    expect(fileBox.width).toBeGreaterThan(0);
    expect(fileBox.left).toBeGreaterThanOrEqual(hostBox.left - 1);
    expect(fileBox.right).toBeLessThanOrEqual(hostBox.right + 1);

    const directory = [...button.querySelectorAll("span")].find((element) =>
      element.textContent?.includes("apps/web"),
    );
    expect(directory).toBeInstanceOf(HTMLElement);
    expect(directory!.scrollWidth).toBeGreaterThan(directory!.clientWidth);
    expect(sliceWidth(verbSpan(host, "Read "), 4, 5)).toBeGreaterThan(2);
  });
});
