/**
 * Fork: an agent's compact transcript in the sidebar (see `agentTranscript.ts`). Rows use the
 * chat's work-log geometry and shared tool details, including hover previews. Withheld output
 * and edit diffs are fetched only while their details are open. The list is virtualized and follows the
 * newest activity only while it is scrolled to the end.
 */
import {
  LegendList,
  type LegendListRef,
  type MaintainScrollAtEndOptions,
} from "@legendapp/list/react";
import type { EnvironmentId, RunId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ProjectedTurnItem } from "@t3tools/contracts/orchestrationV2";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { TimestampFormat } from "@t3tools/contracts/settings";
import * as DateTime from "effect/DateTime";
import { useGT } from "gt-react";
import {
  BrainIcon,
  ChevronRightIcon,
  InfoIcon,
  TriangleAlertIcon,
  XIcon,
  type LucideIcon,
} from "lucide-react";
import { createContext, memo, use, useEffect, useRef, useState, type ReactElement } from "react";

import { cn } from "~/lib/utils";
import { formatSecondsTimestamp } from "~/timestampFormat";

import { elapsedBetween } from "../AgentStatus";
import { shouldPreserveAssistantLineBreaks } from "@t3tools/shared/assistantInsights";
import { markdownWithTypedBullets } from "@t3tools/shared/markdownBullets";
import ChatMarkdown from "../ChatMarkdown";
import { TOOL_KIND_ICONS } from "./agentToolKinds";
import { agentTranscriptToolRowIndex, type AgentTranscriptRow } from "./agentTranscript";
import { V2ItemInspector } from "./V2ItemInspector";
import { ToolCallDetails } from "./ToolCallDetail";
import { PreviewCard, PreviewCardPopup, PreviewCardTrigger } from "../ui/preview-card";
import { ThoughtPreviewContent } from "./ThoughtPreviewContent";
import { WorkLogDetails, WorkLogRow } from "./WorkLog";

interface AgentTranscriptContextValue {
  readonly environmentId: EnvironmentId;
  readonly childRef: ScopedThreadRef;
  readonly workspaceRoot: string | undefined;
  readonly timestampFormat: TimestampFormat;
  readonly expanded: ReadonlySet<string>;
  readonly toggle: (id: string) => void;
  readonly onOpenAgent: (childThreadId: ThreadId) => void;
  readonly onOpenThread: (threadId: ThreadId) => void;
  readonly onOpenTurnDiff: (runId: RunId, filePath?: string) => void;
}

const AgentTranscriptContext = createContext<AgentTranscriptContextValue | null>(null);

function useTranscriptContext(): AgentTranscriptContextValue {
  const context = use(AgentTranscriptContext);
  if (context === null) throw new Error("AgentTranscript rows need AgentTranscriptList.");
  return context;
}

const rowIcon = (Icon: LucideIcon, className?: string) => (
  <Icon aria-hidden className={cn("size-3.5 text-icon-muted", className)} />
);

const chevron = (expanded: boolean) => (
  <ChevronRightIcon
    aria-hidden
    className={cn(
      "size-3 shrink-0 text-icon-muted opacity-70 transition-transform duration-200",
      expanded && "rotate-90",
    )}
  />
);

/** Keyboard activation for the div-based disclosure rows. */
function toggleKeys(toggle: () => void) {
  return (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget) return;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      toggle();
    }
  };
}

/** The entry's time, as every transcript row shows it. */
function RowTime(props: { createdAt: string }) {
  const { timestampFormat } = useTranscriptContext();
  return (
    <span className="shrink-0 font-mono text-2xs tabular-nums text-muted-foreground/70">
      {formatSecondsTimestamp(props.createdAt, timestampFormat)}
    </span>
  );
}

