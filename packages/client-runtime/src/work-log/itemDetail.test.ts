import {
  CheckpointId,
  CheckpointScopeId,
  NodeId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  fileReadExcerpt,
  isJsonToolText,
  fileChangeDiffWithheld,
  fileChangePreviewText,
  toolArgumentLanguage,
  toolCallLines,
  toolReadRangeLabel,
  turnItemHasDetail,
  turnItemNeedsDetailFetch,
  turnItemOutputImages,
  turnItemOutputText,
  turnItemReadFile,
} from "./itemDetail.ts";

function fileChange(
  fields: Partial<Extract<OrchestrationV2TurnItem, { readonly type: "file_change" }>>,
): OrchestrationV2TurnItem {
  const at = DateTime.makeUnsafe("2026-10-05T10:00:00.000Z");
  return {
    id: TurnItemId.make("edit"),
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
    type: "file_change",
    fileName: "src/a.ts",
    ...fields,
  };
}

describe("file change previews", () => {
  it("knows when the timeline left a successful edit's diff out", () => {
    expect(fileChangeDiffWithheld(fileChange({}))).toBe(true);
    expect(fileChangeDiffWithheld(fileChange({ oldStr: "a", newStr: "b" }))).toBe(false);
    expect(fileChangeDiffWithheld(fileChange({ status: "failed" }))).toBe(false);
  });

  it("renders a bounded unified diff with line counts", () => {
    const preview = fileChangePreviewText(
      fileChange({ oldStr: "const a = 1;\n", newStr: "const a = 2;\nconst b = 3;\n" }),
    );
    expect(preview).toContain("+2, −1 lines");
    expect(preview).toContain("Diff\n");
    expect(preview).toContain("+const b = 3;");
  });

  it("leaves the file path out of the preview, since the row already names the file", () => {
    const preview = fileChangePreviewText(
      fileChange({
        fileName: "/repo/tests/integration/repositories/test_catalogue.py",
        diffStr: "@@ -1 +1 @@\n-a\n+b\n",
        additions: 1,
        deletions: 0,
      }),
    );
    expect(preview?.split("\n\n")[0]).not.toBe(
      "/repo/tests/integration/repositories/test_catalogue.py",
    );
    expect(preview).toContain("Diff\n");
    expect(preview).toContain("+1, −0 lines");
  });

  it("prefers the provider's line counts and stays empty without a diff or for a failure", () => {
    expect(
      fileChangePreviewText(
        fileChange({ diffStr: "@@ -1 +1 @@\n-a\n+b\n", additions: 4, deletions: 2 }),
      ),
    ).toContain("+4, −2 lines");
    expect(fileChangePreviewText(fileChange({}))).toBeNull();
    expect(
      fileChangePreviewText(fileChange({ status: "failed", diffStr: "String not found" })),
    ).toBeNull();
  });
});

describe("toolReadRangeLabel", () => {
  it("names the lines a read covered", () => {
    expect(toolReadRangeLabel({ file_path: "a.ts", offset: 10, limit: 40 })).toBe("Lines 10–49");
    expect(toolReadRangeLabel({ path: "a.ts", start_line: 3, end_line: 9 })).toBe("Lines 3–9");
    expect(toolReadRangeLabel({ file_path: "a.ts", offset: 12 })).toBe("From line 12");
    expect(toolReadRangeLabel({ file_path: "a.ts", limit: 5 })).toBe("First 5 lines");
    expect(toolReadRangeLabel({ file_path: "a.ts" })).toBeNull();
    expect(toolReadRangeLabel("a.ts")).toBeNull();
  });
});

