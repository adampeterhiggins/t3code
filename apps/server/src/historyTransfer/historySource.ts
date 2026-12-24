// oxlint-disable effecttsgo/node-builtin-import -- symlink-safe stats are not on Effect's FileSystem
import * as NodeFSP from "node:fs/promises";

import type { ThreadGroups } from "@t3tools/contracts/settings";
import {
  HISTORY_ARCHIVE_FORMAT_VERSION,
  HistoryArchiveManifest,
  HistoryTransferError,
} from "@t3tools/contracts/historyTransfer";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerConfig from "../config.ts";
import { expandHomePath } from "../os-jank.ts";
import { formatDatabaseBytes } from "../persistence/DatabaseMaintenance.ts";
import { cloneFile, freeBytes } from "./attachmentFiles.ts";
import { ARCHIVE_ATTACHMENTS, ARCHIVE_DATABASE, ARCHIVE_MANIFEST } from "./HistoryExporter.ts";
import { readThreadGroups } from "./organizationSync.ts";

const BACKUP_DATABASE = "statev2.sqlite";
const BACKUP_SETTINGS = "settings.json";
const MAX_MANIFEST_BYTES = 16 * 1024 * 1024;

/** A folder an import can read: an exported archive, or a copy of T3 Code's data folder. */
export interface HistorySource {
  readonly kind: "archive" | "backup";
  readonly folder: string;
  readonly databasePath: string;
  readonly attachmentsDir: string;
  readonly manifest: HistoryArchiveManifest | null;
  readonly threadGroups: ThreadGroups;
}

const decodeManifest = Schema.decodeUnknownEffect(Schema.fromJsonString(HistoryArchiveManifest));
const decodeFormat = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({ format: Schema.Literal("t3-history"), formatVersion: Schema.Int }),
  ),
);

const sourceError = (detail: string, cause?: unknown) =>
  new HistoryTransferError({
    reason: "source",
    detail,
    ...(cause === undefined ? {} : { cause }),
  });

/** Size of a regular file, or null when there is none. A link could lead anywhere, so it is not. */
const regularFileSize = (file: string) =>
  Effect.promise(() =>
    NodeFSP.lstat(file).then(
      (stats) => (stats.isFile() ? stats.size : null),
      () => null,
    ),
  );

export const locateHistorySource = Effect.fn("HistorySource.locate")(function* (input: string) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const config = yield* ServerConfig.ServerConfig;
  const requested = yield* expandHomePath(input.trim());
  if (!path.isAbsolute(requested)) {
    return yield* sourceError("Give the folder to import as an absolute path.");
  }
  const folder = yield* fileSystem
    .realPath(requested)
    .pipe(Effect.mapError((cause) => sourceError(`There is no folder at ${requested}.`, cause)));
  const ownFolder = yield* fileSystem
    .realPath(config.stateDir)
    .pipe(Effect.orElseSucceed(() => config.stateDir));
  if (folder === ownFolder) {
    return yield* sourceError("That is the data folder this T3 Code is running from.");
  }

  const manifestPath = path.join(folder, ARCHIVE_MANIFEST);
  const archiveDatabase = path.join(folder, ARCHIVE_DATABASE);
  const manifestSize = yield* regularFileSize(manifestPath);
  if (manifestSize !== null && (yield* regularFileSize(archiveDatabase)) !== null) {
    const invalid = (cause?: unknown) =>
      sourceError(`${manifestPath} is not a T3 Code history archive, or it is damaged.`, cause);
    if (manifestSize > MAX_MANIFEST_BYTES) return yield* invalid();
    const text = yield* fileSystem
      .readFileString(manifestPath)
      .pipe(Effect.mapError((cause) => sourceError(`Could not read ${manifestPath}.`, cause)));
    const { formatVersion } = yield* decodeFormat(text).pipe(Effect.mapError(invalid));
    if (formatVersion > HISTORY_ARCHIVE_FORMAT_VERSION) {
      return yield* new HistoryTransferError({
        reason: "newer-schema",
        detail: "This archive was written by a newer T3 Code. Update T3 Code here, then try again.",
      });
    }
    const manifest = yield* decodeManifest(text).pipe(Effect.mapError(invalid));
    return {
      kind: "archive",
      folder,
      databasePath: archiveDatabase,
      attachmentsDir: path.join(folder, ARCHIVE_ATTACHMENTS),
      manifest,
      threadGroups: manifest.threadGroups ?? {},
    } satisfies HistorySource;
  }

  const backupDatabase = path.join(folder, BACKUP_DATABASE);
  if ((yield* regularFileSize(backupDatabase)) !== null) {
    const settingsPath = path.join(folder, BACKUP_SETTINGS);
    const settingsSize = yield* regularFileSize(settingsPath);
    return {
      kind: "backup",
      folder,
      databasePath: backupDatabase,
      attachmentsDir: path.join(folder, "attachments"),
      manifest: null,
      threadGroups:
        settingsSize === null || settingsSize > MAX_MANIFEST_BYTES
          ? {}
          : yield* readThreadGroups(settingsPath),
    } satisfies HistorySource;
  }
  return yield* sourceError(
    `${folder} holds neither a history archive (${ARCHIVE_MANIFEST} and ${ARCHIVE_DATABASE}) nor a backup (${BACKUP_DATABASE}).`,
  );
});

export const requireFreeSpace = Effect.fn("HistorySource.requireFreeSpace")(function* (
  folder: string,
  needed: number,
) {
  const free = yield* freeBytes(folder);
  if (free !== null && free < needed) {
    return yield* new HistoryTransferError({
      reason: "disk-space",
      detail: `The import can need up to ${formatDatabaseBytes(needed)} and ${folder} has ${formatDatabaseBytes(free)} free. Make room, then try again.`,
    });
  }
});

/**
 * A database file nothing will write to while it is read. A backup taken from a running T3 Code
 * has changes in its write-ahead log, and SQLite can only read those by writing beside the file,
 * so they are folded into a copy in `workDir` instead.
 */
export const settleSourceDatabase = Effect.fn("HistorySource.settleDatabase")(function* (
  source: HistorySource,
  workDir: string,
) {
  const path = yield* Path.Path;
  const wal = `${source.databasePath}-wal`;
  const walSize = yield* regularFileSize(wal);
  if (source.kind === "archive" || walSize === null || walSize === 0) return source.databasePath;
  yield* requireFreeSpace(workDir, ((yield* regularFileSize(source.databasePath)) ?? 0) + walSize);
  const copy = path.join(workDir, "source.sqlite");
  yield* cloneFile(source.databasePath, copy);
  yield* cloneFile(wal, `${copy}-wal`);
  yield* Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`PRAGMA journal_mode = DELETE`;
  }).pipe(
    Effect.provide(NodeSqliteClient.layer({ filename: copy }), { local: true }),
    Effect.mapError((cause) => sourceError(`Could not read ${source.databasePath}.`, cause)),
  );
  return copy;
});
