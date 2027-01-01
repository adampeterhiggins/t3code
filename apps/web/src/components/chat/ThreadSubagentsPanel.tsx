import { useAtomValue } from "@effect/atom-react";
import { textDirection } from "~/textDirection";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  sideThreadComposer,
  sideThreadKindOf,
  type SideThreadOpenIntent,
} from "@t3tools/client-runtime/side-thread";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import {
  agentListStatusCounts,
  isAgentListViewFiltered,
} from "@t3tools/client-runtime/state/agent-list-view";
import {
  formatSubagentDisplayTitle,
  resolveSubagentMetadata,
  subagentCardDetail,
  subagentDetailPreview,
  summarizeSubagentStatuses,
} from "@t3tools/client-runtime/state/subagent-display";
import {
  formatSubagentTokenCount,
  isTerminalSubagentStatus,
  promptTitle,
  type RuntimeSubagent,
} from "@t3tools/client-runtime/state/subagentRuntime";
import {
  deriveThreadSubagentsOverview,
  type ThreadSubagentOverviewRow,
} from "@t3tools/client-runtime/state/thread-subagents";
import { subagentRequest, threadFamilyRead } from "@t3tools/client-runtime/state/threads";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type {
  OrchestrationV2Subagent,
  OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";

import { type ServerProvider } from "@t3tools/contracts/server";
import { type TurnItemId } from "@t3tools/contracts/baseSchemas";
import { deriveSubagentElapsedMs } from "@t3tools/shared/orchestrationTiming";
import { useNavigate } from "@tanstack/react-router";
import * as DateTime from "effect/DateTime";
import { part, plural, T, useGT, useMessages, Var } from "gt-react";
import {
  ArrowUpRightIcon,
  BotIcon,
  ChevronDownIcon,
  GitBranchIcon,
  GitForkIcon,
  InfoIcon,
  SquareIcon,
} from "lucide-react";
import { createContext, Fragment, use, useState, type MouseEvent, type ReactNode } from "react";

import { useAgentListViewStore } from "~/agentListViewStore";
import { RelativeTime } from "~/components/RelativeTime";
import { useSideThreadTrigger } from "~/hooks/useSideThreadTrigger";
import { openSideThread } from "~/lib/sideChatPane";
import { cn } from "~/lib/utils";
import { requestWorkspaceFocus } from "~/lib/workspaceFocus";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { selectThreadRightPanelState, useRightPanelStore } from "~/rightPanelStore";
import {
  readThreadShell,
  useDescendantSubagentShells,
  useHiddenThreadKeys,
  useProjects,
  useQuietThreadProjection,
  useQuietThreadShell,
  useReopenedRemoteTasks,
  useServerConfigs,
} from "~/state/entities";
import {
  useEnvironmentConnected,
  useEnvironmentProvidersIgnoringCheckedAt,
} from "~/state/environments";
import { useLinkedThreadOpener } from "~/state/linkedThreadView";
import { orchestrationEnvironment } from "~/state/orchestration";
import { useEnvironmentQuery } from "~/state/query";
import { useEnvironmentScope } from "~/state/session";
import { threadEnvironment, threadFamilies } from "~/state/threads";
import { useAtomCommand } from "~/state/use-atom-command";
import { buildThreadRouteParams } from "~/threadRoutes";

import { ContextPreviewHover } from "../contextPreviewRegistry";
import type { SubagentPreviewProps } from "../contextPreviews";
import { useOpenThreadFamily } from "../ThreadRouteView";
import { Button } from "../ui/button";
import { MiddleTruncate } from "../ui/middle-truncate";
import { ScrollArea } from "../ui/scroll-area";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipProvider, TooltipTrigger } from "../ui/tooltip";
import { AgentUsageFooter } from "./AgentActivityParts";
import { AgentElapsed, WorkflowMemberElapsed } from "./AgentElapsed";
import { attachAgentToChat } from "./agentReferences";
import { useAgentContextMenu, type AgentMenuTarget } from "./agentContextMenu";
import { SubagentActivityLine } from "./SubagentActivityLine";
import {
  arrangeSubagentRows,
  openSubagentDetail,
  SUBAGENT_PAGE_SIZE,
  SubagentDrillDetail,
  subagentDrillKey,
  SubagentsNoMatches,
  SubagentsPanelToolbar,
  summarizeSubagentRowUsage,
} from "./SubagentsPanelExtras";
import { phaseElapsed } from "./ThreadLineageWorkflowRow";
import { ThreadRelationshipIcon, threadRelationshipStatusLabel } from "./ThreadRelationshipIcon";
import { EnvironmentSubagentAvatar } from "./V2LifecycleRow";
import {
  resolvePanelSubagentStopTarget,
  toSubagentElapsedInput,
  type PanelSubagentStopTarget,
} from "./threadSubagentsPanel.logic";

const ROW_CLASS =
  "group/subagent-row relative flex w-full items-center gap-2.5 rounded-md py-1.5 pr-1.5 text-left transition-colors hover:bg-accent/60";
const HOVER_HIDE_CLASS =
  "transition-opacity group-hover/subagent-row:opacity-0 group-has-[[data-subagent-action]:focus-visible]/subagent-row:opacity-0 pointer-coarse:opacity-0";
const TRIGGER_CLASS =
  "flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70";

