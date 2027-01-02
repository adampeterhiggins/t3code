import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import {
  EnvironmentId,
  IsoDateTime,
  NonNegativeInt,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { TransferProgress } from "./transferProgress.ts";

const withDefault = <S extends Schema.Top>(schema: S, value: S["Type"] & S["Encoded"]) =>
  schema.pipe(Schema.withDecodingDefault(Effect.succeed(value)));

const KeepVersions = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 }));
const KeepDeletedDays = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 3650 }));

const DEFAULT_THREAD_BACKUP_VERSIONS = 10;
export const DEFAULT_THREAD_BACKUP_DELETED_DAYS = 30;
/** Automatic backups that have not worked for this long are worth telling the user about. */
export const THREAD_BACKUP_OVERDUE_DAYS = 3;

/** How this machine keeps copies of its threads on a storage device. */
export const ThreadBackupSettings = Schema.Struct({
  /** The storage device they go to, or null while nothing is backed up. */
  deviceId: withDefault(Schema.NullOr(TrimmedNonEmptyString), null),
  /** Backs up once a day. Off leaves only threads switched on one by one. */
  automatic: withDefault(Schema.Boolean, true),
  keepVersions: withDefault(KeepVersions, DEFAULT_THREAD_BACKUP_VERSIONS),
  /** How long a thread's backups outlive the thread once it is deleted here. */
  keepDeletedDays: withDefault(KeepDeletedDays, DEFAULT_THREAD_BACKUP_DELETED_DAYS),
  /** Adds what other machines did to threads this one also has, after each backup. */
  catchUp: withDefault(Schema.Boolean, false),
});
export type ThreadBackupSettings = typeof ThreadBackupSettings.Type;

export const ThreadBackupSettingsPatch = Schema.Struct({
  deviceId: Schema.optionalKey(Schema.NullOr(TrimmedNonEmptyString)),
  automatic: Schema.optionalKey(Schema.Boolean),
  keepVersions: Schema.optionalKey(KeepVersions),
  keepDeletedDays: Schema.optionalKey(KeepDeletedDays),
  catchUp: Schema.optionalKey(Schema.Boolean),
});
export type ThreadBackupSettingsPatch = typeof ThreadBackupSettingsPatch.Type;

export const ThreadBackupJob = Schema.Struct({
  id: Schema.String,
  kind: Schema.Literals(["backup", "store", "bring-back"]),
  status: Schema.Literals(["running", "completed", "failed", "cancelled"]),
  phase: Schema.Literals(["preparing", "threads", "finishing"]),
  threadsDone: NonNegativeInt,
  threadsTotal: NonNegativeInt,
  /** Sent to the device so far. */
  bytesSent: NonNegativeInt,
  /** As it last was. Left out by servers from before they told. */
  progress: Schema.optionalKey(TransferProgress),
  error: Schema.NullOr(Schema.String),
  startedAt: IsoDateTime,
  finishedAt: Schema.NullOr(IsoDateTime),
});
export type ThreadBackupJob = typeof ThreadBackupJob.Type;

export const ThreadBackupStatus = Schema.Struct({
  /**
   * `off` has no device. `device-missing` had one that is no longer among this machine's storage
   * devices. `needs-code` waits for the recovery code of backups another machine started there.
   */
  state: Schema.Literals(["off", "device-missing", "needs-code", "ready"]),
  device: Schema.NullOr(Schema.Struct({ id: Schema.String, label: Schema.String })),
  lastBackupAt: Schema.NullOr(IsoDateTime),
  /** Backups are automatic and the last good one is days old. */
  overdue: Schema.Boolean,
  /** What the device keeps for this machine. */
  threads: NonNegativeInt,
  bytes: NonNegativeInt,
  /** Threads that live there and not here. */
  storedThreads: NonNegativeInt,
  /** Threads here that a catch-up has work on, as of the last look. Not those carried on in both places. */
  behindThreads: NonNegativeInt,
  /** Why the last attempt failed, in words a user can act on. Null after a good one. */
  error: Schema.NullOr(Schema.String),
  job: Schema.NullOr(ThreadBackupJob),
});
export type ThreadBackupStatus = typeof ThreadBackupStatus.Type;

export const ThreadBackupSetUpInput = Schema.Struct({
  deviceId: TrimmedNonEmptyString,
  /** Needed when another machine started the backups there and has not shared its code. */
  recoveryCode: Schema.optionalKey(Schema.RedactedFromValue(Schema.String)),
});
export type ThreadBackupSetUpInput = typeof ThreadBackupSetUpInput.Type;

export const ThreadBackupSetUpResult = Schema.Struct({
  /** Set when this started new backups: without it nobody can read them again. */
  newRecoveryCode: Schema.NullOr(Schema.String),
  /** Whether the code opens the user's signing certificates too. */
  opensCertificates: Schema.optionalKey(Schema.Boolean),
});
export type ThreadBackupSetUpResult = typeof ThreadBackupSetUpResult.Type;

export const ThreadBackupStartInput = Schema.Struct({
  /** With both lists left out, every thread whose backup is not switched off. */
  threadIds: Schema.optionalKey(Schema.Array(ThreadId)),
  projectIds: Schema.optionalKey(Schema.Array(ProjectId)),
});
export type ThreadBackupStartInput = typeof ThreadBackupStartInput.Type;

