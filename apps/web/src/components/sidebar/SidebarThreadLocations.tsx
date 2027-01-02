import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  type ThreadLocationAction,
  type ThreadLocationEntry,
  threadLocationActionLabel,
  threadLocationCatchUps,
  threadLocationMoveWarning,
  threadLocationNote,
  threadLocationRunLabel,
  threadLocationsFootnote,
  threadLocationStatusLabel,
} from "@t3tools/client-runtime/state/thread-locations";
import { useAtomValue } from "@effect/atom-react";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { T, useGT, useMessages } from "gt-react";
import {
  CheckIcon,
  CircleCheckIcon,
  CopyIcon,
  DatabaseBackupIcon,
  GitCompareArrowsIcon,
  type LucideIcon,
  MonitorSmartphoneIcon,
  MonitorUpIcon,
  PlusIcon,
  RefreshCwIcon,
  RotateCwIcon,
} from "lucide-react";
import { type ReactNode, useState } from "react";

import { useMediaQuery } from "~/hooks/useMediaQuery";
import { cn } from "~/lib/utils";
import { useThreadCopies } from "~/state/threadCopies";
import {
  dismissThreadLocationFailures,
  runThreadLocationAction,
  threadLocationsAtom,
} from "~/state/threadLocations";
import { textDirection } from "~/textDirection";
import { formatCompactRelativeTime } from "@t3tools/client-runtime/relative-time";

import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import { Button, InlineButton } from "../ui/button";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";
import { Spinner } from "../ui/spinner";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { SidebarTopStatusIcon } from "./SidebarTopStatus";

// A gap around the badge, cut out of the icon so it fits any row background. Centred on the badge.
const BADGE_CUTOUT =
  "radial-gradient(circle at 0.875rem 0.6875rem, transparent 0.37rem, black 0.4rem)";

/** A move the user still has to confirm, and the name of where it goes. */
interface PendingMove {
  readonly action: ThreadLocationAction;
  readonly label: string;
  readonly warning: string;
}

/** A row's location. Lists every place the thread is on or could go, with what to do about each. */
export function SidebarThreadLocations(props: {
  readonly threadRef: ScopedThreadRef;
  /** The location's icon, which opens the list. Without one, only a thread with copies shows. */
  readonly icon?: ReactNode;
  /** The location's name, for a row that only draws its icon. */
  readonly name?: string;
  readonly onOpen: (threadRef: ScopedThreadRef) => void;
  readonly onPreviewOpenChange: (open: boolean) => void;
}) {
  const gt = useGT();
  const { threadRef, icon, onPreviewOpenChange } = props;
  const copies = useThreadCopies(threadRef);
  const noHover = useMediaQuery("(any-hover: none)");
  const [open, setOpenState] = useState(false);
  const [moving, setMoving] = useState<PendingMove | null>(null);
  const setOpen = (next: boolean) => {
    setOpenState(next);
    onPreviewOpenChange(next);
    if (next) return;
    setMoving(null);
    dismissThreadLocationFailures(threadRef.threadId);
  };
  if (!icon && copies === null) return null;
  const label =
    copies === null
      ? (props.name ?? gt`Locations`)
      : [props.name, gt`In ${{ count: copies.others.length + 1 }} locations`]
          .filter(Boolean)
          .join(": ");
  // The card renders in a portal but its events still bubble through the row in React, which
  // would open the row's thread, start a row drag, or open its context menu.
  const stop = (event: { stopPropagation: () => void }) => event.stopPropagation();
  return (
    <Popover
      open={open}
      onOpenChange={(next, { reason }) => {
        // A question stays until it is answered, or the user turns to something else.
        if (!next && moving !== null && reason === "trigger-hover") return;
        setOpen(next);
      }}
    >
      <PopoverTrigger
        openOnHover
        delay={300}
        closeDelay={150}
        aria-label={label}
        data-testid={`sidebar-thread-locations-${threadRef.threadId}`}
        onClick={stop}
        onDoubleClick={stop}
        onKeyDown={stop}
        onPointerDown={stop}
        render={
          <button
            type="button"
            className={cn(
              "relative inline-flex shrink-0 cursor-pointer items-center justify-center rounded-sm outline-none after:absolute after:-inset-1 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
              icon
                ? copies !== null && "me-1"
                : "size-4 text-secondary-label hover:text-foreground data-popup-open:text-foreground",
            )}
          />
        }
      >
        {!icon ? (
          <MonitorSmartphoneIcon aria-hidden className="size-3" />
        ) : copies === null ? (
          icon
        ) : (
          <>
            <span className="inline-flex" style={{ maskImage: BADGE_CUTOUT }}>
              {icon}
            </span>
            <span
              aria-hidden
              className="absolute -right-1.25 -bottom-0.5 flex size-2.5 items-center justify-center rounded-full bg-primary text-primary-foreground"
            >
              <PlusIcon className="size-2" strokeWidth={4} />
            </span>
          </>
        )}
      </PopoverTrigger>
      <PopoverPopup
        side="bottom"
        align="start"
        sideOffset={6}
        width={noHover ? "md" : "sm"}
        padding="none"
        onClick={stop}
        onDoubleClick={stop}
        onKeyDown={stop}
        onPointerDown={stop}
        onContextMenu={stop}
      >
        {moving === null ? (
          <LocationList
            threadRef={threadRef}
            words={noHover}
            onMove={setMoving}
            onDialog={() => setOpen(false)}
            onOpen={(ref) => {
              setOpen(false);
              props.onOpen(ref);
            }}
          />
        ) : (
          <MoveQuestion
            move={moving}
            onCancel={() => setMoving(null)}
            onConfirm={() => {
              setMoving(null);
              void runThreadLocationAction(threadRef, moving.action);
            }}
          />
        )}
      </PopoverPopup>
    </Popover>
  );
}

