import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { IsoDateTime, NonNegativeInt, ProjectId, ThreadId } from "./baseSchemas.ts";
import { ThreadGroups } from "./settings.ts";
import { TransferProgress } from "./transferProgress.ts";

/** Bumped when an older T3 Code could not read a newer archive even with the same schema. */
export const HISTORY_ARCHIVE_FORMAT_VERSION = 1;

/** Left out by servers from before imports updated what was already here. */
const CountSinceUpdates = NonNegativeInt.pipe(Schema.withDecodingDefault(Effect.succeed(0)));

const HistoryArchiveProject = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  workspaceRoot: Schema.String,
  /** `RepositoryIdentity.canonicalKey` where the archive was made; null without a remote. */
  repositoryKey: Schema.NullOr(Schema.String),
  threadCount: NonNegativeInt,
});

export const HistoryArchiveManifest = Schema.Struct({
  format: Schema.Literal("t3-history"),
  formatVersion: Schema.Int,
  archiveId: Schema.String,
  createdAt: IsoDateTime,
  appVersion: Schema.String,
  /** The database migration `history.sqlite` is at. */
  schemaVersion: Schema.Int,
  sourceEnvironmentId: Schema.NullOr(Schema.String),
  counts: Schema.Struct({
    threads: NonNegativeInt,
    messages: NonNegativeInt,
    attachments: NonNegativeInt,
    scheduledTasks: NonNegativeInt,
  }),
  projects: Schema.Array(HistoryArchiveProject),
  /** The exported threads' sidebar groups, with how each looks and lists. */
  threadGroups: Schema.optionalKey(ThreadGroups),
});
export type HistoryArchiveManifest = typeof HistoryArchiveManifest.Type;

export const HistoryExportInput = Schema.Struct({
  /** Absolute path of a folder that does not exist yet, or is empty. */
  destination: Schema.String.check(Schema.isMinLength(1)),
  /** With both lists left out, every thread. */
  projectIds: Schema.optional(Schema.Array(ProjectId)),
  threadIds: Schema.optional(Schema.Array(ThreadId)),
});
export type HistoryExportInput = typeof HistoryExportInput.Type;

/** The home folder on the machine the history is from, and the one that replaces it here. */
export const HistoryImportHome = Schema.Struct({
  from: Schema.String.check(Schema.isMinLength(1)),
  to: Schema.String.check(Schema.isMinLength(1)),
});
export type HistoryImportHome = typeof HistoryImportHome.Type;

export const HistoryImportInput = Schema.Struct({
  /** An exported archive, or a backup folder holding `statev2.sqlite` and `attachments/`. */
  source: Schema.String.check(Schema.isMinLength(1)),
  /** Moves project, worktree and checkpoint folders to this home. Chat text is never changed. */
  mapHome: Schema.optionalKey(HistoryImportHome),
  /**
   * Threads already here take their group and settled state from the source, and thread groups
   * their settings, even when those were changed here since. Never decides about messages.
   */
  overwrite: Schema.optionalKey(Schema.Boolean),
});
export type HistoryImportInput = typeof HistoryImportInput.Type;

/**
 * Why a thread that has something newer at the source is left as it is here: it was carried on
 * here too, it is running here, or it was not imported, so what changed here is not known.
 */
export const HistoryImportKeptReason = Schema.Literals(["changed-here", "running", "not-imported"]);
export type HistoryImportKeptReason = typeof HistoryImportKeptReason.Type;

export const HistoryImportBehindThread = Schema.Struct({
  threadId: Schema.String,
  title: Schema.String,
  reason: HistoryImportKeptReason,
});
export type HistoryImportBehindThread = typeof HistoryImportBehindThread.Type;

const CatchUpCounts = {
  /** Threads already here that get the messages the source added. */
  caughtUpThreads: CountSinceUpdates,
  /** The first threads the source has more of that stay as they are; the count covers them all. */
  behindThreads: Schema.Array(HistoryImportBehindThread).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
  behindThreadCount: CountSinceUpdates,
};

