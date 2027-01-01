import type { AssistantCitation } from "@t3tools/contracts/assistantCitations";

import {
  MARKDOWN_CHROME_SELECTOR,
  mathWrapperOf,
  serializeSelectedMarkdownQuote,
} from "@t3tools/shared/markdownClipboard";
import type { readHtmlRenderSelection } from "@t3tools/shared/htmlRender";
import type { MouseEvent } from "react";

export {
  createAssistantTextSelector,
  findAssistantCitationText,
} from "@t3tools/shared/assistantCitations";
import {
  createAssistantTextSelector,
  findAssistantCitationText,
  splitsSurrogatePair,
  type AssistantTextSelector,
} from "@t3tools/shared/assistantCitations";
export type { AssistantTextSelector } from "@t3tools/shared/assistantCitations";

/** A quote in a sandboxed frame, whose text this page can place but not reach. */
type FrameQuote = { frame: HTMLIFrameElement; getBoundingClientRect: () => DOMRect };

export type AssistantCitationSourceAnchor = {
  source: HTMLElement;
  range: Range | FrameQuote;
  viewport: HTMLElement;
  /** Where Cite was clicked, relative to `source`. */
  clickedAt?: { x: number; y: number };
};

/** Undefined for the full-screen preview, which is outside the timeline and closes on Cite. */
export function frameCitationSourceAnchor(
  frame: HTMLIFrameElement,
  selection: NonNullable<ReturnType<typeof readHtmlRenderSelection>>,
): AssistantCitationSourceAnchor | undefined {
  const source = frame.closest<HTMLElement>("[data-assistant-citation-source]");
  const viewport = source?.closest<HTMLElement>("[data-assistant-citation-viewport]");
  if (!source || !viewport) return undefined;
  const { left, right, top, bottom } = selection;
  const getBoundingClientRect = () => {
    const box = frame.getBoundingClientRect();
    return new DOMRect(box.left + left, box.top + top, (right ?? box.width) - left, bottom - top);
  };
  return { source, viewport, range: { frame, getBoundingClientRect } };
}

/** Keyboard activation reports detail 0. Keep the editor clear of a tapping finger. */
export function withCiteClick(
  anchor: AssistantCitationSourceAnchor,
  event: MouseEvent<HTMLButtonElement>,
): AssistantCitationSourceAnchor {
  if (
    event.detail === 0 ||
    ("pointerType" in event.nativeEvent && event.nativeEvent.pointerType === "touch")
  ) {
    return anchor;
  }
  const source = anchor.source.getBoundingClientRect();
  return {
    ...anchor,
    clickedAt: { x: event.clientX - source.left, y: event.clientY - source.top },
  };
}

export function findAssistantCitationSourceAnchor(
  document: Document,
  citation: AssistantCitation,
): AssistantCitationSourceAnchor | null {
  // A transcript excerpt spans rows; it has no single source to anchor beside.
  if (citation.segments) return null;
  const source = [
    ...document.querySelectorAll<HTMLElement>("[data-assistant-citation-source]"),
  ].find(
    (element) =>
      element.dataset.assistantCitationSource === citation.messageId &&
      element.dataset.assistantCitationEnvironment === citation.environmentId &&
      element.dataset.assistantCitationThread === citation.threadId,
  );
  const viewport = source?.closest<HTMLElement>("[data-assistant-citation-viewport]");
  if (!source || !viewport) return null;
  const range = resolveAssistantCitationRange(source, citation);
  return range ? { source, range, viewport } : null;
}

const CONTROL_SELECTOR = "button, input, textarea, select, [role=button], [contenteditable]";
const EXCLUDED_SELECTOR = `${CONTROL_SELECTOR}, ${MARKDOWN_CHROME_SELECTOR}, [hidden], [aria-hidden=true], script, style, template, noscript, svg`;
const BLOCK_SELECTOR =
  "address, article, aside, blockquote, dd, div, dl, dt, figcaption, figure, footer, h1, h2, h3, h4, h5, h6, header, hr, li, main, nav, ol, p, pre, section, table, td, th, tr, ul";

/** A text node, or a whole rendered formula standing for its TeX. */
type TextChunk = { node: Text | Element; start: number; end: number };

const isText = (node: Node): node is Text => node.nodeType === 3;

function readAssistantText(root: HTMLElement) {
  const parts: string[] = [];
  const chunks: TextChunk[] = [];
  let length = 0;
  let separator = false;

  const append = (node: Text | Element, text: string) => {
    if (separator && length > 0) {
      parts.push("\n");
      length += 1;
    }
    separator = false;
    chunks.push({ node, start: length, end: length + text.length });
    parts.push(text);
    length += text.length;
  };

  const visit = (node: Node) => {
    if (node.nodeType === 3) {
      const text = node as Text;
      if (text.length > 0) append(text, text.data);
      return;
    }
    if (node.nodeType !== 1) return;
    const element = node as Element;
    if (element.matches(EXCLUDED_SELECTOR)) return;
    const block = element.matches(BLOCK_SELECTOR);
    if (block || element.tagName === "BR") separator = true;
    if (element.matches("[data-markdown-math]")) {
      append(element, element.getAttribute("data-markdown-copy")?.trim() ?? "");
    } else {
      for (const child of element.childNodes) visit(child);
    }
    if (block) separator = true;
  };

  visit(root);
  return { text: parts.join(""), chunks };
}

