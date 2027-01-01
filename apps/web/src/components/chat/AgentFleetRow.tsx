/**
 * Fork: one agent's row in the Subagents panel and in an agent's list of the agents it started.
 * Rows keep one height per status. Only a working row on screen (or an open preview) subscribes
 * to its child thread.
 */
import { subagentCardDetail } from "@t3tools/client-runtime/state/subagent-display";
import { useAtomValue } from "@effect/atom-react";
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  subagentFromRecord,
  subagentIdentityParts,
  subagentRunStats,
  subagentResultSummaryLine,
  subagentRunUsageRows,
  type AgentFleetEntry,
  type AgentFleetRow,
} from "@t3tools/client-runtime/state/agent-fleet";
import {
  deriveSubagentToolCalls,
  subagentWorkspaceRoot,
} from "@t3tools/client-runtime/state/agent-list-view";
import {
  formatSubagentTokenCount,
  isActiveSubagentStatus,
  type RuntimeSubagent,
} from "@t3tools/client-runtime/state/subagentRuntime";
import type {
  OrchestrationV2RemoteTaskChild,
  OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { TurnItemId } from "@t3tools/contracts/baseSchemas";
import { resolveSubagentMetadata } from "@t3tools/client-runtime/state/subagent-display";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import { CheckIcon, CornerDownRightIcon, FolderIcon, GitBranchIcon, XIcon } from "lucide-react";
import { useRef, type MouseEvent, type ReactNode } from "react";
import * as Atom from "effect/reactivity/Atom";

import { useAgentListViewStore } from "~/agentListViewStore";
import { useClientSettings } from "~/hooks/useSettings";
import { useArchivedThreadSnapshots } from "~/lib/archivedThreadsState";
import { useRightPanelStore } from "~/rightPanelStore";
import { cn } from "~/lib/utils";
import {
  deriveProviderInstanceEntries,
  shouldShowInstanceBadge,
  type ProviderInstanceEntry,
} from "~/providerInstances";
import { useProject, useThreadProjection, useThreadShell, useThreadShells } from "~/state/entities";
import { useEnvironmentProviders } from "~/state/environments";
import { orchestrationEnvironment } from "~/state/orchestration";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { formatSecondsTimestamp } from "~/timestampFormat";

import { AgentElapsed, STATUS_VISUALS, StatusDot } from "../AgentStatus";
import { MiddleTruncate } from "../ui/middle-truncate";
import { PreviewCard, PreviewCardPopup, PreviewCardTrigger } from "../ui/preview-card";
import { AgentUsageFooter, ToolCallList } from "./AgentActivityParts";
import { AgentHandle } from "./AgentHandle";
import { showAgentInPanel } from "./agentContextMenu";
import { CursorPreviewCard } from "./CursorPreviewCard";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";
import { SubagentModelLabel } from "./SubagentModelLabel";
import { SubagentActivityLine } from "./SubagentActivityLine";

export type ProviderEntries = ReadonlyMap<ProviderInstanceId, ProviderInstanceEntry>;

/** An environment's provider instances by id, for naming the provider each agent runs on. */
export function useProviderEntries(environmentId: ScopedThreadRef["environmentId"]) {
  const providersByEnvironment = useEnvironmentProviders();
  const entries: ProviderEntries = new Map(
    deriveProviderInstanceEntries(providersByEnvironment.get(environmentId) ?? []).map(
      (provider) => [provider.instanceId, provider],
    ),
  );
  return entries;
}

/** The provider's glyph, dimmed and badged like the thread sidebar's. */
function AgentProviderIcon(props: { provider: ProviderInstanceEntry; providers: ProviderEntries }) {
  return (
    <ProviderInstanceIcon
      driverKind={props.provider.driverKind}
      displayName={props.provider.displayName}
      accentColor={props.provider.accentColor}
      acpRegistryAgentId={props.provider.acpRegistryAgentId}
      acpRegistryIconUrl={props.provider.acpRegistryIconUrl}
      showBadge={shouldShowInstanceBadge(props.provider, props.providers.values())}
      iconClassName="size-3.5 opacity-60"
      badgeClassName="right-[-0.1875rem] bottom-[-0.1875rem] h-3 min-w-3 px-0.5 text-5xs"
    />
  );
}

const PREVIEW_TOOL_CALLS = 5;
const NO_REMOTE_PROVIDERS = Atom.make(null);

/** The agent's record, from the viewed thread or, for a nested agent, the thread that spawned it. */
function useAgentRecord(parentRef: ScopedThreadRef, entry: AgentFleetEntry) {
  const ownerRef =
    entry.subagent === null && entry.childThreadId !== null
      ? scopeThreadRef(parentRef.environmentId, entry.ownerThreadId)
      : null;
  const owner = useThreadProjection(ownerRef)?.projection ?? null;
  return (
    entry.subagent ??
    owner?.subagents.find((candidate) => candidate.childThreadId === entry.childThreadId) ??
    null
  );
}

function PreviewSection(props: { title: ReactNode; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-0.5">
      <h4 className="px-0.5 text-3xs font-medium uppercase tracking-wider text-muted-foreground">
        {props.title}
      </h4>
      {props.children}
    </section>
  );
}

/** The hover preview: identity, prompt, outcome, latest tool calls, usage. Mounted while open. */
export function AgentPreviewContent(props: {
  parentRef: ScopedThreadRef;
  entry: AgentFleetEntry;
  remote?: OrchestrationV2RemoteTaskChild | undefined;
  hideActivity?: boolean | undefined;
  provider: ProviderInstanceEntry | undefined;
  workspaceRoot: string | null;
  onOpen: (toolCallId?: TurnItemId) => void;
}) {
  const { entry } = props;
  const gt = useGT();
  const m = useMessages();
  const record = useAgentRecord(props.parentRef, entry);
  // A nested agent's record arrives with its owner; until then the shell's view stands in.
  const agent: RuntimeSubagent =
    entry.subagent === null && record !== null
      ? { ...subagentFromRecord(record, entry.shell), status: entry.agent.status }
      : entry.agent;
  const childRef =
    entry.childThreadId === null
      ? props.remote
        ? scopeThreadRef(props.remote.environmentId, props.remote.threadId)
        : null
      : scopeThreadRef(props.parentRef.environmentId, entry.childThreadId);
  const child = useThreadProjection(childRef)?.projection ?? null;
  const childShell = useThreadShell(childRef)?.source;
  const liveChild = child?.thread ?? childShell ?? entry.shell;
  const origin = record?.origin ?? entry.subagent?.origin ?? null;
  const family = useEnvironmentQuery(
    origin === "app_owned" && liveChild === null && childRef !== null
      ? orchestrationEnvironment.threadFamily({
          environmentId: childRef.environmentId,
          input: { threadId: childRef.threadId },
        })
      : null,
  );
  const childThread =
    liveChild ?? family.data?.threads.find((thread) => thread.id === childRef?.threadId) ?? null;
  const currentSelection =
    origin === "app_owned" || props.remote !== undefined ? childThread?.modelSelection : undefined;
  const selection = currentSelection ?? record?.modelSelection;
  const instanceId = currentSelection?.instanceId ?? entry.providerInstanceId;
  const environmentId = childRef?.environmentId ?? props.parentRef.environmentId;
  const providers = useProviderEntries(props.parentRef.environmentId);
  const remoteProviders = useAtomValue(
    props.remote ? serverEnvironment.providersValueAtom(environmentId) : NO_REMOTE_PROVIDERS,
  );
  const provider = props.remote
    ? deriveProviderInstanceEntries(remoteProviders ?? []).find(
        (entry) => entry.instanceId === instanceId,
      )
    : (providers.get(instanceId) ?? props.provider);
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const ownItems =
    child && entry.childThreadId !== null
      ? child.turnItems.filter((item) => item.threadId === entry.childThreadId)
      : [];
  const calls = deriveSubagentToolCalls(ownItems, props.workspaceRoot, m);
  const agentRoot = subagentWorkspaceRoot(ownItems, props.workspaceRoot);
  const runStats =
    child && entry.childThreadId !== null
      ? subagentRunStats(child, entry.childThreadId)
      : { runs: 0, attempt: null };
  const latest = calls.slice(-PREVIEW_TOOL_CALLS).toReversed();
  const live = isActiveSubagentStatus(agent.status);
  const totalCalls = Math.max(calls.length, agent.usage?.toolUses ?? 0);
  const outcome = agent.error ?? (live ? null : subagentCardDetail(agent.result));
  const prompt = record?.prompt.trim() || null;
  const ownerShell = useThreadShell(
    scopeThreadRef(props.parentRef.environmentId, entry.ownerThreadId),
  )?.source;
  const ownerProject = useProject(
    ownerShell ? scopeProjectRef(props.parentRef.environmentId, ownerShell.projectId) : null,
  );
  const agentProject = useProject(
    childThread ? scopeProjectRef(environmentId, childThread.projectId) : null,
  );
  // Workspace lines appear only where the agent works somewhere its owner doesn't.
  const { workspace } = resolveSubagentMetadata(
    {
      model: agent.model,
      parentThread: ownerShell,
      childThread,
      parentProject: ownerProject,
      childProject: agentProject,
    },
    m,
  );
  const branchLabel = m(msg({ context: "field label" })`Branch`);
  return (
    <div className="flex cursor-pointer flex-col" onClick={() => props.onOpen()}>
      <div className="flex flex-col gap-0.5 border-b border-border/60 px-3 pt-2.5 pb-2">
        <div className="flex min-w-0 items-baseline gap-2">
          {props.hideActivity ? null : <StatusDot status={agent.status} />}
          <span className="line-clamp-2 min-w-0 flex-1 break-words text-sm font-medium">
            {props.remote === undefined ? entry.title : (childThread?.title ?? entry.title)}
          </span>
        </div>
        <div className="flex min-w-0 items-center gap-2 ps-3.5">
          {entry.handle ? <AgentHandle handle={entry.handle} copyable /> : null}
          <span className="ms-auto shrink-0 font-mono text-2xs text-muted-foreground">
            {props.hideActivity ? null : <AgentElapsed agent={agent} />}
          </span>
        </div>
        <p className="flex min-w-0 items-center gap-1 ps-3.5 font-mono text-2xs whitespace-nowrap text-muted-foreground">
          <span className="shrink-0">
            {[
              props.hideActivity ? null : m(STATUS_VISUALS[agent.status].label),
              provider?.displayName,
            ]
              .filter(Boolean)
              .join(" · ")}
            {" · "}
          </span>
          <SubagentModelLabel
            model={currentSelection?.model ?? agent.model}
            providerInstanceId={instanceId}
            origin={origin}
            modelSelection={selection}
            childThread={childThread}
            provider={provider?.snapshot}
          />
          {runStats.runs > 1 ? (
            <span className="shrink-0">
              <T>
                · run <Var>{runStats.runs}</Var>
              </T>
            </span>
          ) : null}
        </p>
        {workspace.map(({ label, value }) => {
          const Icon = label === branchLabel ? GitBranchIcon : FolderIcon;
          return (
            <div
              key={label}
              className="flex min-w-0 items-center gap-1.5 ps-3.5 font-mono text-2xs text-muted-foreground"
            >
              <Icon aria-hidden className="size-3 shrink-0" />
              <span className="sr-only">{label}</span>
              <MiddleTruncate value={value} className="flex" showTitle={false} />
            </div>
          );
        })}
      </div>
      <div className="flex flex-col gap-2.5 px-2.5 py-2">
        {live && agent.progress && !props.hideActivity ? (
          <PreviewSection title={gt({ context: "what the agent is doing right now" })`Now`}>
            <p className="px-0.5 text-xs text-muted-foreground">{agent.progress}</p>
          </PreviewSection>
        ) : null}
        {prompt ? (
          <PreviewSection title={gt({ context: "noun, the agent's task prompt" })`Prompt`}>
            <p className="line-clamp-3 whitespace-pre-wrap break-words px-0.5 text-xs leading-relaxed text-foreground/85">
              {prompt}
            </p>
          </PreviewSection>
        ) : null}
        {outcome ? (
          <PreviewSection
            title={
              agent.error
                ? gt({ context: "agent outcome" })`Error`
                : gt({ context: "agent outcome" })`Result`
            }
          >
            <p
              className={cn(
                "line-clamp-3 whitespace-pre-wrap break-words px-0.5 text-xs leading-relaxed",
                agent.error ? "text-destructive-foreground" : "text-foreground/85",
              )}
            >
              {outcome}
            </p>
          </PreviewSection>
        ) : null}
        {latest.length > 0 && entry.childThreadId !== null ? (
          <PreviewSection
            title={
              <>
                <T>Latest tool calls</T>
                <span className="font-mono tracking-normal"> · {totalCalls}</span>
              </>
            }
          >
            {/* Hovering a call previews it; clicking opens the agent on it. */}
            <ToolCallList
              calls={latest}
              timestampFormat={timestampFormat}
              source={{
                environmentId: props.parentRef.environmentId,
                threadId: entry.childThreadId,
                workspaceRoot: agentRoot,
              }}
              onActivate={(call) => props.onOpen(call.id)}
            />
            {totalCalls > latest.length ? (
              <p className="ps-6.5 pt-1 text-2xs text-muted-foreground">
                <T>
                  <Var>{totalCalls - latest.length}</Var> more · click to open the agent
                </T>
              </p>
            ) : null}
          </PreviewSection>
        ) : null}
      </div>
      <AgentUsageFooter usage={agent.usage} active={live} extra={subagentRunUsageRows(runStats)} />
    </div>
  );
}

export function AgentRow(props: {
  parentRef: ScopedThreadRef;
  row: AgentFleetRow;
  providers: ProviderEntries;
  workspaceRoot: string | null;
  /** Opens the agent; `toolCallId` opens it on that call. */
  onOpen: (entry: AgentFleetEntry, toolCallId?: TurnItemId) => void;
  onContextMenu: (event: MouseEvent<HTMLElement>, entry: AgentFleetEntry) => void;
  /** Alt-click: attach the agent to the chat's composer. */
  onAttach?: (entry: AgentFleetEntry) => void;
}) {
  const { row } = props;
  const { entry } = row;
  const { agent } = entry;
  const gt = useGT();
  const m = useMessages();
  const provider = props.providers.get(entry.providerInstanceId);
  const previewActions = useRef<{ close: () => void; unmount: () => void } | null>(null);
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const showDetails = useAgentListViewStore((state) => state.showRowDetails);
  const live = isActiveSubagentStatus(agent.status);
  const failed = agent.status === "failed";
  const open = (toolCallId?: TurnItemId) => {
    previewActions.current?.close();
    props.onOpen(entry, toolCallId);
  };
  // One truncated line; the full error stays in the preview and the agent tab.
  const error =
    failed && agent.error
      ? agent.error.length > 160
        ? `${agent.error.slice(0, 159)}…`
        : agent.error
      : null;
  const resultLine = agent.status === "completed" ? subagentResultSummaryLine(agent.result) : null;
  return (
    <PreviewCard actionsRef={previewActions}>
      <PreviewCardTrigger
        delay={400}
        closeDelay={150}
        render={
          <button
            type="button"
            onClick={(event) => {
              if (event.altKey && props.onAttach) {
                previewActions.current?.close();
                props.onAttach(entry);
                return;
              }
              open();
            }}
            onContextMenu={(event) => {
              previewActions.current?.close();
              props.onContextMenu(event, entry);
            }}
            aria-label={gt`${{ title: entry.title }}, ${{ status: m(STATUS_VISUALS[agent.status].label) }}. Show details`}
            className={cn(
              "flex w-full flex-col rounded-md px-1.5 text-left hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70",
              row.context && "opacity-60",
            )}
            style={row.depth > 0 ? { paddingInlineStart: `${row.depth * 0.875 + 0.375}rem` } : {}}
          />
        }
      >
        <span className="flex h-6 items-center gap-2">
          {row.depth > 0 ? (
            <CornerDownRightIcon aria-hidden className="-me-1 size-3 shrink-0 text-icon-muted" />
          ) : null}
          <StatusDot status={agent.status} />
          {/* An instance since removed from settings keeps its slot so titles stay aligned. */}
          {provider ? (
            <AgentProviderIcon provider={provider} providers={props.providers} />
          ) : (
            <span aria-hidden className="size-3.5 shrink-0" />
          )}
          <span className="min-w-0 flex-1 truncate text-sm">{entry.title}</span>
          {/* A fixed column, so handles of any length start at the same place. */}
          <span className="flex w-36 shrink-0">
            <AgentHandle handle={entry.handle} className="max-w-full" />
          </span>
          {agent.status === "completed" ? (
            <CheckIcon aria-hidden className="size-3 shrink-0 text-success" />
          ) : failed ? (
            <XIcon aria-hidden className="size-3 shrink-0 text-destructive" />
          ) : (
            // Holds the outcome icon's slot so handles line up across rows.
            <span aria-hidden className="size-3 shrink-0" />
          )}
          {/* Fixed widths keep the columns aligned across rows. */}
          <span className="w-[5ch] shrink-0 truncate text-right font-mono text-2xs tabular-nums text-muted-foreground/80">
            {agent.usage ? formatSubagentTokenCount(agent.usage.totalTokens) : "-"}
          </span>
          <span className="w-[7ch] shrink-0 truncate text-right font-mono text-2xs tabular-nums text-muted-foreground/80">
            <AgentElapsed agent={agent} />
          </span>
          <span className="min-w-[8ch] shrink-0 text-right font-mono text-2xs tabular-nums text-muted-foreground/80">
            {agent.startedAt ? formatSecondsTimestamp(agent.startedAt, timestampFormat) : null}
          </span>
        </span>
        {!showDetails ? null : live ? (
          <span className="flex h-5 min-w-0 items-center ps-3.5">
            <SubagentActivityLine
              childRef={
                entry.childThreadId === null
                  ? null
                  : scopeThreadRef(props.parentRef.environmentId, entry.childThreadId)
              }
              status={agent.status}
              progress={agent.progress}
              workspaceRoot={props.workspaceRoot}
            />
          </span>
        ) : error ? (
          <span className="flex h-5 min-w-0 items-center ps-3.5">
            <span className="min-w-0 truncate font-mono text-2xs text-destructive-foreground">
              {error}
            </span>
          </span>
        ) : resultLine ? (
          <span className="flex h-5 min-w-0 items-center gap-1 ps-3.5 text-muted-foreground">
            <CornerDownRightIcon
              aria-label={gt({ context: "agent outcome" })`Result`}
              className="size-3 shrink-0 opacity-70"
            />
            <span className="min-w-0 truncate text-2xs">{resultLine}</span>
          </span>
        ) : null}
      </PreviewCardTrigger>
      <PreviewCardPopup side="left" align="start" className="w-100 max-w-[calc(100vw-2rem)]">
        <AgentPreviewContent
          parentRef={props.parentRef}
          entry={entry}
          provider={provider}
          workspaceRoot={props.workspaceRoot}
          onOpen={open}
        />
      </PreviewCardPopup>
    </PreviewCard>
  );
}
/**
 * Fork: an agent's row in the composer's `@` menu: who it is (status, provider, title, handle),
 * how it runs (model, effort, tokens, elapsed), and, while it works, its latest tool call.
 * Hovering previews it like an Subagents panel row.
 */
export function AgentCommandRow(props: {
  parentRef: ScopedThreadRef;
  entry: AgentFleetEntry;
  ownerTitle: string | null;
  workspaceRoot: string | null;
}) {
  const { entry } = props;
  const { agent } = entry;
  const m = useMessages();
  const providers = useProviderEntries(props.parentRef.environmentId);
  const provider = providers.get(entry.providerInstanceId);
  const live = isActiveSubagentStatus(agent.status);
  const identity = [
    m(STATUS_VISUALS[agent.status].label),
    ...(provider ? [provider.displayName] : []),
    ...subagentIdentityParts(agent),
    ...(props.ownerTitle === null ? [] : [`from ${props.ownerTitle}`]),
  ];
  const childThreadId = entry.childThreadId;
  const row = (
    <span className="flex min-w-0 flex-1 flex-col gap-0.5 py-0.5">
      <span className="flex min-w-0 items-center gap-2">
        <StatusDot status={agent.status} />
        {provider ? (
          <AgentProviderIcon provider={provider} providers={providers} />
        ) : (
          <span aria-hidden className="size-3.5 shrink-0" />
        )}
        <span className="min-w-0 flex-1 truncate font-sans text-xs font-medium">{entry.title}</span>
        <span className="flex w-44 shrink-0">
          <AgentHandle handle={entry.handle} className="max-w-full" />
        </span>
        <span className="w-[5ch] shrink-0 truncate text-right font-mono text-2xs tabular-nums text-muted-foreground/80">
          {agent.usage ? formatSubagentTokenCount(agent.usage.totalTokens) : "-"}
        </span>
        <span className="w-[7ch] shrink-0 truncate text-right font-mono text-2xs tabular-nums text-muted-foreground/80">
          <AgentElapsed agent={agent} />
        </span>
      </span>
      <span className="truncate ps-9 font-mono text-2xs text-muted-foreground">
        {identity.join(" · ")}
      </span>
      {live ? (
        <span className="flex h-4 min-w-0 items-center ps-9">
          <SubagentActivityLine
            childRef={
              entry.childThreadId === null
                ? null
                : scopeThreadRef(props.parentRef.environmentId, entry.childThreadId)
            }
            status={agent.status}
            progress={agent.progress}
            workspaceRoot={props.workspaceRoot}
          />
        </span>
      ) : null}
    </span>
  );
  return (
    <CursorPreviewCard trigger={row} className="w-100 max-w-[calc(100vw-2rem)]" bare>
      <AgentPreviewContent
        parentRef={props.parentRef}
        entry={entry}
        provider={provider}
        workspaceRoot={props.workspaceRoot}
        onOpen={() =>
          // Another thread's agent is not in this thread's Subagents panel; open its own tab.
          props.ownerTitle !== null && childThreadId !== null
            ? useRightPanelStore
                .getState()
                .openAgent(props.parentRef, { childThreadId, title: entry.title })
            : showAgentInPanel(props.parentRef, entry.key)
        }
      />
    </CursorPreviewCard>
  );
}

/** Live and archived shells of one environment, live copies first. */
export function useEnvironmentShells(environmentId: ScopedThreadRef["environmentId"]) {
  const threadShells = useThreadShells();
  const archived = useArchivedThreadSnapshots([environmentId]);
  const archivedShells = archived.snapshots.find((entry) => entry.environmentId === environmentId)
    ?.snapshot.threads;
  const shells: ReadonlyArray<OrchestrationV2ThreadShell> = [
    ...threadShells
      .filter((thread) => thread.environmentId === environmentId)
      .map((thread) => thread.source),
    ...(archivedShells ?? []),
  ];
  return shells;
}
