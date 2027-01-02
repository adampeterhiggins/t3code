import type { HistoryTransferJob } from "@t3tools/contracts/historyTransfer";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import type { TransferProgress, TransferStep } from "@t3tools/contracts/transferProgress";
import { formatBytes } from "@t3tools/shared/formatBytes";
import type * as Atom from "effect/reactivity/Atom";
import { mSource, msg, part, plural, type M } from "gt-i18n";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./runtime.ts";

/** A machine's running or last export, import, restore or catch-up. */
export const createHistoryTransferEnvironmentAtoms = <R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) => ({
  status: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
    label: "environment-data:history:status",
    tag: WS_METHODS.historySubscribe,
  }),
  cancel: createEnvironmentRpcCommand(runtime, {
    label: "environment-data:history:cancel",
    tag: WS_METHODS.historyCancel,
  }),
});

const STEPS = {
  preparing: msg("Looking at what is saved…"),
  "saving-here": msg("Backing up what is here first…"),
  uploading: msg("Sending…"),
  downloading: msg("Downloading…"),
  importing: msg("Adding to this machine's history…"),
  checking: msg("Checking what was saved…"),
  finishing: msg("Finishing…"),
} satisfies Record<TransferStep, string>;

const amount = (progress: TransferProgress, resolve: M) =>
  progress.bytesTotal !== null
    ? resolve(
        msg`${{ done: formatBytes(progress.bytesDone) }} of ${{ total: formatBytes(progress.bytesTotal) }}`,
      )
    : progress.bytesDone > 0
      ? formatBytes(progress.bytesDone)
      : null;

/** What a job does now, how far that is, and whether the connection holds. */
export function transferProgressText(progress: TransferProgress, resolve: M = mSource): string {
  const speed =
    progress.state === "moving" && progress.bytesPerSecond > 0
      ? resolve(msg`${{ size: formatBytes(progress.bytesPerSecond) }}/s`)
      : null;
  const now = {
    moving: STEPS[progress.step],
    quiet: msg("Nothing has moved for a while"),
    reconnecting: msg("Connection lost. Trying again…"),
  }[progress.state];
  return [resolve(now), amount(progress, resolve), speed].filter(Boolean).join(" · ");
}

const TITLES = {
  export: {
    running: msg("Exporting threads"),
    completed: msg("Export finished"),
    cancelled: msg("Export stopped"),
    failed: msg("Export failed"),
  },
  import: {
    running: msg("Importing threads"),
    completed: msg("Import finished"),
    cancelled: msg("Import stopped"),
    failed: msg("Import failed"),
  },
  restore: {
    running: msg("Restoring threads"),
    completed: msg("Restore finished"),
    cancelled: msg("Restore stopped"),
    failed: msg("Restore failed"),
  },
  "catch-up": {
    running: msg("Catching up"),
    completed: msg("Caught up"),
    cancelled: msg("Catch-up stopped"),
    failed: msg("Catch-up failed"),
  },
} satisfies Record<string, Record<HistoryTransferJob["status"], string>>;

export const historyTransferTitle = (job: HistoryTransferJob, resolve: M = mSource): string =>
  resolve(TITLES[job.purpose ?? job.kind][job.status]);

/**
 * The running or last restore or catch-up, for the screens that start one. Null for a folder's
 * import, and for a machine that does not say which it is.
 */
export const currentRestore = (
  status: { readonly job: HistoryTransferJob | null } | null,
): HistoryTransferJob | null => (status?.job?.purpose === undefined ? null : status.job);

const updatedCount = (count: number, resolve: M) =>
  resolve(
    msg`${plural({ count }, { one: part`${{ count }} thread brought up to date.`, other: part`${{ count }} threads brought up to date.` })}`,
  );

/** How far a transfer is, or what came of it. */
export function historyTransferSummary(job: HistoryTransferJob, resolve: M = mSource): string {
  if (job.status === "failed") return job.error ?? resolve(msg("An error occurred."));
  if (job.status === "cancelled") {
    return resolve(
      job.kind === "export"
        ? msg("The unfinished folder was removed.")
        : job.purpose === undefined
          ? msg("The threads added so far stay. Import again to add the rest.")
          : msg("What was added so far stays. Start it again to do the rest."),
    );
  }
  if (job.status === "running") {
    if (job.progress !== undefined) return transferProgressText(job.progress, resolve);
    switch (job.phase) {
      case "preparing":
        return resolve(msg("Reading the history…"));
      case "threads":
        return resolve(
          msg`${{ done: job.threadsDone + job.failedThreadCount }} of ${{ total: job.threadsTotal }} threads`,
        );
      case "attachments":
        return resolve(msg("Copying attachments…"));
      case "finishing":
        return resolve(msg("Finishing…"));
    }
  }
  if (job.purpose === "catch-up") return updatedCount(job.caughtUpThreads, resolve);
  const count = job.threadsDone - job.caughtUpThreads;
  if (job.kind === "export") {
    return resolve(
      msg`${plural({ count }, { one: part`${{ count }} thread saved.`, other: part`${{ count }} threads saved.` })}`,
    );
  }
  return resolve(
    msg`${plural({ count }, { one: part`${{ count }} thread added.`, other: part`${{ count }} threads added.` })} ${{ existing: job.existingThreads }} were already here.`,
  );
}
