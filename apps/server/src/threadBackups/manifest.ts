import { EnvironmentId, IsoDateTime, NonNegativeInt } from "@t3tools/contracts/baseSchemas";
import { ThreadGroups } from "@t3tools/contracts/settings";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { Settlement } from "../historyTransfer/settlement.ts";

/** Raised when an older T3 Code could no longer read what this one writes. */
export const BACKUP_FORMAT_VERSION = 1;

export const Vault = Schema.Struct({
  format: Schema.Literal("t3-thread-backups"),
  version: Schema.Int,
  vaultId: Schema.String,
  check: Schema.String,
});
export type Vault = typeof Vault.Type;

const SavedFile = Schema.Struct({ name: Schema.String, bytes: NonNegativeInt });
export type SavedFile = typeof SavedFile.Type;

export const SavedVersion = Schema.Struct({
  savedAt: IsoDateTime,
  /** The thread's own time of its last change, of any kind. */
  updatedAt: IsoDateTime,
  /** What was said and run in it; see `readMark`. Filing a thread does not change it. */
  mark: Schema.String,
  /** When the last of that happened, to tell which of two copies went further. */
  lastAt: Schema.String,
  messages: NonNegativeInt,
  /** The database migration its rows are at. */
  schemaVersion: Schema.Int,
  /** Uncompressed, to know how much room a restore needs. */
  rawBytes: NonNegativeInt,
  /** The thread's own row and how it is filed, which change without the rest. */
  head: SavedFile,
  content: SavedFile,
  attachments: Schema.Array(Schema.String),
});
export type SavedVersion = typeof SavedVersion.Type;

export const SavedThread = Schema.Struct({
  title: Schema.String,
  projectId: Schema.String,
  createdAt: Schema.String,
  parentThreadId: Schema.NullOr(Schema.String),
  relationship: Schema.NullOr(Schema.String),
  sideChat: Schema.Boolean,
  forkSourceThreadId: Schema.NullOr(Schema.String),
  /** The state of the thread this entry covers. */
  updatedAt: Schema.String,
  mark: Schema.String,
  /** It lives here and on no machine, so nothing prunes it. */
  stored: Schema.optionalKey(Schema.Literal(true)),
  /** When it last moved from a device to this machine, as the thread says. */
  movedHereAt: Schema.optionalKey(Schema.String),
  /** When the user deleted it on its machine. A thread that is merely gone has none. */
  deletedAt: Schema.optionalKey(Schema.String),
  /**
   * Its settled state on this entry's machine, as of `writtenAt` of the manifest. Older versions of
   * T3 Code do not write it. Left out for a thread that lives somewhere else.
   */
  settlement: Schema.optionalKey(Settlement),
  /** Another machine saved the same state, so nothing was sent again. */
  savedBy: Schema.optionalKey(EnvironmentId),
  /** Oldest first. Empty only with `savedBy`. */
  versions: Schema.Array(SavedVersion),
});
export type SavedThread = typeof SavedThread.Type;

/** Everything one machine keeps on the device. Only that machine writes it, always as a whole. */
export const MachineManifest = Schema.Struct({
  version: Schema.Int,
  environmentId: EnvironmentId,
  label: Schema.String,
  writtenAt: IsoDateTime,
  appVersion: Schema.String,
  /** The home folder its project folders are under. */
  home: Schema.String,
  projects: Schema.Record(
    Schema.String,
    Schema.Struct({
      title: Schema.String,
      workspaceRoot: Schema.String,
      repositoryKey: Schema.NullOr(Schema.String),
    }),
  ),
  threadGroups: ThreadGroups.pipe(Schema.withDecodingDefault(Effect.succeed({}))),
  /** Raw rows, switched off when they are restored. */
  scheduledTasks: Schema.Array(Schema.Record(Schema.String, Schema.Unknown)),
  threads: Schema.Record(Schema.String, SavedThread),
  /** By file name on the machine. */
  attachments: Schema.Record(Schema.String, SavedFile),
});
export type MachineManifest = typeof MachineManifest.Type;

/** Read before the rest, so a newer manifest asks for an update instead of looking damaged. */
const ManifestVersion = Schema.fromJsonString(Schema.Struct({ version: Schema.Int }));
export const decodeManifestVersion = Schema.decodeUnknownEffect(ManifestVersion);
export const ManifestJson = Schema.fromJsonString(MachineManifest);

export const isLive = (thread: SavedThread) => thread.deletedAt === undefined;

export const versionBytes = (manifest: MachineManifest, version: SavedVersion) =>
  version.head.bytes +
  version.content.bytes +
  version.attachments.reduce((total, name) => total + (manifest.attachments[name]?.bytes ?? 0), 0);

/** Every file a manifest names, by name. Two versions can share one. */
export function savedFiles(manifest: MachineManifest): Map<string, number> {
  const files = new Map<string, number>();
  for (const { name, bytes } of Object.values(manifest.attachments)) files.set(name, bytes);
  for (const { versions } of Object.values(manifest.threads)) {
    for (const { head, content } of versions) {
      files.set(head.name, head.bytes);
      files.set(content.name, content.bytes);
    }
  }
  return files;
}

/** What one machine takes up on the device. Counted once per manifest, as clients ask often. */
export function totalBytes(manifest: MachineManifest): number {
  const counted = totals.get(manifest);
  if (counted !== undefined) return counted;
  const total = [...savedFiles(manifest).values()].reduce((sum, bytes) => sum + bytes, 0);
  totals.set(manifest, total);
  return total;
}
const totals = new WeakMap<MachineManifest, number>();

/** The marks other machines have only in one machine's backups, by thread. */
export function reliedOnMarks(
  manifests: ReadonlyMap<EnvironmentId, MachineManifest>,
  machine: EnvironmentId,
) {
  const marks = new Map<string, Set<string>>();
  for (const manifest of manifests.values()) {
    if (manifest.environmentId === machine) continue;
    for (const [id, thread] of Object.entries(manifest.threads)) {
      if (!isLive(thread) || thread.savedBy !== machine) continue;
      marks.set(id, (marks.get(id) ?? new Set()).add(thread.mark));
    }
  }
  return marks;
}

/**
 * Drops what the settings no longer keep, and attachments nothing left names. Versions that are
 * another machine's only backup stay: `reliedOn` has their marks, by thread.
 */
export function pruned(
  manifest: MachineManifest,
  keep: {
    readonly versions: number;
    readonly deletedSince: string;
    readonly reliedOn: ReadonlyMap<string, ReadonlySet<string>>;
  },
): MachineManifest {
  const threads = Object.fromEntries(
    Object.entries(manifest.threads)
      .filter(
        ([id, thread]) =>
          thread.deletedAt === undefined ||
          thread.deletedAt > keep.deletedSince ||
          keep.reliedOn.has(id),
      )
      .map(([id, thread]) => [
        id,
        thread.stored
          ? thread
          : {
              ...thread,
              versions: thread.versions.filter(
                ({ mark }, at) =>
                  at >= thread.versions.length - keep.versions ||
                  keep.reliedOn.get(id)?.has(mark) === true,
              ),
            },
      ]),
  );
  const named = new Set(
    Object.values(threads).flatMap(({ versions }) =>
      versions.flatMap(({ attachments }) => attachments),
    ),
  );
  return {
    ...manifest,
    threads,
    attachments: Object.fromEntries(
      Object.entries(manifest.attachments).filter(([name]) => named.has(name)),
    ),
  };
}