interface PanelCtxValue {
  readonly threadRef: ScopedThreadRef;
  readonly currentThread: Pick<
    OrchestrationV2ThreadShell,
    "projectId" | "worktreePath" | "branch"
  > | null;
  readonly currentProject: ReturnType<typeof useProjects>[number] | undefined;
  readonly projectsById: ReadonlyMap<string, ReturnType<typeof useProjects>[number]>;
  readonly providers: ReadonlyArray<ServerProvider> | undefined;
  readonly providersByInstanceId: ReadonlyMap<string, ServerProvider>;
  readonly providersByEnvironment: ReadonlyMap<string, ReadonlyArray<ServerProvider>>;
  readonly openSurfaceIds: ReadonlySet<string>;
  readonly workflowMemberDescendants: ReadonlyMap<
    ThreadId,
    ReadonlyArray<ThreadSubagentOverviewRow>
  >;
  readonly stoppingId: string | null;
  readonly expandedWorkflows: ReadonlyMap<string, boolean>;
  readonly openPhases: ReadonlyMap<string, ReadonlyMap<number, boolean>>;
  readonly setWorkflowExpanded: (rowKey: string, expanded: boolean) => void;
  readonly setPhaseOpen: (rowKey: string, phaseIndex: number, open: boolean) => void;
  readonly canOperate: boolean;
  readonly canOperateWorkflow: boolean;
  readonly openSideThread: (threadId: ThreadId, intent: SideThreadOpenIntent) => void;
  readonly openInMain: (threadId: ThreadId) => void;
  readonly stopTarget: (stopKey: string, target: PanelSubagentStopTarget) => void;
  readonly workspaceRoot: string | null;
  readonly showDetails: boolean;
  readonly openAgentMenu: (event: MouseEvent<HTMLElement>, target: AgentMenuTarget) => void;
  readonly sideThreadTrigger: ReturnType<typeof useSideThreadTrigger>;
}

const PanelCtx = createContext<PanelCtxValue | null>(null);

function nonEmptyTitle(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : null;
}

