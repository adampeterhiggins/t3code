import {
  HISTORY_ARCHIVE_FORMAT_VERSION,
  HistoryArchiveManifest,
  type HistoryExportInput,
  HistoryTransferError,
} from "@t3tools/contracts/historyTransfer";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import packageJson from "../../package.json" with { type: "json" };
import * as ServerConfig from "../config.ts";
import { expandHomePath } from "../os-jank.ts";
import { formatDatabaseBytes } from "../persistence/DatabaseMaintenance.ts";
import { BUILD_MIGRATION_HEAD } from "../persistence/Migrations.ts";
import * as RepositoryIdentityResolver from "../project/RepositoryIdentityResolver.ts";
import {
  buildArchiveDatabase,
  closeThreadSelection,
  readArchiveContents,
  readThreadIndex,
  type ThreadIndexRow,
} from "./archiveDatabase.ts";
import {
  copyAttachment,
  freeBytes,
  listAttachmentFiles,
  threadAttachmentNames,
} from "./attachmentFiles.ts";
import { readThreadGroups } from "./organizationSync.ts";

export const ARCHIVE_DATABASE = "history.sqlite";
export const ARCHIVE_MANIFEST = "manifest.json";
export const ARCHIVE_ATTACHMENTS = "attachments";

/** Room for the copy to grow while it is written, such as its indexes. */
const FREE_SPACE_HEADROOM = 1.2;

export type HistoryExportProgress =
  | { readonly phase: "threads"; readonly done: number; readonly total: number }
  | { readonly phase: "attachments"; readonly copied: number }
  | { readonly phase: "finishing" };

export interface HistoryExportResult {
  readonly path: string;
  readonly manifest: HistoryArchiveManifest;
}

const encodeManifest = Schema.encodeEffect(Schema.fromJsonString(HistoryArchiveManifest));
const isHistoryTransferError = Schema.is(HistoryTransferError);

const failure = (reason: HistoryTransferError["reason"], detail: string, cause?: unknown) =>
  new HistoryTransferError({ reason, detail, ...(cause === undefined ? {} : { cause }) });

export class HistoryExporter extends Context.Service<
  HistoryExporter,
  {
    /** The threads an export of this selection holds, without writing anything. */
    readonly count: (
      input: Omit<HistoryExportInput, "destination">,
    ) => Effect.Effect<
      { readonly threads: number; readonly projects: number },
      HistoryTransferError
    >;
    /** Writes an archive folder of this T3 Code's history. Its server can keep running. */
    readonly export: (
      input: HistoryExportInput,
      onProgress?: (progress: HistoryExportProgress) => Effect.Effect<void>,
    ) => Effect.Effect<HistoryExportResult, HistoryTransferError>;
  }
>()("t3/historyTransfer/HistoryExporter") {}

