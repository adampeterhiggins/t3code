import type { AssetResource } from "@t3tools/contracts/assets";
import type {
  OrchestrationV2FileSearchResult,
  OrchestrationV2ThreadReference,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import { classifyToolActivity, summarizeToolActivityInput } from "@t3tools/shared/toolActivity";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { commandItemOutput } from "@t3tools/shared/commandOutput";
import { MCP_APP_OUTPUT_KEY } from "@t3tools/shared/mcpApp";
import { viewedImagePreviewPath } from "@t3tools/shared/mediaPreview";
import {
  collectToolFilePaths,
  isJavaScriptReplTool,
  truncatedCommandNotificationPrefix,
} from "@t3tools/shared/toolActivity";
import {
  compactDynamicToolOutput,
  mcpToolResultOutput,
  THREAD_ACTION_TOOLS,
  toolOutputImageBlocks,
  toolOutputImages,
} from "@t3tools/shared/toolOutput";
import { resolveT3McpToolId } from "@t3tools/shared/t3McpToolPresentation";
import { replaceThreadLinks, threadLinkCandidates } from "@t3tools/shared/threadLinks";
import * as DateTime from "effect/DateTime";
import { mSource, msg, part as gtPart, plural as gtPlural } from "gt-i18n";
import type { M } from "gt-i18n";
import { webToolView } from "./webTool.ts";

const MAX_TEXT_BLOCK_DEPTH = 4;

export function threadReadTarget(
  item: OrchestrationV2TurnItem | undefined,
  sourceEnvironmentId: EnvironmentId,
) {
  if (item?.type !== "dynamic_tool" || resolveT3McpToolId(item.toolName) !== "t3_thread_read") {
    return null;
  }
  const input = isRecord(item.input) ? item.input : undefined;
  const args = isRecord(input?.args) ? input.args : input;
  const output = compactDynamicToolOutput(item.output, item.toolName);
  const returned = output?.isError ? undefined : output?.thread;
  const id = typeof args?.threadId === "string" ? args.threadId.trim() : "";
  const threadId = id ? ThreadId.make(id) : returned ? ThreadId.make(returned.threadId) : null;
  if (threadId === null) return null;
  const thread = returned?.threadId === threadId ? returned : undefined;
  const linkedEnvironmentId = threadLinkEnvironment(thread?.link, threadId, sourceEnvironmentId);
  const inputEnvironment = typeof args?.environmentId === "string" ? args.environmentId.trim() : "";
  const environmentId = inputEnvironment
    ? EnvironmentId.make(inputEnvironment)
    : (linkedEnvironmentId ?? sourceEnvironmentId);
  return {
    ref: { environmentId, threadId },
    title:
      linkedEnvironmentId === null || linkedEnvironmentId === environmentId
        ? (thread?.title ?? null)
        : null,
  };
}

/** The environment `markdown`'s link to `threadId` names, if it names one. */
function threadLinkEnvironment(
  markdown: string | undefined,
  threadId: ThreadId,
  sourceEnvironmentId: EnvironmentId,
): EnvironmentId | null {
  let environmentId: EnvironmentId | null = null;
  replaceThreadLinks(markdown ?? "", (link) => {
    if (
      link.environmentId !== null &&
      threadLinkCandidates(link, sourceEnvironmentId).some((ref) => ref.threadId === threadId)
    ) {
      environmentId ??= link.environmentId;
    }
    return undefined;
  });
  return environmentId;
}

/** The other thread a finished tool call wrote to, launched or stopped. */
export function threadActionReference(
  item: OrchestrationV2TurnItem | undefined,
  sourceEnvironmentId: EnvironmentId,
): OrchestrationV2ThreadReference | null {
  if (item?.type !== "dynamic_tool" || item.status !== "completed") return null;
  const tool = resolveT3McpToolId(item.toolName) ?? "";
  if (!THREAD_ACTION_TOOLS.has(tool)) return null;
  const output = compactDynamicToolOutput(item.output, item.toolName);
  if (output?.isError || output?.threadId === undefined) return null;
  const threadId = ThreadId.make(output.threadId);
  const input = isRecord(item.input) ? item.input : undefined;
  const args = isRecord(input?.args) ? input.args : input;
  const named = typeof args?.environmentId === "string" ? args.environmentId.trim() : "";
  // An older server returns no link, and a long input is cut down to a summary without the
  // environment. Attachments only go to threads here.
  if (
    !named &&
    output.link === undefined &&
    input?.truncated === true &&
    tool !== "t3_thread_send_attachments"
  ) {
    return null;
  }
  const environmentId = named
    ? EnvironmentId.make(named)
    : (threadLinkEnvironment(output.link, threadId, sourceEnvironmentId) ?? sourceEnvironmentId);
  // Attachments sent without a target go to the calling thread itself.
  if (threadId === item.threadId && environmentId === sourceEnvironmentId) return null;
  return { threadId, environmentId };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isSummarizedValue(value: unknown): boolean {
  return isRecord(value) && value.truncated === true && typeof value.summary === "string";
}

function textFromBlocks(
  value: unknown,
  depth: number,
  imageBlocks: ReadonlyArray<unknown>,
): string | null {
  if (depth > MAX_TEXT_BLOCK_DEPTH) return null;
  if (typeof value === "string") return value;
  if (Array.isArray(value)) {
    const parts = value.map((block) => textFromBlocks(block, depth + 1, imageBlocks));
    return parts.every((part) => part !== null)
      ? parts.filter((part) => part !== "").join("\n")
      : null;
  }
  if (!isRecord(value)) return null;
  if (value.type === "text" && typeof value.text === "string") return value.text;
  // ACP tool calls wrap each content block in a `content` entry.
  if (value.type === "content" && isRecord(value.content)) {
    return textFromBlocks(value.content, depth + 1, imageBlocks);
  }
  if (value.type === "image") return imageBlocks.includes(value) ? "" : "[image]";
  // Cursor nests block text as `{ text: { text } }` and images as `{ image: { data } }`.
  if (isRecord(value.text) && typeof value.text.text === "string") return value.text.text;
  if (isRecord(value.image) && Object.keys(value).length === 1) return "[image]";
  if (value.type === "resource_link" && typeof value.uri === "string") return value.uri;
  if (value.type === "resource" && isRecord(value.resource)) {
    const resource = value.resource;
    if (typeof resource.text === "string") return resource.text;
    if (typeof resource.uri === "string") return resource.uri;
  }
  // `_meta` is server metadata (Notion and Linear send it beside their content).
  const keys = Object.keys(value).filter(
    (key) => key !== "isError" && key !== "is_error" && key !== "_meta",
  );
  if (keys.length === 1 && keys[0] === "content")
    return textFromBlocks(value.content, depth + 1, imageBlocks);
  if (keys.length === 2 && keys.includes("content") && keys.includes("structuredContent")) {
    const text = textFromBlocks(value.content, depth + 1, imageBlocks);
    const images = Array.isArray(value.content)
      ? value.content.filter((block) => isRecord(block) && block.type === "image")
      : [];
    const structured = formatJsonValue(value.structuredContent);
    if (structured !== null && (images.length > 0 || !text?.trim())) {
      const markers = textFromBlocks(images, depth + 1, imageBlocks);
      return [structured, markers].filter(Boolean).join("\n");
    }
    return text;
  }
  return null;
}

// Keys servers attach for transport or for T3's own row chrome, not as a result:
// `_meta` (MCP server info), `toolIcon` (a browser row's site icon).
const TRANSPORT_KEYS = new Set(["_meta", "toolIcon"]);

/** A result without the metadata keys above; undefined when nothing else is left. */
function withoutTransportKeys(value: unknown): unknown {
  if (!isRecord(value) || !Object.keys(value).some((key) => TRANSPORT_KEYS.has(key))) {
    return value;
  }
  const entries = Object.entries(value).filter(([key]) => !TRANSPORT_KEYS.has(key));
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

/**
 * Cursor reports an MCP call's input as `{ providerIdentifier, toolName, args }`.
 * The call's own arguments are `args`; other inputs pass through.
 */
export function toolCallArgs(input: unknown): unknown {
  if (
    isRecord(input) &&
    typeof input.providerIdentifier === "string" &&
    typeof input.toolName === "string" &&
    Object.keys(input).length === 3 &&
    isRecord(input.args)
  ) {
    return input.args;
  }
  return input;
}

/** A tool result's text blocks joined, or null when it carries no text. */
export function toolResultText(output: unknown): string | null {
  const text = textFromBlocks(output, 0, toolOutputImageBlocks(output));
  return text?.trim() ? text : null;
}

/**
 * A tool's result as data: an MCP result's `structuredContent`, or the JSON its text
 * blocks carry, or the value itself. Undefined when the result is neither JSON nor data.
 */
export function toolResultData(output: unknown): unknown {
  if (isRecord(output) && isRecord(output.structuredContent)) return output.structuredContent;
  const text = textFromBlocks(output, 0, toolOutputImageBlocks(output));
  if (text === null) return output;
  const trimmed = text.trim();
  return /^[[{]/.test(trimmed) ? parseJson(trimmed) : undefined;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

export function isJsonToolText(text: string): boolean {
  if (parseJson(text) !== undefined) return true;
  const trimmed = text.trim();
  if (!/^[[{"\dntf-]/.test(trimmed)) return false;
  const documents = trimmed.split(/\n\s*\n/);
  if (documents.length > 1 && documents.every((document) => parseJson(document) !== undefined)) {
    return true;
  }
  return trimmed
    .split(/\n\s*/)
    .every((line) => /^[[{]/.test(line) && parseJson(line) !== undefined);
}

interface ToolArgument {
  readonly key: string;
  readonly text: string;
  readonly inlineJson: boolean;
}

export function toolArgumentLanguage(
  argument: ToolArgument,
  tool?: Pick<
    Extract<OrchestrationV2TurnItem, { type: "dynamic_tool" }>,
    "toolName" | "nativeItemRef"
  >,
): "html" | "typescript" | "json" | null {
  const { key, inlineJson } = argument;
  if (inlineJson) return "json";
  if (key === "html") return "html";
  if (
    key === "code" &&
    (isJavaScriptReplTool(tool?.toolName) ||
      (tool?.toolName === "execute" && tool.nativeItemRef?.driver === "opencode"))
  ) {
    return "typescript";
  }
  const text = argument.text.trim();
  return (/^[[{]/.test(text) || text.includes("\n")) && isJsonToolText(text) ? "json" : null;
}

// Strings match whole so numbers inside them are skipped. Scan only parsed JSON: every string closes.
const JSON_TOKEN = /("(?:[^"\\]|\\.)*")(\s*:)?|[{}[\]]|(-?\d+(?:\.\d+)?)(?:[eE][+-]?\d+)?/g;

/** Normalizes a decimal to `<sign><digits>e<exponent>` so `1.50` and `15e-1` compare equal. */
function decimalKey(number: string): string {
  const [, sign = "", whole = "", fraction = "", exponent = "0"] =
    /^(-?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(number) ?? [];
  const digits = (whole + fraction).replace(/^0+/, "");
  let end = digits.length;
  while (end > 0 && digits[end - 1] === "0") end--;
  if (end === 0) return "0";
  return `${sign}${digits.slice(0, end)}e${Number(exponent) - fraction.length + digits.length - end}`;
}

/**
 * Keep raw JSON when parsing would drop a repeated key or change a number's value, or when
 * stringifying would move a key: array-index keys always come first, in ascending order.
 */
function hasLossyJson(json: string): boolean {
  const objectKeys: Array<{ keys: Set<unknown>; lastIndex: number } | null> = [];
  for (const [token, string, colon, mantissa] of json.matchAll(JSON_TOKEN)) {
    if (token === "{" || token === "[") {
      objectKeys.push(token === "{" ? { keys: new Set(), lastIndex: -1 } : null);
    } else if (token === "}" || token === "]") objectKeys.pop();
    else if (string !== undefined && colon !== undefined) {
      const object = objectKeys.at(-1);
      if (object) {
        const key = parseJson(string);
        if (object.keys.has(key)) return true;
        object.keys.add(key);
        const index =
          typeof key === "string" && /^(?:0|[1-9]\d*)$/.test(key) && Number(key) < 2 ** 32 - 1
            ? Number(key)
            : Infinity;
        if (index < object.lastIndex) return true;
        object.lastIndex = index;
      }
    }
    if (mantissa === undefined) continue;
    const value = Number(token);
    if (
      !Number.isFinite(value) ||
      Object.is(value, -0) ||
      (Number.isInteger(value) && !Number.isSafeInteger(value)) ||
      decimalKey(token) !== decimalKey(String(value))
    ) {
      return true;
    }
  }
  return false;
}

/**
 * MCP tools often return JSON as minified text, one document per line. Indent each.
 * A document that is a single text field (a file's content, a page's markdown)
 * shows as that text, since its escaped line breaks would read as one long line.
 */
function prettyJsonText(text: string): string {
  const trimmed = text.trim();
  if (!/^[[{]/.test(trimmed)) return text;
  const parsed = parseJson(trimmed);
  const whole = withoutTransportKeys(parsed);
  if (parsed !== undefined && hasLossyJson(trimmed)) return text;
  if (parsed !== undefined && whole === undefined) return "";
  if (isRecord(whole)) {
    const values = Object.values(whole);
    if (values.length === 1 && typeof values[0] === "string") return values[0];
    // Text-shaped results (Slack's `{ messages, pagination_info }`) read as their
    // text: multi-line values as blocks, short ones as `key: value`.
    const texts = Object.entries(whole).flatMap(([key, value]) =>
      typeof value === "string" ? [[key, value] as const] : [],
    );
    if (texts.length === values.length && texts.some(([, value]) => value.includes("\n"))) {
      return texts
        .filter(([, value]) => value.trim())
        .map(([key, value]) => (value.includes("\n") ? value.trim() : `${key}: ${value}`))
        .join("\n\n");
    }
  }
  if (whole !== undefined) return JSON.stringify(whole, null, 2);
  const documents: unknown[] = [];
  for (const line of trimmed.split("\n")) {
    if (!line.trim()) continue;
    const document = parseJson(line.trim());
    if (document === undefined) return text;
    documents.push(document);
  }
  if (hasLossyJson(trimmed)) return text;
  return documents.map((document) => JSON.stringify(document, null, 2)).join("\n\n");
}

function formatJsonValue(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value === "string" && !value.trim()) return null;
  let json: string | undefined;
  try {
    json = JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
  if (json === undefined || json === "{}" || json === "[]") return null;
  return json;
}

function formatToolValue(
  input: unknown,
  hasImagePreview = false,
  previewedImageBlocks = toolOutputImageBlocks(input),
): string | null {
  const value = withoutTransportKeys(input);
  if (value === undefined || value === null) return null;
  if (hasImagePreview && isRecord(value)) {
    if (value.type === "image") return null;
    // Claude pairs a structured Read image with the tool_result blocks it came from.
    if (isRecord(value.structuredContent) && value.structuredContent.type === "image") {
      return formatToolValue(value.content, true, previewedImageBlocks);
    }
  }
  const text = textFromBlocks(value, 0, previewedImageBlocks);
  if (text !== null) return text.trim() ? prettyJsonText(text) : null;
  return formatJsonValue(value);
}

export function toolCallLines(input: {
  readonly command?: string | undefined;
  readonly args?: unknown;
}): {
  readonly command: string | null;
  readonly args: ReadonlyArray<ToolArgument> | null;
  readonly argsText: string | null;
} {
  if (input.command !== undefined) {
    const command = input.command.trim();
    return { command: command || null, args: null, argsText: null };
  }
  const args = toolCallArgs(input.args);
  if (isRecord(args) && !isSummarizedValue(args)) {
    const entries = Object.entries(args).flatMap(([key, value]): ToolArgument[] => {
      if (value === undefined) return [];
      // An empty string or null can be the point of a call (a clear or reset), so show it.
      return [
        {
          key,
          text:
            typeof value === "string" && value !== ""
              ? value
              : (JSON.stringify(value) ?? String(value)),
          inlineJson:
            value === null ||
            typeof value === "boolean" ||
            typeof value === "number" ||
            (key === "include" &&
              Array.isArray(value) &&
              value.every((item) => typeof item === "string")),
        },
      ];
    });
    return { command: null, args: entries.length > 0 ? entries : null, argsText: null };
  }
  return { command: null, args: null, argsText: formatToolValue(args) };
}

function toolCallHasLines(lines: ReturnType<typeof toolCallLines>): boolean {
  return lines.command !== null || lines.args !== null || lines.argsText !== null;
}

const LIVE_TURN_ITEM_STATUSES: ReadonlySet<OrchestrationV2TurnItem["status"]> = new Set([
  "idle",
  "pending",
  "running",
  "waiting",
]);

/**
 * A running item keeps one key, so an open row fetches once while it streams and
 * again when it finishes, not on every update.
 */
export function turnItemDetailRevision(item: OrchestrationV2TurnItem): string {
  return LIVE_TURN_ITEM_STATUSES.has(item.status) ? "live" : DateTime.formatIso(item.updatedAt);
}

export function turnItemNeedsDetailFetch(item: OrchestrationV2TurnItem): boolean {
  switch (item.type) {
    case "reasoning":
      return item.textOmitted === true;
    case "subagent":
      return item.promptOmitted === true || item.resultOmitted === true;
    case "checkpoint":
      return item.filesOmitted === true;
    case "command_execution":
      return item.outputOmitted === true;
    case "dynamic_tool":
      return item.outputOmitted === true || isSummarizedValue(item.input);
    case "notification":
      return (
        item.detailTruncated === true ||
        (!item.detail?.trim() &&
          item.runId !== null &&
          truncatedCommandNotificationPrefix(item) !== undefined)
      );
    default:
      return false;
  }
}

type FileChangeItem = Extract<OrchestrationV2TurnItem, { readonly type: "file_change" }>;

/**
 * Fork: true when a successful edit's diff was left off the wire. Timelines carry an edit's
 * identity and line counts only; `getTurnItem` returns the stored diff for its preview.
 */
export function fileChangeDiffWithheld(item: OrchestrationV2TurnItem): item is FileChangeItem {
  return (
    item.type === "file_change" &&
    item.status !== "failed" &&
    item.diffStr === undefined &&
    item.oldStr === undefined &&
    item.newStr === undefined
  );
}

/**
 * Fork: an edit's bounded preview, a unified diff block (`Diff\n<patch>`, or a note when it is
 * too large) after its line counts. The file path is left out: callers already show it beside
 * the diff. Null when the item carries no diff, or for a failed edit, whose `diffStr` holds the
 * provider's error.
 */
export function fileChangePreviewText(item: OrchestrationV2TurnItem): string | null {
  if (item.type !== "file_change" || item.status === "failed") return null;
  if (item.diffStr === undefined && item.oldStr === undefined && item.newStr === undefined) {
    return null;
  }
  const summary = summarizeToolActivityInput({
    file_path: item.fileName,
    ...(item.diffStr !== undefined ? { diff: item.diffStr } : {}),
    ...(item.oldStr !== undefined ? { old_string: item.oldStr } : {}),
    ...(item.newStr !== undefined ? { new_string: item.newStr } : {}),
    ...(item.additions !== undefined && item.deletions !== undefined
      ? { linesAdded: item.additions, linesRemoved: item.deletions }
      : {}),
  });
  if (summary === undefined) return null;
  // summarizeToolActivityInput records file_path as its own paragraph. The patch headers
  // still name the file; this paragraph only repeats the path shown next to the diff.
  const text = summary
    .split("\n\n")
    .filter((block) => block !== item.fileName)
    .join("\n\n");
  return text.length > 0 ? text : null;
}

function positiveInteger(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : null;
}

/** Fork: the first line a read asked for, from its tool input. */
function readStartLine(input: Record<string, unknown>): number | null {
  return positiveInteger(input.offset ?? input.start_line ?? input.startLine);
}

/** Fork: a file read's line range from its tool input: `Lines 10–49`, `From line 10`, `First 40 lines`. */
export function toolReadRangeLabel(input: unknown, resolve: M = mSource): string | null {
  if (!isRecord(input)) return null;
  const start = readStartLine(input);
  const end = positiveInteger(input.end_line ?? input.endLine);
  const limit = positiveInteger(input.limit);
  if (start !== null && end !== null) return resolve(msg`Lines ${{ start }}–${{ end }}`);
  if (start !== null && limit !== null) {
    return resolve(msg`Lines ${{ start }}–${{ end: start + limit - 1 }}`);
  }
  if (start !== null) return resolve(msg`From line ${{ start }}`);
  if (limit !== null) {
    return resolve(
      msg`${gtPlural({ count: limit }, { one: gtPart`First ${{ count: limit }} lines`, other: gtPart`First ${{ count: limit }} lines` })}`,
    );
  }
  return null;
}

/** Fork: a file read's contents, as one file whose first line is `startLine`. */
export interface ReadFileOutput {
  /** The file read, for syntax highlighting; null when the call names none. */
  readonly path: string | null;
  readonly text: string;
  readonly startLine: number;
}

// `cat -n` (Claude: `     1\t`, `1→`) and OpenCode (`1: `, `00001| `) line prefixes.
const READ_LINE_NUMBER = /^ *(\d+)(?:\t|→|: ?|\| ?)/;
// Lines providers put around numbered contents: `<path>…</path>`, `<content>`, `(End of file…)`.
const READ_WRAPPER_LINE = /^(?:<\/?[a-z-]+>.*|\(.*\)|\[.*\])?$/;

/**
 * Text with consecutive line numbers on every line. Only wrapper lines, such as a provider's
 * end-of-file note, may come before or after them; they are dropped.
 */
function stripReadLineNumbers(text: string): { text: string; startLine: number } | null {
  const lines = text.split("\n");
  const isWrapper = (line: string) => READ_WRAPPER_LINE.test(line.trim());
  const first = lines.findIndex((line) => READ_LINE_NUMBER.test(line));
  if (first < 0 || !lines.slice(0, first).every(isWrapper)) return null;
  const startLine = Number(READ_LINE_NUMBER.exec(lines[first]!)![1]);
  const contents: string[] = [];
  for (const line of lines.slice(first)) {
    const match = READ_LINE_NUMBER.exec(line);
    if (!match || Number(match[1]) !== startLine + contents.length) break;
    contents.push(line.slice(match[0].length));
  }
  if (!lines.slice(first + contents.length).every(isWrapper)) return null;
  return { text: contents.join("\n"), startLine };
}

/**
 * Fork: a completed file read's contents without the JSON, wrappers and line numbers each
 * provider reports them in. Null for other tools, image reads and withheld output.
 */
export function turnItemReadFile(item: OrchestrationV2TurnItem): ReadFileOutput | null {
  if (item.type !== "dynamic_tool" || item.outputOmitted === true) return null;
  const read = classifyToolActivity({
    itemType: "dynamic_tool_call",
    data: { toolName: item.toolName, input: item.input },
  });
  if (read !== "read") return null;
  const output = item.output;
  if (
    isRecord(output) &&
    (output.type === "image" ||
      (isRecord(output.structuredContent) && output.structuredContent.type === "image"))
  ) {
    return null;
  }
  const input = isRecord(item.input) ? item.input : {};
  let path = collectToolFilePaths({ input: item.input })[0] ?? null;
  let file: { text: string; startLine: number | null } | null = null;
  // Claude nests the file under `file`; Cursor reports `{ content, totalLines }`.
  const record = isRecord(output) ? (isRecord(output.file) ? output.file : output) : null;
  if (typeof record?.content === "string") {
    file = { text: record.content, startLine: positiveInteger(record.startLine) };
    if (typeof record.filePath === "string") path = record.filePath;
  } else {
    // Claude's older text results, OpenCode and Pi report text, numbered or not.
    const text = textFromBlocks(output, 0, toolOutputImageBlocks(output));
    if (text?.trim()) file = stripReadLineNumbers(text) ?? { text, startLine: null };
  }
  if (file === null || !file.text.trim()) return null;
  return {
    path,
    text: file.text.replace(/\n+$/, ""),
    startLine: file.startLine ?? readStartLine(input) ?? 1,
  };
}

// App calls store the provider result beside the app reference; its images get no preview.
function dynamicToolOutputText(
  item: Extract<OrchestrationV2TurnItem, { readonly type: "dynamic_tool" }>,
): string | null {
  const output = item.output;
  // Text output is already readable; only a structured read would print as JSON.
  if (textFromBlocks(output, 0, []) === null) {
    const excerpt = fileReadExcerpt(item, MAX_FILE_READ_OUTPUT_LINES);
    if (excerpt) return excerpt.lines.join("\n") || null;
  }
  if (!isRecord(output) || !(MCP_APP_OUTPUT_KEY in output) || !("result" in output)) {
    return formatToolValue(output, viewedImagePreviewPath(item.viewedImagePath) !== undefined);
  }
  const result = output.result;
  return formatToolValue(isRecord(result) ? mcpToolResultOutput(result) : result, false, []);
}

const MAX_FILE_READ_LINES = 2_000;
const MAX_FILE_READ_OUTPUT_LINES = 100_000;

export interface FileReadExcerpt {
  readonly path: string;
  readonly startLine: number | null;
  readonly lines: ReadonlyArray<string>;
  readonly note?: string;
}

function positiveReadLine(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

function splitFileReadLines(text: string, expectedCount?: number, maxLines = MAX_FILE_READ_LINES) {
  const lines = text.split(/\r?\n/, maxLines + 2);
  if (lines.at(-1) === "" && lines.length !== expectedCount) lines.pop();
  if (lines.length > maxLines || (expectedCount !== undefined && lines.length !== expectedCount)) {
    return null;
  }
  return lines;
}

function numberedFileReadLines(lines: ReadonlyArray<string>, prefix: RegExp, startLine: number) {
  if (
    !Number.isSafeInteger(startLine) ||
    startLine < 1 ||
    !Number.isSafeInteger(startLine + lines.length - 1)
  ) {
    return null;
  }
  const code: string[] = [];
  for (const line of lines) {
    const match = prefix.exec(line);
    if (!match || Number(match[1]) !== startLine + code.length) return null;
    code.push(match[2] ?? "");
  }
  return code;
}

const COLON_READ_LINE = /^ *(\d+): ?(.*)$/s;
const TAB_READ_LINE = /^ *(\d+) *\t(.*)$/s;

export function fileReadExcerpt(
  item: OrchestrationV2TurnItem,
  maxLines = MAX_FILE_READ_LINES,
): FileReadExcerpt | null {
  if (item.type !== "dynamic_tool" || item.status !== "completed" || item.outputOmitted) {
    return null;
  }
  const input = isRecord(item.input) ? item.input : undefined;
  const paths = collectToolFilePaths({ input: item.input });
  const path = paths.length === 1 ? paths[0] : undefined;
  const start =
    positiveReadLine(input?.offset) ??
    positiveReadLine(input?.startLine) ??
    positiveReadLine(input?.start_line) ??
    positiveReadLine(input?.line) ??
    1;
  const bounded =
    start > 1 ||
    [input?.limit, input?.endLine, input?.end_line, input?.line_count].some(
      (value) => positiveReadLine(value) !== undefined,
    );
  const output = isRecord(item.output) ? item.output : undefined;
  const grokFile =
    output?.type === "ReadFile" && isRecord(output.FileContent) ? output.FileContent : undefined;
  if (
    grokFile &&
    typeof grokFile.absolute_path === "string" &&
    grokFile.absolute_path &&
    typeof grokFile.raw_output === "string"
  ) {
    const lines = splitFileReadLines(grokFile.raw_output, undefined, maxLines);
    if (!lines) return null;
    const first = positiveReadLine(grokFile.offset) ?? start;
    if (!Number.isSafeInteger(first + lines.length - 1)) return null;
    // Grok includes the empty line after a trailing newline in total_lines.
    const returned = lines.length + Number(grokFile.raw_output.endsWith("\n"));
    const total = positiveReadLine(grokFile.total_lines);
    const partial =
      lines.length > 0 && (first > 1 || (total === undefined ? bounded : returned < total));
    return { path: grokFile.absolute_path, startLine: partial ? first : null, lines };
  }

  const file = output?.type === "text" && isRecord(output.file) ? output.file : undefined;
  if (
    file &&
    typeof file.filePath === "string" &&
    file.filePath &&
    typeof file.content === "string"
  ) {
    const startLine = positiveReadLine(file.startLine);
    const count = typeof file.numLines === "number" ? file.numLines : undefined;
    const lines = splitFileReadLines(file.content, count, maxLines);
    if (!startLine || !lines || !Number.isSafeInteger(startLine + lines.length - 1)) return null;
    const total = positiveReadLine(file.totalLines);
    const partial =
      lines.length > 0 && (startLine > 1 || (total !== undefined ? lines.length < total : bounded));
    return { path: file.filePath, startLine: partial ? startLine : null, lines };
  }

  if (
    path &&
    typeof output?.content === "string" &&
    typeof output.totalLines === "number" &&
    typeof output.fileSize === "number"
  ) {
    const lines = splitFileReadLines(output.content, undefined, maxLines);
    return lines ? { path, startLine: null, lines } : null;
  }

  const raw = textFromBlocks(item.output, 0, []);
  const envelope =
    /^<file name="([^"\r\n]+)"(?: language="[^"\r\n]+")?[ \t]*>\r?\n<content>\r?\n([\s\S]*)\r?\n<\/content>\r?\n<\/file>\r?\n?$/.exec(
      typeof output?.message === "string" ? output.message : (raw ?? ""),
    );
  if (envelope?.[1] !== undefined && envelope[2] !== undefined) {
    const lines = splitFileReadLines(envelope[2], undefined, maxLines);
    return lines
      ? { path: path ?? envelope[1], startLine: lines.length > 0 && bounded ? start : null, lines }
      : null;
  }
  if (raw === null) return null;

  const header = /^Read file (.+), lines (\d+)-(\d+)\r?\n/.exec(raw);
  if (header?.[1] !== undefined) {
    const first = Number(header[2]);
    const text = splitFileReadLines(raw.slice(header[0].length), Number(header[3]) - first + 1);
    const lines = text ? numberedFileReadLines(text, COLON_READ_LINE, first) : null;
    return lines
      ? {
          path: header[1],
          startLine: lines.length > 0 && (first > 1 || bounded) ? first : null,
          lines,
        }
      : null;
  }

  const pathHeader = /^<path>([^\r\n]+)<\/path>\r?\n<content>\r?\n/.exec(raw);
  if (pathHeader?.[1] !== undefined) {
    const closed = /(?:\r?\n)?<\/content>(?:\r?\n)?$/.exec(raw);
    const body = raw.slice(pathHeader[0].length, closed?.index);
    const note = /(?:^|\r?\n)(\.\.\. \[showing [^\r\n]+\])\r?\n?$/.exec(body);
    const text = splitFileReadLines(body.slice(0, note?.index));
    const first = Number(TAB_READ_LINE.exec(text?.[0] ?? "")?.[1] ?? start);
    const lines = text ? numberedFileReadLines(text, TAB_READ_LINE, first) : null;
    return lines
      ? {
          path: path ?? pathHeader[1],
          startLine: lines.length > 0 && (first > 1 || !closed || note) ? first : null,
          lines,
          ...(note?.[1] ? { note: note[1] } : {}),
        }
      : null;
  }
  if (!path) return null;

  const eof =
    /\r?\n\r?\n\(End of file - total (\d+) lines\)(?:\r?\n\r?\n(<system-reminder>[\s\S]*<\/system-reminder>))?\r?\n?$/.exec(
      raw,
    );
  const continuation =
    /\r?\n\r?\n(\[(?:Showing lines (\d+)-\d+ of \d+(?: \([^)\r\n]*\))?\.|\d+ more lines in file\.) Use offset=\d+ to continue\.\]|\((?:Output capped at [^)\r\n]+\. )?Showing lines (\d+)-\d+(?: of \d+)?\. Use offset=\d+ to continue\.\)(?:\r?\n\r?\n<system-reminder>[\s\S]*<\/system-reminder>)?)\r?\n?$/.exec(
      raw,
    );
  const note = continuation?.[1] ?? eof?.[2]?.trim();
  const text = splitFileReadLines(raw.slice(0, eof?.index ?? continuation?.index));
  if (!text) return null;

  const openCodeRead =
    item.nativeItemRef?.driver === "opencode" &&
    item.toolName === "read" &&
    typeof input?.filePath === "string";
  const prefix =
    eof ||
    continuation?.[3] ||
    openCodeRead ||
    typeof input?.Path === "string" ||
    typeof input?.AbsolutePath === "string" ||
    typeof input?.absolute_path === "string"
      ? COLON_READ_LINE
      : item.toolName === "Read" && typeof input?.file_path === "string"
        ? TAB_READ_LINE
        : undefined;
  const first = Number(prefix?.exec(text[0] ?? "")?.[1] ?? continuation?.[2] ?? start);
  const numbered = prefix ? numberedFileReadLines(text, prefix, first) : null;
  const lines = numbered ?? text;
  const partial =
    lines.length > 0 &&
    (first > 1 || continuation !== null || (eof ? lines.length < Number(eof[1]) : bounded));
  const startLine = partial && Number.isSafeInteger(first + lines.length - 1) ? first : null;
  return { path, startLine, lines, ...(note ? { note } : {}) };
}

export interface FileSearchResultGroup {
  readonly fileName: string;
  readonly results: ReadonlyArray<OrchestrationV2FileSearchResult>;
}

/** Results under one heading per file, in first-seen order, the way `rg --heading` prints them. */
export function groupFileSearchResults(
  results: ReadonlyArray<OrchestrationV2FileSearchResult>,
): ReadonlyArray<FileSearchResultGroup> {
  const groups = new Map<string, OrchestrationV2FileSearchResult[]>();
  for (const result of results) {
    const group = groups.get(result.fileName);
    if (group) group.push(result);
    else groups.set(result.fileName, [result]);
  }
  return Array.from(groups, ([fileName, grouped]) => ({ fileName, results: grouped }));
}

function fileSearchResultsText(results: ReadonlyArray<OrchestrationV2FileSearchResult>): string {
  const groups = groupFileSearchResults(results).map((group) => [
    group.fileName,
    ...group.results.flatMap((result) => {
      const preview = result.preview?.trimEnd() ?? "";
      if (result.line === undefined) return preview.trim() ? [preview] : [];
      const position = `${result.line}${result.column === undefined ? "" : `:${result.column}`}`;
      return [`${position}: ${preview}`.trimEnd()];
    }),
  ]);
  // A plain file list stays one path per line; files with matches get a blank line between them.
  return groups.every((lines) => lines.length === 1)
    ? groups.map(([fileName]) => fileName).join("\n")
    : groups.map((lines) => lines.join("\n")).join("\n\n");
}

export function fileSearchFailureText(
  item: Extract<OrchestrationV2TurnItem, { type: "file_search" }>,
): string | null {
  if (item.status !== "failed" || item.results?.length !== 1) return null;
  const result = item.results[0];
  if (!result || result.line !== undefined || result.column !== undefined) return null;
  // Adapters record unstructured failures as a single preview under the search root.
  const preview = result.preview?.trim();
  if (!preview) return null;
  const error = preview.startsWith("{") ? parseJson(preview) : undefined;
  return isRecord(error) &&
    Object.keys(error).length === 1 &&
    typeof error.message === "string" &&
    error.message.trim()
    ? error.message.trim()
    : preview;
}

export function turnItemOutputText(item: OrchestrationV2TurnItem): string | null {
  switch (item.type) {
    case "notification":
      return item.detail?.trim() || null;
    case "command_execution": {
      const output = commandItemOutput(item);
      return output?.trim() ? output : null;
    }
    case "dynamic_tool":
      return item.outputOmitted === true
        ? null
        : (turnItemReadFile(item)?.text ?? dynamicToolOutputText(item)) || null;
    case "file_search":
      return (
        fileSearchFailureText(item) ??
        (item.results?.length ? fileSearchResultsText(item.results) : null)
      );
    case "web_search": {
      const view = webToolView(item);
      const results = view.results.length
        ? view.results
            .map((result) =>
              [
                result.title?.trim() || result.url,
                result.title ? result.url : undefined,
                result.snippet?.trim(),
              ]
                .filter(Boolean)
                .join("\n"),
            )
            .join("\n\n")
        : null;
      return [view.answer, results].filter(Boolean).join("\n\n") || null;
    }
    default:
      return null;
  }
}

export function turnItemOutputImages(
  item: OrchestrationV2TurnItem,
): ReadonlyArray<Extract<AssetResource, { readonly _tag: "tool-output-image" }>> {
  if (
    item.type !== "dynamic_tool" ||
    item.outputOmitted === true ||
    (viewedImagePreviewPath(item.viewedImagePath) !== undefined &&
      classifyToolActivity({
        itemType: "dynamic_tool_call",
        data: { toolName: item.toolName, input: item.input },
      }) === "read")
  ) {
    return [];
  }
  return toolOutputImages(item.output).map((_, index) => ({
    _tag: "tool-output-image",
    threadId: item.threadId,
    itemId: item.id,
    index,
  }));
}

export function turnItemHasDetail(item: OrchestrationV2TurnItem): boolean {
  switch (item.type) {
    case "reasoning":
      return item.text.trim().length > 0 || item.textOmitted === true;
    case "command_execution":
      return (
        toolCallLines({ command: item.input }).command !== null ||
        item.outputOmitted === true ||
        Boolean(item.output?.trim()) ||
        (item.exitCode !== undefined && item.exitCode !== 0)
      );
    case "file_change":
    case "checkpoint":
    case "fork":
    case "handoff":
      return true;
    case "file_search":
      return (item.results?.length ?? 0) > 0 || Boolean(item.pattern?.trim());
    case "web_search":
      return (
        (item.results?.length ?? 0) > 0 ||
        (item.patterns?.length ?? 0) > 0 ||
        Boolean(item.url || item.answer)
      );
    case "dynamic_tool":
      return item.outputOmitted === true || toolCallHasLines(toolCallLines({ args: item.input }));
    case "approval_request":
      return Boolean(item.prompt?.trim());
    case "user_input_request":
      return item.questions.length > 0;
    case "notification":
      return Boolean(item.detail?.trim()) || turnItemNeedsDetailFetch(item);
    case "system_notice":
      return item.message.trim().length > 0;
    case "error":
      return item.failure.message.trim().length > 0;
    case "proposed_plan":
      return item.markdown.trim().length > 0;
    case "todo_list":
      return item.steps.length > 0;
    case "subagent":
      return (
        item.childThreadId !== null || item.promptOmitted === true || item.resultOmitted === true
      );
    default:
      return false;
  }
}