const screenshot = {
  id: TurnItemId.make("tool-screenshot"),
  type: "dynamic_tool" as const,
  threadId: ThreadId.make("thread-1"),
  runId: null,
  nodeId: null,
  providerThreadId: null,
  providerTurnId: null,
  nativeItemRef: null,
  parentItemId: null,
  ordinal: 1,
  status: "completed" as const,
  title: null,
  toolName: "mcp__t3-code__device_screenshot",
  input: { deviceId: "phone" },
  output: {
    content: [
      { type: "text", text: "Captured the home screen." },
      { type: "image", mimeType: "image/png" },
    ],
  },
  startedAt: DateTime.makeUnsafe("2026-10-05T00:00:00.000Z"),
  completedAt: DateTime.makeUnsafe("2026-10-05T00:00:01.000Z"),
  updatedAt: DateTime.makeUnsafe("2026-10-05T00:00:01.000Z"),
};

describe("tool output images", () => {
  it("shows a screenshot as an image asset, not as text", () => {
    expect(turnItemOutputImages(screenshot)).toEqual([
      {
        _tag: "tool-output-image",
        threadId: screenshot.threadId,
        itemId: screenshot.id,
        index: 0,
      },
    ]);
    expect(turnItemOutputText(screenshot)).toBe("Captured the home screen.");
    expect(
      turnItemOutputText({ ...screenshot, output: { content: [screenshot.output.content[1]] } }),
    ).toBeNull();
  });

  it("keeps a placeholder for images it cannot show", () => {
    const output = { content: [{ type: "image", mimeType: "image/svg+xml" }] };
    expect(turnItemOutputImages({ ...screenshot, output })).toEqual([]);
    expect(turnItemOutputText({ ...screenshot, output })).toBe("[image]");
  });

  it("omits Claude Read's image placeholder when the file has a preview", () => {
    const output = {
      type: "image",
      file: { filePath: "/tmp/blk.png", type: "image/png", sizeBytes: 1024 },
    };
    const item = { ...screenshot, toolName: "Read", viewedImagePath: "/tmp/blk.png", output };

    expect(turnItemOutputImages(item)).toEqual([]);
    expect(turnItemOutputText(item)).toBeNull();
    expect(turnItemOutputText({ ...item, viewedImagePath: undefined })).toBe("[image]");
  });

  it("keeps accompanying text and literal image markers when the file has a preview", () => {
    const output = {
      content: [
        { type: "text", text: "Read /tmp/blk.png. Literal marker: [image]" },
        screenshot.output.content[1],
      ],
    };
    expect(turnItemOutputText({ ...screenshot, viewedImagePath: "/tmp/blk.png", output })).toBe(
      "Read /tmp/blk.png. Literal marker: [image]",
    );
  });

  it("keeps placeholders for unserved images in a list despite a file preview", () => {
    const blocks = [
      { type: "text", text: "Read /tmp/blk.png." },
      { type: "image", file: { type: "image/png", sizeBytes: 1024 } },
      screenshot.output.content[1],
      { type: "image", mimeType: "image/svg+xml" },
    ];
    for (const output of [blocks, { content: blocks }, { content: blocks, isError: false }]) {
      const item = { ...screenshot, viewedImagePath: "/tmp/blk.png", output };
      expect(turnItemOutputText(item)).toBe("Read /tmp/blk.png.\n[image]\n[image]");
      expect(turnItemOutputImages(item)).toHaveLength(1);
    }
  });
});