function formatCompactPreview(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const cleaned = raw
    .replace(/^Requested model [^;\n]+;\s*the provider reported running [^\n]+?\.(?=\s|$)\s*/i, "")
    // Brackets that are no link are matched and kept whole, up to the last `](` that the same
    // whitespace breaks: retrying from each `[` is quadratic.
    .replace(
      /\[([^\]]+)(?:$|\](?:(\([^)\s]*(?:\)|$))|\((?:[^)\s]*\]\()?)?)/g,
      (match, label: string, destination?: string) => (destination === undefined ? match : label),
    )
    .replace(/[*`#]+/g, "")
    .trim();
  return subagentCardDetail(cleaned.length > 0 ? cleaned : raw);
}

function subagentRowTitle(row: ThreadSubagentOverviewRow, fallback: string): string {
  const { subagent } = row;
  return formatSubagentDisplayTitle(
    nonEmptyTitle(row.workflowGroup?.workflow.workflowName) ??
      nonEmptyTitle(row.childShell?.title) ??
      nonEmptyTitle(subagent?.title) ??
      (subagent && subagent.prompt.trim().length > 0 ? promptTitle(subagent.prompt) : null) ??
      fallback,
  );
}

/**
 * Fork: a row opens its child thread like upstream (or the agent's detail when it has no thread);
 * alt-click attaches it to the chat and right-click opens the agent menu.
 */
function agentRowTrigger(
  ctx: PanelCtxValue,
  input: {
    readonly ownerThreadId: ThreadId;
    readonly childThreadId: ThreadId | null;
    readonly subagentId: OrchestrationV2Subagent["id"] | null;
    readonly title: string;
  },
) {
  const key = subagentDrillKey(input.childThreadId, input.subagentId);
  if (key === null) return null;
  const menuTarget: AgentMenuTarget | null =
    input.childThreadId !== null
      ? {
          childThreadId: input.childThreadId,
          title: input.title,
          ownerThreadId: input.ownerThreadId,
        }
      : input.subagentId
        ? { childThreadId: null, subagentId: input.subagentId, title: input.title }
        : null;
  const childThreadId = input.childThreadId;
  const openThread =
    childThreadId !== null
      ? ctx.sideThreadTrigger((intent) => ctx.openSideThread(childThreadId, intent))
      : null;
  return {
    ...openThread,
    onClick: (event: MouseEvent<HTMLElement>) => {
      if (event.altKey) {
        void attachAgentToChat(ctx.threadRef, {
          environmentId: ctx.threadRef.environmentId,
          ownerThreadId: input.ownerThreadId,
          childThreadId: input.childThreadId,
          subagentId: input.subagentId,
        });
        return;
      }
      if (openThread?.onClick) openThread.onClick(event);
      else openSubagentDetail(ctx.threadRef, key);
    },
    onContextMenu: (event: MouseEvent<HTMLElement>) => {
      if (menuTarget !== null) ctx.openAgentMenu(event, menuTarget);
    },
  };
}

function focusOpenedPanelThread(parentRef: ScopedThreadRef, childThreadId: ThreadId) {
  const kind = sideThreadKindOf(
    readThreadShell(scopeThreadRef(parentRef.environmentId, childThreadId))?.source ?? null,
  );
  requestWorkspaceFocus(
    kind !== null && sideThreadComposer(kind) === "composer"
      ? {
          area: "panel",
          selector: `[data-side-chat-pane="${CSS.escape(childThreadId)}"] [data-workspace-area="composer"] [contenteditable="true"]`,
        }
      : { area: "panel" },
  );
}

function RowActionButton(props: {
  readonly label: string;
  readonly tooltip?: ReactNode;
  readonly disabled?: boolean;
  readonly onClick: () => void;
  readonly children: ReactNode;
}) {
  return (
    <SharedTooltipTrigger
      render={
        <Button
          data-subagent-action=""
          variant="ghost"
          size="icon-micro"
          aria-label={props.label}
          disabled={props.disabled}
          onClick={(event) => {
            event.stopPropagation();
            props.onClick();
          }}
          className="relative"
        >
          {props.children}
        </Button>
      }
      label={props.tooltip ?? props.label}
    />
  );
}

function SubagentRowTrailing(props: {
  readonly environmentId: EnvironmentId;
  readonly status: ThreadSubagentOverviewRow["status"];
  readonly active: boolean;
  readonly attention?: string | null;
  readonly timing: ReturnType<typeof toSubagentElapsedInput>;
  readonly totalTokens?: number | undefined;
}) {
  const m = useMessages();
  const failed = props.status === "failed";
  const hasElapsed = deriveSubagentElapsedMs(props.timing, 0) !== null;
  const showLabel =
    props.active || failed || props.status === "waiting" || Boolean(props.attention) || !hasElapsed;
  return (
    <span
      className={cn(
        "flex items-center gap-1",
        props.attention || props.active
          ? "text-info"
          : failed
            ? "text-destructive"
            : "text-muted-foreground",
      )}
    >
      {showLabel ? (
        <span className={props.attention ? "font-medium" : undefined}>
          {props.attention ?? threadRelationshipStatusLabel(props.status, m)}
        </span>
      ) : null}
      {props.totalTokens !== undefined ? (
        <>
          {showLabel ? <span aria-hidden>·</span> : null}
          <span className="text-muted-foreground">
            {formatSubagentTokenCount(props.totalTokens)}
          </span>
        </>
      ) : null}
      {hasElapsed ? (
        <>
          {props.active || failed || props.attention || props.totalTokens !== undefined ? (
            <span aria-hidden>·</span>
          ) : null}
          <span className="text-muted-foreground">
            <AgentElapsed environmentId={props.environmentId} agent={props.timing} compact />
          </span>
        </>
      ) : null}
    </span>
  );
}

function SubagentRowLayout(props: {
  readonly rowId?: string;
  readonly depth: number;
  readonly rail?: boolean;
  readonly avatar: ReactNode;
  readonly title: string;
  readonly titleBadge?: ReactNode;
  readonly trailing?: ReactNode;
  readonly meta?: ReactNode;
  readonly updatedAt?: string | null;
  readonly tooltip?: ReactNode;
  readonly preview?: SubagentPreviewProps | undefined;
  readonly triggerProps?: Record<string, unknown> | null;
  readonly endAccessory?: ReactNode;
  readonly actions?: ReactNode;
}) {
  const clampedDepth = Math.min(props.depth, 3);
  const hasActions = Boolean(props.actions);
  const body = (
    <>
      {props.avatar}
      <span className="min-w-0 flex-1">
        <span className="flex min-w-0 items-center gap-1.5">
          <span
            className="min-w-0 truncate text-sm font-medium text-foreground"
            dir={textDirection(props.title)}
          >
            {props.title}
          </span>
          {props.titleBadge}
          {props.trailing ? (
            <span
              className={cn(
                "ml-auto flex shrink-0 items-center gap-1 text-2xs tabular-nums",
                hasActions && HOVER_HIDE_CLASS,
              )}
            >
              {props.trailing}
            </span>
          ) : null}
        </span>
        {props.meta || props.updatedAt ? (
          <span className="flex min-w-0 items-center gap-1.5 overflow-hidden text-2xs text-muted-foreground">
            {props.meta}
            {props.updatedAt ? (
              <span
                className={cn(
                  "ml-auto shrink-0 whitespace-nowrap tabular-nums",
                  hasActions && HOVER_HIDE_CLASS,
                )}
              >
                <RelativeTime timestamp={props.updatedAt} />
              </span>
            ) : null}
          </span>
        ) : null}
      </span>
    </>
  );
  return (
    <div
      data-subagent-panel-row={props.rowId}
      className={ROW_CLASS}
      style={{ paddingLeft: `${0.5 + clampedDepth * 1.25}rem` }}
    >
      {props.rail ? (
        <span aria-hidden className="-ml-2 h-7 w-px shrink-0 bg-border/70" />
      ) : clampedDepth > 0 ? (
        <span
          aria-hidden
          className="pointer-events-none absolute top-0 h-1/2 w-2 rounded-bl-sm border-b border-l border-border/70"
          style={{ left: `${1.25 + (clampedDepth - 1) * 1.25}rem` }}
        />
      ) : null}
      {props.preview ? (
        <ContextPreviewHover
          kind="subagent"
          accessibleLabel={props.title}
          placement={{ side: "left" }}
          preview={props.preview}
          trigger={
            props.triggerProps ? (
              <button type="button" {...props.triggerProps} className={TRIGGER_CLASS}>
                {body}
              </button>
            ) : (
              <div className="flex min-w-0 flex-1 items-center gap-2.5 text-left">{body}</div>
            )
          }
        />
      ) : props.tooltip ? (
        <Tooltip>
          <TooltipTrigger
            delay={300}
            render={
              props.triggerProps ? (
                <button type="button" {...props.triggerProps} className={TRIGGER_CLASS} />
              ) : (
                <div className="flex min-w-0 flex-1 items-center gap-2.5 text-left" />
              )
            }
          >
            {body}
          </TooltipTrigger>
          {props.tooltip}
        </Tooltip>
      ) : props.triggerProps ? (
        <button type="button" {...props.triggerProps} className={TRIGGER_CLASS}>
          {body}
        </button>
      ) : (
        <div className="flex min-w-0 flex-1 items-center gap-2.5 text-left">{body}</div>
      )}
      {props.endAccessory}
      {props.actions ? (
        <span
          className={cn(
            "absolute top-1/2 flex -translate-y-1/2 items-center gap-0.5 rounded-r-md bg-background py-0.5 pr-0.5 pl-4",
            props.endAccessory ? "right-9" : "right-1",
            "[mask-image:linear-gradient(to_right,transparent,black_1rem)]",
            "pointer-events-none opacity-0 group-hover/subagent-row:pointer-events-auto group-hover/subagent-row:opacity-100",
            "has-[[data-subagent-action]:focus-visible]:pointer-events-auto has-[[data-subagent-action]:focus-visible]:opacity-100",
            "pointer-coarse:pointer-events-auto pointer-coarse:opacity-100",
          )}
        >
          <span aria-hidden className="absolute inset-0 bg-accent/60" />
          {props.actions}
        </span>
      ) : null}
    </div>
  );
}

function RemoteSubagentRow(props: {
  readonly row: ThreadSubagentOverviewRow;
  readonly subagent: OrchestrationV2Subagent & {
    readonly remoteChild: NonNullable<OrchestrationV2Subagent["remoteChild"]>;
  };
}) {
  const ctx = use(PanelCtx)!;
  const gt = useGT();
  const trigger = useSideThreadTrigger();
  const { row, subagent } = props;
  const { remoteChild } = subagent;
  const childRef = scopeThreadRef(remoteChild.environmentId, remoteChild.threadId);
  const childShell = useQuietThreadShell(childRef);
  const connected = useEnvironmentConnected(remoteChild.environmentId);
  const titles = useEnvironmentQuery(
    connected && childShell === null
      ? orchestrationEnvironment.threadTitles({
          environmentId: childRef.environmentId,
          input: { threadIds: [childRef.threadId] },
        })
      : null,
  );
  const title = formatSubagentDisplayTitle(
    nonEmptyTitle(childShell?.title) ??
      nonEmptyTitle(titles.data?.[childRef.threadId]) ??
      nonEmptyTitle(subagent.title) ??
      gt`Subagent`,
  );
  const opener = useLinkedThreadOpener(ctx.threadRef, remoteChild, title);
  const provider = ctx.providersByEnvironment
    .get(remoteChild.environmentId)
    ?.find((entry) => entry.instanceId === subagent.providerInstanceId);
  const preview = formatCompactPreview(subagentDetailPreview(subagent));

  return (
    <div role="listitem">
      <SubagentRowLayout
        rowId={row.key}
        depth={row.depth}
        avatar={
          <EnvironmentSubagentAvatar
            environmentId={ctx.threadRef.environmentId}
            providerInstanceId={subagent.providerInstanceId}
            driver={provider?.driver}
            remote={remoteChild}
            status={row.status}
          />
        }
        title={title}
        titleBadge={
          <span className="shrink-0 text-2xs text-muted-foreground">
            <T>
              on <Var>{remoteChild.label}</Var>
            </T>
          </span>
        }
        trailing={
          <SubagentRowTrailing
            environmentId={ctx.threadRef.environmentId}
            status={row.status}
            active={row.active}
            timing={toSubagentElapsedInput(row)}
          />
        }
        meta={
          preview ? (
            <span
              dir="auto"
              className={cn(
                "min-w-0 flex-1 truncate",
                row.status === "failed" ? "text-destructive/90" : "text-muted-foreground/85",
              )}
            >
              {preview}
            </span>
          ) : null
        }
        updatedAt={!row.active && row.updatedAt ? DateTime.formatIso(row.updatedAt) : null}
        triggerProps={opener ? trigger(opener.open, { panel: opener.mode === "linked" }) : null}
        tooltip={
          <TooltipPopup side="left">
            <span className="block font-medium">{title}</span>
            <span className="block text-muted-foreground">
              {opener?.mode === "linked"
                ? gt`Read the thread on ${{ label: remoteChild.label }}`
                : gt`Open on ${{ label: remoteChild.label }}`}
            </span>
          </TooltipPopup>
        }
      />
    </div>
  );
}

function SubagentRowItem(props: {
  readonly row: ThreadSubagentOverviewRow;
  readonly depthOverride?: number;
  /** Fork: shown only because an agent below it matches the filter. */
  readonly context?: boolean;
}) {
  const ctx = use(PanelCtx)!;
  const gt = useGT();
  const m = useMessages();
  const { row } = props;
  const { subagent, rawSubagent, childShell, childThreadId, workflowGroup, status, active } = row;
  const depth = props.depthOverride ?? row.depth;
  const workflowExpanded =
    ctx.expandedWorkflows.get(row.key) ?? (workflowGroup !== null && row.subtreeActive);
  const phaseOpen = ctx.openPhases.get(row.key);

  if (subagent?.remoteChild !== undefined) {
    return (
      <RemoteSubagentRow row={row} subagent={{ ...subagent, remoteChild: subagent.remoteChild }} />
    );
  }

  const title = subagentRowTitle(row, gt`Subagent`);
  const metadataSelection =
    subagent?.modelSelection ?? (subagent?.model?.trim() ? undefined : childShell?.modelSelection);
  const providerInstanceId =
    metadataSelection?.instanceId ?? subagent?.providerInstanceId ?? childShell?.providerInstanceId;
  const provider =
    providerInstanceId !== undefined
      ? ctx.providersByInstanceId.get(providerInstanceId)
      : undefined;
  const driver = provider?.driver ?? subagent?.driver;
  const childProject =
    childShell?.projectId !== undefined ? ctx.projectsById.get(childShell.projectId) : undefined;
  const metadata = resolveSubagentMetadata(
    {
      model: subagent?.model ?? null,
      modelSelection: metadataSelection,
      provider,
      parentThread: ctx.currentThread,
      childThread: childShell,
      parentProject: ctx.currentProject,
      childProject,
    },
    m,
  );
  const modelLabel = metadata.modelSlug !== null ? metadata.modelLabel : null;
  const branchLabel =
    childShell?.branch && childShell.branch !== ctx.currentThread?.branch
      ? childShell.branch
      : null;
  const failed = status === "failed";
  const attentionKind = childShell === null ? null : subagentRequest(childShell);
  const attention =
    attentionKind === "approval"
      ? gt`Needs approval`
      : attentionKind === "user_input"
        ? gt`Needs input`
        : null;
  const preview = !ctx.showDetails
    ? null
    : formatCompactPreview(
        (subagent ? subagentDetailPreview(subagent) : null) ??
          (childShell?.latestVisibleMessage?.role === "assistant"
            ? childShell.latestVisibleMessage.text
            : null),
      );
  const timing = toSubagentElapsedInput(row);
  // A parked agent is idle but alive; only its label and hover read as waiting.
  const shownStatus = status === "idle" && rawSubagent?.parked === true ? "waiting" : status;
  const stopTarget = resolvePanelSubagentStopTarget({
    subagent: rawSubagent ?? subagent,
    childThreadId,
    childThread: childShell,
    active,
    canOperate: ctx.canOperate,
    canOperateWorkflow: ctx.canOperateWorkflow,
  });
  const stopKey =
    stopTarget?.kind === "workflow"
      ? stopTarget.input.subagentId
      : (childThreadId ?? subagent?.id ?? row.key);
  const agentTrigger = (input: Parameters<typeof agentRowTrigger>[1]) =>
    agentRowTrigger(ctx, input);
  const rowTrigger = agentTrigger({
    ownerThreadId: row.parentThreadId,
    childThreadId,
    subagentId: subagent?.id ?? null,
    title,
  });
  const openRowDetail = (toolCallId?: TurnItemId) => {
    const key = subagentDrillKey(childThreadId, subagent?.id);
    if (key !== null) openSubagentDetail(ctx.threadRef, key, toolCallId);
  };
  const liveActivity =
    ctx.showDetails && active && childThreadId !== null && workflowGroup === null ? (
      <span className="flex min-w-0 flex-1">
        <SubagentActivityLine
          childRef={scopeThreadRef(ctx.threadRef.environmentId, childThreadId)}
          status={status}
          progress={subagent?.progress ?? null}
          workspaceRoot={ctx.workspaceRoot}
        />
      </span>
    ) : null;
  const openDot = (id: ThreadId | null) =>
    id !== null && ctx.openSurfaceIds.has(`thread:${id}`) ? (
      <span className="size-1.5 shrink-0 rounded-full bg-primary/70" />
    ) : null;

  const renderWorkflowMembers = (members: ReadonlyArray<RuntimeSubagent>) => (
    <div role="list">
      {members.map((member) => {
        const memberThreadId = member.childThreadId as ThreadId | null;
        const memberFailed = member.status === "failed";
        const detail = subagentCardDetail(
          isTerminalSubagentStatus(member.status)
            ? (member.error ?? member.result ?? member.progress)
            : member.progress,
        );
        const descendants =
          memberThreadId !== null ? (ctx.workflowMemberDescendants.get(memberThreadId) ?? []) : [];
        return (
          <Fragment key={member.id}>
            <div role="listitem">
              <SubagentRowLayout
                depth={depth + 1}
                rail
                avatar={
                  providerInstanceId ? (
                    <EnvironmentSubagentAvatar
                      environmentId={ctx.threadRef.environmentId}
                      providerInstanceId={providerInstanceId}
                      driver={driver}
                      status={member.status}
                    />
                  ) : null
                }
                title={member.title}
                titleBadge={openDot(memberThreadId)}
                trailing={
                  <span className={memberFailed ? "text-destructive" : "text-muted-foreground"}>
                    {member.cached ? (
                      <span className="sr-only">
                        {threadRelationshipStatusLabel(member.status, m)}
                      </span>
                    ) : null}
                    {member.cached || member.startedAt ? (
                      <WorkflowMemberElapsed
                        environmentId={ctx.threadRef.environmentId}
                        member={member}
                        compact
                      />
                    ) : (
                      threadRelationshipStatusLabel(member.status, m)
                    )}
                  </span>
                }
                meta={
                  detail ? (
                    <span
                      dir="auto"
                      className={cn(
                        "min-w-0 flex-1 truncate",
                        memberFailed ? "text-destructive/90" : "text-muted-foreground/85",
                      )}
                    >
                      {detail}
                    </span>
                  ) : null
                }
                triggerProps={agentTrigger({
                  ownerThreadId: row.parentThreadId,
                  childThreadId: memberThreadId,
                  subagentId: null,
                  title: member.title,
                })}
                preview={
                  providerInstanceId
                    ? {
                        record: {
                          environmentId: ctx.threadRef.environmentId,
                          ownerThreadId: row.parentThreadId,
                          childThreadId: memberThreadId,
                          subagentId: member.id,
                          handle: "",
                          title: member.title,
                          status: member.status,
                        },
                        fallback: { agent: member, providerInstanceId },
                        onOpen: (toolCallId?: TurnItemId) => {
                          if (memberThreadId !== null) {
                            openSubagentDetail(ctx.threadRef, memberThreadId, toolCallId);
                          }
                        },
                      }
                    : undefined
                }
              />
            </div>
            {descendants.map((descendant) => (
              <SubagentRowItem
                key={descendant.key}
                row={descendant}
                depthOverride={depth + 1 + descendant.depth}
              />
            ))}
          </Fragment>
        );
      })}
    </div>
  );

  const phases = workflowGroup?.phases.filter((phase) => phase.members.length > 0) ?? [];

  return (
    <div role="listitem" className={cn(props.context && "opacity-60")}>
      <SubagentRowLayout
        rowId={childThreadId ?? row.key}
        depth={depth}
        avatar={
          providerInstanceId ? (
            <EnvironmentSubagentAvatar
              environmentId={ctx.threadRef.environmentId}
              providerInstanceId={providerInstanceId}
              driver={driver}
              status={status}
            />
          ) : (
            <span className="flex size-6 shrink-0 items-center justify-center rounded-full border border-border/70 bg-muted">
              <ThreadRelationshipIcon
                driver={driver}
                provider={provider}
                fallbackIcon={BotIcon}
                status={status}
              />
            </span>
          )
        }
        title={title}
        titleBadge={
          <>
            {openDot(childThreadId)}
            {row.childCount > 0 ? (
              <span className="inline-flex shrink-0 items-center gap-0.5 text-2xs text-muted-foreground">
                <GitForkIcon aria-hidden className="size-3" />
                <span className="tabular-nums">{row.childCount}</span>
              </span>
            ) : null}
          </>
        }
        trailing={
          <SubagentRowTrailing
            environmentId={ctx.threadRef.environmentId}
            status={shownStatus}
            active={active}
            attention={attention}
            timing={timing}
            totalTokens={subagent?.usage?.totalTokens}
          />
        }
        meta={
          modelLabel || branchLabel || preview || liveActivity ? (
            <>
              {modelLabel ? <span className="shrink-0">{modelLabel}</span> : null}
              {branchLabel ? (
                <span className="inline-flex min-w-0 max-w-28 shrink-0 items-center gap-0.5 font-mono">
                  <GitBranchIcon aria-hidden className="size-2.5 shrink-0" />
                  <MiddleTruncate value={branchLabel} showTitle={false} />
                </span>
              ) : null}
              {liveActivity ??
                (preview ? (
                  <span
                    className={cn(
                      "min-w-0 flex-1 truncate",
                      failed ? "text-destructive/90" : "text-muted-foreground/85",
                    )}
                  >
                    {modelLabel || branchLabel ? `· ${preview}` : preview}
                  </span>
                ) : null)}
            </>
          ) : null
        }
        updatedAt={!active && row.updatedAt ? DateTime.formatIso(row.updatedAt) : null}
        triggerProps={rowTrigger}
        preview={
          subagent
            ? {
                record: {
                  environmentId: ctx.threadRef.environmentId,
                  ownerThreadId: row.parentThreadId,
                  childThreadId,
                  subagentId: subagent.id,
                  handle: "",
                  title,
                  status,
                },
                onOpen: openRowDetail,
              }
            : undefined
        }
        tooltip={
          subagent ? undefined : (
            <TooltipPopup side="left">
              <span className="block font-medium">{title}</span>
              <span className="block text-muted-foreground">
                {attention ?? threadRelationshipStatusLabel(shownStatus, m)}
              </span>
            </TooltipPopup>
          )
        }
        endAccessory={
          workflowGroup !== null ? (
            <Button
              variant="ghost"
              size="icon-micro"
              aria-expanded={workflowExpanded}
              aria-label={
                workflowExpanded ? gt`Collapse ${{ label: title }}` : gt`Expand ${{ label: title }}`
              }
              onClick={(event) => {
                event.stopPropagation();
                ctx.setWorkflowExpanded(row.key, !workflowExpanded);
              }}
            >
              <ChevronDownIcon
                aria-hidden
                className={cn("size-3.5 transition-transform", workflowExpanded && "rotate-180")}
              />
            </Button>
          ) : null
        }
        actions={
          stopTarget !== null || childThreadId !== null ? (
            <>
              {stopTarget !== null ? (
                <RowActionButton
                  label={
                    stopTarget.kind === "workflow"
                      ? gt`Stop entire workflow`
                      : gt`Stop subagent ${{ threadTitle: title }}`
                  }
                  tooltip={
                    stopTarget.kind === "workflow" ? (
                      <T>Stop entire workflow</T>
                    ) : (
                      <T>Stop subagent</T>
                    )
                  }
                  disabled={ctx.stoppingId !== null}
                  onClick={() => ctx.stopTarget(stopKey, stopTarget)}
                >
                  {ctx.stoppingId === stopKey ? (
                    <Spinner size="xs" />
                  ) : (
                    <SquareIcon aria-hidden className="size-3 fill-current text-destructive" />
                  )}
                </RowActionButton>
              ) : null}
              {childThreadId !== null ? (
                <RowActionButton label={gt`Show details`} onClick={() => openRowDetail()}>
                  <InfoIcon aria-hidden className="size-3.5" />
                </RowActionButton>
              ) : null}
              {childThreadId !== null ? (
                <RowActionButton
                  label={gt`Open in main view`}
                  onClick={() => ctx.openInMain(childThreadId)}
                >
                  <ArrowUpRightIcon aria-hidden className="size-3.5" />
                </RowActionButton>
              ) : null}
            </>
          ) : null
        }
      />

      {workflowGroup !== null && workflowExpanded && providerInstanceId ? (
        <div className="flex flex-col">
          {phases.map((phase) => {
            const isOpen = phaseOpen?.get(phase.index) ?? phase.state === "running";
            return (
              <div key={phase.index} className="flex flex-col">
                <button
                  type="button"
                  aria-expanded={isOpen}
                  onClick={() => ctx.setPhaseOpen(row.key, phase.index, !isOpen)}
                  style={{ paddingLeft: `${0.5 + Math.min(depth + 1, 3) * 1.25}rem` }}
                  className="flex h-7 w-full cursor-pointer items-center gap-1.5 rounded-md pr-2 text-left text-2xs font-medium text-muted-foreground hover:bg-accent/50 hover:text-foreground"
                >
                  <span aria-hidden className="-ml-2 h-5 w-px shrink-0 bg-border/70" />
                  <ChevronDownIcon
                    aria-hidden
                    className={cn("size-3 shrink-0 transition-transform", !isOpen && "-rotate-90")}
                  />
                  <span dir="auto" className="min-w-0 flex-1 truncate">
                    {phase.title}
                  </span>
                  <span className="shrink-0 tabular-nums">
                    {phase.settledCount}/{phase.members.length}
                  </span>
                  <span className="shrink-0 tabular-nums empty:hidden">
                    <AgentElapsed
                      environmentId={ctx.threadRef.environmentId}
                      agent={phaseElapsed(phase)}
                      compact
                    />
                  </span>
                </button>
                {isOpen ? renderWorkflowMembers(phase.members) : null}
              </div>
            );
          })}
          {workflowGroup.unphasedMembers.length > 0
            ? renderWorkflowMembers(workflowGroup.unphasedMembers)
            : null}
        </div>
      ) : null}
    </div>
  );
}

interface ThreadSubagentsPanelProps {
  readonly threadRef: ScopedThreadRef;
  /** The directory the agents' commands and paths are shown relative to. */
  readonly workspaceRoot?: string | null | undefined;
  /** Opens the thread details panel, where Lineage lists the same agents. */
  readonly onShowLineage?: (() => void) | undefined;
}

export function ThreadSubagentsPanel(props: ThreadSubagentsPanelProps) {
  const configs = useServerConfigs();
  if (configs.get(props.threadRef.environmentId) === undefined) return null;
  return (
    <SubagentDrillDetail
      key={`${props.threadRef.environmentId}:${props.threadRef.threadId}`}
      threadRef={props.threadRef}
      workspaceRoot={props.workspaceRoot ?? null}
    >
      <EnabledThreadSubagentsPanel {...props} />
    </SubagentDrillDetail>
  );
}

function EnabledThreadSubagentsPanel({
  threadRef,
  workspaceRoot = null,
  onShowLineage,
}: ThreadSubagentsPanelProps) {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const { environmentId, threadId } = threadRef;

  useOpenThreadFamily(threadRef, true);
  const familyReadState = threadFamilyRead(
    useAtomValue(threadFamilies.familyAtom(environmentId, threadId)),
  );
  const projection = useQuietThreadProjection(threadRef)?.projection ?? null;
  const currentShell = useQuietThreadShell(threadRef);
  const descendantShells = useDescendantSubagentShells(threadRef);
  const providersByEnvironment = useEnvironmentProvidersIgnoringCheckedAt();
  const hiddenKeys = useHiddenThreadKeys();
  const allProjects = useProjects();
  const reopenedRemoteTasks = useReopenedRemoteTasks(threadRef);
  const openSurfaces = useRightPanelStore(
    (state) => selectThreadRightPanelState(state.byThreadKey, threadRef).surfaces,
  );
  const interruptTurn = useAtomCommand(threadEnvironment.interruptTurn);
  const stopWorkflowCommand = useAtomCommand(orchestrationEnvironment.stopWorkflow);
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const canOperateWorkflow = useAtomValue(
    orchestrationEnvironment.stopWorkflow.permissionAtom(environmentId),
  );
  const [stoppingId, setStoppingId] = useState<string | null>(null);
  // Rows unmount as they scroll out of view, so what the user opened and closed is kept here.
  const [expandedWorkflows, setExpandedWorkflows] = useState<ReadonlyMap<string, boolean>>(
    () => new Map(),
  );
  const [openPhases, setOpenPhases] = useState<ReadonlyMap<string, ReadonlyMap<number, boolean>>>(
    () => new Map(),
  );
  const [visibleCount, setVisibleCount] = useState(SUBAGENT_PAGE_SIZE);
  const view = useAgentListViewStore((state) => state.view);
  const showDetails = useAgentListViewStore((state) => state.showRowDetails);
  const openAgentMenu = useAgentContextMenu(threadRef, { showInSubagentsPanel: false });
  const sideThreadTrigger = useSideThreadTrigger();

  const currentThread = projection?.thread ?? currentShell?.source ?? null;
  const overview = deriveThreadSubagentsOverview({
    currentThreadId: threadId,
    projection,
    shells: descendantShells,
    reopenedRemoteTaskIds: reopenedRemoteTasks,
    isThreadHidden: (targetId) => hiddenKeys.has(threadKey({ environmentId, threadId: targetId })),
    childShellsComplete: familyReadState === "settled",
    resolve: m,
  });

  const { arranged, subjects } = arrangeSubagentRows(overview.rows, view, (row) =>
    subagentRowTitle(row, gt`Subagent`),
  );
  const visibleRows = arranged.slice(0, visibleCount);
  const hiddenCount = arranged.length - visibleRows.length;
  const filtered = isAgentListViewFiltered(view);
  const usage = summarizeSubagentRowUsage(overview.rows);
  // A workflow starts expanded when it is active as its row first appears, and stays as it is
  // from then on, whether or not its row has been scrolled into view yet.
  const newWorkflowRows = overview.rows.filter(
    (row) => row.workflowGroup !== null && !expandedWorkflows.has(row.key),
  );
  if (newWorkflowRows.length > 0) {
    const next = new Map(expandedWorkflows);
    for (const row of newWorkflowRows) next.set(row.key, row.subtreeActive);
    setExpandedWorkflows(next);
  }

  const projectsById = new Map<string, ReturnType<typeof useProjects>[number]>();
  for (const project of allProjects) {
    if (project.environmentId === environmentId) projectsById.set(project.id, project);
  }
  const providers = providersByEnvironment.get(environmentId);
  const providersByInstanceId = new Map<string, ServerProvider>();
  for (const provider of providers ?? []) {
    providersByInstanceId.set(provider.instanceId, provider);
  }
  const openInMain = (targetThreadId: ThreadId) => {
    if (targetThreadId === threadId) return;
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(scopeThreadRef(environmentId, targetThreadId)),
    });
  };
  const stopTarget = async (stopKey: string, target: PanelSubagentStopTarget) => {
    if (stoppingId !== null) return;
    setStoppingId(stopKey);
    const result =
      target.kind === "workflow"
        ? await stopWorkflowCommand({ environmentId, input: target.input })
        : await interruptTurn({ environmentId, input: target.input });
    setStoppingId(null);
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title:
          target.kind === "workflow" ? gt`Could not stop workflow` : gt`Could not stop subagent`,
      });
    }
  };

  if (overview.rows.length === 0) {
    const loadingEmpty =
      familyReadState === "pending" ||
      (familyReadState !== "failed" &&
        ((currentShell?.runningSubagentCount ?? 0) > 0 ||
          (currentShell?.pendingBackgroundTasks.some((task) => task.kind === "subagent") ??
            false)));
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center">
        {loadingEmpty ? (
          <>
            <Spinner size="sm" />
            <p className="text-xs text-muted-foreground">
              <T>Loading…</T>
            </p>
          </>
        ) : (
          <>
            <BotIcon aria-hidden className="size-6 text-muted-foreground/60" />
            <p className="text-sm font-medium">
              {familyReadState === "failed" ? (
                <T>Could not load subagents</T>
              ) : (
                <T>No subagents yet</T>
              )}
            </p>
            {familyReadState === "failed" ? (
              <Button
                size="xs"
                variant="outline"
                onClick={() => threadFamilies.refresh(appAtomRegistry, environmentId, threadId)}
              >
                <T>Retry</T>
              </Button>
            ) : null}
          </>
        )}
      </div>
    );
  }

  return (
    <TooltipProvider>
      <PanelCtx
        value={{
          threadRef,
          currentThread,
          currentProject:
            currentThread?.projectId !== undefined
              ? projectsById.get(currentThread.projectId)
              : undefined,
          projectsById,
          providers,
          providersByInstanceId,
          providersByEnvironment,
          openSurfaceIds: new Set(openSurfaces.map((surface) => surface.id)),
          workflowMemberDescendants: overview.workflowMemberDescendants,
          stoppingId,
          expandedWorkflows,
          openPhases,
          setWorkflowExpanded: (rowKey, expanded) =>
            setExpandedWorkflows((current) => new Map(current).set(rowKey, expanded)),
          setPhaseOpen: (rowKey, phaseIndex, open) =>
            setOpenPhases((current) =>
              new Map(current).set(rowKey, new Map(current.get(rowKey)).set(phaseIndex, open)),
            ),
          canOperate,
          canOperateWorkflow,
          openSideThread: (targetThreadId, intent) => {
            const target = openSideThread({
              threadRef: scopeThreadRef(environmentId, targetThreadId),
              panelRef: threadRef,
              intent,
              navigate: (ref) =>
                void navigate({
                  to: "/$environmentId/$threadId",
                  params: buildThreadRouteParams(ref),
                }),
            });
            if (target === "panel") focusOpenedPanelThread(threadRef, targetThreadId);
          },
          openInMain,
          stopTarget: (stopKey, target) => void stopTarget(stopKey, target),
          workspaceRoot,
          showDetails,
          openAgentMenu,
          sideThreadTrigger,
        }}
      >
        <div data-testid="thread-subagents-panel" className="flex h-full min-h-0 flex-col">
          <SubagentsPanelToolbar
            statusCounts={agentListStatusCounts(subjects, view)}
            showSearch={overview.rows.length > 1 || filtered}
            onShowLineage={onShowLineage}
          />
          <ScrollArea scrollFade className="min-h-0 flex-1">
            <div className="flex flex-col p-1.5">
              {arranged.length === 0 ? <SubagentsNoMatches /> : null}
              <ul aria-label={gt`Subagents`} className="m-0 flex list-none flex-col p-0">
                {visibleRows.map(({ item: row, depth, context }) => (
                  <SubagentRowItem
                    key={row.key}
                    row={row}
                    depthOverride={depth}
                    context={context}
                  />
                ))}
              </ul>
              {hiddenCount > 0 ? (
                <div className="mt-1">
                  <Button
                    size="xs"
                    variant="ghost-muted"
                    onClick={() => setVisibleCount((count) => count + SUBAGENT_PAGE_SIZE)}
                  >
                    <T>
                      Show <Var>{Math.min(hiddenCount, SUBAGENT_PAGE_SIZE)}</Var> more
                    </T>
                  </Button>
                </div>
              ) : null}
              {familyReadState === "failed" ? (
                <div className="mt-2 flex items-center justify-between gap-2 border-t border-border/60 px-2 pt-2 text-xs text-muted-foreground">
                  <span className="min-w-0 truncate">
                    <T>Could not load subagents</T>
                  </span>
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={() => threadFamilies.refresh(appAtomRegistry, environmentId, threadId)}
                  >
                    <T>Retry</T>
                  </Button>
                </div>
              ) : null}
            </div>
          </ScrollArea>

          <AgentUsageFooter
            usage={usage}
            active={overview.liveCount > 0}
            leading={
              <span className="min-w-0 truncate font-sans tabular-nums">
                {summarizeSubagentStatuses(overview.statuses, m)}
                {" · "}
                {filtered
                  ? gt`${{ shown: arranged.length }} of ${{ total: overview.totalCount }} shown`
                  : gt`${plural(
                      { count: overview.totalCount },
                      {
                        one: part`${{ count: overview.totalCount }} subagent`,
                        other: part`${{ count: overview.totalCount }} subagents`,
                      },
                    )}`}
              </span>
            }
          />
        </div>
      </PanelCtx>
    </TooltipProvider>
  );
}
