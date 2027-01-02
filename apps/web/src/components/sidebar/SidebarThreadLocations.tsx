import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { threadLocation } from "@t3tools/client-runtime/state/thread-backups";
import type { ThreadCopies } from "@t3tools/client-runtime/state/thread-copies";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { T, useGT, useMessages } from "gt-react";
import { CheckIcon, MonitorSmartphoneIcon, PlusIcon } from "lucide-react";
import { useState, type ReactNode } from "react";

import { cn } from "~/lib/utils";
import { useThreadShell } from "~/state/entities";
import { useEnvironmentMachine } from "~/state/environments";
import { useThreadCopies } from "~/state/threadCopies";
import { textDirection } from "~/textDirection";

import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";
import { threadTimeLabel } from "./SidebarTabSummary";

// A gap around the badge, cut out of the icon so it fits any row background. Centred on the badge.
const BADGE_CUTOUT =
  "radial-gradient(circle at 0.875rem 0.6875rem, transparent 0.37rem, black 0.4rem)";

interface SidebarThreadLocationsProps {
  readonly threadRef: ScopedThreadRef;
  /** The location's icon. It takes the badge and opens the list. */
  readonly icon?: ReactNode;
  /** Drawn instead while the thread lives in one place. */
  readonly children?: ReactNode;
  readonly onOpen: (threadRef: ScopedThreadRef) => void;
  readonly onPreviewOpenChange: (open: boolean) => void;
}

/** Marks a thread that lives in more than one place, and lists them all on hover. */
export function SidebarThreadLocations(props: SidebarThreadLocationsProps) {
  const copies = useThreadCopies(props.threadRef);
  return copies === null ? props.children : <ThreadLocationsBadge {...props} copies={copies} />;
}

function ThreadLocationsBadge(
  props: SidebarThreadLocationsProps & { readonly copies: ThreadCopies },
) {
  const gt = useGT();
  const { threadRef, copies, onPreviewOpenChange } = props;
  const [open, setOpenState] = useState(false);
  const setOpen = (next: boolean) => {
    setOpenState(next);
    onPreviewOpenChange(next);
  };
  const label = gt`In ${{ count: copies.others.length + 1 }} locations`;
  // The card renders in a portal but its events still bubble through the row in React, which
  // would open the row's thread, start a row drag, or open its context menu.
  const stop = (event: { stopPropagation: () => void }) => event.stopPropagation();
  return (
    <Popover open={open} onOpenChange={setOpen}>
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
              props.icon
                ? "me-1"
                : "size-4 text-secondary-label hover:text-foreground data-popup-open:text-foreground",
            )}
          />
        }
      >
        {props.icon ? (
          <>
            <span className="inline-flex" style={{ maskImage: BADGE_CUTOUT }}>
              {props.icon}
            </span>
            <span
              aria-hidden
              className="absolute -right-1.25 -bottom-0.5 flex size-2.5 items-center justify-center rounded-full bg-primary text-primary-foreground"
            >
              <PlusIcon className="size-2" strokeWidth={4} />
            </span>
          </>
        ) : (
          <MonitorSmartphoneIcon aria-hidden className="size-3" />
        )}
      </PopoverTrigger>
      <PopoverPopup
        side="bottom"
        align="start"
        sideOffset={6}
        width="sm"
        padding="none"
        onClick={stop}
        onDoubleClick={stop}
        onKeyDown={stop}
        onPointerDown={stop}
        onContextMenu={stop}
      >
        <PopoverTitle className="mx-3 mt-3 mb-2">
          <T>Locations</T>
        </PopoverTitle>
        <ul className="flex flex-col gap-px p-1 pt-0">
          <ThreadLocationRow threadRef={threadRef} machine={copies.machine} />
          {copies.others.map((copy) => (
            <ThreadLocationRow
              key={copy.environmentId}
              threadRef={scopeThreadRef(copy.environmentId, threadRef.threadId)}
              machine={copy.label}
              onOpen={(ref) => {
                setOpen(false);
                props.onOpen(ref);
              }}
            />
          ))}
        </ul>
      </PopoverPopup>
    </Popover>
  );
}

/** One place the thread lives. Without `onOpen` it is the copy the row already shows. */
function ThreadLocationRow(props: {
  readonly threadRef: ScopedThreadRef;
  readonly machine: string;
  readonly onOpen?: (threadRef: ScopedThreadRef) => void;
}) {
  const { threadRef, onOpen } = props;
  const messages = useMessages();
  const thread = useThreadShell(threadRef);
  const machineKind = useEnvironmentMachine(threadRef.environmentId);
  const location = threadLocation(thread ?? {}, { label: props.machine, kind: machineKind });
  const className = "flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-sm";
  const body = (
    <>
      <EnvironmentMachineIcon
        aria-hidden
        kind={location.kind}
        className="size-4 shrink-0 text-icon-muted"
      />
      <span className="min-w-0 truncate" dir={textDirection(location.label)}>
        {location.label}
      </span>
      {onOpen ? null : <CheckIcon aria-hidden className="size-3.5 shrink-0 text-icon-muted" />}
      {thread ? (
        <span className="ms-auto shrink-0 text-secondary-label text-xs tabular-nums">
          {threadTimeLabel(thread, messages)}
        </span>
      ) : null}
    </>
  );
  return (
    <li className="list-none">
      {onOpen ? (
        <button
          type="button"
          onClick={() => onOpen(threadRef)}
          className={cn(
            className,
            "cursor-pointer outline-none hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
          )}
        >
          {body}
        </button>
      ) : (
        <div aria-current="true" className={className}>
          {body}
        </div>
      )}
    </li>
  );
}
