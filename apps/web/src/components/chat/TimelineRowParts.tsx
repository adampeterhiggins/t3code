import { useMessages } from "gt-react";
import { TimelineRowCtx } from "./timelineRowContext";
import { createContext, use, useEffect, useRef, type ReactNode } from "react";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { cn } from "~/lib/utils";
import { type TimestampFormat } from "@t3tools/contracts/settings";
import { formatChatTimestampTooltip, formatDayAwareTimestamp } from "../../timestampFormat";
import { formatWorkingTimerNow } from "./TimelineWorkGroupRows.logic";

export const MESSAGE_HEADING_LEVEL = 3;

/** How headings name the thread owner's messages. Unset, the reader is the owner: "You". */
export const OwnerMessageAuthorContext = createContext<string | undefined>(undefined);

/** True where the timeline shows a captain, whose sent messages are its replies and act like them. */
export const CaptainTimelineContext = createContext(false);

export function MessageAuthorHeading({ children }: { children: string }) {
  return <h3 className="sr-only select-none">{children}</h3>;
}

/** Reserves its width while hidden, so hover and focus cannot rewrap the label or move the chevron. */
export function TimelineRowTimestamp({
  createdAt,
  timestampFormat,
  className,
  alwaysVisible = false,
}: {
  createdAt: string;
  timestampFormat: TimestampFormat;
  className?: string;
  alwaysVisible?: boolean;
}) {
  const m = useMessages();
  return (
    <SharedTooltipTrigger
      holdPositionOnExit={!alwaysVisible}
      render={
        <span
          className={cn(
            "pointer-events-none me-1 shrink-0 whitespace-nowrap rounded-md text-muted-foreground text-xs tabular-nums opacity-0 group-hover/timeline-row:pointer-events-auto group-hover/timeline-row:opacity-100 group-focus-within/timeline-row:pointer-events-auto group-focus-within/timeline-row:opacity-100",
            alwaysVisible && "pointer-events-auto opacity-100",
            className,
          )}
        />
      }
      label={formatChatTimestampTooltip(createdAt, timestampFormat, m)}
    >
      {formatDayAwareTimestamp(createdAt, timestampFormat, undefined, undefined, m)}
    </SharedTooltipTrigger>
  );
}

export function ActivityShimmerOverlay({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <span
      aria-hidden
      className="live-activity-focus pointer-events-none absolute inset-y-0 select-none"
    >
      <span className="live-activity-focus-counter block">
        <span className={cn("live-activity-focus-aligned block text-foreground", className)}>
          {children}
        </span>
      </span>
    </span>
  );
}

/** Counts up from `since` once a second by writing its own text, so the owner never re-renders. */
export function ElapsedTimer({ since }: { since: string }) {
  const textRef = useRef<HTMLSpanElement>(null);
  const { activeThreadEnvironmentId } = use(TimelineRowCtx);
  const m = useMessages();
  const initialText = formatWorkingTimerNow(since, activeThreadEnvironmentId, m);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- updates the timer DOM text once a second without rerendering its timeline row
  useEffect(() => {
    const updateText = () => {
      if (textRef.current) {
        textRef.current.textContent = formatWorkingTimerNow(since, activeThreadEnvironmentId, m);
      }
    };
    updateText();
    const id = setInterval(updateText, 1000);
    return () => clearInterval(id);
  }, [since, activeThreadEnvironmentId, m]);

  return (
    <span ref={textRef} className="tabular-nums">
      {initialText}
    </span>
  );
}