export const HistoryImportProjectPlan = Schema.Struct({
  sourceProjectId: Schema.String,
  title: Schema.String,
  workspaceRoot: Schema.String,
  /** How the project lands here: the same project, joined by repository or folder, or a new one. */
  match: Schema.Literals(["same", "repository", "path", "create"]),
  targetTitle: Schema.NullOr(Schema.String),
  targetWorkspaceRoot: Schema.NullOr(Schema.String),
  newThreads: NonNegativeInt,
  existingThreads: NonNegativeInt,
});
export type HistoryImportProjectPlan = typeof HistoryImportProjectPlan.Type;

export const HistoryImportPreview = Schema.Struct({
  kind: Schema.Literals(["archive", "backup"]),
  source: Schema.String,
  createdAt: Schema.NullOr(IsoDateTime),
  /** The source's schema is older, so its new threads are converted in a temporary copy first. */
  needsUpgrade: Schema.Boolean,
  newThreads: NonNegativeInt,
  existingThreads: NonNegativeInt,
  /** Threads already here whose group or settled state changes to the source's. */
  updatedThreads: CountSinceUpdates,
  ...CatchUpCounts,
  /** Threads already here that differ but were changed here, which only `overwrite` replaces. */
  keptThreads: CountSinceUpdates,
  /** Thread groups whose settings are added or updated, and those changed here and kept. */
  updatedGroups: CountSinceUpdates,
  keptGroups: CountSinceUpdates,
  /** Deleted threads stay behind, apart from those a kept thread shows history from. */
  deletedThreads: NonNegativeInt,
  scheduledTasks: NonNegativeInt,
  projects: Schema.Array(HistoryImportProjectPlan),
});
export type HistoryImportPreview = typeof HistoryImportPreview.Type;

export const HistoryTransferFailedThread = Schema.Struct({
  threadId: Schema.String,
  title: Schema.String,
  reason: Schema.String,
});
export type HistoryTransferFailedThread = typeof HistoryTransferFailedThread.Type;

export const HistoryTransferJob = Schema.Struct({
  id: Schema.String,
  kind: Schema.Literals(["export", "import"]),
  /** What an import from a storage device is for. */
  purpose: Schema.optionalKey(Schema.Literals(["restore", "catch-up"])),
  path: Schema.String,
  status: Schema.Literals(["running", "completed", "failed", "cancelled"]),
  phase: Schema.Literals(["preparing", "threads", "attachments", "finishing"]),
  /** Threads exported, or added and brought up to date by an import. */
  threadsDone: NonNegativeInt,
  threadsTotal: NonNegativeInt,
  attachmentsCopied: NonNegativeInt,
  /** An import's threads that were already here. */
  existingThreads: NonNegativeInt,
  updatedThreads: CountSinceUpdates,
  updatedGroups: CountSinceUpdates,
  ...CatchUpCounts,
  projectsCreated: NonNegativeInt,
  /** Imported switched off. `scheduledTasksSkipped` could not be saved here. */
  scheduledTasks: NonNegativeInt,
  scheduledTasksSkipped: NonNegativeInt,
  /** The first threads left out, each with why; `failedThreadCount` counts them all. */
  failedThreads: Schema.Array(HistoryTransferFailedThread),
  failedThreadCount: NonNegativeInt,
  /** As it last was. Only for an import from a storage device. */
  progress: Schema.optionalKey(TransferProgress),
  error: Schema.NullOr(Schema.String),
  startedAt: IsoDateTime,
  finishedAt: Schema.NullOr(IsoDateTime),
});
export type HistoryTransferJob = typeof HistoryTransferJob.Type;

export const HistoryTransferStatus = Schema.Struct({ job: Schema.NullOr(HistoryTransferJob) });
export type HistoryTransferStatus = typeof HistoryTransferStatus.Type;

export class HistoryTransferError extends Schema.TaggedError<HistoryTransferError>()(
  "HistoryTransferError",
  {
    reason: Schema.Literals([
      "busy",
      "destination",
      "source",
      "newer-schema",
      "unsupported-schema",
      "selection",
      "disk-space",
      "failed",
    ]),
    detail: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return this.detail;
  }
}
