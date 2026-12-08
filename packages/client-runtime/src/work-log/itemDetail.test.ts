import {
  EnvironmentId,
  ProviderDriverKind,
  ThreadId,
  TurnItemId,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  isJsonToolText,
  fileChangeDiffWithheld,
  fileChangePreviewText,
  threadReadTarget,
  toolArgumentLanguage,
  toolCallLines,
  toolReadRangeLabel,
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
    ['[{"threadId":"thread-1"}]', true],
    ['{\n\n  "status": "completed"\n}', true],
    ['{\n  "count": 1\n}\n\n{\n  "count": 2\n}', true],
    ['{"id":1}\n{"id":2}', true],
    ['{"id":1}\n{"id":-9007199254740993}', true],
    ["false", true],
    ["null", true],
    ["42", true],
    ['"completed"', true],
    ['{"partial":', false],
    ['{"count":1}\n\nFinished.', false],
    ['{"count":1}\nFinished.', false],
    ['{"id":1}\n{"id":', false],
    ["1\n2\n3", false],
    ["No output.", false],
    ["", false],
  ] as const)("classifies %j as JSON: %s", (text, expected) => {
    expect(isJsonToolText(text)).toBe(expected);
  });
});

it("highlights the code argument of OpenCode's execute tool", () => {
  const code = "const answer: number = 42;";
  const codeArgument = { key: "code", text: code, inlineJson: false };
  const tool = {
    toolName: "execute",
    nativeItemRef: {
      driver: ProviderDriverKind.make("opencode"),
      nativeId: "call-execute",
      strength: "strong" as const,
    },
  };
  expect(toolArgumentLanguage(codeArgument, tool)).toBe("typescript");
  expect(toolArgumentLanguage(codeArgument, { ...tool, nativeItemRef: null })).toBeNull();
  expect(toolArgumentLanguage({ ...codeArgument, key: "description" }, tool)).toBeNull();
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

function toolItem(output: unknown): OrchestrationV2TurnItem {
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

it("uses a thread read's saved link and keeps unfinished calls in their requested environment", () => {
  const source = EnvironmentId.make("source");
  const remote = EnvironmentId.make("remote");
  const threadId = ThreadId.make("task(1)");
  const read = {
    ...toolItem(undefined),
    type: "dynamic_tool",
    toolName: "mcp__t3-code__t3_thread_read",
    input: { args: { threadId, environmentId: remote } },
  } as Extract<OrchestrationV2TurnItem, { type: "dynamic_tool" }>;
  expect(threadReadTarget(read, source)).toEqual({
    ref: { threadId, environmentId: remote },
    title: null,
  });
  expect(
    threadReadTarget(
      {
        ...read,
        input: { threadId },
        output: {
          thread: {
            threadId,
            title: "Saved title",
            link: "[Saved title](<t3-thread://v2/remote/task(1)>)",
          },
        },
      },
      source,
    ),
  ).toEqual({ ref: { threadId, environmentId: remote }, title: "Saved title" });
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
  it.each(["array", "content", "structured"] as const)(
    "keeps markers for images beyond the served positions in %s output",
    (shape) => {
      // Detail responses retain image metadata after the server strips image bytes.
      const image = { type: "image", mimeType: "image/png" };
      const blocks = Array.from({ length: 8 }, () => ({ ...image }));
      const wrap = (content: unknown[]) =>
        shape === "array"
          ? content
          : shape === "structured"
            ? { content, structuredContent: { temp: 21 } }
            : { content };
      const withinLimit = toolItem(wrap(blocks));
      expect(turnItemOutputText(withinLimit)).toBe(
        shape === "structured" ? '{\n  "temp": 21\n}' : null,
      );
      expect(turnItemOutputImages(withinLimit)).toHaveLength(8);

      const overflow = toolItem(
        wrap([
          ...blocks,
          { type: "text", text: "Two additional screenshots:" },
          { ...image, sizeBytes: 100 },
          { type: "image", source: { type: "base64", media_type: "image/jpeg" } },
        ]),
      );
      expect(turnItemOutputImages(overflow)).toHaveLength(8);
      expect(turnItemOutputText(overflow)).toBe(
        (shape === "structured" ? '{\n  "temp": 21\n}' : "Two additional screenshots:") +
          "\n[image]\n[image]",
      );
    },
  );
});

describe("viewed image previews", () => {
  function readItem(output: unknown, viewedImagePath?: string): OrchestrationV2TurnItem {
    return {
      ...(toolItem(output) as Extract<OrchestrationV2TurnItem, { type: "dynamic_tool" }>),
      toolName: "Read",
      ...(viewedImagePath === undefined ? {} : { viewedImagePath }),
    };
  }
  const PNG = "iVBORw0KGgo".repeat(8);

  it.each([
    ["stored", { data: PNG }, { base64: PNG }],
    ["stripped", { sizeBytes: 66 }, { sizeBytes: 66 }],
  ])("shows only the viewed image for Claude's %s Read result", (_, body, fileBody) => {
    const output = {
      content: [{ type: "image", source: { type: "base64", media_type: "image/png", ...body } }],
      structuredContent: {
        type: "image",
        file: { type: "image/png", originalSize: 66, ...fileBody },
      },
    };
    const viewed = readItem(output, "/repo/shot.png");

    expect(turnItemOutputImages(viewed)).toEqual([]);
    expect(turnItemOutputText(viewed)).toBeNull();
    for (const viewedImagePath of [undefined, "/repo/notes.txt", "/repo/sh\not.png"]) {
      expect(turnItemOutputImages(readItem(output, viewedImagePath))).toHaveLength(1);
    }
  });

  it("keeps a Read's text beside the viewed image without an image marker", () => {
    const viewed = readItem(
      {
        content: [
          { type: "text", text: "Read image file [image/png]" },
          { type: "image", mimeType: "image/png", sizeBytes: 66 },
        ],
      },
      "/repo/shot.png",
    );

    expect(turnItemOutputImages(viewed)).toEqual([]);
    expect(turnItemOutputText(viewed)).toBe("Read image file [image/png]");
  });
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

  it.each([
    '{"id":1234567890123456789,"name":"x"}',
    '{"id":1}\n{"id":-9007199254740993}',
    '{"id":9.007199254740993e15}',
    '{"id":1e309}',
    '{"ratio":1e-400}',
    '{"price":123456789012345.6789}',
    '{"ratio":0.1234567890123456789}',
    '{"reading":-0}',
    '{"reading":-0.0e9}',
  ])("keeps %j as returned when parsing would change a number", (text) => {
    expect(turnItemOutputText(toolItem({ content: [{ type: "text", text }] }))).toBe(text);
  });

  it.each([
    '{"port":80,"port":443}',
    '{"server":{"port":80,"p\\u006frt":443}}',
    '{"id":1}\n{"id":2,"id":3}',
  ])("keeps %j as returned when an object repeats a key", (text) => {
    expect(turnItemOutputText(toolItem({ content: [{ type: "text", text }] }))).toBe(text);
  });

  it.each(['{"total":2,"1":"a","0":"b"}', '{"10":1,"9":2}'])(
    "keeps %j as returned when stringifying would reorder its keys",
    (text) => {
      expect(turnItemOutputText(toolItem({ content: [{ type: "text", text }] }))).toBe(text);
    },
  );

  it.each([
    '{"id":42,"note":"12345678901234567890"}',
    '[{"port":80},{"port":443,"note":"port"}]',
    '{"price":1.50,"rate":25e-1}',
    '{"ratio":0.00e-400}',
    '{"2":1,"10":2,"a":3}',
  ])("still pretty-prints %j", (text) => {
    expect(turnItemOutputText(toolItem({ content: [{ type: "text", text }] }))).toBe(
      JSON.stringify(JSON.parse(text), null, 2),
    );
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

  it("reads a result with metadata and marks images it cannot preview", () => {
    const item = toolItem({
      t3McpApp: {
        attachmentId: "app-html",
        server: "repro",
        tool: "chart",
        resourceUri: "ui://repro/chart",
      },
      result: {
        content: [
          { type: "text", text: "chart" },
          { type: "image", mimeType: "image/png", data: "iVBORw0KGgo=" },
        ],
        _meta: { "ui/resourceUri": "ui://repro/chart" },
      },
    });
    expect(turnItemOutputText(item)).toBe("chart\n[image]");

    const bounded = toolItem({
      t3McpApp: {
        attachmentId: "app-html",
        server: "repro",
        tool: "chart",
        resourceUri: "ui://repro/chart",
      },
      result: [
        { type: "text", text: "chart" },
        { type: "image", mimeType: "image/png" },
      ],
    });
    expect(turnItemOutputText(bounded)).toBe("chart\n[image]");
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

  const ripgrepError =
    "rg: src/cycle: Too many levels of symbolic links (os error 62)\nrg: src/missing: No such file or directory (os error 2)";
  it.each([
    [JSON.stringify({ message: ripgrepError }), ripgrepError],
    [JSON.stringify({ message: "Timed out after 25s" }), "Timed out after 25s"],
    [ripgrepError, ripgrepError],
    ['{"message":"Search failed","code":"EACCES"}', '{"message":"Search failed","code":"EACCES"}'],
  ])("renders a failed search diagnostic as text", (preview, expected) => {
    expect(turnItemOutputText(searchItem([{ fileName: "src", preview }], "failed"))).toBe(expected);
  });

  it("keeps a numbered match from a failed search", () => {
    expect(
      turnItemOutputText(
        searchItem([{ fileName: "src/a.ts", line: 3, preview: "needle" }], "failed"),
      ),
    ).toBe("src/a.ts\n3: needle");
  });
});
