/**
 * Status visuals shared by the Subagents panel list and its agent detail view:
 * static status dots and DOM-write elapsed timers (no per-tick React commits).
 */
import type { RuntimeSubagent } from "@t3tools/client-runtime/state/subagentRuntime";
import { msg } from "gt-react";
import { useEffect, useRef } from "react";

import { cn } from "~/lib/utils";

/**
 * In-flight states all present as Working (one steady state, per the
 * monitoring-pill design: detail belongs in the activity sub-line, and a
 * stalled/waiting/queued subagent is still the fleet doing its job, not a
 * user problem). Only settled states differentiate.
 */
export const STATUS_VISUALS: Record<
  RuntimeSubagent["status"],
  { dotClass: string; label: string }
> = {
  pending: { dotClass: "bg-info", label: msg("Working") },
  running: { dotClass: "bg-info", label: msg("Working") },
  waiting: { dotClass: "bg-info", label: msg("Working") },
  // Idle reads as settled (muted, not sky): a resting Codex child looks done
  // unless resumed — live-test: sky idle dots read as stuck in-progress.
  idle: { dotClass: "bg-muted-foreground/50", label: msg("Idle · resumable") },
  completed: { dotClass: "bg-success", label: msg("Completed") },
  failed: { dotClass: "bg-destructive", label: msg("Failed") },
  cancelled: { dotClass: "bg-muted-foreground/60", label: msg("Stopped") },
  interrupted: { dotClass: "bg-muted-foreground/60", label: msg("Stopped") },
};

export function StatusDot({ status }: { status: RuntimeSubagent["status"] }) {
  return (
    <span
      aria-hidden
      className={cn("size-1.5 shrink-0 rounded-full", STATUS_VISUALS[status].dotClass)}
    />
  );
}

function formatElapsedSeconds(totalSeconds: number): string {
  const seconds = Math.max(0, Math.floor(totalSeconds));
  const minutes = Math.floor(seconds / 60);
  if (minutes === 0) {
    return `${seconds}s`;
  }
  const hours = Math.floor(minutes / 60);
  if (hours === 0) {
    return `${minutes}m ${String(seconds % 60).padStart(2, "0")}s`;
  }
  return `${hours}h ${String(minutes % 60).padStart(2, "0")}m`;
}

export function elapsedBetween(startedAt: string, endIso: string | null): string {
  const start = Date.parse(startedAt);
  const end = endIso ? Date.parse(endIso) : Date.now();
  if (Number.isNaN(start) || Number.isNaN(end)) {
    return "";
  }
  return formatElapsedSeconds((end - start) / 1000);
}

/**
 * Elapsed time for the current activation. Live agents self-tick via DOM
 * writes (zero React commits per tick); settled agents freeze at completedAt.
 */
export function AgentElapsed({ agent }: { agent: RuntimeSubagent }) {
  const textRef = useRef<HTMLSpanElement>(null);
  const live = agent.status === "running" || agent.status === "waiting";
  const startedAt = agent.startedAt;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- interval timer that writes the live elapsed time straight to the DOM node
  useEffect(() => {
    if (!live || !startedAt) {
      return;
    }
    const update = () => {
      if (textRef.current) {
        textRef.current.textContent = elapsedBetween(startedAt, null);
      }
    };
    update();
    const id = setInterval(update, 1000);
    return () => clearInterval(id);
  }, [live, startedAt]);

  if (!startedAt) {
    return null;
  }
  return (
    <span ref={textRef} className="tabular-nums">
      {elapsedBetween(startedAt, live ? null : agent.completedAt)}
    </span>
  );
}
