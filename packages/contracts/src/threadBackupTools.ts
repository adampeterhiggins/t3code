import * as Schema from "effect/Schema";

import {
  EnvironmentId,
  IsoDateTime,
  NonNegativeInt,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import {
  HistoryImportKeptReason,
  HistoryImportPreview,
  HistoryTransferJob,
} from "./historyTransfer.ts";
import { ThreadBackupBehavior } from "./orchestrationV2.ts";
import { OrchestratorMcpEnvironmentTarget } from "./orchestratorMcp.ts";
import { StorageDevice, StorageDeviceSummary } from "./storageDevice.ts";
import {
  ThreadBackupDetail,
  ThreadBackupHere,
  ThreadBackupLibraryInput,
  ThreadBackupRestoreMode,
  ThreadBackupSettings,
  ThreadBackupSettingsPatch,
  ThreadBackupStartInput,
  ThreadBackupStatus,
  ThreadBackupVersion,
} from "./threadBackup.ts";
import { TransferProgress } from "./transferProgress.ts";

/**
 * What agents and `t3 backup` send and get back. `environmentId` is the machine that does it, and
 * `machineId` the one whose backups are meant.
 */
const machineId = EnvironmentId.annotate({
  description: "Whose backups: an `environmentId` from `t3_backup_library`'s `machines`.",
});

/** Something only the user may say yes to. T3 Code asks them itself, in the app or a terminal. */
export const UserConfirmation = Schema.Struct({
  /** Names exactly what is asked about. A yes counts for nothing else. */
  id: Schema.String,
  question: Schema.String,
});
export type UserConfirmation = typeof UserConfirmation.Type;
/** Null when nothing has to be confirmed. */
const NeededConfirmation = Schema.NullOr(UserConfirmation);

/** What the user answered in a terminal, for the tool call `t3` makes next. */
export const UserAnswersSendInput = Schema.Struct({
  /** The `id` of a question they said yes to. */
  approved: Schema.optionalKey(Schema.String),
  secret: Schema.optionalKey(Schema.RedactedFromValue(Schema.String)),
});
export const UserAnswersSendResult = Schema.Struct({
  /** Stands for `secret` in that call, once. */
  secretRef: Schema.NullOr(Schema.String),
});

/**
 * The `id` the user said yes to on the machine that sends this call. Set by that machine's server,
 * and refused from anyone but a linked one.
 */
const approvedConfirmation = Schema.optional(Schema.String).annotateKey({ linkOnly: true });
/** What a `secretRef` held, read on the machine the user typed it on. As above. */
const sentSecret = Schema.optional(Schema.RedactedFromValue(Schema.String)).annotateKey({
  linkOnly: true,
});
/** Any text is taken, so a secret passed here by mistake is refused without being repeated. */
const secretRefFromRequest = Schema.optionalKey(
  Schema.String.annotate({
    description: "A `secretRef` from `request_secret`, called without `delivery` or `fields`.",
  }),
);

/** Threads listed by name. The counts beside them cover all of them. */
export const THREAD_BACKUP_LISTED_THREADS = 50;

const NamedThread = Schema.Struct({ threadId: ThreadId, title: Schema.String });

export const ThreadBackupToolStartInput = Schema.Struct({
  environmentId: OrchestratorMcpEnvironmentTarget,
  ...ThreadBackupStartInput.fields,
});

export const ThreadBackupStatusInput = Schema.Struct({
  environmentId: OrchestratorMcpEnvironmentTarget,
  threadId: Schema.optionalKey(ThreadId),
  wait: Schema.optionalKey(Schema.Boolean),
  cancel: Schema.optionalKey(Schema.Boolean),
  /** Stays on the machine of the thread that asks; another one is not told. */
  notifyOnCompletion: Schema.optional(Schema.Boolean),
});

/** `follow` does as the machine's settings say, or the thread a subagent or side chat is part of. */
const ThreadBackupBehaviorChoice = Schema.Literals(["follow", ...ThreadBackupBehavior.literals]);

/** Whether one thread is backed up, and why. */
export const ThreadBackupBehaviorHere = Schema.Struct({
  threadId: ThreadId,
  /** What is chosen for the thread itself. */
  behavior: ThreadBackupBehaviorChoice,
  /** What counts for it. Another thread's choice when `decidedBy` names one. */
  applies: ThreadBackupBehaviorChoice,
  decidedBy: Schema.NullOr(ThreadId),
  /** Whether it is backed up every day, with the machine's settings as they are. */
  daily: Schema.Boolean,
});
export type ThreadBackupBehaviorHere = typeof ThreadBackupBehaviorHere.Type;

/** Servers from before settings and restores were part of it leave the later fields out. */
export const ThreadBackupOverview = Schema.Struct({
  status: ThreadBackupStatus,
  settings: Schema.optionalKey(ThreadBackupSettings),
  /** The running or last restore or catch-up since the server started. */
  transfer: Schema.optionalKey(Schema.NullOr(HistoryTransferJob)),
  /** For `notifyOnCompletion`: whether a message will follow. False when nothing runs anymore. */
  willNotify: Schema.optionalKey(Schema.Boolean),
  thread: Schema.optionalKey(
    Schema.Struct({
      ...ThreadBackupDetail.fields,
      /** Null for a thread that is not on this machine. */
      behavior: Schema.optionalKey(Schema.NullOr(ThreadBackupBehaviorHere)),
    }),
  ),
});
export type ThreadBackupOverview = typeof ThreadBackupOverview.Type;

/** Threads here that went further on another machine, as the storage device says now. */
export const ThreadBackupBehind = Schema.Struct({
  threads: Schema.Array(
    Schema.Struct({
      ...NamedThread.fields,
      /** Where it went further. */
      machineLabel: Schema.String,
      /** Why catching up leaves it as it is, or null when it would be updated. */
      leftAlone: Schema.NullOr(HistoryImportKeptReason),
    }),
  ),
  updated: NonNegativeInt,
  leftAlone: NonNegativeInt,
  /** Of the threads asked for by name, those with nothing to catch up, and why in words. */
  notBehind: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        threadId: ThreadId,
        title: Schema.NullOr(Schema.String),
        because: Schema.String,
      }),
    ),
  ),
});
export type ThreadBackupBehind = typeof ThreadBackupBehind.Type;