function Inspector(props: { projectedItem: OrchestrationV2ProjectedTurnItem }) {
  const context = useTranscriptContext();
  return (
    <WorkLogDetails>
      <V2ItemInspector
        projectedItem={props.projectedItem}
        environmentId={context.environmentId}
        cwd={context.workspaceRoot}
        workspaceRoot={context.workspaceRoot}
        onOpenThread={context.onOpenThread}
        onOpenTurnDiff={context.onOpenTurnDiff}
      />
    </WorkLogDetails>
  );
}

function toolDuration(row: Extract<AgentTranscriptRow, { kind: "tool" }>): string {
  if (row.status === "running") return "…";
  const item = row.entry.projectedItem?.item;
  if (!item?.startedAt || !item.completedAt) return "";
  return elapsedBetween(DateTime.formatIso(item.startedAt), DateTime.formatIso(item.completedAt));
}

function ToolRow({ row }: { row: Extract<AgentTranscriptRow, { kind: "tool" }> }) {
  const context = useTranscriptContext();
  const gt = useGT();
  const expanded = context.expanded.has(row.id);
  const projectedItem = row.entry.projectedItem;
  const toggle = () => context.toggle(row.id);
  const failed = row.status === "failed";
  const details = (preview: boolean) => (
    <ToolCallDetails
      {...context}
      workEntry={row.entry}
      previewText={row.label}
      markdownCwd={context.workspaceRoot}
      activeThreadEnvironmentId={context.environmentId}
      icon={rowIcon(TOOL_KIND_ICONS[row.toolKind])}
      preview={preview}
    />
  );
  const line = (
    <WorkLogRow
      aria-label={failed ? gt`${{ label: row.label }}, failed` : row.label}
      {...(projectedItem
        ? {
            role: "button",
            tabIndex: 0,
            "aria-expanded": expanded,
            onClick: toggle,
            onKeyDown: toggleKeys(toggle),
          }
        : {})}
      icon={rowIcon(TOOL_KIND_ICONS[row.toolKind])}
      label={
        <span
          className={cn(
            "text-xs",
            row.status === "running" && "text-foreground",
            row.status === "stopped" && "text-muted-foreground",
          )}
        >
          {row.label}
        </span>
      }
      trailing={
        <span className="flex shrink-0 items-center gap-1">
          {failed ? <XIcon aria-hidden className="size-3 text-destructive" /> : null}
          <RowTime createdAt={row.createdAt} />
          <span className="min-w-8 text-right font-mono text-2xs tabular-nums text-muted-foreground/70">
            {toolDuration(row)}
          </span>
          {projectedItem ? chevron(expanded) : null}
        </span>
      }
    >
      {expanded && projectedItem ? (
        <WorkLogDetails kind="panel">{details(false)}</WorkLogDetails>
      ) : null}
    </WorkLogRow>
  );
  if (!projectedItem) return line;
  return (
    <PreviewCard>
      <PreviewCardTrigger render={line} delay={300} closeDelay={150} />
      {!expanded ? (
        <PreviewCardPopup side="left" align="start" className="w-md max-w-[calc(100vw-2rem)]">
          {details(true)}
        </PreviewCardPopup>
      ) : null}
    </PreviewCard>
  );
}

function ReasoningRow({ row }: { row: Extract<AgentTranscriptRow, { kind: "reasoning" }> }) {
  const context = useTranscriptContext();
  const expanded = context.expanded.has(row.id);
  const toggle = () => context.toggle(row.id);
  const line = (
    <WorkLogRow
      role="button"
      tabIndex={0}
      aria-expanded={expanded}
      onClick={toggle}
      onKeyDown={toggleKeys(toggle)}
      icon={rowIcon(BrainIcon)}
      label={<span className="text-xs italic">{row.text.replace(/\s+/g, " ")}</span>}
      trailing={
        <span className="flex shrink-0 items-center gap-1">
          <RowTime createdAt={row.createdAt} />
          {chevron(expanded)}
        </span>
      }
    >
      {expanded ? (
        row.projectedItem ? (
          <Inspector projectedItem={row.projectedItem} />
        ) : (
          <WorkLogDetails>
            <p className="whitespace-pre-wrap text-xs italic text-muted-foreground">{row.text}</p>
          </WorkLogDetails>
        )
      ) : null}
    </WorkLogRow>
  );
  return (
    <PreviewCard>
      <PreviewCardTrigger render={line} delay={300} closeDelay={150} />
      {!expanded ? (
        <PreviewCardPopup side="left" align="start" className="w-md max-w-[calc(100vw-2rem)]">
          <ThoughtPreviewContent
            streaming={row.streaming}
            timestamp={formatSecondsTimestamp(row.createdAt, context.timestampFormat)}
          >
            <ChatMarkdown
              text={row.text}
              cwd={context.workspaceRoot}
              threadRef={context.childRef}
              isStreaming={row.streaming}
              lineBreaks
              className="text-xs"
            />
          </ThoughtPreviewContent>
        </PreviewCardPopup>
      ) : null}
    </PreviewCard>
  );
}

