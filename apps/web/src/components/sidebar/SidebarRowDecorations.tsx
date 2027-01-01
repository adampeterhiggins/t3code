import { useGT, part, plural as gtPlural } from "gt-react";
import { Columns2Icon, FileTextIcon, MonitorSmartphoneIcon } from "lucide-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  threadCopiesRowLabel,
  type ThreadCopies,
} from "@t3tools/client-runtime/state/thread-copies";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import { cn } from "~/lib/utils";
import { useThreadCopies } from "~/state/threadCopies";

import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

export function SidebarSavedDraftsIndicator({ savedDraftCount }: { savedDraftCount: number }) {
  const gt = useGT();
  const savedDraftsLabel = gt`${gtPlural({ count: savedDraftCount }, { one: part`${{ count: savedDraftCount }} draft`, other: part`${{ count: savedDraftCount }} drafts` })}`;
  return savedDraftCount > 0 ? (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            role="img"
            aria-label={savedDraftsLabel}
            className="inline-flex shrink-0 items-center gap-0.5 text-muted-foreground/60 tabular-nums"
          />
        }
      >
        <FileTextIcon aria-hidden className="size-3" />
        {savedDraftCount}
      </TooltipTrigger>
      <TooltipPopup side="top">{savedDraftsLabel}</TooltipPopup>
    </Tooltip>
  ) : null;
}
/** Marks a row whose chat is one side of the split view on screen. */
export function SidebarSplitIndicator() {
  const gt = useGT();
  return (
    <span
      role="img"
      aria-label={gt`Shown side by side`}
      className="inline-flex shrink-0 items-center text-muted-foreground"
    >
      <Columns2Icon className="size-3.5" />
    </span>
  );
}

/** Says which other machine holds this thread, and opens that copy. Several are chosen in the menu. */
export function SidebarThreadCopies(props: {
  readonly threadRef: ScopedThreadRef;
  readonly compact: boolean;
  readonly onOpen: (threadRef: ScopedThreadRef) => void;
  readonly onChoose: (position: { x: number; y: number }) => void;
}) {
  const copies = useThreadCopies(props.threadRef);
  return copies === null ? null : <ThreadCopiesButton {...props} copies={copies} />;
}

function ThreadCopiesButton({
  threadRef,
  compact,
  onOpen,
  onChoose,
  copies,
}: Parameters<typeof SidebarThreadCopies>[0] & { readonly copies: ThreadCopies }) {
  const gt = useGT();
  const { others } = copies;
  const first = others[0]!;
  const only = others.length === 1;
  const machine = first.label;
  const label = only
    ? gt`Also on ${{ machine }}`
    : gt`Also on ${{ count: others.length }} other machines`;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            aria-label={label}
            data-testid={`sidebar-thread-copies-${threadRef.threadId}`}
            onClick={(event) => {
              event.stopPropagation();
              if (only) onOpen(scopeThreadRef(first.environmentId, threadRef.threadId));
              else onChoose({ x: event.clientX, y: event.clientY });
            }}
            onDoubleClick={(event) => event.stopPropagation()}
            onKeyDown={(event) => event.stopPropagation()}
            onPointerDown={(event) => event.stopPropagation()}
            className={cn(
              "inline-flex cursor-pointer items-center gap-1 rounded-sm text-secondary-label text-xs outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
              compact ? "shrink-0" : "min-w-4 max-w-max grow-[100] basis-0",
            )}
          />
        }
      >
        {compact ? (
          <MonitorSmartphoneIcon aria-hidden className="size-3 shrink-0" />
        ) : (
          // The row names its own machine first. "Also on" would cut the other name off.
          <span className="min-w-0 truncate">{threadCopiesRowLabel(copies)}</span>
        )}
      </TooltipTrigger>
      <TooltipPopup side="top">
        {only ? gt`Also on ${{ machine }}. Click to open that copy.` : label}
      </TooltipPopup>
    </Tooltip>
  );
}
