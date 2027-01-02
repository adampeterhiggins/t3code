// oxlint-disable effecttsgo/node-builtin-import -- staged files are written and read as streams
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";

import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ThreadBackupError, type ThreadBackupJob } from "@t3tools/contracts/threadBackup";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";

import packageJson from "../../package.json" with { type: "json" };
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import { TASK_COLUMNS_LEFT_OUT } from "../historyTransfer/archiveDatabase.ts";
import { listAttachmentFiles, threadAttachmentNames } from "../historyTransfer/attachmentFiles.ts";
import { settlementOf } from "../historyTransfer/settlement.ts";
import { PROJECTS_TABLE, SCHEDULED_TASKS_TABLE, THREADS_TABLE } from "../historyTransfer/tables.ts";
import { BUILD_MIGRATION_HEAD } from "../persistence/Migrations.ts";
import * as RepositoryIdentityResolver from "../project/RepositoryIdentityResolver.ts";
import * as ServerSettings from "../serverSettings.ts";
import type { BackupStore } from "./BackupStore.ts";
import {
  BACKUP_FORMAT_VERSION,
  isLive,
  type MachineManifest,
  pruned,
  reliedOnMarks,
  type SavedFile,
  savedFiles,
  type SavedThread,
  type SavedVersion,
} from "./manifest.ts";
import { objectName, type VaultKeys } from "./recoveryCode.ts";
import { isElsewhere, type ThreadRow } from "./restorePlan.ts";
import { createSealedFile, sealFile } from "./sealedFile.ts";
import {
  EMPTY_MARK,
  forEachContentPart,
  readHeadParts,
  readMarks,
  readShownAttachments,
  readThreadShapes,
  type ThreadMark,
} from "./threadFiles.ts";

/** Sent together, so a backup of thousands of threads is not thousands of connections. */
const BATCH_BYTES = 32 * 1024 * 1024;
const BATCH_FILES = 200;
/** How often a long backup makes what it has sent so far restorable. */
const BATCHES_PER_COMMIT = 8;
const ATTACHMENT_PART_BYTES = 4 * 1024 * 1024;
/** Changed threads from which one scan of every thread is cheaper than asking one by one. */
export const SCAN_MARKS_FROM = 200;

/** Every thread of this machine. Needs the database in context. */
export const readThreadRows = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql.unsafe<{
    readonly thread_id: string;
    readonly project_id: string;
    readonly title: string;
    readonly created_at: string;
    readonly updated_at: string;
    readonly deleted_at: string | null;
    readonly parent: string | null;
    readonly relationship: string | null;
    readonly side_chat: number | null;
    readonly fork_source: string | null;
    readonly backup: "on" | "off" | null;
    readonly stored_on: string | null;
    readonly moved_here_at: string | null;
    readonly handoff: string | null;
    readonly settledOverride: "settled" | "active" | null;
    readonly settledAt: string | null;
    readonly unsettledAt: string | null;
  }>(`
    SELECT thread_id, project_id, title, created_at, updated_at, deleted_at,
      json_extract(payload_json, '$.lineage.parentThreadId') AS parent,
      json_extract(payload_json, '$.lineage.relationshipToParent') AS relationship,
      json_extract(payload_json, '$.lineage.sideChat') AS side_chat,
      CASE WHEN json_extract(payload_json, '$.forkedFrom.type') = 'run'
        THEN json_extract(payload_json, '$.forkedFrom.threadId') END AS fork_source,
      json_extract(payload_json, '$.backup') AS backup,
      json_extract(payload_json, '$.storedOn.deviceId') AS stored_on,
      json_extract(payload_json, '$.movedHereAt') AS moved_here_at,
      json_extract(payload_json, '$.handoff.state') AS handoff,
      json_extract(payload_json, '$.settledOverride') AS settledOverride,
      json_extract(payload_json, '$.settledAt') AS settledAt,
      json_extract(payload_json, '$.unsettledAt') AS unsettledAt
    FROM ${THREADS_TABLE}
    WHERE json_valid(payload_json)
    ORDER BY created_at, thread_id
  `);
  return new Map(
    rows.map((row): [string, ThreadRow] => [
      row.thread_id,
      {
        threadId: row.thread_id,
        projectId: row.project_id,
        title: row.title,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        deleted: row.deleted_at !== null,
        deletedAt: row.deleted_at,
        parentThreadId: row.parent,
        relationship: row.relationship,
        sideChat: row.side_chat === 1,
        forkSourceThreadId: row.fork_source,
        backup: row.backup,
        storedOn: row.stored_on,
        movedHereAt: row.moved_here_at,
        handoff: row.handoff,
        settledOverride: row.settledOverride,
        settledAt: row.settledAt,
        unsettledAt: row.unsettledAt,
      },
    ]),
  );
}).pipe(Effect.withSpan("ThreadBackups.readThreadRows"));

