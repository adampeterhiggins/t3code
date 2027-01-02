import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { threadLocation } from "@t3tools/client-runtime/state/thread-backups";
import type { ThreadCopies } from "@t3tools/client-runtime/state/thread-copies";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { T, useGT, useMessages } from "gt-react";
import { CheckIcon, MonitorSmartphoneIcon, PlusIcon } from "lucide-react";
import { useState } from "react";

import { cn } from "~/lib/utils";
import { useThreadShell } from "~/state/entities";
import { useEnvironmentMachine } from "~/state/environments";
import { useThreadCopies } from "~/state/threadCopies";
import { textDirection } from "~/textDirection";

import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";
import { threadTimeLabel } from "./SidebarTabSummary";

interface SidebarThreadLocationsProps {
  readonly threadRef: ScopedThreadRef;
  /** The row shows its location right before the badge, so a "+" on its corner is enough. */
  readonly besideName: boolean;
  readonly onOpen: (threadRef: ScopedThreadRef) => void;
  readonly onPreviewOpenChange: (open: boolean) => void;
}

/** Marks a thread that lives in more than one place, and lists them all on hover. */
export function SidebarThreadLocations(props: SidebarThreadLocationsProps) {
  const copies = useThreadCopies(props.threadRef);
  return copies === null ? null : <ThreadLocationsBadge {...props} copies={copies} />;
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
              "relative inline-flex shrink-0 cursor-pointer items-center justify-center outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
              props.besideName
                ? // Sits on the corner of the name, or of the icon alone. The hit area is larger than the dot.
                  "-ms-1 size-3 -translate-y-1 rounded-full bg-muted-foreground text-sidebar after:absolute after:-inset-1.5 hover:bg-foreground data-popup-open:bg-foreground"
                : "size-4 rounded-sm text-secondary-label hover:text-foreground data-popup-open:text-foreground",
            )}
          />
        }
      >
        {props.besideName ? (
          <PlusIcon aria-hidden className="size-2.5" strokeWidth={3.5} />
        ) : (
          <MonitorSmartphoneIcon aria-hidden className="size-3" />
        )}
      </PopoverTrigger>
      <PopoverPopup
        side="right"
        align="start"
        sideOffset={8}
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