describe("JSON text results", () => {
  const textResult = (text: string) => ({
    ...screenshot,
    output: { content: [{ type: "text", text }] },
  });

  it("shows a lone text field as its text, not an escaped string", () => {
    expect(turnItemOutputText(textResult(JSON.stringify({ fileContent: "# Notes\n\nBody" })))).toBe(
      "# Notes\n\nBody",
    );
  });

  it("indents any other document", () => {
    expect(turnItemOutputText(textResult('{"id":"a","name":"b"}'))).toBe(
      '{\n  "id": "a",\n  "name": "b"\n}',
    );
  });

  it("reads a text-shaped document as its text", () => {
    const slack = JSON.stringify({ messages: "From: Matt\nHello", pagination_info: "No more." });
    expect(turnItemOutputText(textResult(slack))).toBe(
      "From: Matt\nHello\n\npagination_info: No more.",
    );
  });

  it("drops server metadata, so a result of only metadata shows nothing", () => {
    const notion = { _meta: { "io.modelcontextprotocol/serverInfo": { name: "Notion MCP" } } };
    expect(turnItemOutputText({ ...screenshot, output: notion })).toBeNull();
    const icon = { toolIcon: { _tag: "website", pageUrl: "http://localhost:7440" } };
    expect(turnItemOutputText(textResult(JSON.stringify(icon)))).toBeNull();
    expect(turnItemOutputText(textResult(JSON.stringify({ ...icon, value: 3 })))).toBe(
      '{\n  "value": 3\n}',
    );
  });

  it("reads Cursor's nested text blocks", () => {
    const output = { content: [{ text: { text: "Linked." } }], isError: false };
    expect(turnItemOutputText({ ...screenshot, output })).toBe("Linked.");
  });
});

describe("toolCallLines", () => {
  it("shows a Cursor MCP call's own arguments, not its envelope", () => {
    const args = { providerIdentifier: "t3-code", toolName: "t3_thread_read", args: { limit: 5 } };
    expect(toolCallLines({ args }).args).toEqual([{ key: "limit", text: "5", inlineJson: true }]);
  });
});

describe("file reads", () => {
  const read = (toolName: string, input: unknown, output: unknown) => ({
    ...screenshot,
    toolName,
    input,
    output,
  });

  it("shows the file, not the JSON a provider reported it in", () => {
    const claude = read(
      "Read",
      { file_path: "/repo/a.ts", offset: 40, limit: 2 },
      {
        type: "text",
        file: { filePath: "/repo/a.ts", content: "const a = 1;\nconst b = 2;\n", startLine: 40 },
      },
    );
    expect(turnItemReadFile(claude)).toEqual({
      path: "/repo/a.ts",
      text: "const a = 1;\nconst b = 2;",
      startLine: 40,
    });
    expect(turnItemOutputText(claude)).toBe("const a = 1;\nconst b = 2;");

    const cursor = read(
      "Read",
      { path: "/repo/README.md" },
      { content: "# Title\n\nBody", totalLines: 3, fileSize: 15 },
    );
    expect(turnItemReadFile(cursor)).toEqual({
      path: "/repo/README.md",
      text: "# Title\n\nBody",
      startLine: 1,
    });
  });

  it("strips the line numbers and wrappers providers add to text results", () => {
    expect(
      turnItemReadFile(read("Read", { file_path: "a.ts" }, "    12\tfoo\n    13\t\n    14\tbar\n")),
    ).toEqual({ path: "a.ts", text: "foo\n\nbar", startLine: 12 });
    const opencode = [
      "<path>/repo/a.ts</path>",
      "<type>file</type>",
      "<content>",
      "1: foo",
      "2: ",
      "3: bar",
      "",
      "(End of file - total 3 lines)",
      "</content>",
    ].join("\n");
    expect(turnItemReadFile(read("read", { filePath: "/repo/a.ts" }, opencode))).toEqual({
      path: "/repo/a.ts",
      text: "foo\n\nbar",
      startLine: 1,
    });
    expect(
      turnItemReadFile(
        read("read", { filePath: "a.ts" }, "<file>\n00007| foo\n00008| bar\n</file>"),
      ),
    ).toMatchObject({ text: "foo\nbar", startLine: 7 });
  });

  it("keeps text that only looks numbered in places", () => {
    const text = "2024: a year\nnot numbered";
    expect(turnItemReadFile(read("read", { path: "notes.md", offset: 5 }, text))).toEqual({
      path: "notes.md",
      text,
      startLine: 5,
    });
  });

  it("leaves other tools, image reads and withheld output alone", () => {
    expect(turnItemReadFile(screenshot)).toBeNull();
    expect(
      turnItemReadFile(read("Read", { file_path: "a.png" }, { type: "image", file: {} })),
    ).toBeNull();
    expect(
      turnItemReadFile({ ...read("Read", { file_path: "a.ts" }, undefined), outputOmitted: true }),
    ).toBeNull();
  });
});