/** With their subagents and side chats. Left out, every thread that is behind. */
const catchUpThreadIds = Schema.optionalKey(
  Schema.Array(ThreadId).check(Schema.isMinLength(1), Schema.isMaxLength(50)),
);
export const ThreadBackupCatchUpInput = Schema.Struct({
  environmentId: OrchestratorMcpEnvironmentTarget,
  threadIds: catchUpThreadIds,
  dryRun: Schema.optionalKey(Schema.Boolean),
});
export const ThreadBackupCatchUpResult = Schema.Struct({
  behind: Schema.optionalKey(ThreadBackupBehind),
  job: Schema.optionalKey(HistoryTransferJob),
});

export const ThreadBackupCompareInput = Schema.Struct({
  environmentId: OrchestratorMcpEnvironmentTarget,
  threadId: ThreadId,
  /** Left out, the copy of another machine that went furthest. */
  machineId: Schema.optionalKey(machineId),
  /** An earlier version, from `t3_backup_status` with `threadId`. */
  versionId: Schema.optionalKey(Schema.String),
});
export type ThreadBackupCompareInput = typeof ThreadBackupCompareInput.Type;

/** How one machine's copy of a thread was when it was last saved. */
export const ThreadBackupSavedCopy = Schema.Struct({
  machineId: EnvironmentId,
  machineLabel: Schema.String,
  /** Anything done there since is not in it. */
  savedAt: IsoDateTime,
  /** When something was last said or run in it. */
  lastActivityAt: Schema.NullOr(IsoDateTime),
  messages: NonNegativeInt,
  sameAsHere: Schema.Boolean,
  deletedThere: Schema.Boolean,
});
export type ThreadBackupSavedCopy = typeof ThreadBackupSavedCopy.Type;

const ComparedMessage = Schema.Struct({
  role: Schema.String,
  at: IsoDateTime,
  /** Its start. */
  text: Schema.String,
});
const OnlyInOneCopy = Schema.Struct({
  runs: NonNegativeInt,
  messages: NonNegativeInt,
  firstAt: Schema.NullOr(IsoDateTime),
  lastAt: Schema.NullOr(IsoDateTime),
  /** The newest few, oldest first. */
  latest: Schema.Array(ComparedMessage),
});