function excludedAncestor(node: Node): Element | null {
  const element = node.nodeType === 1 ? (node as Element) : node.parentElement;
  return element?.closest(EXCLUDED_SELECTOR) ?? null;
}

function isUsableRange(root: HTMLElement, range: Range): boolean {
  if (
    range.collapsed ||
    !root.contains(range.startContainer) ||
    !root.contains(range.endContainer) ||
    excludedAncestor(range.startContainer) !== null ||
    excludedAncestor(range.endContainer) !== null
  ) {
    return false;
  }
  return true;
}

function isUnselectable(text: Text): boolean {
  const element = mathWrapperOf(text.parentElement) ?? text.parentElement;
  if (element?.closest(MARKDOWN_CHROME_SELECTOR)) return true;
  const view = element?.ownerDocument?.defaultView;
  return !!element && !!view && view.getComputedStyle(element).userSelect === "none";
}

function selectedTextBoundary(range: Range, node: Node, last: boolean): Text | null {
  if (!range.intersectsNode(node)) return null;
  if (node.nodeType === 3) {
    const text = node as Text;
    const start = node === range.startContainer ? range.startOffset : 0;
    const end = node === range.endContainer ? range.endOffset : text.length;
    // Triple-click ranges include unselected text from unselectable rows and the next response.
    return start < end && !isUnselectable(text) ? text : null;
  }
  for (
    let child = last ? node.lastChild : node.firstChild;
    child !== null;
    child = last ? child.previousSibling : child.nextSibling
  ) {
    const boundary = selectedTextBoundary(range, child, last);
    if (boundary !== null) return boundary;
  }
  return null;
}

/** Captures the ordered native range, including selections dragged backwards. */
/** `sourceSelector` names the element a selection must stay inside to be quotable. */
export function captureAssistantTextSelection(
  viewport: HTMLElement,
  selection: Selection | null,
  sourceSelector = "[data-assistant-citation-source]",
): { source: HTMLElement; selector: AssistantTextSelector; range: Range } | null {
  if (selection === null || selection.isCollapsed || selection.rangeCount !== 1) return null;
  const range = selection.getRangeAt(0).cloneRange();
  const first = selectedTextBoundary(range, range.commonAncestorContainer, false);
  const last = selectedTextBoundary(range, range.commonAncestorContainer, true);
  if (first === null || last === null) return null;
  const source = first.parentElement?.closest<HTMLElement>(sourceSelector);
  if (!source || !viewport.contains(source)) return null;

  // Paragraph selection can end at the next block's offset 0 or a parent
  // boundary. Validate the text actually selected, not that empty endpoint.
  // An endpoint inside a formula's glyphs takes in the whole formula.
  const startFormula = mathWrapperOf(first.parentElement);
  const endFormula = mathWrapperOf(last.parentElement);
  if (startFormula) range.setStartBefore(startFormula);
  else range.setStart(first, first === range.startContainer ? range.startOffset : 0);
  if (endFormula) range.setEndAfter(endFormula);
  else range.setEnd(last, last === range.endContainer ? range.endOffset : last.length);
  if (!isUsableRange(source, range)) return null;

  const selector = rangeSelector(source, range);
  return selector === null ? null : { source, selector, range };
}

function rangeSelector(source: HTMLElement, range: Range): AssistantTextSelector | null {
  const stream = readAssistantText(source);
  let rawStart: number | null = null;
  let rawEnd = 0;
  for (const chunk of stream.chunks) {
    if (!range.intersectsNode(chunk.node)) continue;
    const start = range.startContainer === chunk.node ? range.startOffset : 0;
    const end = range.endContainer === chunk.node ? range.endOffset : chunk.end - chunk.start;
    if (start === end) continue;
    rawStart ??= chunk.start + start;
    rawEnd = chunk.start + end;
  }
  if (rawStart === null) return null;
  return createAssistantTextSelector(stream.text, rawStart, rawEnd);
}

/** A tool call's row in the timeline. Its id is the call's turn item id. */
export const TRANSCRIPT_TOOL_SELECTOR = "[data-work-entry-id]";

/** The transcript item a node sits in: a tool call, or the message its timeline row shows. */
export function transcriptItemIdAt(viewport: HTMLElement, node: Node | null): string | null {
  const element = node?.nodeType === 1 ? (node as Element) : (node?.parentElement ?? null);
  const tool = element?.closest<HTMLElement>(TRANSCRIPT_TOOL_SELECTOR);
  if (tool && viewport.contains(tool)) return tool.dataset.workEntryId ?? null;
  const row = element?.closest<HTMLElement>("[data-timeline-row-id]");
  return row && viewport.contains(row) ? (row.dataset.messageId ?? null) : null;
}

export type TranscriptQuote = { text: string; markdown: string; range: Range };