function MoveQuestion(props: {
  readonly move: PendingMove;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
}) {
  const gt = useGT();
  const { label, warning } = props.move;
  return (
    <div className="flex flex-col gap-2 p-3">
      <PopoverTitle>{gt`Move to ${{ machine: label }}?`}</PopoverTitle>
      <p className="text-secondary-label text-xs">{warning}</p>
      <div className="mt-1 flex justify-end gap-1.5">
        {/* The pressed icon is gone, and the keyboard would be left with nothing to go on from. */}
        <Button variant="ghost" size="xs" autoFocus onClick={props.onCancel}>
          <T>Cancel</T>
        </Button>
        <Button size="xs" onClick={props.onConfirm}>
          {gt`Move to ${{ machine: label }}`}
        </Button>
      </div>
    </div>
  );
}

function LocationList(props: {
  readonly threadRef: ScopedThreadRef;
  /** Says each action in a word, for a screen without hover. */
  readonly words: boolean;
  readonly onMove: (move: PendingMove) => void;
  /** An action went on to a dialog. */
  readonly onDialog: () => void;
  readonly onOpen: (threadRef: ScopedThreadRef) => void;
}) {
  const { threadRef } = props;
  const messages = useMessages();
  const locations = useAtomValue(threadLocationsAtom(threadRef));
  if (locations === null) return null;
  const { on, off, blocked, upToDate } = locations;
  const catchUps = blocked === null ? threadLocationCatchUps(locations) : [];
  const footnote = threadLocationsFootnote(locations, messages);
  const act = (entry: ThreadLocationEntry, action: ThreadLocationAction) => {
    const warning = threadLocationMoveWarning(action, messages);
    if (action.kind === "choose" || (action.kind === "move" && action.needsProject)) {
      props.onDialog();
    } else if (warning !== null) {
      props.onMove({ action, label: entry.label, warning });
      return;
    }
    void runThreadLocationAction(threadRef, action);
  };
  const row = (entry: ThreadLocationEntry) => (
    <LocationRow
      key={entry.key}
      entry={entry}
      words={props.words}
      disabled={blocked !== null}
      onAction={(action) => act(entry, action)}
      {...(entry.holds && !entry.here
        ? {
            onOpen: () =>
              props.onOpen(scopeThreadRef(EnvironmentId.make(entry.key), threadRef.threadId)),
          }
        : {})}
    />
  );
  return (
    <>
      <div className="flex items-center justify-between gap-2 px-3 pt-3 pb-2">
        <PopoverTitle>
          <T>Locations</T>
        </PopoverTitle>
        {catchUps.length > 0 ? (
          <span className="text-xs leading-none">
            <InlineButton
              tone="muted"
              onClick={() => {
                for (const action of catchUps) void runThreadLocationAction(threadRef, action);
              }}
            >
              <T>Catch up all</T>
            </InlineButton>
          </span>
        ) : upToDate ? (
          <span className="text-secondary-label text-xs leading-none">
            <T>Up to date</T>
          </span>
        ) : null}
      </div>
      <ul className="flex flex-col gap-px p-1 pt-0">{on.map(row)}</ul>
      {off.length > 0 ? (
        <>
          <div aria-hidden className="mx-3 h-px bg-border/70" />
          <ul className="flex flex-col gap-px p-1">{off.map(row)}</ul>
        </>
      ) : null}
      {footnote === null ? null : (
        <p className="px-3 pb-2.5 text-secondary-label text-xs">{footnote}</p>
      )}
    </>
  );
}

const ACTION_ICONS: Record<ThreadLocationAction["kind"], LucideIcon> = {
  "catch-up": RefreshCwIcon,
  choose: GitCompareArrowsIcon,
  copy: CopyIcon,
  move: MonitorUpIcon,
  "bring-back": MonitorUpIcon,
  "back-up": DatabaseBackupIcon,
  store: MonitorUpIcon,
};