/** Two copies of one thread side by side. Nothing is changed. */
export const ThreadBackupDifference = Schema.Struct({
  /** `there` is the saved copy. `diverged`: each has something the other lacks. */
  relation: Schema.Literals(["same", "here-ahead", "there-ahead", "diverged"]),
  /** The last thing both have, or null when they share no run. */
  shared: Schema.NullOr(
    Schema.Struct({
      runs: NonNegativeInt,
      lastRunId: Schema.String,
      lastRunAt: IsoDateTime,
      lastMessage: Schema.NullOr(ComparedMessage),
    }),
  ),
  onlyHere: OnlyInOneCopy,
  onlyThere: OnlyInOneCopy,
  /** Threads forked from it. `startsFrom`: which copies have the run it starts from. */
  forks: Schema.Array(
    Schema.Struct({
      ...NamedThread.fields,
      on: Schema.Literals(["here", "there"]),
      startsFrom: Schema.Literals(["both", "only-here", "only-there", "unknown"]),
    }),
  ),
});
export type ThreadBackupDifference = typeof ThreadBackupDifference.Type;

export const ThreadBackupComparison = Schema.Struct({
  ...NamedThread.fields,
  /** Null when this machine does not have the thread. */
  here: Schema.NullOr(
    Schema.Struct({ messages: NonNegativeInt, lastActivityAt: Schema.NullOr(IsoDateTime) }),
  ),
  /** The newest copy of every machine that has one. */
  copies: Schema.Array(ThreadBackupSavedCopy),
  /** Which of them, or which version, `difference` is with. */
  comparedWith: ThreadBackupSavedCopy,
  difference: Schema.NullOr(ThreadBackupDifference),
});
export type ThreadBackupComparison = typeof ThreadBackupComparison.Type;

export const ThreadBackupCompareResult = Schema.Struct({
  comparison: Schema.optionalKey(ThreadBackupComparison),
  /** The saved copy is still being downloaded. The same call again carries on and waits for it. */
  stillDownloading: Schema.optionalKey(TransferProgress),
});
export type ThreadBackupCompareResult = typeof ThreadBackupCompareResult.Type;

export const ThreadBackupSettingsInput = Schema.Struct({
  environmentId: OrchestratorMcpEnvironmentTarget,
  /** Null turns backups off. */
  deviceId: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)).annotateKey({
    advertiseNull: true,
  }),
  recoveryCodeRef: secretRefFromRequest,
  automatic: ThreadBackupSettingsPatch.fields.automatic,
  catchUp: ThreadBackupSettingsPatch.fields.catchUp,
  keepVersions: ThreadBackupSettingsPatch.fields.keepVersions,
  keepDeletedDays: ThreadBackupSettingsPatch.fields.keepDeletedDays,
  /** One thread's own choice. Not together with the machine's settings. */
  thread: Schema.optionalKey(
    Schema.Struct({ threadId: ThreadId, behavior: ThreadBackupBehaviorChoice }),
  ),
  dryRun: Schema.optionalKey(Schema.Boolean),
  recoveryCode: sentSecret,
  approved: approvedConfirmation,
});
export type ThreadBackupSettingsInput = typeof ThreadBackupSettingsInput.Type;
export const ThreadBackupSettingsResult = Schema.Struct({
  settings: ThreadBackupSettings,
  /** When one thread was changed. */
  thread: Schema.optionalKey(ThreadBackupBehaviorHere),
  /** What the change leads to beyond what was asked, in words for the user. */
  effects: Schema.Array(Schema.String),
  confirmation: NeededConfirmation,
  /** Only on a dry run. */
  needsRecoveryCode: Schema.Boolean,
  /** The user has to save it. No tool returns it. */
  madeRecoveryCode: Schema.Boolean,
  /** False for a dry run. */
  changed: Schema.Boolean,
});
export type ThreadBackupSettingsResult = typeof ThreadBackupSettingsResult.Type;