/** One end of a selection, and the part of its assistant response a quote takes, if any. */
export type TranscriptSelectionEdge = { itemId: string; quote?: TranscriptQuote };

function edgeQuote(
  viewport: HTMLElement,
  node: Text,
  range: Range,
  side: "first" | "last",
  part: "selected" | "extended",
): TranscriptQuote | undefined {
  const source = node.parentElement?.closest<HTMLElement>("[data-assistant-citation-source]");
  if (!source || !viewport.contains(source)) return undefined;
  const quoted = source.ownerDocument.createRange();
  quoted.selectNodeContents(source);
  const clipsStart =
    source.contains(range.startContainer) && (part === "selected" || side === "first");
  const clipsEnd = source.contains(range.endContainer) && (part === "selected" || side === "last");
  if (clipsStart) quoted.setStart(range.startContainer, range.startOffset);
  if (clipsEnd) quoted.setEnd(range.endContainer, range.endOffset);
  const selector = rangeSelector(source, quoted);
  if (selector === null) return undefined;
  return { text: selector.text, markdown: serializeSelectedMarkdownQuote(quoted), range: quoted };
}

/**
 * The first and last transcript items a selection covers text in, in document order, or null
 * when it stays inside one item and `allowSingleItem` is off. `part` picks each end's quote:
 * the text selected in its response, or from that end to the response's far edge, for an
 * excerpt that grows past it.
 */
export function captureTranscriptSelectionEdges(
  viewport: HTMLElement,
  selection: Selection | null,
  { part, allowSingleItem = false }: { part: "selected" | "extended"; allowSingleItem?: boolean },
): { first: TranscriptSelectionEdge; last: TranscriptSelectionEdge; range: Range } | null {
  if (selection === null || selection.isCollapsed || selection.rangeCount !== 1) return null;
  const range = selection.getRangeAt(0).cloneRange();
  if (!viewport.contains(range.commonAncestorContainer)) return null;
  const firstNode = selectedTextBoundary(range, range.commonAncestorContainer, false);
  const lastNode = selectedTextBoundary(range, range.commonAncestorContainer, true);
  if (firstNode === null || lastNode === null) return null;
  const firstId = transcriptItemIdAt(viewport, firstNode);
  const lastId = transcriptItemIdAt(viewport, lastNode);
  if (firstId === null || lastId === null || (firstId === lastId && !allowSingleItem)) return null;
  const firstQuote = edgeQuote(viewport, firstNode, range, "first", part);
  const lastQuote = edgeQuote(viewport, lastNode, range, "last", part);
  return {
    first: { itemId: firstId, ...(firstQuote ? { quote: firstQuote } : {}) },
    last: { itemId: lastId, ...(lastQuote ? { quote: lastQuote } : {}) },
    range,
  };
}

/** How much of a response a reply carries: enough to recognise it, not to resend it. */
const RESPONSE_OPENING_LENGTH = 300;

/** The opening of a response. Falls back to the raw text when the source is virtualized away or
 * renders no text, as in an image-only response. */
export function captureAssistantMessageOpening(
  source: HTMLElement | null,
  fallbackText: string,
): AssistantTextSelector | null {
  const rendered = source ? readAssistantText(source).text : "";
  const text = rendered.trim() ? rendered : fallbackText;
  const rawStart = text.length - text.trimStart().length;
  let rawEnd = Math.min(text.trimEnd().length, rawStart + RESPONSE_OPENING_LENGTH);
  if (splitsSurrogatePair(text, rawEnd)) rawEnd -= 1;
  return createAssistantTextSelector(text, rawStart, rawEnd);
}

function rawTextOffset(text: string, normalizedOffset: number): number {
  let offset = 0;
  for (const match of text.matchAll(/\s+|\S+/g)) {
    const whitespace = /\s/.test(match[0][0]!);
    const length = whitespace ? 1 : match[0].length;
    if (normalizedOffset <= offset + length) {
      return (
        match.index +
        (whitespace && normalizedOffset > offset ? match[0].length : normalizedOffset - offset)
      );
    }
    offset += length;
  }
  return text.length;
}

export function resolveAssistantCitationRange(
  root: HTMLElement,
  selector: AssistantTextSelector,
): Range | null {
  if (excludedAncestor(root) !== null) return null;
  const stream = readAssistantText(root);
  const match = findAssistantCitationText(stream.text, selector);
  if (match === null) return null;

  const start = rawTextOffset(stream.text, match.start);
  const end = rawTextOffset(stream.text, match.end);
  const first = stream.chunks.find((chunk) => chunk.end > start);
  const last = stream.chunks.findLast((chunk) => chunk.start < end);
  if (first === undefined || last === undefined) return null;

  const range = root.ownerDocument.createRange();
  // A match that touches a formula covers the formula as rendered.
  if (isText(first.node)) range.setStart(first.node, Math.max(0, start - first.start));
  else range.setStartBefore(first.node);
  if (isText(last.node)) range.setEnd(last.node, Math.min(last.node.length, end - last.start));
  else range.setEndAfter(last.node);
  return isUsableRange(root, range) ? range : null;
}
