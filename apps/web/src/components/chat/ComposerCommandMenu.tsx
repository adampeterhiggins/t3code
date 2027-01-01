import { LinkedObjectLinkPreview } from "./LinkedObjectLinkPreview";
import { GoogleSourceIcon } from "../Icons";
import { formatProviderSkillDisplayName } from "@t3tools/shared/inlineSkills";
import type { ComposerPathSearchTarget } from "@t3tools/client-runtime/state/threads";
import {
  resolveProviderSkillSourceKind,
  type ProviderSkillSourceKind,
} from "@t3tools/client-runtime/providerSkills";
import { type EnvironmentId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import { type EnvironmentMachineKind, type ScopedThreadRef } from "@t3tools/contracts/environment";
import { type ProjectEntry } from "@t3tools/contracts/project";
import { type ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { type PullRequestContextMetadata } from "@t3tools/contracts/composerContext";
import {
  type ServerProviderModel,
  type ServerProviderSkill,
  type ServerProviderSlashCommand,
} from "@t3tools/contracts/server";
import { type SlackMessageSummary } from "@t3tools/contracts/slack";
import { type DiscordMessageSummary } from "@t3tools/contracts/discord";
import {
  BlocksIcon,
  FolderGit2Icon,
  FolderIcon,
  GitBranchIcon,
  ServerIcon,
  PackageIcon,
  SettingsIcon,
  StarIcon,
  UserRoundIcon,
  type LucideIcon,
} from "lucide-react";
import { GitHubIcon, DiscordIcon, GranolaIcon, LinearIcon, NotionIcon, SlackIcon } from "../Icons";
import { msg, T, useGT, useMessages, Var, type Msg } from "gt-react";
import { LegendList } from "@legendapp/list/react";

import {
  type ComponentProps,
  createContext,
  memo,
  type ReactNode,
  type RefObject,
  use,
  useEffectEvent,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useStore } from "zustand";

import type { AgentFleetEntry } from "@t3tools/client-runtime/state/agent-fleet";
import { type ComposerSlashCommand, type ComposerTriggerKind } from "../../composer-logic";
import { useStableCallback } from "~/hooks/useStableCallback";
import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";
import type { AppModelOption } from "~/modelSelection";
import type { ProviderInstanceEntry } from "~/providerInstances";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Kbd } from "../ui/kbd";
import { Command, CommandGroup, CommandItem, CommandList } from "../ui/command";
import { AgentCommandRow } from "./AgentFleetRow";
import { ComposerChatRow } from "./ComposerChatRow";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import { PierreEntryIcon } from "./PierreEntryIcon";
import { ComposerBanner } from "./ComposerBanner";
import {
  GITHUB_ISSUE_STATE_PRESENTATION,
  GitHubIssueHoverPreview,
} from "./GitHubIssueHoverPreview";
import { LinearIssueHoverPreview } from "./LinearIssueHoverPreview";
import { SourceTabs } from "./SourceTabs";
import { ModelTraitGlyphs, formatModelContextWindow } from "./modelChipParts";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";
import {
  type ComposerMenuHighlight,
  resolveComposerMenuActiveItemId,
  useComposerMenuActiveItemId,
} from "./composerMenuHighlight";
import { resolvePullRequestState } from "../pullRequest/pullRequestPresentation";
import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";

export type ComposerCommandItem =
  | { id: string; type: "notion-page"; pageId: string; label: string; description: string }
  | { id: string; type: "google-file"; fileId: string; label: string; description: string }
  | { id: string; type: "granola-note"; noteId: string; label: string; description: string }
  | {
      id: string;
      type: "path";
      path: string;
      pathKind: ProjectEntry["kind"];
      searchTarget: ComposerPathSearchTarget;
      label: string;
      description: string;
    }
  | {
      id: string;
      type: "thread-tab";
      threadId: ThreadId;
      label: string;
      description: string;
    }
  | {
      id: string;
      type: "slash-command";
      command: ComposerSlashCommand;
      label: string;
      description: string;
    }
  | {
      id: string;
      type: "provider-slash-command";
      provider: ProviderDriverKind;
      command: ServerProviderSlashCommand;
      label: string;
      description: string;
    }
  | {
      id: string;
      type: "skill";
      provider: ProviderDriverKind;
      skill: ServerProviderSkill;
      label: string;
      description: string;
    }
  | {
      id: string;
      type: "pull-request";
      pullRequest: PullRequestContextMetadata;
      label: string;
      description: string;
    }
  | {
      id: string;
      type: "linear-issue";
      issueId: string;
      label: string;
      description: string;
      assigneeName: string | null;
      stateName: string;
    }
  | {
      id: string;
      type: "github-issue";
      url: string;
      label: string;
      description: string;
      authorLogin: string | null;
      state: "open" | "closed";
    }
  | {
      id: string;
      type: "slack-message";
      message: SlackMessageSummary;
      label: string;
      description: string;
    }
  | {
      id: string;
      type: "discord-message";
      message: DiscordMessageSummary;
      label: string;
      description: string;
    }
  | {
      id: string;
      type: "repository";
      nameWithOwner: string;
      remoteUrl: string;
      label: string;
      description: string;
    }
  | {
      id: string;
      type: "checkout";
      environmentId: EnvironmentId;
      path: string;
      branch: string | null;
      headSha: string | null;
      changedFiles: number | null;
      ahead: number;
      selectable: boolean;
      label: string;
      description: string;
    }
  | {
      id: string;
      type: "thread";
      thread: ScopedThreadRef;
      label: string;
      description: string;
    }
  | {
      id: string;
      type: "subagent";
      /** The thread being composed in, whose agents the `@` menu lists first. */
      parentRef: ScopedThreadRef;
      entry: AgentFleetEntry;
      /** Title of the other thread that started the agent; null for this thread's own agents. */
      ownerTitle: string | null;
      workspaceRoot: string | null;
      label: string;
      description: string;
    }
  | {
      id: string;
      type: "environment";
      environmentId: EnvironmentId;
      machine: EnvironmentMachineKind;
      label: string;
      description: string;
    }
  | {
      id: string;
      type: "model";
      entry: ProviderInstanceEntry;
      option: AppModelOption;
      /** Absent for a custom model the provider does not report. */
      model: ServerProviderModel | null;
      isFavorite: boolean;
      label: string;
      description: string;
      modelSearchText: string;
    };

// Mounting every row only gets slow well past this; below it, plain rows cost less than a list.
const MAX_PLAIN_ROWS = 50;

/** Whether the highlighted row's description tooltip was closed. Only that row reads it. */
const DescriptionDismissedContext = createContext(false);

const HIDDEN_BY_MODAL = '[aria-hidden="true"], [inert]';

function isOwnFocusTarget(list: HTMLElement, listId: string, node: EventTarget | null) {
  return (
    node instanceof Element &&
    (list.contains(node) || node.closest(`[aria-controls="${CSS.escape(listId)}"]`) !== null)
  );
}

export const ComposerCommandMenu = memo(function ComposerCommandMenu(props: {
  listId: string;
  composerFormRef: RefObject<HTMLFormElement | null>;
  items: ComposerCommandItem[];
  resolvedTheme: "light" | "dark";
  isLoading: boolean;
  triggerKind: ComposerTriggerKind | null;
  emptyStateText?: string;
  /** One line under the list, for a tab whose keys differ from the others. */
  hint?: string;
  /** Replaces the trigger's default loading text, e.g. for the `#` menu's Linear tab. */
  loadingText?: string;
  /** Tabs over the list, for a trigger that offers more than one kind of item. */
  tabs?: {
    options: ReadonlyArray<{ id: string; label: string }>;
    activeId: string;
    onSelect: (id: string) => void;
  };
  /** A row of filters between the tabs and the list. */
  filters?: ReactNode;
  highlight: ComposerMenuHighlight;
  searchKey: string | null;
  /** Lets Linear and GitHub issue rows fetch their hover preview. */
  environmentId?: EnvironmentId;
  /** Items picked with cmd/ctrl+click. While any are picked, every row shows a checkbox. */
  selection?: {
    itemIds: ReadonlySet<string>;
    onCommit: () => void;
  };
  /** `toggle` is set for a cmd/ctrl+click, which picks the row instead of choosing it. */
  onDismiss: () => void;
  onSelect: (item: ComposerCommandItem, options: { toggle: boolean }) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const selectedCount = props.selection?.itemIds.size ?? 0;
  const { highlight, searchKey } = props;
  const activeItemId = useComposerMenuActiveItemId(highlight, props.items, searchKey);
  const listRef = useRef<HTMLDivElement>(null);
  // Only keyboard moves scroll the list. Following the pointer would scroll a half-visible edge
  // row into view, put a new row under the cursor, and creep the list along.
  const [scrollElement, setScrollElement] = useState<HTMLElement | null>(null);
  const highlightScrollTopRef = useRef<number | null>(null);
  const pointerHighlightedItemIdRef = useRef<string | null>(null);
  const previousActiveItemIdRef = useRef(activeItemId);
  const previousListIdRef = useRef<string | null>(null);
  // A dismissal ends with its highlight, so coming back to the row opens the tooltip again.
  const [dismissedItemId, setDismissedItemId] = useState<string | null>(null);
  if (dismissedItemId !== null && dismissedItemId !== activeItemId) setDismissedItemId(null);
  const setDescriptionDismissed = useStableCallback((dismissed: boolean) =>
    setDismissedItemId(dismissed ? activeItemId : null),
  );

  const setHighlightedItem = (itemId: string | null) =>
    highlight.setState({ highlightedItemId: itemId, highlightedSearchKey: searchKey });
  const onPointerHighlight = (itemId: string) => {
    pointerHighlightedItemIdRef.current = itemId;
    setHighlightedItem(itemId);
  };

  const onRowHighlighted = (itemId: string, row: HTMLElement) => {
    const pointerHighlightedItemId = pointerHighlightedItemIdRef.current;
    pointerHighlightedItemIdRef.current = null;
    if (pointerHighlightedItemId !== itemId) row.scrollIntoView({ block: "nearest" });
    highlightScrollTopRef.current =
      row.closest('[data-slot="scroll-area-viewport"]')?.scrollTop ?? null;
  };

  // Passive so the editor has published aria-controls for the new highlight in its own layout effect.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a highlight that arrives while focus is elsewhere keeps its tooltip closed
  useEffect(() => {
    const list = listRef.current;
    const arrived =
      previousActiveItemIdRef.current === null || previousListIdRef.current !== props.listId;
    previousActiveItemIdRef.current = activeItemId;
    previousListIdRef.current = props.listId;
    if (!arrived || !activeItemId || !list) return;
    if (!isOwnFocusTarget(list, props.listId, list.ownerDocument.activeElement)) {
      setDescriptionDismissed(true);
    }
  }, [activeItemId, props.listId, setDescriptionDismissed]);

  const onOutsidePointerDown = useEffectEvent((event: PointerEvent) => {
    const path = event.composedPath();
    const list = listRef.current;
    const composerForm = props.composerFormRef.current;
    if ((list && path.includes(list)) || (composerForm && path.includes(composerForm))) return;
    props.onDismiss();
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- closes the portaled tooltip on modal/focus loss and dismisses the drawer on outside pointer down
  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const doc = list.ownerDocument;
    const isOwn = (node: EventTarget | null) => isOwnFocusTarget(list, props.listId, node);
    const ac = new AbortController();
    const onPointerDown = (event: PointerEvent) => onOutsidePointerDown(event);
    const onFocusIn = (event: FocusEvent) => {
      if (!isOwn(event.target) || list.closest(HIDDEN_BY_MODAL)) return;
      const vp = list.querySelector<HTMLElement>('[data-slot="scroll-area-viewport"]');
      if (!vp || vp.scrollTop === highlightScrollTopRef.current) setDescriptionDismissed(false);
    };
    const onFocusOut = (event: FocusEvent) => {
      if (isOwn(event.target) && !isOwn(event.relatedTarget)) setDescriptionDismissed(true);
    };
    const observer = new MutationObserver(() => {
      if (list.closest(HIDDEN_BY_MODAL)) setDescriptionDismissed(true);
    });
    observer.observe(doc.body, {
      subtree: true,
      attributes: true,
      attributeFilter: ["aria-hidden", "inert"],
    });
    doc.addEventListener("pointerdown", onPointerDown, { capture: true, signal: ac.signal });
    doc.addEventListener("focusin", onFocusIn, { capture: true, signal: ac.signal });
    doc.addEventListener("focusout", onFocusOut, { capture: true, signal: ac.signal });
    return () => {
      observer.disconnect();
      ac.abort();
    };
  }, [props.listId, setDescriptionDismissed]);

  const virtualized = props.items.length > MAX_PLAIN_ROWS;
  const pinnedIndices = () =>
    [
      // aria-activedescendant names the highlighted row even when it is scrolled away.
      props.items.findIndex((item) => item.id === activeItemId),
      // Badges make skill rows taller. One measured skill row gives the list the height of the rest.
      props.items.findIndex((item) => item.type === "skill"),
    ].filter((index) => index >= 0);
  // Rows subscribe to the highlight themselves: a list row re-renders whenever this changes.
  const renderRow = ({ item, index }: { item: ComposerCommandItem; index: number }) => (
    <HighlightableMenuItem
      key={item.id}
      highlight={highlight}
      items={props.items}
      searchKey={searchKey}
      index={index}
      itemCount={props.items.length}
      optionId={composerSuggestionOptionId(props.listId, item.id)}
      item={item}
      environmentId={props.environmentId ?? null}
      isChecked={selectedCount > 0 ? (props.selection?.itemIds.has(item.id) ?? false) : null}
      triggerKind={props.triggerKind}
      resolvedTheme={props.resolvedTheme}
      onDescriptionDismissedChange={setDescriptionDismissed}
      onHighlighted={onRowHighlighted}
      onPointerHighlight={onPointerHighlight}
      onSelect={props.onSelect}
    />
  );

  return (
    <Command
      autoHighlight={false}
      mode="none"
      virtualized
      onItemHighlighted={(highlightedValue, { reason }) => {
        const itemId = typeof highlightedValue === "string" ? highlightedValue : null;
        if (reason === "pointer" && itemId !== null && itemId !== activeItemId) {
          onPointerHighlight(itemId);
          return;
        }
        pointerHighlightedItemIdRef.current = null;
        setHighlightedItem(itemId);
      }}
    >
      <ComposerBanner.Surface
        ref={listRef}
        className="flex min-h-0 w-full flex-col overflow-hidden pb-(--chat-composer-attachment-overlap) **:data-[slot=scroll-area-scrollbar]:data-[orientation=vertical]:my-4"
        data-composer-command-drawer="true"
        onScrollCapture={(event) => {
          // Keeping the highlighted row in view must not close the tooltip it just opened.
          if (
            event.target instanceof HTMLElement &&
            event.target.scrollTop === highlightScrollTopRef.current
          ) {
            return;
          }
          setDescriptionDismissed(true);
        }}
      >
        {props.tabs ? <SourceTabs {...props.tabs} className="flex gap-1 px-3 pt-2.5" /> : null}
        {props.filters}
        {props.items.length > 0 ? (
          <CommandList
            id={props.listId}
            aria-label={
              props.triggerKind ? m(LISTBOX_LABEL_BY_TRIGGER[props.triggerKind]) : undefined
            }
            className="min-h-0 scroll-pb-6"
            scrollAreaClassName="max-h-72"
          >
            <CommandGroup
              ref={
                virtualized
                  ? (node) =>
                      setScrollElement(
                        node?.closest<HTMLElement>('[data-slot="scroll-area-viewport"]') ?? null,
                      )
                  : undefined
              }
            >
              <DescriptionDismissedContext value={dismissedItemId !== null}>
                {virtualized ? (
                  <LegendList<ComposerCommandItem>
                    scrollElement={scrollElement}
                    data={props.items}
                    keyExtractor={(item) => item.id}
                    renderItem={renderRow}
                    extraData={renderRow}
                    getItemType={(item) => (item.type === "skill" ? "skill" : "other")}
                    estimatedItemSize={28}
                    alwaysRender={{ indices: pinnedIndices() }}
                  />
                ) : (
                  props.items.map((item, index) => renderRow({ item, index }))
                )}
              </DescriptionDismissedContext>
            </CommandGroup>
          </CommandList>
        ) : (
          <div className="px-5 pt-3.5 pb-7">
            <p className="text-secondary-label text-xs">
              {props.isLoading
                ? props.loadingText !== undefined
                  ? props.loadingText
                  : props.triggerKind === "skill" || props.triggerKind === "slash-command"
                    ? gt`Searching workspace skills...`
                    : props.triggerKind === "pull-request"
                      ? gt`Finding pull request...`
                      : gt`Searching workspace files...`
                : (props.emptyStateText ??
                  (props.triggerKind === "skill"
                    ? gt`No skills found. Try / to browse provider commands.`
                    : props.triggerKind === "path"
                      ? gt`No matching files or folders.`
                      : gt`No matching command.`))}
            </p>
          </div>
        )}
        {props.selection && selectedCount > 0 ? (
          <div className="flex items-center gap-2 px-5 pt-1 pb-2.5 text-secondary-label text-xs">
            <span className="min-w-0 flex-1 truncate">
              <T>
                <Var>{selectedCount}</Var> selected · <Kbd>Enter</Kbd> to attach, <Kbd>Esc</Kbd> to
                cancel
              </T>
            </span>
            <Button
              size="micro"
              onMouseDown={(event) => {
                event.preventDefault();
              }}
              onClick={props.selection.onCommit}
            >
              <T>
                Attach <Var>{selectedCount}</Var>
              </T>
            </Button>
          </div>
        ) : null}
        {props.hint ? (
          <p className="px-5 pt-1 pb-2.5 text-secondary-label text-xs">{props.hint}</p>
        ) : null}
      </ComposerBanner.Surface>
    </Command>
  );
});

function CheckoutCommandRow(props: { item: Extract<ComposerCommandItem, { type: "checkout" }> }) {
  const status =
    props.item.changedFiles === null
      ? ""
      : props.item.changedFiles === 0
        ? "clean"
        : `${props.item.changedFiles} changed`;
  return (
    <span
      className={cn(
        "flex min-w-0 flex-1 items-center gap-2 text-xs",
        props.item.selectable ? "" : "opacity-45",
      )}
    >
      <span className="w-28 shrink-0 truncate font-medium">{props.item.label}</span>
      <span className="hidden w-32 shrink-0 items-center gap-1 truncate text-muted-foreground sm:flex">
        <GitBranchIcon className="size-3 shrink-0" />
        <span className="truncate font-mono">
          {props.item.branch ?? (props.item.headSha ? props.item.headSha.slice(0, 7) : "unknown")}
        </span>
      </span>
      <span className="hidden min-w-0 flex-1 truncate font-mono text-muted-foreground/70 md:block">
        {props.item.path}
      </span>
      <span
        className={cn(
          "w-20 shrink-0 truncate text-end text-muted-foreground/70",
          props.item.changedFiles !== null && props.item.changedFiles > 0 && "text-warning",
        )}
      >
        {status}
      </span>
    </span>
  );
}

/** Fixed-width columns so models, instances, and context sizes line up down the list. */
function ModelCommandRow(props: { item: Extract<ComposerCommandItem, { type: "model" }> }) {
  const gt = useGT();
  const { entry, option, model } = props.item;
  return (
    <span className="flex min-w-0 flex-1 items-center gap-2 text-xs">
      <ProviderInstanceIcon
        driverKind={entry.driverKind}
        displayName={entry.displayName}
        accentColor={entry.accentColor}
        acpRegistryAgentId={entry.acpRegistryAgentId}
        acpRegistryIconUrl={entry.acpRegistryIconUrl}
        size="compact"
        className="size-4"
      />
      <span className="min-w-0 flex-1 truncate font-medium font-sans">{option.name}</span>
      <span className="w-28 shrink-0 truncate text-secondary-label">{entry.displayName}</span>
      <span className="w-12 shrink-0 text-end text-secondary-label tabular-nums">
        {model?.contextWindowTokens ? formatModelContextWindow(model.contextWindowTokens) : ""}
      </span>
      <span className="flex shrink-0 text-secondary-label">
        <ModelTraitGlyphs model={model} />
      </span>
      <span className="flex w-3.5 shrink-0 justify-end">
        {props.item.isFavorite ? (
          <StarIcon aria-label={gt`Favourite`} className="size-3 fill-current text-warning" />
        ) : null}
      </span>
    </span>
  );
}

type LinearIssueCommandItem = Extract<ComposerCommandItem, { type: "linear-issue" }>;

/** Fixed-width columns so identifiers, assignees, and statuses line up down the list. */
function LinearIssueRow(props: {
  item: LinearIssueCommandItem;
  environmentId: EnvironmentId | null;
}) {
  const gt = useGT();
  const row = (
    <span className="flex min-w-0 flex-1 items-center gap-2 text-xs">
      <span className="w-20 shrink-0 truncate font-medium font-sans">{props.item.label}</span>
      <span className="min-w-0 flex-1 truncate text-secondary-label">{props.item.description}</span>
      <span className="w-28 shrink-0 truncate text-secondary-label">
        {props.item.assigneeName ?? gt`Unassigned`}
      </span>
      <span className="w-24 shrink-0 truncate text-secondary-label">{props.item.stateName}</span>
    </span>
  );
  return props.environmentId === null ? (
    row
  ) : (
    <LinearIssueHoverPreview
      environmentId={props.environmentId}
      issueId={props.item.issueId}
      trigger={row}
    />
  );
}

type GitHubIssueCommandItem = Extract<ComposerCommandItem, { type: "github-issue" }>;

/** Fixed-width columns so numbers, authors, and states line up down the list. */
function GitHubIssueRow(props: {
  item: GitHubIssueCommandItem;
  environmentId: EnvironmentId | null;
}) {
  const m = useMessages();
  const state = GITHUB_ISSUE_STATE_PRESENTATION[props.item.state];
  const row = (
    <span className="flex min-w-0 flex-1 items-center gap-2 text-xs">
      <span className="w-14 shrink-0 truncate font-medium font-sans tabular-nums">
        {props.item.label}
      </span>
      <span className="min-w-0 flex-1 truncate text-secondary-label">{props.item.description}</span>
      <span className="w-24 shrink-0 truncate text-secondary-label">
        {props.item.authorLogin ?? ""}
      </span>
      <span className={cn("w-14 shrink-0 truncate", state.toneClassName)}>{m(state.label)}</span>
    </span>
  );
  return props.environmentId === null ? (
    row
  ) : (
    <GitHubIssueHoverPreview
      environmentId={props.environmentId}
      url={props.item.url}
      trigger={row}
    />
  );
}

type ChatMessageCommandItem = Extract<
  ComposerCommandItem,
  { type: "slack-message" | "discord-message" }
>;

/** Fixed-width columns so channels and times line up down the list. */
function ChatMessageCommandRow(props: { item: ChatMessageCommandItem }) {
  const resolve = useMessages();
  const { message } = props.item;
  return (
    <span className="flex min-w-0 flex-1 items-center gap-2 text-xs">
      <span className="w-28 shrink-0 truncate font-medium font-sans">{message.channelLabel}</span>
      <span className="min-w-0 flex-1 truncate text-secondary-label">
        <span className="text-foreground">{message.authorName}</span> · {message.text}
      </span>
      <span className="w-16 shrink-0 truncate text-end text-secondary-label">
        {formatRelativeTimeLabel(message.postedAt, resolve)}
      </span>
    </span>
  );
}

function HighlightableMenuItem({
  highlight,
  items,
  searchKey,
  ...row
}: Omit<ComponentProps<typeof ComposerCommandMenuItem>, "isActive"> & {
  highlight: ComposerMenuHighlight;
  items: ReadonlyArray<ComposerCommandItem>;
  searchKey: string | null;
}) {
  const isActive = useStore(
    highlight,
    (state) =>
      // Only the picked row or the first can be active, so the others skip searching the list.
      (row.index === 0 || state.highlightedItemId === row.item.id) &&
      resolveComposerMenuActiveItemId({ items, currentSearchKey: searchKey, ...state }) ===
        row.item.id,
  );
  return <ComposerCommandMenuItem {...row} isActive={isActive} />;
}

const ComposerCommandMenuItem = memo(function ComposerCommandMenuItem(props: {
  index: number;
  itemCount: number;
  optionId: string;
  item: ComposerCommandItem;
  environmentId: EnvironmentId | null;
  triggerKind: ComposerTriggerKind | null;
  resolvedTheme: "light" | "dark";
  isActive: boolean;
  /** `null` outside multi-select, where rows show no checkbox. */
  isChecked: boolean | null;
  onDescriptionDismissedChange: (dismissed: boolean) => void;
  onHighlighted: (itemId: string, row: HTMLElement) => void;
  onPointerHighlight: (itemId: string) => void;
  onSelect: (item: ComposerCommandItem, options: { toggle: boolean }) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const skillSourceKind =
    props.item.type === "skill" ? resolveProviderSkillSourceKind(props.item.skill) : null;
  const isSlashSkill =
    props.triggerKind === "slash-command" && props.item.type === "skill" ? props.item.skill : null;
  const pullRequestPresentation =
    props.item.type === "pull-request" ? resolvePullRequestState(props.item.pullRequest, m) : null;
  const rowRef = useRef<HTMLDivElement>(null);
  const onHighlighted = useEffectEvent(props.onHighlighted);
  // The list can mount and highlight a far row in one commit, and only then measure and place it.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scrolls the highlighted row's DOM node into view
  useLayoutEffect(() => {
    const row = rowRef.current;
    if (props.isActive && row) queueMicrotask(() => onHighlighted(props.item.id, row));
  }, [props.isActive, props.item.id]);

  return (
    <CommandItem
      ref={rowRef}
      render={<div id={props.optionId} />}
      index={props.index}
      // A long list mounts only the rows near the viewport, so the browser cannot count the set itself.
      aria-posinset={props.index + 1}
      aria-setsize={props.itemCount}
      aria-selected={props.isActive}
      value={props.item.id}
      data-composer-item-id={props.item.id}
      active={props.isActive}
      onMouseMove={() => {
        if (!props.isActive) props.onPointerHighlight(props.item.id);
      }}
      onMouseEnter={() => {
        if (props.isActive) props.onDescriptionDismissedChange(false);
      }}
      onMouseLeave={() => {
        if (props.isActive) props.onDescriptionDismissedChange(true);
      }}
      onMouseDown={(event) => {
        event.preventDefault();
      }}
      onClick={(event) => {
        props.onSelect(props.item, { toggle: event.metaKey || event.ctrlKey });
      }}
    >
      {props.isChecked !== null ? (
        <span aria-hidden="true" className="pointer-events-none flex shrink-0">
          <Checkbox checked={props.isChecked} tabIndex={-1} />
        </span>
      ) : null}
      {props.item.type === "path" ? (
        <PierreEntryIcon
          pathValue={props.item.path}
          kind={props.item.pathKind}
          theme={props.resolvedTheme}
        />
      ) : null}
      {props.item.type === "linear-issue" ? (
        <LinearIcon aria-hidden="true" className="size-4 shrink-0 text-secondary-label" />
      ) : null}
      {props.item.type === "github-issue" ? (
        <GitHubIcon aria-hidden="true" className="size-4 shrink-0 text-secondary-label" />
      ) : null}
      {props.item.type === "notion-page" ? (
        <NotionIcon aria-hidden="true" className="size-4 shrink-0 text-secondary-label" />
      ) : null}
      {props.item.type === "google-file" ? (
        <GoogleSourceIcon
          url={props.item.fileId}
          aria-hidden="true"
          className="size-4 shrink-0 text-secondary-label"
        />
      ) : null}
      {props.item.type === "granola-note" ? (
        <GranolaIcon aria-hidden="true" className="size-4 shrink-0 text-secondary-label" />
      ) : null}
      {props.item.type === "slack-message" ? (
        <SlackIcon aria-hidden="true" className="size-4 shrink-0 text-secondary-label" />
      ) : null}
      {props.item.type === "discord-message" ? (
        <DiscordIcon aria-hidden="true" className="size-4 shrink-0 text-secondary-label" />
      ) : null}
      {props.item.type === "repository" ? (
        <FolderGit2Icon aria-hidden="true" className="size-4 shrink-0 text-secondary-label" />
      ) : null}
      {props.item.type === "checkout" ? (
        props.item.selectable ? (
          <FolderIcon aria-hidden="true" className="size-4 shrink-0 text-secondary-label" />
        ) : (
          <ServerIcon aria-hidden="true" className="size-4 shrink-0 text-secondary-label" />
        )
      ) : null}
      {props.item.type === "environment" ? (
        <EnvironmentMachineIcon
          kind={props.item.machine}
          aria-hidden="true"
          className="size-4 shrink-0 text-secondary-label"
        />
      ) : null}
      {pullRequestPresentation ? (
        <pullRequestPresentation.Icon
          role="img"
          aria-label={pullRequestPresentation.label}
          className={cn("size-4 shrink-0", pullRequestPresentation.toneClassName)}
        />
      ) : null}
      {props.item.type === "linear-issue" ? (
        <LinearIssueRow item={props.item} environmentId={props.environmentId} />
      ) : props.item.type === "github-issue" ? (
        <GitHubIssueRow item={props.item} environmentId={props.environmentId} />
      ) : props.item.type === "google-file" && props.environmentId !== null ? (
        <LinkedObjectLinkPreview
          environmentId={props.environmentId}
          threadRef={null}
          objectLink={{ kind: "google-file", url: props.item.fileId, fileId: props.item.fileId }}
          link={
            <span tabIndex={-1} className="flex min-w-0 flex-1 items-center gap-2 text-xs">
              <span className="min-w-0 flex-1 truncate font-medium">{props.item.label}</span>
              <span className="text-secondary-label">
                {props.item.fileId.includes("/spreadsheets/")
                  ? gt({ context: "Google Sheets file type" })`Sheet`
                  : gt({ context: "Google Docs file type" })`Doc`}
              </span>
            </span>
          }
        />
      ) : props.item.type === "slack-message" || props.item.type === "discord-message" ? (
        <ChatMessageCommandRow item={props.item} />
      ) : props.item.type === "thread" ? (
        <ComposerChatRow threadRef={props.item.thread} label={props.item.label} isTab={false} />
      ) : props.item.type === "thread-tab" && props.environmentId !== null ? (
        <ComposerChatRow
          threadRef={{ environmentId: props.environmentId, threadId: props.item.threadId }}
          label={props.item.label}
          isTab
        />
      ) : props.item.type === "checkout" ? (
        <CheckoutCommandRow item={props.item} />
      ) : props.item.type === "model" ? (
        <ModelCommandRow item={props.item} />
      ) : props.item.type === "subagent" ? (
        <AgentCommandRow
          parentRef={props.item.parentRef}
          entry={props.item.entry}
          ownerTitle={props.item.ownerTitle}
          workspaceRoot={props.item.workspaceRoot}
        />
      ) : (
        <span className="flex min-w-0 flex-1 items-center gap-2">
          <span className="min-w-0 max-w-[45%] shrink-0 truncate font-sans text-xs font-medium">
            {isSlashSkill ? (
              <>
                <span className="text-secondary-label">/skill:</span>
                {formatProviderSkillDisplayName(isSlashSkill)}
              </>
            ) : (
              props.item.label
            )}
          </span>
          <ItemDescription item={props.item} isActive={props.isActive} />
          {skillSourceKind ? (
            <SkillSourceBadge
              kind={skillSourceKind}
              showSkillSuffix={props.triggerKind === "skill"}
            />
          ) : null}
        </span>
      )}
    </CommandItem>
  );
});

/** Only the highlighted row can open a tooltip, so the others mount none once theirs has faded out. */
function ItemDescription({ item, isActive }: { item: ComposerCommandItem; isActive: boolean }) {
  // Read conditionally: a dismissal must not re-render the other rows.
  const dismissed = isActive && use(DescriptionDismissedContext);
  const descriptionRef = useRef<HTMLSpanElement>(null);
  const [truncated, setTruncated] = useState(false);
  const [popupMounted, setPopupMounted] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures the rendered description so only cut-off text gets a tooltip
  useLayoutEffect(() => {
    const description = descriptionRef.current;
    if (!isActive || !description) {
      // A tooltip that mounts already open skips its fade and slides in from the window's corner.
      setTruncated(false);
      return;
    }
    const measure = () => setTruncated(description.scrollWidth > description.clientWidth);
    measure();
    return observeResize(description, measure);
  }, [isActive]);

  const open = isActive && truncated && !dismissed;
  if (open && !popupMounted) setPopupMounted(true);

  const spanProps = {
    dir: item.type === "path" ? "ltr" : "auto",
    className: "min-w-0 flex-1 truncate text-left text-secondary-label text-xs",
  };
  if (!isActive && !popupMounted) return <span {...spanProps}>{item.description}</span>;
  return (
    <Tooltip
      open={open}
      onOpenChangeComplete={(opened) => {
        if (!opened) setPopupMounted(false);
      }}
    >
      <TooltipTrigger tabIndex={-1} render={<span ref={descriptionRef} {...spanProps} />}>
        {item.description}
      </TooltipTrigger>
      <TooltipPopup dir={item.type === "path" ? "ltr" : undefined}>{item.description}</TooltipPopup>
    </Tooltip>
  );
}

export function composerSuggestionOptionId(listId: string, itemId: string): string {
  // JSON escapes lone UTF-16 surrogates before URI encoding without losing identity.
  return `${listId}-${encodeURIComponent(JSON.stringify(itemId))}`;
}

const LISTBOX_LABEL_BY_TRIGGER: Record<ComposerTriggerKind, string> = {
  path: msg("Files and folders"),
  "pull-request": msg("Pull requests"),
  "slash-command": msg("Commands"),
  skill: msg("Skills"),
};

const SKILL_SOURCE_ICON_BY_KIND: Record<ProviderSkillSourceKind, LucideIcon> = {
  app: BlocksIcon,
  repo: FolderIcon,
  project: FolderIcon,
  personal: UserRoundIcon,
  system: SettingsIcon,
  other: PackageIcon,
};

const SKILL_SOURCE_LABEL_BY_KIND: Record<
  ProviderSkillSourceKind,
  { readonly label: string | Msg; readonly skillLabel: string }
> = {
  app: {
    label: msg({ context: "skill source badge" })`App`,
    skillLabel: msg("App Skill"),
  },
  repo: {
    label: msg({ context: "skill source badge" })`Repo`,
    skillLabel: msg("Repo Skill"),
  },
  project: {
    label: msg({ context: "skill source badge" })`Project`,
    skillLabel: msg("Project Skill"),
  },
  personal: {
    label: msg({ context: "skill source badge" })`Personal`,
    skillLabel: msg("Personal Skill"),
  },
  system: {
    label: msg({ context: "skill source badge" })`System`,
    skillLabel: msg("System Skill"),
  },
  other: {
    label: msg({ context: "skill source badge" })`Provider`,
    skillLabel: msg("Provider Skill"),
  },
};

function SkillSourceBadge(props: { kind: ProviderSkillSourceKind; showSkillSuffix: boolean }) {
  const m = useMessages();
  const Icon = SKILL_SOURCE_ICON_BY_KIND[props.kind];
  const labels = SKILL_SOURCE_LABEL_BY_KIND[props.kind];
  return (
    <Badge className="ms-auto" variant="secondary">
      <Icon aria-hidden="true" className="text-current" />
      {m(props.showSkillSuffix ? labels.skillLabel : labels.label)}
    </Badge>
  );
}