export const ThreadBackupMachine = Schema.Struct({
  environmentId: EnvironmentId,
  label: Schema.String,
  lastBackupAt: IsoDateTime,
  threads: NonNegativeInt,
  bytes: NonNegativeInt,
  /** Whether these are this machine's own. */
  own: Schema.Boolean,
});
export type ThreadBackupMachine = typeof ThreadBackupMachine.Type;

/** How the thread here compares with the saved one. `different` went on in both places. */
export const ThreadBackupHere = Schema.Literals([
  "absent",
  "same",
  "older",
  "newer",
  "different",
  "deleted",
  "stored",
]);
export type ThreadBackupHere = typeof ThreadBackupHere.Type;

export const ThreadBackupThread = Schema.Struct({
  threadId: ThreadId,
  title: Schema.String,
  projectTitle: Schema.NullOr(Schema.String),
  environmentId: EnvironmentId,
  savedAt: IsoDateTime,
  /** When the thread last changed before it was saved. */
  updatedAt: IsoDateTime,
  versions: NonNegativeInt,
  bytes: NonNegativeInt,
  here: ThreadBackupHere,
  /** It lives on the device and on no machine. */
  stored: Schema.Boolean,
});
export type ThreadBackupThread = typeof ThreadBackupThread.Type;

export const ThreadBackupLibraryInput = Schema.Struct({
  environmentId: Schema.optionalKey(EnvironmentId),
  search: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(200))),
  cursor: Schema.optionalKey(NonNegativeInt),
  limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 200 }))),
  /** Asks the device. Otherwise what was read last answers, when there is anything. */
  refresh: Schema.optionalKey(Schema.Boolean),
});
export type ThreadBackupLibraryInput = typeof ThreadBackupLibraryInput.Type;

/** What the device holds: each thread once, whichever machines saved it, newest first. */
export const ThreadBackupLibrary = Schema.Struct({
  machines: Schema.Array(ThreadBackupMachine),
  threads: Schema.Array(ThreadBackupThread),
  total: NonNegativeInt,
  nextCursor: Schema.NullOr(NonNegativeInt),
});
export type ThreadBackupLibrary = typeof ThreadBackupLibrary.Type;

export const ThreadBackupVersion = Schema.Struct({
  id: Schema.String,
  environmentId: EnvironmentId,
  machineLabel: Schema.String,
  savedAt: IsoDateTime,
  updatedAt: IsoDateTime,
  messages: NonNegativeInt,
  bytes: NonNegativeInt,
});
export type ThreadBackupVersion = typeof ThreadBackupVersion.Type;

export const ThreadBackupThreadInput = Schema.Struct({
  threadId: ThreadId,
  refresh: Schema.optionalKey(Schema.Boolean),
});

export const ThreadBackupDetail = Schema.Struct({
  device: Schema.NullOr(Schema.Struct({ id: Schema.String, label: Schema.String })),
  /** As last saved, for a thread that is not on this machine. */
  title: Schema.NullOr(Schema.String),
  /** Newest first. Empty while it has no backup. */
  versions: Schema.Array(ThreadBackupVersion),
  /** It changed here since the newest version. */
  changedSince: Schema.Boolean,
});
export type ThreadBackupDetail = typeof ThreadBackupDetail.Type;

/** Which saved threads to restore. With everything left out, all of them. */
const RestoreSelection = {
  /** Only what this machine saved. */
  environmentId: Schema.optionalKey(EnvironmentId),
  threadIds: Schema.optionalKey(Schema.Array(ThreadId)),
  projectIds: Schema.optionalKey(Schema.Array(Schema.String)),
};

export const ThreadBackupPreviewInput = Schema.Struct(RestoreSelection);
export type ThreadBackupPreviewInput = typeof ThreadBackupPreviewInput.Type;

/**
 * `merge` adds what is missing and catches up copies nobody carried on here. `copy` makes new
 * threads next to the ones here. `replace` puts one thread back as it was, after saving the one
 * that is here.
 */
export const ThreadBackupRestoreMode = Schema.Literals(["merge", "copy", "replace"]);

export const ThreadBackupRestoreInput = Schema.Struct({
  ...RestoreSelection,
  /** One thread as it was then. Needs that thread alone in `threadIds`. */
  versionId: Schema.optionalKey(Schema.String),
  mode: ThreadBackupRestoreMode,
});
export type ThreadBackupRestoreInput = typeof ThreadBackupRestoreInput.Type;

export const ThreadBackupMoveInput = Schema.Struct({
  threadIds: Schema.Array(ThreadId).check(Schema.isMinLength(1), Schema.isMaxLength(200)),
});
export type ThreadBackupMoveInput = typeof ThreadBackupMoveInput.Type;

export const ThreadBackupPreviewDeleteInput = Schema.Struct({
  environmentId: EnvironmentId,
});

export const ThreadBackupDeleteMachineInput = Schema.Struct({
  environmentId: EnvironmentId,
  /** The `id` of the preview that was shown. Nothing is deleted once anything in it changed. */
  previewId: Schema.optionalKey(Schema.String),
});

export class ThreadBackupError extends Schema.TaggedError<ThreadBackupError>()(
  "ThreadBackupError",
  {
    reason: Schema.Literals([
      "off",
      "needs-code",
      "wrong-code",
      "device",
      "newer-format",
      "busy",
      "selection",
      "running",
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
