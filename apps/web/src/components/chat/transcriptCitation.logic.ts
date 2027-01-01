import {
  ASSISTANT_CITATION_MAX_MARKDOWN_LENGTH,
  ASSISTANT_CITATION_MAX_SEGMENTS,
  type AssistantCitation,
  type AssistantCitationSegment,
} from "@t3tools/contracts/assistantCitations";
import { MessageId } from "@t3tools/contracts/baseSchemas";
import { type ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  assistantCitationsToPlainText,
  renderAssistantCitationsAsText,
} from "@t3tools/shared/assistantCitations";
import { workLogEntryIsToolLike, type TimelineEntry, type WorkLogEntry } from "../../session-logic";
import { workEntryDisplayLabel, type MessagesTimelineRow } from "./MessagesTimeline.logic";

const TOOL_DETAIL_MAX_LENGTH = 400;

/** Where an excerpt starts or ends. A quote keeps only the selected part of a message or thought. */
export interface TranscriptEndpoint {
  readonly itemId: string;
  readonly quote?: { readonly text: string; readonly markdown?: string };
}

/** The id a citation segment uses: the message id, or the tool call's turn item id. */
export function transcriptItemId(entry: TimelineEntry): string {
  if (entry.kind === "message") return entry.message.id;
  if (entry.kind === "work") return entry.entry.id;
  return entry.id;
}

