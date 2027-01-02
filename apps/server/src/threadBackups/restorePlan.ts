import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ThreadBackupHere, ThreadBackupPreviewInput } from "@t3tools/contracts/threadBackup";

import { closeThreadSelection, type ThreadIndexRow } from "../historyTransfer/archiveDatabase.ts";
import { replacesSettlement, type Settlement } from "../historyTransfer/settlement.ts";
import {
  isLive,
  type MachineManifest,
  type SavedThread,
  type SavedVersion,
  versionBytes,
} from "./manifest.ts";
import { EMPTY_MARK, type ThreadMark } from "./threadFiles.ts";

type Manifests = ReadonlyMap<EnvironmentId, MachineManifest>;

/** One thread of this machine, as far as backups care. */
export interface ThreadRow extends ThreadIndexRow {
  readonly updatedAt: string;
  readonly deletedAt: string | null;
  readonly backup: "on" | "off" | null;
  /** The device it lives on, when it does. */
  readonly storedOn: string | null;
  readonly movedHereAt: string | null;
  readonly handoff: string | null;
  readonly settledOverride: "settled" | "active" | null;
  readonly settledAt: string | null;
  readonly unsettledAt: string | null;
}

/** It lives on a storage device or another machine, or is about to. */
export const isElsewhere = (row: ThreadRow) =>
  row.storedOn !== null || (row.handoff !== null && row.handoff !== "failed");

export interface ThreadsHere {
  readonly rows: ReadonlyMap<string, ThreadRow>;
  readonly marks: ReadonlyMap<string, ThreadMark>;
}

/** One saved thread, from the machine whose copy went furthest. */
export interface Candidate {
  readonly threadId: string;
  readonly from: MachineManifest;
  readonly entry: SavedThread;
  readonly version: SavedVersion;
}

export interface RestorePlan {
  readonly fresh: ReadonlyArray<Candidate>;
  readonly behind: ReadonlyArray<Candidate>;
  /** Threads deleted here that were asked for by name. */
  readonly replaced: ReadonlyArray<Candidate>;
  readonly existing: number;
}

export const isChild = (
  thread: Pick<ThreadIndexRow, "parentThreadId" | "relationship" | "sideChat">,
) => thread.parentThreadId !== null && (thread.relationship === "subagent" || thread.sideChat);

/** The chosen threads with their subagents and side chats, and theirs. Chosen ones come first. */
export function withChildren(rows: Iterable<ThreadIndexRow>, chosen: Iterable<string>) {
  const children = Map.groupBy(
    [...rows].filter((row) => isChild(row) && !row.deleted),
    (thread) => thread.parentThreadId!,
  );
  const all = new Set(chosen);
  // A set can grow while it is walked.
  for (const id of all) for (const child of children.get(id) ?? []) all.add(child.threadId);
  return all;
}

/**
 * The thread whose choice counts for this one. A subagent or side chat without a choice of its own
 * does as the thread it belongs to.
 */
export function backupDecider(rows: ReadonlyMap<string, ThreadRow>, thread: ThreadRow): ThreadRow {
  const seen = new Set<string>();
  let current = thread;
  while (current.backup === null && isChild(current) && !seen.has(current.threadId)) {
    seen.add(current.threadId);
    const parent = rows.get(current.parentThreadId!);
    if (parent === undefined) break;
    current = parent;
  }
  return current;
}

export const backupChoice = (rows: ReadonlyMap<string, ThreadRow>, thread: ThreadRow) =>
  backupDecider(rows, thread).backup;

/** The version that holds what an entry says, which can be another machine's. */
export function coveringVersion(manifests: Manifests, threadId: string, entry: SavedThread) {
  const source =
    entry.savedBy === undefined ? entry : manifests.get(entry.savedBy)?.threads[threadId];
  return source?.versions.findLast(({ mark }) => mark === entry.mark);
}

/** Each saved thread once, from whichever machine's copy went furthest. */
export function candidates(
  manifests: Manifests,
  machine: EnvironmentId | undefined,
  explicit: ReadonlySet<string> = new Set(),
): Map<string, Candidate> {
  const best = new Map<string, Candidate>();
  for (const listed of manifests.values()) {
    if (machine !== undefined && listed.environmentId !== machine) continue;
    for (const [threadId, { savedBy, ...saved }] of Object.entries(listed.threads)) {
      if (saved.deletedAt !== undefined && !explicit.has(threadId)) continue;
      const elsewhere = savedBy === undefined ? undefined : manifests.get(savedBy);
      for (const from of elsewhere === undefined ? [listed] : [listed, elsewhere]) {
        const entry = from.threads[threadId];
        const version = entry?.versions.at(-1);
        if (entry === undefined || version === undefined) continue;
        const held = best.get(threadId)?.version;
        if (
          held === undefined ||
          version.lastAt > held.lastAt ||
          (version.lastAt === held.lastAt && version.savedAt > held.savedAt)
        ) {
          best.set(threadId, { threadId, from, entry, version });
        }
      }
    }
  }
  return best;
}

