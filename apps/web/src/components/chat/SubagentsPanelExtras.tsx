/**
 * Fork: what the Subagents panel adds to upstream's list: a drill-in agent detail, search, status
 * filter and sort shared with Lineage, the row details toggle, and summed usage.
 */
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { arrangeAgentTree, subagentSpawnedAt } from "@t3tools/client-runtime/state/agent-fleet";
import type {
  AgentListSubject,
  AgentListView,
} from "@t3tools/client-runtime/state/agent-list-view";
import { formatSubagentDisplayTitle } from "@t3tools/client-runtime/state/subagent-display";
import type { ThreadSubagentOverviewRow } from "@t3tools/client-runtime/state/thread-subagents";
import type { NodeId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2SubagentUsage } from "@t3tools/contracts/orchestrationV2";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as DateTime from "effect/DateTime";
import { T, useGT } from "gt-react";
import { ListCollapseIcon, ListIcon, PanelTopIcon } from "lucide-react";
import type { ReactNode } from "react";

import { selectAgentDrillStack, useAgentDrillStore } from "~/agentDrillStore";
import { useAgentListViewStore } from "~/agentListViewStore";
import { useRightPanelStore } from "~/rightPanelStore";
import { useThreadShell } from "~/state/entities";

import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { AgentDetailPanel } from "./AgentDetailPanel";
import { AgentListToolbar } from "./AgentListToolbar";

export const SUBAGENT_PAGE_SIZE = 50;

const RECORD_KEY_PREFIX = "subagent:";

/** The drill key of an agent: its child thread, or its record before the thread exists. */
export function subagentDrillKey(
  childThreadId: ThreadId | null,
  subagentId: NodeId | null | undefined,
): string | null {
  if (childThreadId !== null) return childThreadId;
  return subagentId ? `${RECORD_KEY_PREFIX}${subagentId}` : null;
}

function drillTarget(key: string): {
  readonly childThreadId: ThreadId | null;
  readonly subagentId: NodeId | undefined;
} {
  return key.startsWith(RECORD_KEY_PREFIX)
    ? { childThreadId: null, subagentId: key.slice(RECORD_KEY_PREFIX.length) as NodeId }
    : { childThreadId: key as ThreadId, subagentId: undefined };
}

/** Drills into an agent; a tool call from its preview opens it on that call. */
export function openSubagentDetail(
  threadRef: ScopedThreadRef,
  key: string,
  toolCallId?: TurnItemId,
): void {
  const store = useAgentDrillStore.getState();
  const { childThreadId } = drillTarget(key);
  if (toolCallId && childThreadId !== null)
    store.focusToolCall({ childThreadId, itemId: toolCallId });
  store.push(scopedThreadKey(threadRef), key);
}

/** The drilled-in agent's detail, with Back to the list or the agent one level up. */
export function SubagentDrillDetail(props: {
  readonly threadRef: ScopedThreadRef;
  readonly workspaceRoot: string | null;
  readonly children: ReactNode;
}) {
  const { threadRef } = props;
  const threadKey = scopedThreadKey(threadRef);
  const stack = useAgentDrillStore(selectAgentDrillStack(threadKey));
  const gt = useGT();
  const focused = stack.at(-1) ?? null;
  const previous = stack.length > 1 ? drillTarget(stack.at(-2)!).childThreadId : null;
  const previousShell = useThreadShell(
    previous === null ? null : scopeThreadRef(threadRef.environmentId, previous),
  );
  if (focused === null) return props.children;
  const target = drillTarget(focused);
  return (
    <AgentDetailPanel
      key={focused}
      parentRef={threadRef}
      childThreadId={target.childThreadId}
      subagentId={target.subagentId}
      workspaceRoot={props.workspaceRoot}
      backLabel={
        previous === null
          ? gt`Subagents`
          : formatSubagentDisplayTitle(previousShell?.title ?? gt`Agent`)
      }
      onBack={() => useAgentDrillStore.getState().back(threadKey)}
      onOpenInTab={(agent) => useRightPanelStore.getState().openAgent(threadRef, agent)}
      onOpenAgent={(agent) => useAgentDrillStore.getState().push(threadKey, agent.childThreadId)}
      onOpenRecord={(key) => useAgentDrillStore.getState().push(threadKey, key)}
    />
  );
}

function overviewRowSubject(row: ThreadSubagentOverviewRow, title: string): AgentListSubject {
  const record = row.rawSubagent ?? row.subagent;
  return {
    title,
    model: row.subagent?.model ?? null,
    status: row.status,
    usage: row.subagent?.usage ?? null,
    spawnedAt: subagentSpawnedAt(record, row.childShell),
    startedAt: row.startedAt ? DateTime.formatIso(row.startedAt) : null,
    completedAt: row.completedAt ? DateTime.formatIso(row.completedAt) : null,
  };
}