describe("isJsonToolText", () => {
  it.each([
    ['{"screenshot":{"mimeType":"image/png"}}', true],
    ['{"count":1}\n\nFinished.', false],
    ['\n{"a":1}\n{"b":2}', true],
    ['-1\n\n"done"', true],
    ["src/a.ts(1,2): error TS2304\n\nFound 1 error.", false],
  ] as const)("classifies %j as JSON: %s", (text, expected) => {
    expect(isJsonToolText(text)).toBe(expected);
  });
});

it("highlights JSON scalars inline and keeps structured JSON in blocks", () => {
  const { args } = toolCallLines({
    args: {
      limit: 100,
      includeSubagents: true,
      dryRun: false,
      cursor: null,
      query: "100",
      label: "",
      options: { dryRun: false },
      paths: ["README.md"],
    },
  });
  expect(
    args?.map((arg) => [arg.key, arg.text, arg.inlineJson, toolArgumentLanguage(arg)]),
  ).toEqual([
    ["limit", "100", true, "json"],
    ["includeSubagents", "true", true, "json"],
    ["dryRun", "false", true, "json"],
    ["cursor", "null", true, "json"],
    ["query", "100", false, null],
    ["label", '""', false, null],
    ["options", '{"dryRun":false}', false, "json"],
    ["paths", '["README.md"]', false, "json"],
  ]);
});

function toolItem(output: unknown): Extract<OrchestrationV2TurnItem, { type: "dynamic_tool" }> {
  return {
    id: TurnItemId.make("images"),
    threadId: ThreadId.make("thread"),
    runId: null,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 1,
    status: "completed",
    title: null,
    startedAt: null,
    completedAt: null,
    updatedAt: DateTime.makeUnsafe("2026-10-01T00:00:00Z"),
    type: "dynamic_tool",
    toolName: "screenshots",
    input: {},
    output,
  };
}