export const indexRow = ({ threadId, entry }: Candidate): ThreadIndexRow => ({
  threadId,
  projectId: entry.projectId,
  title: entry.title,
  createdAt: entry.createdAt,
  deleted: false,
  parentThreadId: entry.parentThreadId,
  relationship: entry.relationship,
  sideChat: entry.sideChat,
  forkSourceThreadId: entry.forkSourceThreadId,
});

export function compareWithHere(saved: Candidate, { rows, marks }: ThreadsHere): ThreadBackupHere {
  const row = rows.get(saved.threadId);
  if (row === undefined) return "absent";
  if (row.deleted) return "deleted";
  if (row.storedOn !== null) return "stored";
  const here = marks.get(saved.threadId) ?? EMPTY_MARK;
  if (here.mark === saved.version.mark) return "same";
  if (here.lastAt === saved.version.lastAt) return "different";
  return here.lastAt < saved.version.lastAt ? "older" : "newer";
}

/** The two copies of a thread and whether it has moved: with any other, an import may go another way. */
export const copiesOf = ({ threadId, version }: Candidate, { rows, marks }: ThreadsHere) =>
  [(marks.get(threadId) ?? EMPTY_MARK).mark, version.mark, rows.get(threadId)?.handoff ?? ""].join(
    "|",
  );

/**
 * What a restore adds and brings up to date. Threads deleted here come back only when they are
 * asked for by name.
 */
export function planRestore(
  input: ThreadBackupPreviewInput,
  manifests: Manifests,
  here: ThreadsHere,
): RestorePlan {
  const explicit = new Set<string>(input.threadIds ?? []);
  const projects = new Set<string>(input.projectIds ?? []);
  const everything = input.threadIds === undefined && input.projectIds === undefined;
  const saved = candidates(manifests, input.environmentId, explicit);
  const index = [...saved.values()]
    .map(indexRow)
    .toSorted((left, right) => left.createdAt.localeCompare(right.createdAt));
  const chosen = closeThreadSelection(
    index,
    (thread) => everything || explicit.has(thread.threadId) || projects.has(thread.projectId),
  ).map((thread) => saved.get(thread.threadId)!);
  const by = Map.groupBy(chosen, (candidate) => compareWithHere(candidate, here));
  const fresh = by.get("absent") ?? [];
  const replaced = (by.get("deleted") ?? []).filter(({ threadId }) => explicit.has(threadId));
  return {
    fresh,
    behind: by.get("older") ?? [],
    replaced,
    existing: chosen.length - fresh.length - replaced.length,
  };
}

/** Threads here that another machine carried on, and nothing else. */
export function planCatchUp(manifests: Manifests, here: ThreadsHere): RestorePlan {
  const behind = [...candidates(manifests, undefined).values()].filter(
    (candidate) => isLive(candidate.entry) && compareWithHere(candidate, here) === "older",
  );
  return { fresh: [], behind, replaced: [], existing: behind.length };
}

export interface SettlementUpdate {
  readonly threadId: string;
  readonly from: MachineManifest;
  readonly entry: SavedThread;
  readonly settlement: Settlement;
}

/**
 * Threads settled or un-settled more recently on another machine, whose copies are otherwise equal.
 * This machine's own entry is left out: a choice it recorded can have been undone here since.
 */
export function planSettlements(
  manifests: Manifests,
  { rows, marks }: ThreadsHere,
  own: EnvironmentId,
): ReadonlyArray<SettlementUpdate> {
  const newest = new Map<string, SettlementUpdate>();
  for (const from of manifests.values()) {
    if (from.environmentId === own) continue;
    for (const [threadId, entry] of Object.entries(from.threads)) {
      const row = rows.get(threadId);
      const { settlement = null } = entry;
      if (row === undefined || row.deleted || isElsewhere(row)) continue;
      if (!isLive(entry) || entry.mark !== marks.get(threadId)?.mark) continue;
      if (settlement === null || settlement.at <= (newest.get(threadId)?.settlement.at ?? "")) {
        continue;
      }
      newest.set(threadId, { threadId, from, entry, settlement });
    }
  }
  return [...newest.values()].filter(({ threadId, settlement }) =>
    replacesSettlement(settlement, rows.get(threadId)!),
  );
}

/** Bounded parts of a restore, each from one machine's folder. */
export function restoreBatches(
  chosen: ReadonlyArray<Candidate>,
  limit: { readonly bytes: number; readonly threads: number },
) {
  const batches: Array<Array<Candidate>> = [];
  for (const group of Map.groupBy(chosen, ({ from }) => from.environmentId).values()) {
    let bytes = Number.POSITIVE_INFINITY;
    for (const candidate of group) {
      if (bytes >= limit.bytes || batches.at(-1)!.length >= limit.threads) {
        batches.push([]);
        bytes = 0;
      }
      batches.at(-1)!.push(candidate);
      bytes += versionBytes(candidate.from, candidate.version);
    }
  }
  return batches;
}