/** Moving a thread somewhere else settles it, which is not a choice another copy should follow. */
function savedSettlement(row: ThreadRow, stored: boolean): Pick<SavedThread, "settlement"> {
  const settlement = stored || isElsewhere(row) ? null : settlementOf(row);
  return settlement === null ? {} : { settlement };
}

async function* fileParts(file: string) {
  const handle = await NodeFSP.open(file, "r");
  try {
    for (;;) {
      const buffer = Buffer.allocUnsafe(ATTACHMENT_PART_BYTES);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, null);
      if (bytesRead === 0) return;
      yield buffer.subarray(0, bytesRead);
    }
  } finally {
    await handle.close();
  }
}

const local = <A>(attempt: () => Promise<A>) =>
  Effect.tryPromise({
    try: attempt,
    catch: (cause) =>
      new ThreadBackupError({
        reason: "failed",
        detail: "This machine could not prepare the backup's files.",
        cause,
      }),
  });

/** Files sealed for the device, collected into one folder that goes there at once. */
const makeBatch = Effect.fnUntraced(function* (workDir: string, keys: VaultKeys) {
  const path = yield* Path.Path;
  const random = yield* SecureRandom.SecureRandom;
  const id = yield* random.uuidV4().pipe(Effect.orDie);
  const folder = path.join(workDir, `batch-${id}`);
  yield* local(() => NodeFSP.mkdir(folder));
  const files = new Map<string, number>();
  let bytes = 0;
  const added = (name: string, size: number): SavedFile => {
    files.set(name, size);
    bytes += size;
    return { name, bytes: size };
  };
  return {
    id,
    folder,
    files: files as ReadonlyMap<string, number>,
    isFull: () => bytes >= BATCH_BYTES || files.size >= BATCH_FILES,
    add: (name: string, parts: AsyncIterable<Uint8Array> | Iterable<Uint8Array>) =>
      local(() => sealFile(path.join(folder, name), keys.files, name, parts)).pipe(
        Effect.map((size) => added(name, size)),
      ),
    /** As `add`, for parts that come from Effects. A long thread is too much to hold at once. */
    addFrom: <E, R>(
      name: string,
      produce: (
        write: (part: Uint8Array) => Effect.Effect<void, ThreadBackupError>,
      ) => Effect.Effect<void, E, R>,
    ) =>
      Effect.acquireUseRelease(
        local(() => createSealedFile(path.join(folder, name), keys.files, name)),
        (file) =>
          produce((part) => local(() => file.write(part))).pipe(
            Effect.andThen(local(() => file.finish())),
          ),
        (file) => Effect.promise(() => file.close()),
      ).pipe(Effect.map((size) => added(name, size))),
  };
});

/**
 * Brings this machine's folder on the device up to date for the wanted threads, and keeps the rest
 * as it is. Files are sent before the manifest that names them, so stopping at any point leaves the
 * last finished state restorable. Needs this machine's database in context, for reading only.
 */
