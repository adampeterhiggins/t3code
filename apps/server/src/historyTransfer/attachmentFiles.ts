// oxlint-disable effecttsgo/node-builtin-import -- exclusive creation and symlink-safe stats are not on Effect's FileSystem
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import * as Effect from "effect/Effect";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeChildProcess from "node:child_process";
import { HistoryTransferError } from "@t3tools/contracts/historyTransfer";

import {
  parseThreadSegmentFromAttachmentId,
  PENDING_ATTACHMENT_THREAD_SEGMENT,
  toSafeThreadAttachmentSegment,
} from "../attachmentStore.ts";

/** `<attachment id>.<extension>`, and the extracted text stored beside some of them. */
const ATTACHMENT_FILE = /^([a-z0-9_-]+)\.[a-z0-9]{1,10}(?:-v2)?(?:\.txt)?$/i;

const fileError = (reason: "source" | "destination", detail: string) => (cause: unknown) =>
  new HistoryTransferError({ reason, detail, cause });

/**
 * The attachment files of a folder by the thread segment and the attachment id in their names.
 * Names come from listing the folder, never from a database row, so a row cannot point outside it.
 */
export interface AttachmentFiles {
  readonly directory: string;
  readonly bySegment: ReadonlyMap<string, ReadonlyArray<string>>;
  readonly byId: ReadonlyMap<string, ReadonlyArray<string>>;
  readonly names: ReadonlyArray<string>;
}

export const listAttachmentFiles = Effect.fn("HistoryTransfer.listAttachmentFiles")(function* (
  directory: string,
) {
  const entries = yield* Effect.tryPromise({
    try: () =>
      NodeFSP.readdir(directory, { withFileTypes: true }).catch((cause: NodeJS.ErrnoException) => {
        if (cause.code === "ENOENT") return [];
        throw cause;
      }),
    catch: fileError("source", `Could not read the attachments folder ${directory}.`),
  });
  const bySegment = new Map<string, Array<string>>();
  const byId = new Map<string, Array<string>>();
  const names: Array<string> = [];
  for (const entry of entries) {
    // A link could lead to any file on the machine.
    if (!entry.isFile()) continue;
    const id = ATTACHMENT_FILE.exec(entry.name)?.[1]?.toLowerCase();
    const segment = id === undefined ? null : parseThreadSegmentFromAttachmentId(id);
    if (id === undefined || segment === null || segment === PENDING_ATTACHMENT_THREAD_SEGMENT) {
      continue;
    }
    names.push(entry.name);
    const inSegment = bySegment.get(segment);
    if (inSegment === undefined) bySegment.set(segment, [entry.name]);
    else inSegment.push(entry.name);
    const sameId = byId.get(id);
    if (sameId === undefined) byId.set(id, [entry.name]);
    else sameId.push(entry.name);
  }
  return { directory, bySegment, byId, names } satisfies AttachmentFiles;
});

/** A thread's own files, and any others its messages show, such as those of a forked thread. */
export function threadAttachmentNames(
  files: AttachmentFiles,
  threadId: string,
  attachmentIds: Iterable<string>,
): ReadonlySet<string> {
  const segment = toSafeThreadAttachmentSegment(threadId);
  const names = new Set(segment === null ? [] : files.bySegment.get(segment));
  for (const id of attachmentIds) {
    for (const name of files.byId.get(id.toLowerCase()) ?? []) names.add(name);
  }
  return names;
}

/** Copies one file unless it is there already. True when this call created it. */
export const copyAttachment = Effect.fnUntraced(function* (name: string, from: string, to: string) {
  const target = NodePath.join(to, name);
  // The `.part` suffix is what the upload sweep removes if this stops halfway.
  const partial = `${target}.part`;
  return yield* Effect.tryPromise({
    try: async () => {
      if ((await NodeFSP.lstat(target).catch(() => undefined)) !== undefined) return false;
      await NodeFSP.copyFile(
        NodePath.join(from, name),
        partial,
        NodeFSP.constants.COPYFILE_FICLONE,
      );
      await NodeFSP.rename(partial, target);
      return true;
    },
    catch: fileError("destination", `Could not copy the attachment ${name} to ${to}.`),
  });
});

/** Copies a database file, as a clone where the disk supports it. */
export const cloneFile = Effect.fn("HistoryTransfer.cloneFile")(function* (
  from: string,
  to: string,
) {
  const platform = yield* HostProcess.Platform;
  yield* Effect.tryPromise({
    try: async () => {
      // Node's copyFile never clones on macOS.
      const cloned =
        platform === "darwin" &&
        (await new Promise<boolean>((resolve) => {
          NodeChildProcess.execFile("cp", ["-c", from, to], (error) => resolve(error === null));
        }));
      if (!cloned) await NodeFSP.copyFile(from, to, NodeFSP.constants.COPYFILE_FICLONE);
      await NodeFSP.chmod(to, 0o600);
    },
    catch: fileError("destination", `Could not copy ${from}.`),
  });
});

/** Free space on a folder's disk, or null where it cannot be read. */
export const freeBytes = (folder: string) =>
  Effect.promise(() =>
    NodeFSP.statfs(folder).then(
      (stats) => stats.bavail * stats.bsize,
      () => null,
    ),
  );