describe("fileReadExcerpt", () => {
  const path = "/repo/src/main.ts";
  const excerpt = { path, startLine: 21, lines: ["  const rows = [", "", "\t];"] };

  it.each([
    {
      output: {
        type: "text",
        file: { filePath: path, startLine: 21, numLines: 3, content: "  const rows = [\n\n\t];\n" },
      },
    },
    { output: "   21\t  const rows = [\n   22\t\n   23\t\t];" },
    {
      output: [
        {
          type: "text",
          text: `Read file ${path}, lines 21-23\r\n21:   const rows = [\r\n22:\r\n23: \t];`,
        },
      ],
    },
  ])("keeps the original indentation, blank lines, and offset in %j", ({ output }) => {
    const item = { ...toolItem(output), toolName: "Read", input: { file_path: path } };
    expect(fileReadExcerpt(item)).toEqual(excerpt);
  });

  const body = "  const rows = [\n\n\t];";
  it.each([
    { name: "Cursor SDK", output: { content: body + "\n", totalLines: 4, fileSize: 22 } },
    {
      name: "Claude structured",
      output: {
        type: "text",
        file: { filePath: path, content: body, startLine: 1, numLines: 3, totalLines: 3 },
      },
    },
    {
      name: "Antigravity's child projection",
      output: "1:   const rows = [\n2:\n3: \t];",
      input: { Path: path, path },
    },
    { name: "Pi plain text", output: body },
    {
      name: "Kiro's ACP file envelope",
      output: {
        message:
          '<file name="' +
          path +
          '" language="typescript" >\n<content>\n' +
          body +
          "\n</content>\n</file>",
      },
    },
    { name: "Muse tool output", output: body, toolName: "read_file" },
    {
      name: "fx numbered ACP text",
      output: [
        {
          type: "content",
          content: {
            type: "text",
            text:
              "<path>" + path + "</path>\n<content>\n1\t  const rows = [\n2\t\n3\t\t];\n</content>",
          },
        },
      ],
    },
    { name: "generic ACP raw output", output: { content: body } },
    {
      name: "OpenCode 2",
      output: [
        {
          type: "text",
          text: "Read file " + path + ", lines 1-3\n1:   const rows = [\n2:\n3: \t];",
        },
      ],
    },
  ])("shows a whole $name read without line numbers", ({ output, input, toolName }) => {
    expect(
      fileReadExcerpt({
        ...toolItem(output),
        toolName: toolName ?? "Read",
        input: input ?? { path },
      }),
    ).toEqual({ path, startLine: null, lines: excerpt.lines });
  });

  const openCodeRef = {
    driver: ProviderDriverKind.make("opencode"),
    nativeId: "read",
    strength: "strong",
  } as const;
  it.each([
    {
      text: body,
      note: "[Showing lines 21-23 of 100. Use offset=24 to continue.]",
      input: { path, offset: 21 },
      nativeItemRef: null,
      startLine: 21,
    },
    {
      text: "1:   const rows = [\n2:\n3: \t];",
      note: "(Output capped at 50 KB. Showing lines 1-3. Use offset=4 to continue.)",
      input: { filePath: path },
      nativeItemRef: null,
      startLine: 1,
    },
    {
      text: "21:   const rows = [\n22:\n23: \t];",
      note: "(Showing lines 21-23 of 100. Use offset=24 to continue.)\n\n<system-reminder>\nProject instructions\n</system-reminder>",
      input: { filePath: path, offset: 21 },
      nativeItemRef: openCodeRef,
      startLine: 21,
    },
  ])(
    "keeps the continuation note $note separate from the file content",
    ({ text, note, input, nativeItemRef, startLine }) => {
      const item = { ...toolItem(text + "\n\n" + note), toolName: "read", input, nativeItemRef };
      expect(fileReadExcerpt(item)).toEqual({ ...excerpt, startLine, note });
    },
  );

  it("shows the available lines from an fx preview clipped before the closing tag", () => {
    const item = {
      ...toolItem("<path>" + path + "</path>\n<content>\n21\t  const rows = [\n22\t"),
      toolName: "Read",
      input: { path, start_line: 21, line_count: 3 },
    };
    expect(fileReadExcerpt(item)).toEqual({
      path,
      startLine: 21,
      lines: excerpt.lines.slice(0, 2),
    });
  });

  it("leaves tab-separated values in the source of an unnumbered read", () => {
    const item = {
      ...toolItem("1\tred\n2\tblue\n"),
      toolName: "Read",
      input: { path: "colors.tsv" },
    };
    expect(fileReadExcerpt(item)).toEqual({
      path: "colors.tsv",
      startLine: null,
      lines: ["1\tred", "2\tblue"],
    });
  });

  it("keeps an EOF marker that belongs to an unnumbered file read", () => {
    const item = {
      ...toolItem("intro\n\n(End of file - total 50 lines)\n\nmore markdown text after example"),
      toolName: "read",
      input: { path: "/repo/docs.md" },
    };
    expect(fileReadExcerpt(item)).toEqual({
      path: "/repo/docs.md",
      startLine: null,
      lines: [
        "intro",
        "",
        "(End of file - total 50 lines)",
        "",
        "more markdown text after example",
      ],
    });
  });

  it("keeps a system reminder after the EOF footer as a note", () => {
    const note = "<system-reminder>\nProject instructions\n</system-reminder>";
    const item = {
      ...toolItem("1:   const rows = [\n2:\n3: \t];\n\n(End of file - total 3 lines)\n\n" + note),
      toolName: "read",
      input: { filePath: path },
    };
    expect(fileReadExcerpt(item)).toEqual({ ...excerpt, startLine: null, note });
  });

  it("removes line prefixes from OpenCode reads without an EOF footer", () => {
    const item = {
      ...toolItem("1: hello\n2: </content> literal\n3: world"),
      toolName: "read",
      input: { filePath: path },
    };
    expect(fileReadExcerpt({ ...item, nativeItemRef: openCodeRef })).toEqual({
      path,
      startLine: null,
      lines: ["hello", "</content> literal", "world"],
    });
    expect(fileReadExcerpt(item)?.lines).toEqual(["1: hello", "2: </content> literal", "3: world"]);
  });

  it("omits startLine for an empty file read", () => {
    const output = {
      type: "text",
      file: { filePath: path, content: "", startLine: 1, numLines: 0, totalLines: 10 },
    };
    expect(
      fileReadExcerpt({ ...toolItem(output), toolName: "Read", input: { file_path: path } }),
    ).toEqual({ path, startLine: null, lines: [] });
  });

  it.each([
    `Read file ${path}, lines 21-23\n21: first\n23: third`,
    `Read file ${path}, lines 21-22\n21: first\n22: second\nOutput truncated`,
    "The file could not be read.",
  ])("keeps unrecognized output available as text: %j", (output) => {
    const item = toolItem(output);
    expect(fileReadExcerpt(item)).toBeNull();
  });
});

