// oxlint-disable-next-line effecttsgo/node-builtin-import -- a digest of a plain value
import * as NodeCrypto from "node:crypto";

import { type EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  THREAD_BACKUP_LISTED_THREADS,
  type ThreadBackupDeletePreview,
} from "@t3tools/contracts/threadBackupTools";

import { isLive, type MachineManifest, totalBytes } from "./manifest.ts";
import { isChild, type ThreadsHere } from "./restorePlan.ts";

const named = (threads: ReadonlyArray<{ readonly id: string; readonly title: string }>) =>
  threads
    .slice(0, THREAD_BACKUP_LISTED_THREADS)
    .map(({ id, title }) => ({ threadId: ThreadId.make(id), title }));

/**
 * What goes when one machine's backups are deleted, judged by what can be seen from `here`: its own
 * threads and every backup on the device. Another machine may still have its threads, but that is
 * not known here, so a thread without a copy in sight counts as having none.
 */
export function describeDeletion(input: {
  readonly listed: MachineManifest;
  /** `cksum` of the manifest, which names every file that goes. */
  readonly checksum: string;
  readonly manifests: ReadonlyMap<EnvironmentId, MachineManifest>;
  readonly here: ThreadsHere;
  readonly environmentId: EnvironmentId;
  readonly device: string;
}): ThreadBackupDeletePreview {
  const { listed, manifests, here } = input;
  const own = listed.environmentId === input.environmentId;
  const others = [...manifests.values()].filter(
    ({ environmentId }) => environmentId !== listed.environmentId,
  );
  const onlyCopies: Array<{ id: string; title: string }> = [];
  const unmatched: Array<{ id: string; title: string }> = [];
  const reliedOnBy = new Map<string, number>();
  let deletedThreads = 0;
  let stored = 0;
  const saved = Object.entries(listed.threads).filter(([, { versions }]) => versions.length > 0);
  for (const [id, entry] of saved) {
    const newest = entry.versions.at(-1)!;
    const row = here.rows.get(id);
    if (entry.stored === true && !isChild(entry)) stored += 1;
    const users = others.filter((manifest) => {
      const theirs = manifest.threads[id];
      return theirs !== undefined && isLive(theirs) && theirs.savedBy === listed.environmentId;
    });
    for (const { label } of users) reliedOnBy.set(label, (reliedOnBy.get(label) ?? 0) + 1);
    // Deleted on its machine, so nobody misses it until they want it back.
    if ((!isLive(entry) || (own && row?.deleted === true)) && users.length === 0) {
      if (!isChild(entry)) deletedThreads += 1;
      continue;
    }
    const copies = others.flatMap((manifest) => {
      const theirs = manifest.threads[id];
      return theirs !== undefined && isLive(theirs) && theirs.versions.length > 0 ? [theirs] : [];
    });
    // One that lives on a storage device or moved to another machine is not all here.
    const isHere = row?.deleted === false && row.storedOn === null && row.handoff !== "departed";
    const mark = isHere ? here.marks.get(id) : undefined;
    const found = { id, title: entry.title };
    if (copies.length === 0 && mark === undefined) onlyCopies.push(found);
    else if (
      mark?.mark !== newest.mark &&
      // Its own backup is an earlier state of the thread here.
      !(own && mark !== undefined && mark.lastAt > newest.lastAt) &&
      !copies.some(({ versions }) => versions.some((version) => version.mark === newest.mark))
    ) {
      unmatched.push(found);
    }
  }
  // A subagent or side chat goes with its thread, which says it all.
  const withoutTheirChildren = (threads: typeof onlyCopies) => {
    const ids = new Set(threads.map(({ id }) => id));
    return threads.filter(({ id }) => {
      const entry = listed.threads[id]!;
      return !(isChild(entry) && ids.has(entry.parentThreadId!));
    });
  };
  const lost = withoutTheirChildren(onlyCopies);
  const unsure = withoutTheirChildren(unmatched);
  const savedAt = saved
    .flatMap(([, { versions }]) => versions.map((version) => version.savedAt))
    .toSorted();
  const preview: Omit<ThreadBackupDeletePreview, "id"> = {
    machineId: listed.environmentId,
    label: listed.label,
    device: input.device,
    own,
    threads: saved.filter(([, entry]) => isLive(entry) && !isChild(entry)).length,
    versions: saved.reduce((total, [, { versions }]) => total + versions.length, 0),
    bytes: totalBytes(listed),
    oldestSavedAt: savedAt[0] ?? null,
    newestSavedAt: savedAt.at(-1) ?? null,
    deletedThreads,
    onlyCopies: named(lost),
    onlyCopyCount: lost.length,
    unmatched: named(unsure),
    unmatchedCount: unsure.length,
    reliedOnBy: [...reliedOnBy].map(([label, threads]) => ({ label, threads })),
    refusal:
      stored > 0
        ? `${stored} of its threads live on the storage device and on no machine. Move them to a machine first.`
        : null,
  };
  const id = NodeCrypto.createHash("sha256")
    .update(JSON.stringify([input.checksum, preview, onlyCopies, unmatched]))
    .digest("hex");
  return { id, ...preview };
}
