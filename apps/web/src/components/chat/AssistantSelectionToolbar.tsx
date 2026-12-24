import { useAtomValue } from "@effect/atom-react";
import {
  ASSISTANT_CITATION_MAX_MARKDOWN_LENGTH,
  ASSISTANT_CITATION_MAX_TEXT_LENGTH,
  type AssistantCitation,
} from "@t3tools/contracts/assistantCitations";
import { MessageId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT } from "gt-react";
import { MessagesSquareIcon, QuoteIcon, Volume2Icon, XIcon } from "lucide-react";
import {
  type MouseEvent as ReactMouseEvent,
  use,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { resolveShortcutCommand, type ShortcutMatchContext } from "~/keybindings";
import {
  captureAssistantTextSelection,
  captureTranscriptSelectionEdges,
  TRANSCRIPT_TOOL_SELECTOR,
  transcriptItemIdAt,
  type AssistantCitationSourceAnchor,
  type TranscriptQuote,
} from "~/lib/assistantTextSelection";
import { isEditableFocused } from "~/lib/editableFocus";
import {
  isSelectionRectVisible,
  observeSelectionActions,
  resolveSelectionToolbarMaxWidth,
  resolveSelectionToolbarPosition,
  type SelectionPoint,
} from "~/lib/selectionActions";
import { useOwnerWindow } from "~/lib/ownerWindow";
import { usePortalContainer } from "../ui/portal-container";
import { serializeSelectedMarkdownQuote } from "@t3tools/shared/markdownClipboard";
import { assistantCitationLabel } from "@t3tools/shared/assistantCitations";
import type { TimelineEntry } from "../../session-logic";
import { Button } from "../ui/button";
import { buildTranscriptCitation, transcriptItemId } from "./transcriptCitation.logic";
import { TranscriptSelectionStyle } from "./TranscriptSelectionStyle";

const TRANSCRIPT_HIGHLIGHT_NAME = "t3-transcript-selection";

/**
 * Shift-clicking tool calls quotes whole timeline items. The anchor keeps the text selection
 * it started from, so the excerpt can begin partway through a response in either direction.
 */
type RowSelection = {
  anchor: { itemId: string; forward?: TranscriptQuote; backward?: TranscriptQuote };
  focusId: string;
};

/** Adds the selection's Markdown when it says more than the plain text and fits. */
function withSelectedMarkdown(citation: AssistantCitation, range: Range): AssistantCitation {
  const markdown = serializeSelectedMarkdownQuote(range);
  return markdown.trim().length === 0 ||
    markdown === citation.text ||
    markdown.length > ASSISTANT_CITATION_MAX_MARKDOWN_LENGTH
    ? citation
    : { ...citation, markdown };
}

/** Selected text that may run across rows, clipped by the viewport and any scrolling block. */
function isRangeVisible(range: Range, viewport: HTMLElement): boolean {
  const viewportRect = viewport.getBoundingClientRect();
  if (!isSelectionRectVisible(range.getBoundingClientRect(), [viewportRect])) return false;
  // A selection can cross blocks with different clipping ancestors.
  const document = viewport.ownerDocument;
  const view = document.defaultView;
  if (!view) return false;
  const common = range.commonAncestorContainer;
  const walker = document.createTreeWalker(common, NodeFilter.SHOW_TEXT);
  let node = common.nodeType === Node.TEXT_NODE ? common : walker.nextNode();
  for (; node; node = walker.nextNode()) {
    if (!range.intersectsNode(node)) continue;
    if (node.parentElement && view.getComputedStyle(node.parentElement).userSelect === "none")
      continue;
    const fragment = document.createRange();
    fragment.selectNodeContents(node);
    if (node === range.startContainer) fragment.setStart(node, range.startOffset);
    if (node === range.endContainer) fragment.setEnd(node, range.endOffset);
    if (!fragment.toString().trim()) continue;
    const lines = Array.from(fragment.getClientRects());
    if (!lines.some((line) => isSelectionRectVisible(line, [viewportRect]))) continue;
    const clips: Pick<DOMRect, "left" | "right" | "top" | "bottom">[] = [viewportRect];
    for (
      let element = node.parentElement;
      element && element !== viewport;
      element = element.parentElement
    ) {
      const style = view.getComputedStyle(element);
      const clipX = style.overflowX !== "visible";
      const clipY = style.overflowY !== "visible";
      if (!clipX && !clipY) continue;
      const bounds = element.getBoundingClientRect();
      const left = bounds.left + element.clientLeft;
      const top = bounds.top + element.clientTop;
      clips.push({
        left: clipX ? left : -Infinity,
        right: clipX ? left + element.clientWidth : Infinity,
        top: clipY ? top : -Infinity,
        bottom: clipY ? top + element.clientHeight : Infinity,
      });
    }
    if (lines.some((line) => isSelectionRectVisible(line, clips))) return true;
  }
  return false;
}

function wholeItemIds(citation: AssistantCitation | null, partialItemId?: string): string[] {
  return (citation?.segments ?? [])
    .map((segment) => segment.id)
    .filter((id) => id !== partialItemId);
}
import { BackgroundThreadContext, HiddenThreadContext } from "./backgroundThread";
import { primaryServerKeybindingsAtom } from "~/state/server";

export function AssistantSelectionToolbar({
  viewport,
  isWorking,
  threadRef,
  entries,
  workspaceRoot,
  actionBottom,
  onCite,
  getShortcutContext,
  onAskInSideChat,
  readFromHere,
}: {
  viewport: HTMLElement | null;
  isWorking: boolean;
  threadRef: ScopedThreadRef;
  entries: ReadonlyArray<TimelineEntry>;
  workspaceRoot: string | undefined;
  /** How far up the viewport's foot the picking action sits, clear of the composer. */
  actionBottom: number;
  onCite?: (citation: AssistantCitation, sourceAnchor?: AssistantCitationSourceAnchor) => boolean;
  getShortcutContext?: ((target?: EventTarget | null) => ShortcutMatchContext) | undefined;
  /** Starts a side chat whose unsent draft cites the selection; false keeps the selection. */
  onAskInSideChat?: (citation: AssistantCitation) => boolean;
  /** Reads a reply aloud from the start of the selection. */
  readFromHere?: {
    readonly canRead: (messageId: MessageId) => boolean;
    readonly read: (messageId: MessageId, node: Node, offset: number) => void;
  };
}) {
  const [selection, setSelection] = useState<{
    citation: AssistantCitation;
    placement: Pick<
      Parameters<typeof resolveSelectionToolbarPosition>[0],
      "bounds" | "selection" | "anchorLeft" | "release"
    >;
    sourceAnchor?: AssistantCitationSourceAnchor;
    range: Range;
    /** Items the selection quotes only part of, so their rows are not tinted whole. */
    partialItemIds?: ReadonlyArray<string>;
  } | null>(null);
  const [rowSelection, setRowSelection] = useState<RowSelection | null>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const pillRef = useRef<HTMLDivElement>(null);
  const citeButtonRef = useRef<HTMLButtonElement>(null);
  const actionsRef = useRef<ReturnType<typeof observeSelectionActions> | null>(null);
  const rowSelectionActive = rowSelection !== null;
  const rowSelectionActiveRef = useRef(rowSelectionActive);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- exposes selection state to native pointer handlers
  useLayoutEffect(() => {
    rowSelectionActiveRef.current = rowSelectionActive;
  }, [rowSelectionActive]);

  const itemIndex = (itemId: string) =>
    entries.findIndex((entry) => transcriptItemId(entry) === itemId);
  const rowQuote = (() => {
    if (!rowSelection) return undefined;
    const { anchor, focusId } = rowSelection;
    const anchorIndex = itemIndex(anchor.itemId);
    const focusIndex = itemIndex(focusId);
    if (anchorIndex < 0 || focusIndex < 0 || anchorIndex === focusIndex) return undefined;
    return anchorIndex < focusIndex ? anchor.forward : anchor.backward;
  })();
  const rowCitation = rowSelection
    ? buildTranscriptCitation({
        threadRef,
        entries,
        from: { itemId: rowSelection.anchor.itemId, ...(rowQuote ? { quote: rowQuote } : {}) },
        to: { itemId: rowSelection.focusId },
        workspaceRoot,
      })
    : null;

  const transcriptCitationFor = useEffectEvent(
    (edges: NonNullable<ReturnType<typeof captureTranscriptSelectionEdges>>) =>
      buildTranscriptCitation({
        threadRef,
        entries,
        from: edges.first,
        to: edges.last,
        workspaceRoot,
      }),
  );
  const isThought = useEffectEvent((itemId: string) => {
    const entry = entries[itemIndex(itemId)];
    return entry?.kind === "work" && entry.entry.tone === "thinking";
  });
  /** A shift-click that starts row selection grows the current text selection toward it. */
  const anchorFromTextSelection = useEffectEvent(
    (clickedId: string): RowSelection["anchor"] | null => {
      if (!viewport) return null;
      const edges = captureTranscriptSelectionEdges(
        viewport,
        viewport.ownerDocument.defaultView?.getSelection() ?? null,
        {
          part: "extended",
          allowSingleItem: true,
        },
      );
      if (!edges) return null;
      if (itemIndex(clickedId) >= itemIndex(edges.first.itemId)) {
        const { itemId, quote } = edges.first;
        return { itemId, ...(quote ? { forward: quote } : {}) };
      }
      const { itemId, quote } = edges.last;
      return { itemId, ...(quote ? { backward: quote } : {}) };
    },
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to native dismissal events for row selection
  useEffect(() => {
    if (!viewport || !rowSelectionActive) return;
    const clear = (event: Event) => {
      if (event instanceof KeyboardEvent) {
        if (event.key !== "Escape" || event.isComposing) return;
      } else {
        const pointer = event as PointerEvent;
        if (pointer.shiftKey || pillRef.current?.contains(pointer.target as Node)) return;
      }
      setRowSelection(null);
    };
    document.addEventListener("keydown", clear);
    document.addEventListener("pointerdown", clear, true);
    return () => {
      document.removeEventListener("keydown", clear);
      document.removeEventListener("pointerdown", clear, true);
    };
  }, [rowSelectionActive, viewport]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- owns the CSS highlight registry entry for the selected range
  useEffect(() => {
    const range = rowQuote?.range;
    const registry = typeof CSS !== "undefined" ? CSS.highlights : undefined;
    if (!range || typeof Highlight === "undefined" || !registry) return;
    const highlight = new Highlight(range);
    registry.set(TRANSCRIPT_HIGHLIGHT_NAME, highlight);
    return () => {
      if (registry.get(TRANSCRIPT_HIGHLIGHT_NAME) === highlight) {
        registry.delete(TRANSCRIPT_HIGHLIGHT_NAME);
      }
    };
  }, [rowQuote]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to native pointer events on the transcript viewport
  useEffect(() => {
    if (!viewport) return;
    // Tool rows toggle on click and are not selectable, so shift-click picks them instead.
    // Once picking, shift-clicking a message picks the whole message too.
    const pickedItemId = (event: MouseEvent) => {
      if (!event.shiftKey || event.button !== 0 || event.altKey || event.ctrlKey || event.metaKey) {
        return null;
      }
      const target = event.target instanceof Element ? event.target : null;
      const tool = target?.closest<HTMLElement>(TRANSCRIPT_TOOL_SELECTOR);
      if (tool && viewport.contains(tool)) return tool.dataset.workEntryId ?? null;
      return rowSelectionActiveRef.current ? transcriptItemIdAt(viewport, target) : null;
    };
    const keepSelection = (event: MouseEvent) => {
      if (pickedItemId(event) !== null) event.preventDefault();
    };
    const pick = (event: MouseEvent) => {
      const itemId = pickedItemId(event);
      if (itemId === null) return;
      event.preventDefault();
      event.stopPropagation();
      const anchor = rowSelectionActiveRef.current ? null : anchorFromTextSelection(itemId);
      viewport?.ownerDocument.defaultView?.getSelection()?.removeAllRanges();
      setSelection(null);
      setRowSelection((current) =>
        current
          ? { ...current, focusId: itemId }
          : { anchor: anchor ?? { itemId }, focusId: itemId },
      );
    };
    viewport.addEventListener("pointerdown", keepSelection, true);
    viewport.addEventListener("mousedown", keepSelection, true);
    viewport.addEventListener("click", pick, true);
    return () => {
      viewport.removeEventListener("pointerdown", keepSelection, true);
      viewport.removeEventListener("mousedown", keepSelection, true);
      viewport.removeEventListener("click", pick, true);
    };
  }, [viewport]);
  const backgroundThread = use(BackgroundThreadContext);
  const hiddenThread = use(HiddenThreadContext);
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const gt = useGT();
  const view = useOwnerWindow();
  const portalContainer = usePortalContainer();
  const handleKeyDown = useEffectEvent((event: KeyboardEvent) => {
    const toolbar = toolbarRef.current;
    if (!toolbar || event.isComposing || event.defaultPrevented) return;
    const citeButton = citeButtonRef.current;
    if (citeButton && !citeButton.disabled) {
      const context = getShortcutContext?.(event.target) ?? {
        editableFocus: isEditableFocused(event.target),
      };
      if (
        resolveShortcutCommand(event, keybindings, { context }) === "chat.citeSelection" &&
        // Screen readers can select reply text while focus stays in the composer.
        (!context.editableFocus ||
          (viewport !== null && captureAssistantTextSelection(viewport, view.getSelection())))
      ) {
        event.preventDefault();
        event.stopPropagation();
        citeButton.click();
        return;
      }
    }
    if (
      backgroundThread ||
      toolbar.contains(event.target as Node) ||
      event.key !== "Tab" ||
      event.shiftKey ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey
    ) {
      return;
    }
    const action = toolbar.querySelector<HTMLButtonElement>("button:enabled");
    if (!action) return;
    event.preventDefault();
    event.stopPropagation();
    action.focus({ preventScroll: true });
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures the toolbar DOM node and places it beside the selection before paint; its size follows the actions shown
  useLayoutEffect(() => {
    const toolbar = toolbarRef.current;
    if (!toolbar || !selection) return;
    const viewport = { width: view.innerWidth, height: view.innerHeight };
    // Set before measuring: a narrow timeline wraps the actions, which changes the height, and
    // an earlier position near the right edge would wrap them sooner.
    toolbar.style.left = "0px";
    toolbar.style.maxWidth = `${resolveSelectionToolbarMaxWidth({ bounds: selection.placement.bounds, viewport })}px`;
    const position = resolveSelectionToolbarPosition({
      ...selection.placement,
      release: onCite ? (selection.placement.release ?? null) : null,
      size: { width: toolbar.offsetWidth, height: toolbar.offsetHeight },
      viewport,
    });
    toolbar.style.left = `${position.x}px`;
    toolbar.style.top = `${position.y}px`;
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the working row can move the selection without a scroll or selectionchange
  useEffect(() => {
    if (!isWorking && toolbarRef.current) actionsRef.current?.selectionChanged();
  }, [isWorking]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to document selectionchange and keydown to track text selections in the viewport
  useEffect(() => {
    if (!viewport) return;
    const clear = () => setSelection(null);
    const update = (release: SelectionPoint | null) => {
      const nativeSelection = view.getSelection();
      const show = (
        citation: AssistantCitation,
        range: Range,
        sourceAnchor?: AssistantCitationSourceAnchor,
        partialItemIds?: ReadonlyArray<string>,
      ) => {
        const bounds = viewport.getBoundingClientRect();
        const rect = range.getBoundingClientRect();
        setSelection({
          citation,
          range,
          ...(sourceAnchor ? { sourceAnchor } : {}),
          ...(partialItemIds ? { partialItemIds } : {}),
          placement: {
            release,
            bounds,
            selection: rect,
            anchorLeft: sourceAnchor?.source.getBoundingClientRect().left ?? rect.left,
          },
        });
      };
      const edges = captureTranscriptSelectionEdges(viewport, nativeSelection, {
        part: "selected",
        allowSingleItem: true,
      });
      // Text inside one thought is quoted like a transcript excerpt, so agents read it as a thought.
      if (
        edges &&
        (edges.first.itemId !== edges.last.itemId ||
          (edges.first.quote !== undefined && isThought(edges.first.itemId)))
      ) {
        const citation = transcriptCitationFor(edges);
        const partialItemIds = [edges.first, edges.last]
          .filter((edge) => edge.quote !== undefined)
          .map((edge) => edge.itemId);
        if (citation && isRangeVisible(edges.range, viewport)) {
          show(citation, edges.range, undefined, partialItemIds);
        } else clear();
        return;
      }
      const captured = captureAssistantTextSelection(viewport, nativeSelection);
      const messageId = captured?.source.dataset.assistantCitationSource;
      if (
        !captured ||
        !messageId ||
        captured.source.closest(TRANSCRIPT_TOOL_SELECTOR) !== null ||
        !isRangeVisible(captured.range, viewport)
      ) {
        clear();
        return;
      }
      show(
        { version: 1, ...threadRef, messageId: MessageId.make(messageId), ...captured.selector },
        captured.range,
        { source: captured.source, range: captured.range, viewport },
      );
    };
    const actions = observeSelectionActions({
      element: viewport,
      getActionElement: () => toolbarRef.current,
      restoreAfterScroll: true,
      immediateMultiClick: true,
      onSelection: update,
      onDismiss: clear,
    });
    actionsRef.current = actions;
    // Cite belongs to whichever visible timeline owns the selection; Tab stays foreground-only.
    if (!hiddenThread) view.document.addEventListener("keydown", handleKeyDown, true);
    view.document.addEventListener("selectionchange", actions.selectionChanged);
    return () => {
      view.document.removeEventListener("keydown", handleKeyDown, true);
      view.document.removeEventListener("selectionchange", actions.selectionChanged);
      actions.dispose();
      actionsRef.current = null;
    };
  }, [hiddenThread, threadRef, view, viewport]);

  const pill =
    rowSelection && rowCitation && onCite ? (
      <RowSelectionPill
        pillRef={pillRef}
        citeButtonRef={citeButtonRef}
        hiddenThread={hiddenThread}
        bottom={actionBottom}
        citation={rowCitation}
        onCite={() => {
          if (onCite(rowCitation)) setRowSelection(null);
        }}
        onDismiss={() => setRowSelection(null)}
      />
    ) : null;
  const highlightedItemIds = rowSelection
    ? wholeItemIds(rowCitation, rowQuote ? rowSelection.anchor.itemId : undefined)
    : wholeItemIds(selection?.citation ?? null).filter(
        (id) =>
          !selection?.partialItemIds?.includes(id) &&
          selection?.citation.segments?.find((segment) => segment.id === id)?.kind === "tool",
      );
  const highlightStyle = <TranscriptSelectionStyle itemIds={highlightedItemIds} />;
  if (!selection) {
    return (
      <>
        {highlightStyle}
        {pill}
      </>
    );
  }
  const tooLong = selection.citation.text.length > ASSISTANT_CITATION_MAX_TEXT_LENGTH;
  const dismiss = () => {
    actionsRef.current?.cancel();
    setSelection(null);
  };
  const cite = (event: ReactMouseEvent<HTMLButtonElement>) => {
    let { sourceAnchor } = selection;
    // Keyboard activation reports detail 0. Keep the editor clear of a tapping finger.
    if (
      sourceAnchor &&
      event.detail > 0 &&
      !("pointerType" in event.nativeEvent && event.nativeEvent.pointerType === "touch")
    ) {
      const source = sourceAnchor.source.getBoundingClientRect();
      sourceAnchor = {
        ...sourceAnchor,
        clickedAt: { x: event.clientX - source.left, y: event.clientY - source.top },
      };
    }
    if (tooLong) return false;
    // A transcript excerpt rendered its Markdown when captured.
    const citation = selection.sourceAnchor
      ? withSelectedMarkdown(selection.citation, selection.range)
      : selection.citation;
    if (!onCite?.(citation, sourceAnchor)) return false;
    view.getSelection()?.removeAllRanges();
    dismiss();
    return true;
  };
  const askInSideChat = () => {
    if (tooLong || !onAskInSideChat?.(selection.citation)) return;
    view.getSelection()?.removeAllRanges();
    dismiss();
  };
  const { messageId } = selection.citation;
  const readable =
    selection.sourceAnchor !== undefined && readFromHere?.canRead(messageId) === true;
  const read = () => {
    const range = selection.sourceAnchor?.range;
    if (!range) return;
    readFromHere?.read(messageId, range.startContainer, range.startOffset);
    view.getSelection()?.removeAllRanges();
    dismiss();
  };
  return (
    <>
      {highlightStyle}
      {pill}
      {onCite || onAskInSideChat || readable
        ? createPortal(
            <div
              ref={toolbarRef}
              role="toolbar"
              aria-label={gt`Selection actions`}
              className="fixed z-50 flex max-w-[calc(100vw-1rem)] gap-1"
              onPointerDown={(event) => event.preventDefault()}
              onKeyDown={(event) => {
                event.stopPropagation();
                if (event.key === "Escape" && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  dismiss();
                }
              }}
            >
              {onCite ? (
                <Button
                  type="button"
                  size="xs"
                  variant="glass"
                  ref={citeButtonRef}
                  data-assistant-cite-action={
                    hiddenThread ? undefined : tooLong ? "disabled" : "enabled"
                  }
                  disabled={tooLong}
                  aria-label={
                    tooLong ? gt`Selection is too long to cite` : gt`Cite selection in composer`
                  }
                  onClick={cite}
                >
                  <QuoteIcon aria-hidden="true" className="size-3.5" />
                  {tooLong
                    ? gt`Shorten selection`
                    : gt({ context: "verb, button that quotes the selected text" })`Cite`}
                </Button>
              ) : null}
              {onAskInSideChat ? (
                <Button
                  type="button"
                  size="xs"
                  variant="glass"
                  disabled={tooLong}
                  onClick={askInSideChat}
                >
                  <MessagesSquareIcon aria-hidden="true" className="size-3.5" />
                  {gt`Ask in side chat`}
                </Button>
              ) : null}
              {readable ? (
                <Button type="button" size="xs" variant="glass" onClick={read}>
                  <Volume2Icon aria-hidden="true" className="size-3.5" />
                  {gt`Read from here`}
                </Button>
              ) : null}
            </div>,
            portalContainer ?? view.document.body,
          )
        : null}
    </>
  );
}

/** Row selection outlives scrolling, so its action stays put at the foot of the timeline. */
function RowSelectionPill({
  pillRef,
  citeButtonRef,
  hiddenThread,
  bottom,
  citation,
  onCite,
  onDismiss,
}: {
  pillRef: React.RefObject<HTMLDivElement | null>;
  citeButtonRef: React.RefObject<HTMLButtonElement | null>;
  hiddenThread: boolean;
  bottom: number;
  citation: AssistantCitation;
  onCite: () => void;
  onDismiss: () => void;
}) {
  const gt = useGT();
  const tooLong = citation.text.length > ASSISTANT_CITATION_MAX_TEXT_LENGTH;
  const label = assistantCitationLabel(citation);
  return (
    <div
      className="chat-selection-action pointer-events-none absolute z-30 flex justify-center px-4"
      style={{ bottom }}
    >
      <div ref={pillRef} className="pointer-events-auto flex min-w-0 items-center gap-1">
        <Button
          ref={citeButtonRef}
          type="button"
          size="sm"
          variant="ghost"
          disabled={tooLong}
          aria-label={
            tooLong ? gt`Selection is too long to cite` : gt`Cite ${{ label }} in composer`
          }
          className="min-w-0"
          onClick={onCite}
          data-assistant-cite-action={hiddenThread ? undefined : tooLong ? "disabled" : "enabled"}
        >
          <QuoteIcon aria-hidden="true" className="size-3.5" />
          <span className="truncate">
            {tooLong ? gt`Shorten selection` : gt`Cite ${{ label }}`}
          </span>
        </Button>
        <Button
          type="button"
          size="icon-xs"
          variant="glass"
          aria-label={gt`Clear selection`}
          onClick={onDismiss}
        >
          <XIcon aria-hidden="true" />
        </Button>
      </div>
    </div>
  );
}