/** Upstream's rows as a tree under the shared Lineage view: filtered, sorted, in spawn order by default. */
export function arrangeSubagentRows(
  rows: ReadonlyArray<ThreadSubagentOverviewRow>,
  view: AgentListView,
  titleOf: (row: ThreadSubagentOverviewRow) => string,
) {
  const subjects = new Map(rows.map((row) => [row, overviewRowSubject(row, titleOf(row))]));
  const arranged = arrangeAgentTree(rows, view, {
    ownerOf: (row) => row.parentThreadId,
    childOf: (row) => row.childThreadId,
    subjectOf: (row) => subjects.get(row)!,
  });
  return { arranged, subjects: [...subjects.values()] };
}

const SUMMED_USAGE_FIELDS = [
  "inputTokens",
  "cachedInputTokens",
  "outputTokens",
  "reasoningOutputTokens",
  "toolUses",
] as const;

/** What the listed agents reported, summed; null when none reported usage. */
export function summarizeSubagentRowUsage(
  rows: ReadonlyArray<ThreadSubagentOverviewRow>,
): OrchestrationV2SubagentUsage | null {
  const usage: { totalTokens: number } & {
    -readonly [K in (typeof SUMMED_USAGE_FIELDS)[number]]?: number;
  } = { totalTokens: 0 };
  let hasUsage = false;
  for (const row of rows) {
    const reported = row.subagent?.usage;
    if (!reported) continue;
    hasUsage = true;
    usage.totalTokens += reported.totalTokens;
    for (const field of SUMMED_USAGE_FIELDS) {
      const value = reported[field];
      if (value !== undefined) usage[field] = (usage[field] ?? 0) + value;
    }
  }
  return hasUsage ? usage : null;
}

function ToolbarIconButton(props: {
  readonly label: string;
  readonly pressed?: boolean;
  readonly onClick: () => void;
  readonly children: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            type="button"
            size="icon-xs"
            variant="ghost-muted"
            aria-label={props.label}
            aria-pressed={props.pressed}
            onClick={props.onClick}
          />
        }
      >
        {props.children}
      </TooltipTrigger>
      <TooltipPopup>{props.label}</TooltipPopup>
    </Tooltip>
  );
}

/** Search, status filter and sort, the row details toggle, and a link to Lineage. */
export function SubagentsPanelToolbar(props: {
  readonly statusCounts: Parameters<typeof AgentListToolbar>[0]["statusCounts"];
  readonly showSearch: boolean;
  readonly onShowLineage?: (() => void) | undefined;
}) {
  const gt = useGT();
  const view = useAgentListViewStore((state) => state.view);
  const setView = useAgentListViewStore((state) => state.setView);
  const showDetails = useAgentListViewStore((state) => state.showRowDetails);
  const setShowDetails = useAgentListViewStore((state) => state.setShowRowDetails);
  return (
    <div className="flex items-center gap-1 px-2 pt-2">
      <div className="min-w-0 flex-1">
        {props.showSearch ? (
          <AgentListToolbar view={view} statusCounts={props.statusCounts} onChange={setView} />
        ) : null}
      </div>
      <div className="flex items-center pb-1">
        <ToolbarIconButton
          label={showDetails ? gt`Hide agent details` : gt`Show agent details`}
          pressed={!showDetails}
          onClick={() => setShowDetails(!showDetails)}
        >
          {showDetails ? <ListCollapseIcon /> : <ListIcon />}
        </ToolbarIconButton>
        {props.onShowLineage ? (
          <ToolbarIconButton label={gt`Show in Lineage`} onClick={props.onShowLineage}>
            <PanelTopIcon />
          </ToolbarIconButton>
        ) : null}
      </div>
    </div>
  );
}

/** Shown when the search or status filter hides every agent. */
export function SubagentsNoMatches() {
  const view = useAgentListViewStore((state) => state.view);
  const setView = useAgentListViewStore((state) => state.setView);
  return (
    <div className="flex flex-col items-center gap-2 px-4 py-8 text-center">
      <p className="text-xs text-muted-foreground">
        <T>No agents match these filters.</T>
      </p>
      <Button
        size="xs"
        variant="outline"
        onClick={() => setView({ ...view, statuses: [], query: "" })}
      >
        <T>Clear filters</T>
      </Button>
    </div>
  );
}