function NoticeRow({ row }: { row: Extract<AgentTranscriptRow, { kind: "notice" }> }) {
  const context = useTranscriptContext();
  const expanded = context.expanded.has(row.id);
  const { childThreadId } = row;
  const icon = rowIcon(
    row.tone === "error" ? TriangleAlertIcon : InfoIcon,
    row.tone === "error" ? "text-destructive" : undefined,
  );
  const label = (
    <span className={cn("text-xs", row.tone === "error" && "text-destructive-foreground")}>
      {row.label}
    </span>
  );
  if (childThreadId !== null) {
    const open = () => context.onOpenAgent(childThreadId);
    return (
      <WorkLogRow
        role="button"
        tabIndex={0}
        onClick={open}
        onKeyDown={toggleKeys(open)}
        icon={icon}
        label={label}
        trailing={
          <span className="flex shrink-0 items-center gap-1">
            <RowTime createdAt={row.createdAt} />
            <ChevronRightIcon aria-hidden className="size-3 shrink-0 text-icon-muted" />
          </span>
        }
      />
    );
  }
  if (row.detail === null) {
    return (
      <WorkLogRow icon={icon} label={label} trailing={<RowTime createdAt={row.createdAt} />} />
    );
  }
  const toggle = () => context.toggle(row.id);
  return (
    <WorkLogRow
      role="button"
      tabIndex={0}
      aria-expanded={expanded}
      onClick={toggle}
      onKeyDown={toggleKeys(toggle)}
      icon={icon}
      label={label}
      trailing={
        <span className="flex shrink-0 items-center gap-1">
          <RowTime createdAt={row.createdAt} />
          {chevron(expanded)}
        </span>
      }
    >
      {expanded ? (
        <WorkLogDetails>
          <p className="whitespace-pre-wrap break-words text-xs text-muted-foreground">
            {row.detail}
          </p>
        </WorkLogDetails>
      ) : null}
    </WorkLogRow>
  );
}

const MESSAGE_HEADINGS = { assistant: "Agent", user: "Message", plan: "Plan" } as const;

function MessageRow({ row }: { row: Extract<AgentTranscriptRow, { kind: "message" }> }) {
  const context = useTranscriptContext();
  return (
    <div className="flex min-w-0 flex-col gap-0.5 px-0.5 py-1.5">
      <span className="flex items-center justify-between gap-2">
        <span className="text-3xs font-medium uppercase tracking-wider text-muted-foreground">
          {MESSAGE_HEADINGS[row.role]}
        </span>
        <RowTime createdAt={row.createdAt} />
      </span>
      {row.role === "user" ? (
        <p className="select-text whitespace-pre-wrap break-words text-xs text-foreground/85">
          {row.text}
        </p>
      ) : (
        <ChatMarkdown
          text={markdownWithTypedBullets(row.text)}
          cwd={context.workspaceRoot}
          threadRef={context.childRef}
          isStreaming={row.streaming}
          lineBreaks={shouldPreserveAssistantLineBreaks(row.text)}
          className="text-xs"
        />
      )}
    </div>
  );
}