describe("tool image output parsing", () => {
  it.each(["image-only", "summary", "json"] as const)(
    "keeps structured fields beside %s content",
    (shape) => {
      const content = [
        { type: "image", mimeType: "image/png" },
        ...(shape === "image-only"
          ? []
          : [{ type: "text", text: shape === "summary" ? "Sunny" : '{"temp":21}' }]),
      ];
      for (const structuredContent of [
        { temp: 21 },
        { type: "text", text: "Sunny", temp: 21 },
        { content: [{ type: "text", text: "Sunny" }], temp: 21 },
      ]) {
        const item = toolItem({ structuredContent, content });
        expect(turnItemOutputText(item)).toBe(JSON.stringify(structuredContent, null, 2));
        expect(turnItemOutputImages(item)).toHaveLength(1);
      }
      for (const structuredContent of [null, {}, [], "", undefined]) {
        expect(turnItemOutputText(toolItem({ structuredContent, content }))).toBe(
          shape === "image-only" ? null : shape === "summary" ? "Sunny" : '{\n  "temp": 21\n}',
        );
        expect(
          turnItemOutputText(
            toolItem({ structuredContent, content: [{ type: "text", text: "   " }] }),
          ),
        ).toBeNull();
      }
      const unrecognized = {
        structuredContent: null,
        content: [{ type: "audio", data: "abc" }],
      };
      expect(turnItemOutputText(toolItem(unrecognized))).toBe(
        JSON.stringify(unrecognized, null, 2),
      );
      expect(
        turnItemOutputText(
          toolItem({
            content: [{ type: "text", text: "File contents" }],
            structuredContent: { path: "read.ts", ready: true },
          }),
        ),
      ).toBe("File contents");
    },
  );
});

describe("tool text output formatting", () => {
  it("shows a Claude MCP result's JSON text once when the envelope includes metadata", () => {
    const payload = { projects: [{ id: "project-1", title: "Example" }], nextCursor: 20 };
    const output = {
      content: JSON.stringify(payload),
      _meta: { "io.modelcontextprotocol/serverInfo": { name: "T3 Code", version: "0.1.14" } },
      structuredContent: payload,
    };
    expect(turnItemOutputText(toolItem(output))).toBe(JSON.stringify(payload, null, 2));
  });

  it.each(['{"id":1234567890123456789,"name":"x"}'])(
    "keeps %j as returned when parsing would change a number",
    (text) => {
      expect(turnItemOutputText(toolItem({ content: [{ type: "text", text }] }))).toBe(text);
    },
  );

  it.each([
    ['{"a":1}\n\n{"b":2}', '{\n  "a": 1\n}\n\n{\n  "b": 2\n}'],
    ['{"a":1}\nnot json\n{"b":2}', '{"a":1}\nnot json\n{"b":2}'],
  ])("formats %j line by line only when every line is JSON", (text, expected) => {
    expect(turnItemOutputText(toolItem({ content: [{ type: "text", text }] }))).toBe(expected);
  });

  it("shows the lines of a structured file read past the excerpt cap, not its JSON", () => {
    const filePath = "/repo/src/main.ts";
    const content = Array.from({ length: 2_001 }, (_, index) => `line ${index + 1}`).join("\n");
    const item = {
      ...toolItem({ type: "text", file: { filePath, content, startLine: 1, numLines: 2_001 } }),
      toolName: "Read",
      input: { file_path: filePath },
    };
    expect(turnItemOutputText(item)).toBe(content);
  });
});