/** One place. Its actions take the time's place while the row is hovered, as on a thread's row. */
function LocationRow(props: {
  readonly entry: ThreadLocationEntry;
  readonly words: boolean;
  readonly disabled: boolean;
  readonly onAction: (action: ThreadLocationAction) => void;
  /** Opens the copy there. */
  readonly onOpen?: () => void;
}) {
  const { entry, words, onOpen } = props;
  const gt = useGT();
  const messages = useMessages();
  const { run, status } = entry;
  const failed = run?.state === "failed";
  const note = threadLocationNote(entry, messages);
  const time = entry.at === null ? null : formatCompactRelativeTime(entry.at, messages);
  const runLabel = threadLocationRunLabel(entry, messages);
  const actions = failed
    ? [
        {
          action: run.action,
          Icon: RotateCwIcon,
          word: gt`Try again`,
          name: gt`Try again`,
        },
      ]
    : entry.actions.map((action) => ({
        action,
        Icon: ACTION_ICONS[action.kind],
        word: threadLocationActionLabel(action.kind, "short", messages),
        name:
          action.kind === "back-up" && time !== null
            ? gt`Back up now. Last one: ${{ time }}.`
            : threadLocationActionLabel(action.kind, "full", messages),
      }));
  const swaps = !words && !failed && actions.length > 0;
  const right = failed ? null : run?.state === "running" ? (
    <span className="inline-flex items-center gap-1.5">
      {runLabel}
      <Spinner size="sm" />
    </span>
  ) : run?.state === "done" ? (
    <span className="inline-flex items-center gap-1 text-success-foreground">
      <CircleCheckIcon aria-hidden className="size-3.5" />
      {runLabel}
    </span>
  ) : status === "working" ? (
    <span className="inline-flex items-center gap-1 font-medium text-info-foreground">
      <SidebarTopStatusIcon icon="working" />
      {threadLocationStatusLabel(entry, messages)}
    </span>
  ) : (
    threadLocationStatusLabel(entry, messages)
  );
  const className = cn(
    "flex min-h-8 min-w-0 flex-1 items-center gap-2 rounded-md px-2 text-left text-sm",
    words && "min-h-11",
    note !== null && "py-1.5",
  );
  const body = (
    <>
      <EnvironmentMachineIcon
        aria-hidden
        kind={entry.kind}
        className={cn("size-4 shrink-0 text-icon-muted", note !== null && "mt-0.5 self-start")}
      />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="flex min-w-0 items-center gap-2">
          <span
            className={cn(
              "min-w-0 truncate",
              (!entry.holds || status === "offline") && "text-secondary-label",
            )}
            dir={textDirection(entry.label)}
          >
            {entry.label}
          </span>
          {entry.here ? (
            <CheckIcon aria-hidden className="size-3.5 shrink-0 text-icon-muted" />
          ) : null}
        </span>
        {note === null ? null : (
          <span
            role={failed ? "alert" : undefined}
            className={cn(
              "text-xs leading-4",
              failed ? "text-destructive-foreground" : "text-secondary-label",
            )}
          >
            {note}
          </span>
        )}
      </span>
      {right === null ? null : (
        <span
          className={cn(
            "ms-auto shrink-0 text-secondary-label text-xs tabular-nums",
            swaps &&
              "group-any-hover/location:hidden group-has-[[data-location-action]:focus-visible]/location:hidden",
          )}
        >
          {right}
        </span>
      )}
    </>
  );
  return (
    <li className="group/location relative flex list-none items-center rounded-md has-[[data-open-copy]:hover]:bg-sidebar-row-hover">
      {onOpen ? (
        <button
          type="button"
          data-open-copy
          onClick={onOpen}
          className={cn(
            className,
            "cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
          )}
        >
          {body}
        </button>
      ) : (
        <div aria-current={entry.here ? "true" : undefined} className={className}>
          {body}
        </div>
      )}
      {actions.length === 0 ? null : (
        <span
          className={cn(
            "me-1 flex shrink-0 items-center",
            swaps &&
              "pointer-events-none absolute right-0 opacity-0 has-[:focus-visible]:pointer-events-auto has-[:focus-visible]:static has-[:focus-visible]:opacity-100 group-any-hover/location:pointer-events-auto group-any-hover/location:static group-any-hover/location:opacity-100",
          )}
        >
          {actions.map(({ action, Icon, word, name }) => {
            const press = {
              "aria-label": `${entry.label}: ${name}`,
              disabled: props.disabled,
              onClick: () => props.onAction(action),
            };
            return words ? (
              <Button
                key={action.kind}
                variant={action.kind === "catch-up" || failed ? "outline" : "ghost-muted"}
                size="sm"
                {...press}
              >
                {word}
              </Button>
            ) : (
              <Tooltip key={action.kind}>
                <TooltipTrigger
                  render={
                    <Button data-location-action variant="ghost-muted" size="icon-xs" {...press} />
                  }
                >
                  <Icon />
                </TooltipTrigger>
                <TooltipPopup>{name}</TooltipPopup>
              </Tooltip>
            );
          })}
        </span>
      )}
    </li>
  );
}