const choose =
  (input: Omit<HistoryExportInput, "destination">) =>
  (
    index: ReadonlyArray<ThreadIndexRow>,
  ): Effect.Effect<ReadonlyArray<ThreadIndexRow>, HistoryTransferError> => {
    const projectIds = input.projectIds === undefined ? null : new Set<string>(input.projectIds);
    const threadIds = input.threadIds === undefined ? null : new Set<string>(input.threadIds);
    const live = index.filter((thread) => !thread.deleted);
    const missing =
      [...(threadIds ?? [])].find((id) => !live.some((thread) => thread.threadId === id)) ??
      [...(projectIds ?? [])].find((id) => !live.some((thread) => thread.projectId === id));
    if (missing !== undefined) {
      return Effect.fail(failure("selection", `There is no thread or project ${missing} here.`));
    }
    const everything = projectIds === null && threadIds === null;
    return Effect.succeed(
      closeThreadSelection(
        index,
        (thread) =>
          everything ||
          projectIds?.has(thread.projectId) === true ||
          threadIds?.has(thread.threadId) === true,
      ),
    );
  };

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const random = yield* SecureRandom.SecureRandom;
  const repositories = yield* RepositoryIdentityResolver.RepositoryIdentityResolver;

  const count: HistoryExporter["Service"]["count"] = Effect.fn("HistoryExporter.count")(
    function* (input) {
      const index = yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        return yield* readThreadIndex(sql, "main");
      }).pipe(
        Effect.provide(
          NodeSqliteClient.layer({ filename: config.dbPath, readonly: true, writerWorker: true }),
          { local: true },
        ),
        Effect.mapError((cause) => failure("source", `Could not read ${config.dbPath}.`, cause)),
      );
      const threads = yield* choose(input)(index);
      return {
        threads: threads.length,
        projects: new Set(threads.map((thread) => thread.projectId)).size,
      };
    },
  );

  const prepareDestination = Effect.fn("HistoryExporter.prepareDestination")(function* (
    input: string,
  ) {
    const requested = yield* expandHomePath(input.trim()).pipe(
      Effect.provideService(Path.Path, path),
    );
    if (!path.isAbsolute(requested)) {
      return yield* failure("destination", "Give the export folder as an absolute path.");
    }
    const destination = path.resolve(requested);
    const inside = path.relative(config.stateDir, destination);
    if (!inside.startsWith("..") && !path.isAbsolute(inside)) {
      return yield* failure(
        "destination",
        "Choose a folder outside T3 Code's own data folder for the export.",
      );
    }
    const existing = yield* fileSystem
      .readDirectory(destination)
      .pipe(
        Effect.catch((error) =>
          error.reason._tag === "NotFound"
            ? Effect.succeed(null)
            : Effect.fail(failure("destination", `Could not read ${destination}.`, error)),
        ),
      );
    if (existing !== null && existing.length > 0) {
      return yield* failure("destination", `${destination} already has files in it.`);
    }
    return { destination, replaceEmpty: existing !== null };
  });

  const requireFreeSpace = Effect.fn("HistoryExporter.requireFreeSpace")(function* (
    folder: string,
    files: { readonly directory: string; readonly names: ReadonlyArray<string> },
  ) {
    const size = (target: string) =>
      fileSystem.stat(target).pipe(
        Effect.map((info) => Number(info.size)),
        Effect.orElseSucceed(() => 0),
      );
    const database = yield* size(config.dbPath);
    const attachments = yield* Effect.forEach(
      files.names,
      (name) => size(path.join(files.directory, name)),
      { concurrency: 16 },
    );
    const needed =
      (database + attachments.reduce((total, bytes) => total + bytes, 0)) * FREE_SPACE_HEADROOM;
    const free = yield* freeBytes(folder);
    if (free !== null && free < needed) {
      return yield* failure(
        "disk-space",
        `The export can need up to ${formatDatabaseBytes(needed)} and ${folder} has ${formatDatabaseBytes(free)} free. Choose another disk or make room.`,
      );
    }
  });

  const exportHistory: HistoryExporter["Service"]["export"] = Effect.fn("HistoryExporter.export")(
    function* (input, onProgress = () => Effect.void) {
      const { destination, replaceEmpty } = yield* prepareDestination(input.destination);
      const parent = path.dirname(destination);
      yield* fileSystem
        .makeDirectory(parent, { recursive: true })
        .pipe(
          Effect.mapError((cause) => failure("destination", `Could not create ${parent}.`, cause)),
        );
      const files = yield* listAttachmentFiles(config.attachmentsDir);
      const everything = input.projectIds === undefined && input.threadIds === undefined;
      if (everything) yield* requireFreeSpace(parent, files);

      const archiveId = yield* random.uuidV4().pipe(Effect.orDie);
      // Renamed into place when complete, so a folder under the chosen name is always whole.
      const working = path.join(
        parent,
        `.${path.basename(destination)}.partial-${archiveId.slice(0, 8)}`,
      );
      return yield* Effect.gen(function* () {
        yield* fileSystem.makeDirectory(working, { mode: 0o700 });
        const attachmentsDir = path.join(working, ARCHIVE_ATTACHMENTS);
        yield* fileSystem.makeDirectory(attachmentsDir, { mode: 0o700 });
        const databasePath = path.join(working, ARCHIVE_DATABASE);
        yield* fileSystem.writeFile(databasePath, new Uint8Array(), { mode: 0o600 });
        const counts = yield* buildArchiveDatabase({
          source: config.dbPath,
          immutable: false,
          destination: databasePath,
          choose: choose(input),
          onProgress: (done, total) => onProgress({ phase: "threads", done, total }),
        });

        const contents = yield* readArchiveContents(databasePath);
        const names = everything
          ? new Set(files.names)
          : new Set(
              contents.threadIds.flatMap((threadId) => [
                ...threadAttachmentNames(files, threadId, []),
              ]),
            );
        for (const id of contents.attachmentIds) {
          for (const name of files.byId.get(id.toLowerCase()) ?? []) names.add(name);
        }
        let copied = 0;
        yield* Effect.forEach(
          names,
          (name) =>
            copyAttachment(name, files.directory, attachmentsDir).pipe(
              Effect.andThen(
                Effect.suspend(() => onProgress({ phase: "attachments", copied: ++copied })),
              ),
            ),
          { concurrency: 8, discard: true },
        );

        yield* onProgress({ phase: "finishing" });
        const projects = yield* Effect.forEach(
          contents.projects,
          (project) =>
            repositories.resolve(project.workspaceRoot).pipe(
              Effect.orElseSucceed(() => null),
              Effect.map((identity) => ({
                ...project,
                repositoryKey: identity?.canonicalKey ?? null,
              })),
            ),
          { concurrency: 4 },
        );
        const environmentId = yield* fileSystem
          .readFileString(config.environmentIdPath)
          .pipe(Effect.orElseSucceed(() => ""));
        const groups = yield* readThreadGroups(config.settingsPath).pipe(
          Effect.provideService(FileSystem.FileSystem, fileSystem),
        );
        const used = new Set(contents.groupNames);
        const manifest: HistoryArchiveManifest = {
          format: "t3-history",
          formatVersion: HISTORY_ARCHIVE_FORMAT_VERSION,
          archiveId,
          createdAt: DateTime.formatIso(yield* DateTime.now),
          appVersion: packageJson.version,
          schemaVersion: BUILD_MIGRATION_HEAD,
          sourceEnvironmentId: environmentId.trim() || null,
          counts: { ...counts, attachments: names.size },
          projects,
          threadGroups: Object.fromEntries(
            Object.entries(groups).filter(([name]) => everything || used.has(name)),
          ),
        };
        yield* fileSystem.writeFileString(
          path.join(working, ARCHIVE_MANIFEST),
          yield* encodeManifest(manifest),
          { mode: 0o600 },
        );
        if (replaceEmpty) yield* fileSystem.remove(destination);
        yield* fileSystem.rename(working, destination);
        return { path: destination, manifest };
      }).pipe(
        Effect.onError(() =>
          fileSystem.remove(working, { recursive: true, force: true }).pipe(Effect.ignore),
        ),
        Effect.mapError((cause) =>
          isHistoryTransferError(cause)
            ? cause
            : failure("failed", "The export could not be written.", cause),
        ),
      );
    },
  );

  return HistoryExporter.of({ count, export: exportHistory });
});

export const layer = Layer.effect(HistoryExporter, make);