describe("ACP tool call content output", () => {
  it("shows the text of ACP content entries, not their JSON", () => {
    // ACP agents report a tool's result as content entries; the adapter stores them when no rawOutput is sent.
    const output = [
      { type: "content", content: { type: "text", text: "Cloud config is up to date." } },
      { type: "content", content: { type: "text", text: "2 profiles loaded." } },
    ];
    expect(turnItemOutputText(toolItem(output))).toBe(
      "Cloud config is up to date.\n2 profiles loaded.",
    );
  });
});

describe("MCP app tool output", () => {
  it("shows the tool result, not the app wrapper", () => {
    const text = "Notice\nview\tcount\n/home\t42";
    const item = toolItem({
      t3McpApp: {
        attachmentId: "app-html",
        server: "repro",
        tool: "aggregate_rum_events",
        resourceUri: "ui://repro/dataviz",
      },
      result: { content: [{ type: "text", text }] },
    });
    expect(turnItemOutputText(item)).toBe(text);
  });
});

describe("file search output text", () => {
  function searchItem(
    results: Extract<OrchestrationV2TurnItem, { type: "file_search" }>["results"],
    status: OrchestrationV2TurnItem["status"] = "completed",
  ): OrchestrationV2TurnItem {
    const {
      toolName: _toolName,
      input: _input,
      output: _output,
      ...base
    } = toolItem(null) as Extract<OrchestrationV2TurnItem, { type: "dynamic_tool" }>;
    return { ...base, type: "file_search", pattern: "needle", status, results };
  }

  it("prints matches under one heading per file", () => {
    expect(
      turnItemOutputText(
        searchItem([
          { fileName: "src/one.ts", line: 2, preview: "  const needle = 1;" },
          { fileName: "src/two.ts", line: 7, column: 3, preview: "needle()" },
          { fileName: "src/one.ts", line: 9, preview: "return needle;" },
        ]),
      ),
    ).toBe("src/one.ts\n2:   const needle = 1;\n9: return needle;\n\nsrc/two.ts\n7:3: needle()");
  });

  it("keeps a plain file list one path per line", () => {
    expect(turnItemOutputText(searchItem([{ fileName: "a.ts" }, { fileName: "b.ts" }]))).toBe(
      "a.ts\nb.ts",
    );
  });
});