export const ThreadBackupBrowseInput = Schema.Struct({
  environmentId: OrchestratorMcpEnvironmentTarget,
  machineId: Schema.optionalKey(machineId),
  search: ThreadBackupLibraryInput.fields.search,
  cursor: ThreadBackupLibraryInput.fields.cursor,
  limit: ThreadBackupLibraryInput.fields.limit,
});

/** What a `copy` or a `replace` would do to each thread that was asked for. */
export const ThreadBackupExactPreview = Schema.Struct({
  threads: Schema.Array(
    Schema.Struct({
      ...NamedThread.fields,
      version: ThreadBackupVersion,
      here: ThreadBackupHere,
      messagesHere: NonNegativeInt,
    }),
  ),
  /** Subagents and side chats that come along, and threads a fork shows that are missing here. */
  alongside: NonNegativeInt,
});
export type ThreadBackupExactPreview = typeof ThreadBackupExactPreview.Type;

export const ThreadBackupRestoreToolInput = Schema.Struct({
  environmentId: OrchestratorMcpEnvironmentTarget,
  dryRun: Schema.Boolean,
  machineId: Schema.optionalKey(machineId),
  threadIds: Schema.optionalKey(Schema.Array(ThreadId)),
  projectIds: Schema.optionalKey(Schema.Array(Schema.String)),
  versionId: Schema.optionalKey(Schema.String),
  mode: Schema.optionalKey(ThreadBackupRestoreMode),
});
export const ThreadBackupRestoreResult = Schema.Struct({
  /** For `merge`. */
  preview: Schema.optionalKey(HistoryImportPreview),
  /** For `copy` and `replace`. */
  exact: Schema.optionalKey(ThreadBackupExactPreview),
  /** What happens to the thread that is here, in words for the user. */
  effects: Schema.optionalKey(Schema.Array(Schema.String)),
  job: Schema.optionalKey(HistoryTransferJob),
});
export type ThreadBackupRestoreResult = typeof ThreadBackupRestoreResult.Type;

/** Everything that deleting one machine's backups takes away, as it is at this moment. */
export const ThreadBackupDeletePreview = Schema.Struct({
  /** Names this exact state. A delete that carries it is refused once anything in it changed. */
  id: Schema.String,
  machineId: EnvironmentId,
  label: Schema.String,
  device: Schema.String,
  /** Whether these are the backups of the machine that was asked. */
  own: Schema.Boolean,
  threads: NonNegativeInt,
  versions: NonNegativeInt,
  bytes: NonNegativeInt,
  oldestSavedAt: Schema.NullOr(IsoDateTime),
  newestSavedAt: Schema.NullOr(IsoDateTime),
  /** Threads deleted on that machine that can still be restored from here. */
  deletedThreads: NonNegativeInt,
  /**
   * Threads with no other copy in any backup or on the machine that was asked. A subagent or side
   * chat is left out when its thread is listed.
   */
  onlyCopies: Schema.Array(NamedThread),
  onlyCopyCount: NonNegativeInt,
  /** Threads with other copies, none of which is known to have everything these have. */
  unmatched: Schema.Array(NamedThread),
  unmatchedCount: NonNegativeInt,
  /** Other machines whose backups use these files. They send them again at their next backup. */
  reliedOnBy: Schema.Array(Schema.Struct({ label: Schema.String, threads: NonNegativeInt })),
  /** Why it is refused, or null when it can be deleted. */
  refusal: Schema.NullOr(Schema.String),
});
export type ThreadBackupDeletePreview = typeof ThreadBackupDeletePreview.Type;

export const ThreadBackupDeleteInput = Schema.Struct({
  environmentId: OrchestratorMcpEnvironmentTarget,
  machineId,
  dryRun: Schema.Boolean,
  approved: approvedConfirmation,
});
export type ThreadBackupDeleteInput = typeof ThreadBackupDeleteInput.Type;
export const ThreadBackupDeleteResult = Schema.Struct({
  preview: ThreadBackupDeletePreview,
  confirmation: NeededConfirmation,
  deleted: Schema.Boolean,
});

export const StorageDevicesReadInput = Schema.Struct({
  environmentId: OrchestratorMcpEnvironmentTarget,
});
export const StorageDevicesReadResult = Schema.Struct({
  devices: Schema.Array(StorageDeviceSummary),
});