function fence(text: string): string {
  const longestRun = Math.max(0, ...Array.from(text.matchAll(/`+/g), (match) => match[0].length));
  const marker = "`".repeat(Math.max(3, longestRun + 1));
  return `${marker}text\n${text}\n${marker}`;
}

/** One-line labels read inline, as the tool row shows them; anything longer gets a block. */
function codeSpan(text: string): string {
  if (text.includes("\n")) return fence(text);
  const longestRun = Math.max(0, ...Array.from(text.matchAll(/`+/g), (match) => match[0].length));
  const marker = "`".repeat(longestRun + 1);
  const pad = text.startsWith("`") || text.endsWith("`") ? " " : "";
  return `${marker}${pad}${text}${pad}${marker}`;
}

function truncate(text: string, length: number): string {
  return text.length > length ? `${text.slice(0, length)}…` : text;
}

function toolStatus(entry: WorkLogEntry): string | null {
  switch (entry.toolLifecycleStatus) {
    case "failed":
    case "declined":
    case "stopped":
      return entry.toolLifecycleStatus;
    case "inProgress":
      return "running";
    default:
      return entry.tone === "error" ? "failed" : null;
  }
}

function renderThought(entry: WorkLogEntry, quote: TranscriptEndpoint["quote"]) {
  const text = (quote ? quote.text : (entry.detail ?? "")).trim();
  if (text.length === 0) return null;
  const markdown = (quote ? (quote.markdown ?? quote.text) : (entry.detail ?? "")).trim();
  // oxlint-disable-next-line t3code/no-untranslated-copy -- citation text sent to the agent
  return { text: `Thinking:\n${text}`, markdown: `**Thinking**\n\n${markdown}` };
}

function renderTool(entry: WorkLogEntry, workspaceRoot: string | undefined) {
  const label = workEntryDisplayLabel(entry, workspaceRoot).trim() || entry.label;
  const name = entry.toolTitle?.trim();
  const status = toolStatus(entry);
  const rawDetail = entry.detail?.trim();
  const detail =
    rawDetail && rawDetail !== label ? truncate(rawDetail, TOOL_DETAIL_MAX_LENGTH) : null;
  const heading = ["Tool call", name, status].filter(Boolean).join(" · ");
  return {
    text: [`${heading}: ${label}`, detail].filter(Boolean).join("\n"),
    markdown: [`**${heading}:** ${codeSpan(label)}`, detail ? fence(detail) : null]
      .filter(Boolean)
      .join("\n\n"),
  };
}

/**
 * Quotes every message, tool call, and thought from one endpoint to the other, in timeline
 * order, so entries hidden by collapsed tool groups or folded turns are included as well.
 * Other activity is left out.
 */
export function buildTranscriptCitation({
  threadRef,
  entries,
  from,
  to,
  workspaceRoot,
}: {
  threadRef: ScopedThreadRef;
  entries: ReadonlyArray<TimelineEntry>;
  from: TranscriptEndpoint;
  to: TranscriptEndpoint;
  workspaceRoot: string | undefined;
}): AssistantCitation | null {
  let startIndex = entries.findIndex((entry) => transcriptItemId(entry) === from.itemId);
  let endIndex = entries.findIndex((entry) => transcriptItemId(entry) === to.itemId);
  if (startIndex < 0 || endIndex < 0) return null;
  let [first, last] = [from, to];
  if (startIndex > endIndex) {
    [startIndex, endIndex] = [endIndex, startIndex];
    [first, last] = [to, from];
  }

  const segments: AssistantCitationSegment[] = [];
  const texts: string[] = [];
  const markdowns: string[] = [];
  for (let index = startIndex; index <= endIndex; index += 1) {
    const entry = entries[index]!;
    const quote = index === startIndex ? first.quote : index === endIndex ? last.quote : undefined;
    if (entry.kind === "work") {
      if (!workLogEntryIsToolLike(entry.entry)) continue;
      const rendered =
        entry.entry.tone === "thinking"
          ? renderThought(entry.entry, quote)
          : renderTool(entry.entry, workspaceRoot);
      if (!rendered) continue;
      segments.push({ kind: "tool", id: entry.entry.id });
      texts.push(rendered.text);
      markdowns.push(rendered.markdown);
      continue;
    }
    if (entry.kind !== "message" || entry.message.role === "system") continue;
    const { role } = entry.message;
    const text = quote
      ? quote.text
      : role === "user"
        ? assistantCitationsToPlainText(entry.message.text)
        : entry.message.text;
    const markdown = quote
      ? (quote.markdown ?? quote.text)
      : role === "user"
        ? renderAssistantCitationsAsText(entry.message.text)
        : entry.message.text;
    if (text.trim().length === 0) continue;
    const speaker = role === "user" ? "User" : "Assistant";
    segments.push({ kind: role, id: entry.message.id });
    texts.push(`${speaker}:\n${text.trim()}`);
    markdowns.push(`**${speaker}**\n\n${markdown.trim()}`);
  }
  if (segments.length === 0 || segments.length > ASSISTANT_CITATION_MAX_SEGMENTS) return null;

  const text = texts.join("\n\n");
  const markdown = markdowns.join("\n\n");
  return {
    version: 1,
    environmentId: threadRef.environmentId,
    threadId: threadRef.threadId,
    messageId: MessageId.make(segments[0]!.id),
    text,
    ...(markdown.length <= ASSISTANT_CITATION_MAX_MARKDOWN_LENGTH ? { markdown } : {}),
    start: 0,
    end: text.length,
    prefix: "",
    suffix: "",
    segments,
  };
}

/** The row that shows a timeline item: its message row, or the tool row that lists the call. */
function transcriptItemRowIndex(rows: ReadonlyArray<MessagesTimelineRow>, itemId: string): number {
  return rows.findIndex((row) => {
    if (row.kind === "message") return row.message.id === itemId;
    if (row.kind === "work") return row.groupedEntries.some((entry) => entry.id === itemId);
    if (row.kind === "work-live") {
      return row.entry.id === itemId || row.groupedEntries.some((entry) => entry.id === itemId);
    }
    return false;
  });
}

/** The first row showing any item a citation quotes, so a folded or collapsed start still lands. */
export function citationRowIndex(
  rows: ReadonlyArray<MessagesTimelineRow>,
  citation: { readonly messageId: string; readonly segments?: AssistantCitation["segments"] },
): number {
  if (!citation.segments) {
    return rows.findIndex(
      (row) =>
        (row.kind === "message" && row.message.id === citation.messageId) ||
        ((row.kind === "html-render" ||
          row.kind === "sent-message" ||
          row.kind === "proposed-plan") &&
          row.id === citation.messageId),
    );
  }
  for (const segment of citation.segments) {
    const index = transcriptItemRowIndex(rows, segment.id);
    if (index >= 0) return index;
  }
  return -1;
}