const TranscriptRow = memo(function TranscriptRow({ row }: { row: AgentTranscriptRow }) {
  switch (row.kind) {
    case "message":
      return <MessageRow row={row} />;
    case "reasoning":
      return <ReasoningRow row={row} />;
    case "tool":
      return <ToolRow row={row} />;
    case "notice":
      return <NoticeRow row={row} />;
  }
});

// Follow the newest activity while scrolled to the end; reading history stays put.
const FOLLOW_NEWEST = {
  animated: false,
  on: { dataChange: true, itemLayout: true, layout: true },
} as const satisfies MaintainScrollAtEndOptions;

const renderRow = ({ item }: { item: AgentTranscriptRow }) => (
  <div className="px-2">
    <TranscriptRow row={item} />
  </div>
);

export function AgentTranscriptList(props: {
  readonly rows: ReadonlyArray<AgentTranscriptRow>;
  readonly environmentId: EnvironmentId;
  readonly childRef: ScopedThreadRef;
  readonly workspaceRoot: string | undefined;
  readonly timestampFormat: TimestampFormat;
  readonly onOpenAgent: (childThreadId: ThreadId) => void;
  readonly onOpenThread: (threadId: ThreadId) => void;
  readonly onOpenTurnDiff: (runId: RunId, filePath?: string) => void;
  /** Opens at the newest activity rather than the start, for an agent still working. */
  readonly startAtEnd: boolean;
  /** A tool call to expand and scroll to; a new `token` focuses it again. */
  readonly focus?: { readonly itemId: TurnItemId; readonly token: number } | null;
  /** Above the first row, such as the control that loads earlier activity. */
  readonly header?: ReactElement | null;
  /** Below the last row, such as how many rows a search left. */
  readonly footer?: ReactElement | null;
}) {
  // Kept here rather than in the rows, which unmount when scrolled out of view.
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const listRef = useRef<LegendListRef | null>(null);
  const { focus, rows } = props;
  // Each focus applies once, as soon as its row is listed: expanded during render, then
  // scrolled to. Rows streaming in later do not refocus.
  const [focusScroll, setFocusScroll] = useState<{ token: number; index: number } | null>(null);
  if (focus && focus.token !== focusScroll?.token) {
    const index = agentTranscriptToolRowIndex(rows, focus.itemId);
    const row = rows[index];
    if (row) {
      setFocusScroll({ token: focus.token, index });
      if (!expanded.has(row.id)) setExpanded(new Set(expanded).add(row.id));
    }
  }
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scrolls the imperative LegendList to the focused row
  useEffect(() => {
    if (focusScroll === null) return;
    void listRef.current?.scrollToIndex({
      index: focusScroll.index,
      animated: false,
      viewPosition: 0.3,
    });
  }, [focusScroll]);
  const toggle = (id: string) =>
    setExpanded((current) => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  const {
    environmentId,
    childRef,
    workspaceRoot,
    timestampFormat,
    onOpenAgent,
    onOpenThread,
    onOpenTurnDiff,
  } = props;
  const context = {
    environmentId,
    childRef,
    workspaceRoot,
    timestampFormat,
    expanded,
    toggle,
    onOpenAgent,
    onOpenThread,
    onOpenTurnDiff,
  };
  return (
    <AgentTranscriptContext value={context}>
      <LegendList<AgentTranscriptRow>
        ref={listRef}
        data={rows}
        keyExtractor={(row) => row.id}
        getItemType={(row) => row.kind}
        renderItem={renderRow}
        estimatedItemSize={28}
        initialScrollAtEnd={props.startAtEnd && !focus}
        maintainScrollAtEnd={FOLLOW_NEWEST}
        ListHeaderComponent={props.header ?? null}
        ListFooterComponent={
          <>
            {props.footer ?? null}
            <div className="h-2" />
          </>
        }
        className="h-full min-h-0 overflow-x-hidden overscroll-y-contain [overflow-anchor:none]"
      />
    </AgentTranscriptContext>
  );
}
