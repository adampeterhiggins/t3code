import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import {
  filterTerminalContextsWithText,
  formatTerminalContextLabel,
  formatTerminalContextReference,
  isTerminalContextExpired,
  keepTerminalContextStyledText,
  type TerminalContextDraft,
  terminalTextColumns,
} from "./terminalContext";

function makeContext(overrides?: Partial<TerminalContextDraft>): TerminalContextDraft {
  return {
    id: "context-1",
    threadId: ThreadId.make("thread-1"),
    terminalId: "default",
    terminalLabel: "Terminal 1",
    lineStart: 12,
    lineEnd: 13,
    text: "git status\nOn branch main",
    createdAt: "2026-03-13T12:00:00.000Z",
    ...overrides,
  };
}

describe("terminalContext", () => {
  it("formats terminal labels with line ranges", () => {
    expect(formatTerminalContextLabel(makeContext())).toBe("Terminal 1 lines 12-13");
    expect(
      formatTerminalContextLabel(
        makeContext({
          lineStart: 9,
          lineEnd: 9,
        }),
      ),
    ).toBe("Terminal 1 line 9");
  });

  it("formats a terminal context as a canonical reference link", () => {
    expect(formatTerminalContextReference(makeContext())).toBe(
      "[Terminal 1 lines 12-13](t3-context://v1/terminal/terminal_context-1)",
    );
  });

  it("marks contexts without snapshot text as expired and filters them from sendable contexts", () => {
    const liveContext = makeContext();
    const expiredContext = makeContext({
      id: "context-2",
      text: "",
    });

    expect(isTerminalContextExpired(liveContext)).toBe(false);
    expect(isTerminalContextExpired(expiredContext)).toBe(true);
    expect(filterTerminalContextsWithText([expiredContext, liveContext])).toEqual([liveContext]);
  });
});

describe("keepTerminalContextStyledText", () => {
  it("keeps only text and SGR, dropping terminal state like the OSC 4 palette", () => {
    expect(
      keepTerminalContextStyledText("\x1b]4;0;rgb:1d/1f/21\x1b\\\n\x1b[31merror\x1b[0m\n"),
    ).toBe("\x1b[31merror\x1b[0m");
  });

  it("drops a styled copy with no styles or one past the record bound", () => {
    expect(keepTerminalContextStyledText("\x1b]4;0;rgb:1d/1f/21\x07plain")).toBeUndefined();
    expect(keepTerminalContextStyledText(`\x1b[31m${"x".repeat(200_000)}`)).toBeUndefined();
  });
});

describe("terminalTextColumns", () => {
  it("counts one cell for ASCII, box drawing, and Nerd Font prompt glyphs", () => {
    expect(terminalTextColumns("ls -la")).toBe(6);
    expect(terminalTextColumns("\ue0b0 main \ue0b1")).toBe(8);
    expect(terminalTextColumns("└── src")).toBe(7);
  });

  it("counts two cells for wide characters so the grid never wraps them", () => {
    expect(terminalTextColumns("日本")).toBe(4);
    expect(terminalTextColumns("ok 🎉")).toBe(5);
  });
});
