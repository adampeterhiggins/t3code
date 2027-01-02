import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ThreadBackupHere, ThreadBackupPreviewInput } from "@t3tools/contracts/threadBackup";

import { closeThreadSelection, type ThreadIndexRow } from "../historyTransfer/archiveDatabase.ts";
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
}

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

/** Threads here that another machine carried on, and nothing else. `only` takes their children along. */
export function planCatchUp(
  manifests: Manifests,
  here: ThreadsHere,
  only?: ReadonlyArray<string>,
): RestorePlan {
  const wanted = only === undefined ? undefined : withChildren(here.rows.values(), only);
  const behind = [...candidates(manifests, undefined).values()].filter(
    (candidate) =>
      wanted?.has(candidate.threadId) !== false &&
      isLive(candidate.entry) &&
      compareWithHere(candidate, here) === "older",
  );
  return { fresh: [], behind, replaced: [], existing: behind.length };
}

/** Why a catch-up has nothing for a thread it was asked about, in words for the user. */
export function whyNotBehind(
  manifests: Manifests,
  here: ThreadsHere,
  threadId: string,
): { readonly title: string | null; readonly because: string } {
  const row = here.rows.get(threadId);
  const saved = candidates(manifests, undefined).get(threadId);
  const title = row?.title ?? saved?.entry.title ?? null;
  if (row === undefined || row.deleted) {
    return {
      title,
      because:
        saved === undefined
          ? "It is not on this machine, and the storage device has no copy of it."
          : `It is not on this machine, so there is nothing to catch up. ${saved.from.label} saved a copy that can be restored.`,
    };
  }
  if (row.storedOn !== null) {
    return { title, because: "It is stored on the storage device, not on this machine." };
  }
  if (saved === undefined) {
    return { title, because: "No machine has a copy of it on the storage device." };
  }
  const asOf = `${saved.from.label} last saved it on ${saved.version.savedAt}, and what was done there since is not on the storage device yet.`;
  return {
    title,
    because:
      compareWithHere(saved, here) === "newer"
        ? `This machine's copy went further than every saved one. ${asOf}`
        : `This machine has what the newest saved copy has. ${asOf}`,
  };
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