export const StorageDeviceUpdateInput = Schema.Struct({
  environmentId: OrchestratorMcpEnvironmentTarget,
  /** Left out to add one. */
  deviceId: Schema.optionalKey(TrimmedNonEmptyString),
  /** Null removes it. */
  device: Schema.NullOr(
    Schema.Struct({
      label: Schema.optionalKey(StorageDevice.fields.label),
      host: Schema.optionalKey(StorageDevice.fields.host),
      port: Schema.optionalKey(StorageDevice.fields.port),
      username: Schema.optionalKey(StorageDevice.fields.username),
      folder: Schema.optionalKey(StorageDevice.fields.folder),
    }),
  ),
  passwordRef: secretRefFromRequest,
  dryRun: Schema.optionalKey(Schema.Boolean),
  password: sentSecret,
  approved: approvedConfirmation,
});
export type StorageDeviceUpdateInput = typeof StorageDeviceUpdateInput.Type;
export const StorageDeviceUpdateResult = Schema.Struct({
  /** As it is after the change, or null once removed. */
  device: Schema.NullOr(StorageDevice),
  effects: Schema.Array(Schema.String),
  /** It does not let this machine's key in yet, so `passwordRef` is needed. */
  needsPassword: Schema.Boolean,
  confirmation: NeededConfirmation,
  /** False for a dry run. */
  changed: Schema.Boolean,
});
export type StorageDeviceUpdateResult = typeof StorageDeviceUpdateResult.Type;

/** On one line, so that a path cannot pass for another line of what a device answers. */
const DevicePath = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(4096),
  Schema.isPattern(/^[^\u0000-\u001f\u007f]+$/),
);
const deviceId = TrimmedNonEmptyString.annotate({
  description: "A device's `id` from `t3_storage_devices_read`.",
});
const StorageFileType = Schema.Literals(["file", "folder", "link", "other"]);

export const StorageFilesListInput = Schema.Struct({
  deviceId,
  path: Schema.optionalKey(
    DevicePath.annotate({
      description:
        "Absolute, or within the login's home folder, which is the default. Shared folders of a Synology NAS are under `/volume1`.",
    }),
  ),
  query: Schema.optionalKey(
    DevicePath.annotate({
      description:
        "Searches everything under `path` by name: part of one, or a pattern like `*.html`.",
    }),
  ),
});
export const StorageFilesListResult = Schema.Struct({
  /** The folder's full path. Names are within it. */
  path: Schema.String,
  entries: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      type: StorageFileType,
      /** Null for a folder. */
      bytes: Schema.NullOr(NonNegativeInt),
      modifiedAt: IsoDateTime,
    }),
  ),
  /** How many were left out. */
  more: NonNegativeInt,
  freeBytes: Schema.NullOr(NonNegativeInt),
});
export type StorageFilesListResult = typeof StorageFilesListResult.Type;

export const StorageFilesCopyInput = Schema.Struct({
  environmentId: OrchestratorMcpEnvironmentTarget,
  deviceId,
  to: Schema.Literals(["device", "here"]),
  localPath: DevicePath.annotate({ description: "Absolute, on the machine." }),
  devicePath: DevicePath.annotate({
    description: "Absolute, or within the login's home folder.",
  }),
  replace: Schema.optionalKey(
    Schema.Boolean.annotate({
      description: "Lets it overwrite a file. Folders are never overwritten.",
    }),
  ),
});
export const StorageFilesCopyResult = Schema.Struct({
  /** Where the copy is. */
  path: Schema.String,
  type: StorageFileType,
});
export type StorageFilesCopyResult = typeof StorageFilesCopyResult.Type;

export const StorageFilesMoveInput = Schema.Struct({
  deviceId,
  from: DevicePath,
  to: DevicePath,
});
export const StorageFilesMoveResult = Schema.Struct({ path: Schema.String });

export const StorageFilesDeleteInput = Schema.Struct({
  deviceId,
  paths: Schema.Array(DevicePath).check(Schema.isMinLength(1), Schema.isMaxLength(50)),
});
export const StorageFilesDeleteResult = Schema.Struct({ deleted: Schema.Array(Schema.String) });