export const saveThreads = Effect.fn("ThreadBackups.saveThreads")(function* (input: {
  readonly environmentId: EnvironmentId;
  readonly store: BackupStore;
  readonly keys: VaultKeys;
  readonly workDir: string;
  readonly wanted: (thread: ThreadRow, rows: ReadonlyMap<string, ThreadRow>) => boolean;
  /** Threads about to live on the device. Their own copy there has to be whole and current. */
  readonly storing?: ReadonlySet<string>;
  /** Applies the settings for old versions and deleted threads. */
  readonly prune: boolean;
  readonly onProgress: (progress: Partial<ThreadBackupJob>) => Effect.Effect<void>;
  /** What every machine has on the device, each time this one's part of it changed. */
  readonly onCommitted: (
    manifests: ReadonlyMap<EnvironmentId, MachineManifest>,
  ) => Effect.Effect<void, ThreadBackupError>;
}) {
  const { environmentId, store, keys, workDir, onProgress } = input;
  const reader = yield* SqlClient.SqlClient;
  const path = yield* Path.Path;
  const config = yield* ServerConfig.ServerConfig;
  const settings = yield* (yield* ServerSettings.ServerSettingsService).getSettings;
  const { label } = yield* (yield* ServerEnvironment.ServerEnvironment).getDescriptor;
  const repositories = yield* RepositoryIdentityResolver.RepositoryIdentityResolver;

  const before = yield* store.readManifests(keys, workDir);
  const objects = yield* store.listObjects;
  const now = DateTime.formatIso(yield* DateTime.now);
  const previous = before.manifests.get(environmentId);
  const savedElsewhere = new Map<string, Array<{ by: EnvironmentId; mark: string }>>();
  const reliedOn = reliedOnMarks(before.manifests, environmentId);
  for (const manifest of before.manifests.values()) {
    if (manifest.environmentId === environmentId) continue;
    for (const [id, thread] of Object.entries(manifest.threads)) {
      if (!isLive(thread)) continue;
      const saved = savedElsewhere.get(id) ?? [];
      for (const { mark } of thread.versions) saved.push({ by: manifest.environmentId, mark });
      savedElsewhere.set(id, saved);
    }
  }

  const threads: Record<string, SavedThread> = { ...previous?.threads };
  const attachments: Record<string, SavedFile> = { ...previous?.attachments };
  // A file that went missing there, or lost its end, is sent again rather than believed.
  for (const [name, bytes] of previous === undefined ? [] : savedFiles(previous)) {
    if (objects.get(name) !== bytes) objects.delete(name);
  }
  for (const [name, file] of Object.entries(attachments)) {
    if (!objects.has(file.name)) delete attachments[name];
  }
  for (const [id, thread] of Object.entries(threads)) {
    const versions = thread.versions.filter(
      ({ head, content, attachments: shown }) =>
        objects.has(head.name) &&
        objects.has(content.name) &&
        shown.every((name) => attachments[name] !== undefined),
    );
    if (versions.length < thread.versions.length) {
      threads[id] = { ...thread, versions, updatedAt: "" };
    }
  }

  const rows = yield* readThreadRows;
  for (const [id, thread] of Object.entries(threads)) {
    const row = rows.get(id);
    // Gone without being deleted, as on a machine set up anew: its backups stay.
    if (row === undefined) continue;
    const { deletedAt: _deletedAt, stored: _stored, settlement: _settlement, ...rest } = thread;
    const stored = !row.deleted && (row.storedOn !== null || input.storing?.has(id) === true);
    threads[id] = {
      ...rest,
      ...(row.deletedAt === null ? {} : { deletedAt: row.deletedAt }),
      ...(stored ? { stored: true as const } : {}),
      ...savedSettlement(row, stored),
    };
  }
  const isSaved = (row: ThreadRow) => {
    const entry = threads[row.threadId];
    if (entry === undefined || entry.updatedAt !== row.updatedAt) return false;
    // The machine that had it may have dropped it since.
    return (
      entry.savedBy === undefined ||
      savedElsewhere
        .get(row.threadId)
        ?.some(({ by, mark }) => by === entry.savedBy && mark === entry.mark) === true
    );
  };
  const changed = [...rows.values()].filter(
    (row) =>
      !row.deleted &&
      row.storedOn === null &&
      row.handoff !== "departed" &&
      (input.storing?.has(row.threadId) === true || (input.wanted(row, rows) && !isSaved(row))),
  );
  yield* onProgress({ phase: "threads", threadsTotal: changed.length });
  const marks =
    changed.length >= SCAN_MARKS_FROM ? yield* readMarks(reader) : new Map<string, ThreadMark>();

  const projects = { ...previous?.projects };
  for (const { id, title, workspaceRoot } of yield* reader.unsafe<{
    readonly id: string;
    readonly title: string;
    readonly workspaceRoot: string;
  }>(`SELECT project_id AS id, title, workspace_root AS workspaceRoot FROM ${PROJECTS_TABLE}`)) {
    const last = projects[id];
    const known = last?.workspaceRoot === workspaceRoot ? last.repositoryKey : null;
    const identity =
      known !== null
        ? null
        : yield* repositories.resolve(workspaceRoot).pipe(Effect.orElseSucceed(() => null));
    projects[id] = { title, workspaceRoot, repositoryKey: known ?? identity?.canonicalKey ?? null };
  }
  const tasks = yield* reader.unsafe<Record<string, unknown>>(
    `SELECT * FROM ${SCHEDULED_TASKS_TABLE} ORDER BY created_at, task_id`,
  );
  const scheduledTasks = tasks.map((row) =>
    Object.fromEntries(
      Object.entries(row).filter(([column]) => !TASK_COLUMNS_LEFT_OUT.includes(column)),
    ),
  );
  const manifestNow = (): MachineManifest => ({
    version: BACKUP_FORMAT_VERSION,
    environmentId,
    label,
    writtenAt: now,
    appVersion: packageJson.version,
    home: NodeOS.homedir(),
    projects,
    threadGroups: settings.threadGroups,
    scheduledTasks,
    threads: { ...threads },
    attachments: { ...attachments },
  });

  let checksum = before.ownChecksum;
  const commit = Effect.fnUntraced(function* (manifest: MachineManifest) {
    checksum = yield* store.commitManifest(keys, manifest, checksum, workDir);
    const manifests = new Map(before.manifests).set(environmentId, manifest);
    yield* input.onCommitted(manifests);
    return manifests;
  });
  let batch = yield* makeBatch(workDir, keys);
  let batches = 0;
  let bytesSent = 0;
  /** Saved threads whose files are still on their way, so no manifest may name them yet. */
  let arriving: Array<() => void> = [];
  const flush = Effect.gen(function* () {
    if (batch.files.size > 0) {
      yield* store.putObjects(batch.folder, batch.files, batch.id);
      for (const [name, bytes] of batch.files) {
        objects.set(name, bytes);
        bytesSent += bytes;
      }
      const { folder } = batch;
      yield* local(() => NodeFSP.rm(folder, { recursive: true }));
      batch = yield* makeBatch(workDir, keys);
      batches += 1;
      yield* onProgress({ bytesSent });
    }
    for (const arrived of arriving) arrived();
    arriving = [];
    if (batches > 0 && batches % BATCHES_PER_COMMIT === 0) {
      yield* commit(manifestNow());
    }
  });
  /** A file under this name that is already there, or on its way. */
  const held = (name: string): SavedFile | undefined => {
    const bytes = objects.get(name) ?? batch.files.get(name);
    return bytes === undefined ? undefined : { name, bytes };
  };

  const files = yield* listAttachmentFiles(config.attachmentsDir);
  const shapes = yield* readThreadShapes(reader);

  /** One thread's files, read in one short look at the database. */
  const sealThread = Effect.fnUntraced(function* (
    row: ThreadRow,
    { mark, lastAt, messages }: ThreadMark,
    newest: SavedVersion | undefined,
  ) {
    const { threadId, updatedAt } = row;
    const nameOf = (part: "head" | "content") =>
      objectName(keys, part, threadId, updatedAt, BUILD_MIGRATION_HEAD);
    const headParts = yield* readHeadParts(reader, shapes, row);
    const head = held(nameOf("head")) ?? (yield* batch.add(nameOf("head"), headParts));
    // Filing a thread somewhere else is not a version of its own. One that is about to lose its
    // steps here is read again all the same.
    if (
      newest?.mark === mark &&
      newest.schemaVersion === BUILD_MIGRATION_HEAD &&
      (input.storing?.has(threadId) !== true || newest.content.name === nameOf("content"))
    ) {
      return { ...newest, savedAt: now, updatedAt, head };
    }
    let rawBytes = headParts.reduce((total, part) => total + part.length, 0);
    const content = yield* batch.addFrom(nameOf("content"), (write) =>
      forEachContentPart(reader, shapes, threadId, (part) => {
        rawBytes += part.length;
        return write(part);
      }),
    );
    return {
      savedAt: now,
      updatedAt,
      mark,
      lastAt,
      messages,
      schemaVersion: BUILD_MIGRATION_HEAD,
      rawBytes,
      head,
      content,
      attachments: [
        ...threadAttachmentNames(files, threadId, yield* readShownAttachments(reader, threadId)),
      ],
    } satisfies SavedVersion;
  }, reader.withTransaction);

  let threadsDone = 0;
  for (const row of changed) {
    const { threadId } = row;
    const found =
      marks.get(threadId) ?? (yield* readMarks(reader, threadId)).get(threadId) ?? EMPTY_MARK;
    const entry = threads[threadId];
    const versions = entry?.versions ?? [];
    const newest = versions.at(-1);
    const storing = input.storing?.has(threadId) === true;
    const described = {
      title: row.title,
      projectId: row.projectId,
      createdAt: row.createdAt,
      parentThreadId: row.parentThreadId,
      relationship: row.relationship,
      sideChat: row.sideChat,
      forkSourceThreadId: row.forkSourceThreadId,
      updatedAt: row.updatedAt,
      mark: found.mark,
      ...(row.movedHereAt === null ? {} : { movedHereAt: row.movedHereAt }),
      ...(storing ? { stored: true as const } : {}),
      ...savedSettlement(row, storing),
    };
    const elsewhere =
      storing || newest?.mark === found.mark
        ? undefined
        : savedElsewhere.get(threadId)?.find(({ mark }) => mark === found.mark);
    if (elsewhere !== undefined) {
      threads[threadId] = { ...described, savedBy: elsewhere.by, versions };
    } else {
      const sealed = yield* sealThread(row, found, newest);
      const sent = new Map<string, SavedFile>();
      const shown: Array<string> = [];
      for (const name of sealed.attachments) {
        if (attachments[name] === undefined) {
          const file = path.join(files.directory, name);
          const size = yield* local(() => NodeFSP.stat(file)).pipe(
            Effect.map((stat) => stat.size),
            // Deleted since the folder was listed.
            Effect.orElseSucceed(() => null),
          );
          if (size === null) continue;
          const object = objectName(keys, "attachment", name, size);
          sent.set(name, held(object) ?? (yield* batch.add(object, fileParts(file))));
        }
        shown.push(name);
      }
      const version = { ...sealed, attachments: shown };
      arriving.push(() => {
        for (const [name, file] of sent) attachments[name] = file;
        threads[threadId] = {
          ...described,
          versions: [
            ...(newest?.content.name === version.content.name ? versions.slice(0, -1) : versions),
            version,
          ],
        };
      });
    }
    threadsDone += 1;
    if (batch.isFull()) yield* flush;
    yield* onProgress({ threadsDone });
  }
  yield* flush;

  yield* onProgress({ phase: "finishing" });
  const { keepVersions, keepDeletedDays } = settings.threadBackups;
  const deletedSince = DateTime.formatIso(
    DateTime.subtract(yield* DateTime.now, { days: keepDeletedDays }),
  );
  const final = input.prune
    ? pruned(manifestNow(), { versions: keepVersions, deletedSince, reliedOn })
    : manifestNow();
  const manifests = yield* commit(final);
  if (input.prune) {
    const kept = savedFiles(final);
    // What the last manifest named, or an interrupted backup left. All in this machine's folder.
    yield* store.deleteObjects([...objects.keys()].filter((name) => !kept.has(name)));
  }
  return manifests;
});