describe("compacted item detail fetch predicates", () => {
  const baseFields = {
    threadId: ThreadId.make("thread"),
    runId: null,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 1,
    status: "completed" as const,
    title: null,
    startedAt: null,
    completedAt: null,
    updatedAt: DateTime.makeUnsafe("2026-06-20T00:00:00.000Z"),
  };

  it("triggers detail fetch for omitted reasoning, subagent, and checkpoint items", () => {
    const compactedReasoning: OrchestrationV2TurnItem = {
      ...baseFields,
      id: TurnItemId.make("reasoning-omitted"),
      type: "reasoning",
      text: "Preview…",
      textOmitted: true,
      streaming: false,
    };
    const fullReasoning: OrchestrationV2TurnItem = {
      ...baseFields,
      id: TurnItemId.make("reasoning-full"),
      type: "reasoning",
      text: "Full reasoning",
      streaming: false,
    };
    const omittedSubagent: OrchestrationV2TurnItem = {
      ...baseFields,
      id: TurnItemId.make("subagent-omitted"),
      type: "subagent",
      subagentId: NodeId.make("node:sub"),
      origin: "app_owned",
      driver: ProviderDriverKind.make("codex"),
      providerInstanceId: ProviderInstanceId.make("codex"),
      childThreadId: null,
      prompt: "",
      promptOmitted: true,
      result: "Preview…",
      resultOmitted: true,
    };
    const fullSubagent: OrchestrationV2TurnItem = {
      ...baseFields,
      id: TurnItemId.make("subagent-full"),
      type: "subagent",
      subagentId: NodeId.make("node:sub-full"),
      origin: "app_owned",
      driver: ProviderDriverKind.make("codex"),
      providerInstanceId: ProviderInstanceId.make("codex"),
      childThreadId: null,
      prompt: "Do the task",
      result: "Done",
    };
    const omittedCheckpoint: OrchestrationV2TurnItem = {
      ...baseFields,
      id: TurnItemId.make("checkpoint-omitted"),
      type: "checkpoint",
      checkpointId: CheckpointId.make("cp-1"),
      scopeId: CheckpointScopeId.make("scope-1"),
      files: [],
      filesTotal: { count: 40, additions: 100, deletions: 20 },
      filesOmitted: true,
    };
    const fullCheckpoint: OrchestrationV2TurnItem = {
      ...baseFields,
      id: TurnItemId.make("checkpoint-full"),
      type: "checkpoint",
      checkpointId: CheckpointId.make("cp-2"),
      scopeId: CheckpointScopeId.make("scope-1"),
      files: [{ path: "src/a.ts", kind: "modified", additions: 1, deletions: 0 }],
    };

    expect(turnItemNeedsDetailFetch(compactedReasoning)).toBe(true);
    expect(turnItemHasDetail(compactedReasoning)).toBe(true);
    expect(turnItemHasDetail({ ...compactedReasoning, text: "" })).toBe(true);
    expect(turnItemNeedsDetailFetch(fullReasoning)).toBe(false);

    expect(turnItemNeedsDetailFetch(omittedSubagent)).toBe(true);
    expect(turnItemNeedsDetailFetch(fullSubagent)).toBe(false);

    expect(turnItemNeedsDetailFetch(omittedCheckpoint)).toBe(true);
    expect(turnItemNeedsDetailFetch(fullCheckpoint)).toBe(false);
  });

  it("marks childless subagents with omitted prompt or result as expandable", () => {
    const childlessSubagent: Extract<OrchestrationV2TurnItem, { type: "subagent" }> = {
      ...baseFields,
      id: TurnItemId.make("subagent-childless"),
      type: "subagent",
      subagentId: NodeId.make("node:sub-childless"),
      origin: "app_owned",
      driver: ProviderDriverKind.make("codex"),
      providerInstanceId: ProviderInstanceId.make("codex"),
      childThreadId: null,
      prompt: "Do the task",
      result: "Done",
    };

    expect(turnItemHasDetail(childlessSubagent)).toBe(false);
    expect(turnItemHasDetail({ ...childlessSubagent, prompt: "", promptOmitted: true })).toBe(true);
    expect(
      turnItemHasDetail({ ...childlessSubagent, result: "Preview…", resultOmitted: true }),
    ).toBe(true);
    expect(
      turnItemHasDetail({
        ...childlessSubagent,
        prompt: "",
        promptOmitted: true,
        result: "Preview…",
        resultOmitted: true,
      }),
    ).toBe(true);
    expect(
      turnItemHasDetail({
        ...childlessSubagent,
        childThreadId: ThreadId.make("child-thread"),
      }),
    ).toBe(true);
  });
});
