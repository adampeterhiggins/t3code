// oxlint-disable effecttsgo/node-builtin-import -- staged files are written and read as streams
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";

import { EnvironmentId, EventId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  type HistoryImportPreview,
  HistoryTransferError,
  HistoryTransferJob,
} from "@t3tools/contracts/historyTransfer";
import {
  type OrchestrationV2AppThread,
  OrchestrationV2AppThreadJson,
  type ThreadBackupBehavior,
} from "@t3tools/contracts/orchestrationV2";
import {
  type StorageDevice,
  type StorageDeviceAddInput,
  StorageDeviceError,
  type StorageDeviceRemoveResult,
  type StorageDeviceSummary,
} from "@t3tools/contracts/storageDevice";
import {
  THREAD_BACKUP_OVERDUE_DAYS,
  type ThreadBackupDetail,
  ThreadBackupError,
  ThreadBackupJob,
  type ThreadBackupLibrary,
  type ThreadBackupLibraryInput,
  type ThreadBackupPreviewInput,
  type ThreadBackupRestoreInput,
  type ThreadBackupSettings,
  type ThreadBackupSettingsPatch,
  type ThreadBackupSetUpInput,
  type ThreadBackupSetUpResult,
  type ThreadBackupStartInput,
  type ThreadBackupStatus,
} from "@t3tools/contracts/threadBackup";
import {
  THREAD_BACKUP_LISTED_THREADS,
  type ThreadBackupBehaviorHere,
  type ThreadBackupBehind,
  type ThreadBackupCompareInput,
  type ThreadBackupCompareResult,
  type ThreadBackupComparison,
  type ThreadBackupDeletePreview,
  type ThreadBackupExactPreview,
} from "@t3tools/contracts/threadBackupTools";
import type { TransferProgress } from "@t3tools/contracts/transferProgress";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import {
  closeThreadSelection,
  quoteIdentifier,
  readOnlyDatabaseUri,
  readRowChunks,
  readRows,
  tableColumns,
} from "../historyTransfer/archiveDatabase.ts";
import { readThreadHere, runStatements, type Statement } from "../historyTransfer/catchUp.ts";
import { ARCHIVE_ATTACHMENTS, ARCHIVE_DATABASE } from "../historyTransfer/HistoryExporter.ts";
import * as HistoryImporter from "../historyTransfer/HistoryImporter.ts";
import * as HistoryTransfer from "../historyTransfer/HistoryTransfer.ts";
import { requireFreeSpace } from "../historyTransfer/historySource.ts";
import { makeMapPath } from "../historyTransfer/homePaths.ts";
import { matchProject, type TargetProject } from "../historyTransfer/projectMatching.ts";
import { THREADS_TABLE } from "../historyTransfer/tables.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import { makeStepRetention } from "../orchestration-v2/StepRetention.ts";
import * as ThreadCommandExecutor from "../orchestration-v2/ThreadCommandExecutor.ts";
import { BUILD_MIGRATION_HEAD } from "../persistence/Migrations.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as RepositoryIdentityResolver from "../project/RepositoryIdentityResolver.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as StorageDevices from "../storageDevices/StorageDevices.ts";
import { type BackupStore, makeBackupStore } from "./BackupStore.ts";
import { compareCopies } from "./compareCopies.ts";
import { describeDeletion } from "./deletePreview.ts";
import {
  BACKUP_FORMAT_VERSION,
  isLive,
  type MachineManifest,
  ManifestJson,
  pruned,
  reliedOnMarks,
  type SavedVersion,
  totalBytes,
  versionBytes,
} from "./manifest.ts";
import {
  deriveVaultKeys,
  makeRecoveryCode,
  parseRecoveryCode,
  type VaultKeys,
} from "./recoveryCode.ts";
import { addRecoveryCodes, readRecoveryCodes } from "./recoveryCodes.ts";
import {
  backupChoice,
  backupDecider,
  type Candidate,
  candidates,
  compareWithHere,
  copiesOf,
  coveringVersion,
  indexRow,
  isChild,
  planCatchUp,
  planRestore,
  restoreBatches,
  type RestorePlan,
  type ThreadRow,
  type ThreadsHere,
  whyNotBehind,
  withChildren,
} from "./restorePlan.ts";
import { readThreadRows, saveThreads, SCAN_MARKS_FROM } from "./saveThreads.ts";
import { openSealedFile } from "./sealedFile.ts";
import {
  buildRestoreArchive,
  copyAsNewThreads,
  EMPTY_MARK,
  readMarks,
  type ThreadMark,
} from "./threadFiles.ts";
import { asStep, CurrentMonitor, watched } from "./transferMonitor.ts";

/** What a restore unpacks at once. */
const RESTORE_BATCH_BYTES = 128 * 1024 * 1024;
const RESTORE_BATCH_THREADS = 300;
const LIBRARY_PAGE = 50;
const LISTED_THREADS = THREAD_BACKUP_LISTED_THREADS;
const RESTORE_HEADROOM = 1.5;

const CHECK_EVERY = "15 minutes";
/** Startup and the first messages come first. */
const FIRST_CHECK = "5 minutes";
const DUE_HOURS = 24;
/** From here on a backup no longer waits for agents to be idle. */
const LATE_HOURS = 30;
const RETRY_MINUTES = 60;
const PROGRESS_INTERVAL = "250 millis";
/** How long one question about two copies waits for their download. */
export const ComparisonWait = Context.Reference<Duration.Input>("t3/threadBackups/ComparisonWait", {
  defaultValue: () => "30 seconds",
});
/** How long an answer nobody waited for is kept. */
const COMPARISON_KEPT = "10 minutes";

const WORKING = "('preparing', 'queued', 'starting', 'running', 'waiting')";
const RUNS = "orchestration_v2_projection_runs";

/** The tables a thread's cleared steps are put back into. Nothing else left with them. */
const STEP_TABLES = ["orchestration_v2_projection_nodes", "orchestration_v2_projection_turn_items"];

/** What each part of a restore counts, added up over all of them. */
const COUNTED = [
  "threadsDone",
  "attachmentsCopied",
  "updatedThreads",
  "updatedGroups",
  "caughtUpThreads",
  "behindThreadCount",
  "projectsCreated",
  "scheduledTasks",
  "scheduledTasksSkipped",
  "failedThreadCount",
] as const;

const isThreadBackupError = Schema.is(ThreadBackupError);
const isHistoryTransferError = Schema.is(HistoryTransferError);
const decodeThread = Schema.decodeUnknownOption(
  Schema.fromJsonString(OrchestrationV2AppThreadJson),
);
const decodeManifest = Schema.decodeUnknownOption(ManifestJson);
const encodeManifest = Schema.encodeEffect(ManifestJson);

/** What is remembered between restarts. Everything else is on the device. */
const State = Schema.Struct({
  deviceId: Schema.NullOr(Schema.String),
  vaultId: Schema.NullOr(Schema.String),
  startedAt: Schema.NullOr(Schema.String),
  lastBackupAt: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String),
  behindThreads: Schema.Int,
  /** The copies an import found carried on in both places, by thread; see `copiesOf`. */
  leftAlone: Schema.Record(Schema.String, Schema.String).pipe(
    Schema.withDecodingDefault(Effect.succeed({})),
  ),
  /** What the device keeps for this machine, so telling it does not take reading the manifests. */
  threads: Schema.Int,
  storedThreads: Schema.Int,
  bytes: Schema.Int,
  /** What someone asked for and has not ended, so a restart in between does not go unsaid. */
  unfinished: Schema.optionalKey(
    Schema.Struct({
      job: Schema.optionalKey(ThreadBackupJob),
      transfer: Schema.optionalKey(HistoryTransferJob),
    }),
  ),
});
type State = typeof State.Type;
const decodeState = Schema.decodeUnknownOption(Schema.fromJsonString(State));
const encodeState = Schema.encodeSync(Schema.fromJsonString(State));
const EMPTY_STATE: State = {
  deviceId: null,
  vaultId: null,
  startedAt: null,
  lastBackupAt: null,
  error: null,
  behindThreads: 0,
  leftAlone: {},
  threads: 0,
  storedThreads: 0,
  bytes: 0,
};

const failure = (reason: ThreadBackupError["reason"], detail: string, cause?: unknown) =>
  new ThreadBackupError({ reason, detail, ...(cause === undefined ? {} : { cause }) });

const toBackupError = (detail: string) => (cause: unknown) =>
  isThreadBackupError(cause)
    ? cause
    : isHistoryTransferError(cause)
      ? failure(cause.reason === "disk-space" ? "disk-space" : "failed", cause.detail, cause)
      : failure("failed", detail, cause);

const errorText = (cause: unknown) =>
  toBackupError("The backup stopped because of a problem. The server log says why.")(cause).detail;

/** What a job that lost the device leaves behind, and what to do about it. */
const LEFT_BY_JOB: Record<ThreadBackupJob["kind"], string> = {
  backup: "What was saved before is still there. The next backup sends only what is missing.",
  store: "The threads are still on this machine. Move them again once the device can be reached.",
  "bring-back":
    "The threads are still on the storage device. Move them again once it can be reached.",
};

/** How a job that was running when T3 Code stopped is shown after. */
const cutShort = <J extends { readonly kind: string; readonly progress?: TransferProgress }>(
  job: J,
  left: string,
  finishedAt: string,
) => {
  const { progress: _, ...rest } = job;
  return {
    ...rest,
    status: "failed" as const,
    error: `T3 Code was closed or restarted before this was done. ${left}`,
    finishedAt,
  };
};

const toTransferError = (cause: unknown) =>
  isHistoryTransferError(cause)
    ? cause
    : new HistoryTransferError({
        reason: "failed",
        detail: isThreadBackupError(cause)
          ? cause.detail
          : "It stopped because of a problem. The server log says why.",
        cause,
      });

type Manifests = ReadonlyMap<EnvironmentId, MachineManifest>;

const off = failure(
  "off",
  "Thread backups are off. Choose a storage device for them in Settings first.",
);

interface Connection {
  readonly device: StorageDevice;
  readonly store: BackupStore;
  readonly keys: VaultKeys;
}

export interface ThreadBackupSettingsPlan {
  readonly settings: ThreadBackupSettings;
  /** In words for the user. */
  readonly effects: ReadonlyArray<string>;
  /** What the user loses or leaves unprotected, as a question. Null when it is neither. */
  readonly question: string | null;
  /** The device has backups no code on this machine opens. */
  readonly needsCode: boolean;
}

/**
 * Keeps copies of this machine's threads on a storage device, and moves threads there and back. The
 * device holds each thread once: a machine does not send what another has already saved.
 */
/** What is left of a thread once it is deleted on this machine, as far as the device shows. */
export interface ThreadCopies {
  /** Null while backups are off, when nothing could be looked at. */
  readonly device: string | null;
  /** The newest version this machine keeps there, and whether it has the thread's latest messages. */
  readonly backup: { readonly savedAt: string; readonly isComplete: boolean } | null;
  readonly keepDeletedDays: number;
  /** Other machines that had the thread at their last backup. */
  readonly machines: ReadonlyArray<string>;
}

export class ThreadBackups extends Context.Service<
  ThreadBackups,
  {
    readonly status: Effect.Effect<ThreadBackupStatus>;
    /** The current status, then each change. */
    readonly changes: Stream.Stream<ThreadBackupStatus>;
    readonly settings: Effect.Effect<ThreadBackupSettings, ThreadBackupError>;
    readonly setUp: (
      input: ThreadBackupSetUpInput,
    ) => Effect.Effect<ThreadBackupSetUpResult, ThreadBackupError>;
    readonly recoveryCode: Effect.Effect<string, ThreadBackupError>;
    readonly start: (
      input: ThreadBackupStartInput,
    ) => Effect.Effect<ThreadBackupJob, ThreadBackupError>;
    readonly cancel: Effect.Effect<void>;
    readonly library: (
      input: ThreadBackupLibraryInput,
    ) => Effect.Effect<ThreadBackupLibrary, ThreadBackupError>;
    readonly thread: (
      threadId: ThreadId,
      refresh: boolean,
    ) => Effect.Effect<ThreadBackupDetail, ThreadBackupError>;
    /** Whether a thread here is backed up, or would be with `own` as its own choice. */
    readonly behavior: (
      threadId: ThreadId,
      own?: ThreadBackupBehavior | null,
    ) => Effect.Effect<ThreadBackupBehaviorHere, ThreadBackupError>;
    /** Reads the device for what is left of a thread once it is deleted here. */
    readonly copies: (threadId: ThreadId) => Effect.Effect<ThreadCopies, ThreadBackupError>;
    readonly previewRestore: (
      input: ThreadBackupPreviewInput,
    ) => Effect.Effect<HistoryImportPreview, ThreadBackupError>;
    /** What a `copy` or a `replace` of these would do. Fails as the restore would. */
    readonly previewExact: (
      input: ThreadBackupRestoreInput,
    ) => Effect.Effect<ThreadBackupExactPreview, ThreadBackupError>;
    readonly restore: (
      input: ThreadBackupRestoreInput,
    ) => Effect.Effect<HistoryTransferJob, ThreadBackupError | HistoryTransferError>;
    /** The running or last restore or catch-up, unless something else was imported since. */
    readonly transfer: Effect.Effect<HistoryTransferJob | null>;
    /** What `catchUp` would do, thread by thread. */
    readonly behind: (
      threadIds?: ReadonlyArray<ThreadId>,
    ) => Effect.Effect<ThreadBackupBehind, ThreadBackupError>;
    /**
     * Brings threads here up to date with what other machines did to them. Asked for threads by
     * name, it fails when none of them is behind.
     */
    readonly catchUp: (
      threadIds?: ReadonlyArray<ThreadId>,
    ) => Effect.Effect<HistoryTransferJob, ThreadBackupError | HistoryTransferError>;
    /**
     * Two copies of a thread side by side. A saved copy has to be downloaded first. When that takes
     * longer than a caller should wait it goes on, and the same question again waits for it.
     */
    readonly compare: (
      input: Omit<ThreadBackupCompareInput, "environmentId">,
    ) => Effect.Effect<ThreadBackupCompareResult, ThreadBackupError>;
    /** Moves threads to the device, which keeps everything and this machine the conversation. */
    readonly storeThreads: (
      threadIds: ReadonlyArray<ThreadId>,
    ) => Effect.Effect<ThreadBackupJob, ThreadBackupError>;
    readonly bringBackThreads: (
      threadIds: ReadonlyArray<ThreadId>,
    ) => Effect.Effect<ThreadBackupJob, ThreadBackupError>;
    readonly previewDelete: (
      environmentId: EnvironmentId,
    ) => Effect.Effect<ThreadBackupDeletePreview, ThreadBackupError>;
    /**
     * Deletes one machine's backups. With `previewId` only while they are exactly what that
     * preview showed, and never when it refused.
     */
    readonly deleteMachine: (
      environmentId: EnvironmentId,
      previewId?: string,
    ) => Effect.Effect<void, ThreadBackupError>;
    /** What a change of settings leads to. Changes nothing. */
    readonly planSettings: (
      input: ThreadBackupSettingsPatch,
    ) => Effect.Effect<ThreadBackupSettingsPlan, ThreadBackupError>;
    /** Changes what was planned. `deviceId` is set up first, with its recovery code if given. */
    readonly changeSettings: (
      input: ThreadBackupSettingsPatch & Pick<ThreadBackupSetUpInput, "recoveryCode">,
    ) => Effect.Effect<
      { readonly settings: ThreadBackupSettings; readonly madeRecoveryCode: boolean },
      ThreadBackupError
    >;
    /** How many threads of this machine live on a device and not here. */
    readonly storedOn: (deviceId: string) => Effect.Effect<number, ThreadBackupError>;
    /**
     * Changes a device's name or place. Refused when threads or backups of this machine are on it
     * and not at the new place.
     */
    readonly changeDevice: (
      id: string,
      fields: Partial<StorageDeviceAddInput>,
      hostKey?: string,
    ) => Effect.Effect<StorageDeviceSummary, StorageDeviceError>;
    /** Forgets a device and leaves what is on it. Refused while threads of this machine live there. */
    readonly removeDevice: (
      id: string,
    ) => Effect.Effect<StorageDeviceRemoveResult, StorageDeviceError>;
    /** Backs up when it is time to. Run every few minutes. */
    readonly runDue: Effect.Effect<void>;
  }
>()("t3/threadBackups/ThreadBackups") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const config = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const random = yield* SecureRandom.SecureRandom;
  const devices = yield* StorageDevices.StorageDevices;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const serverEnvironment = yield* ServerEnvironment.ServerEnvironment;
  const projects = yield* ProjectService.ProjectService;
  const eventSink = yield* EventSink.EventSinkV2;
  const threadCommands = yield* ThreadCommandExecutor.ThreadCommandExecutor;
  const importer = yield* HistoryImporter.HistoryImporter;
  const transfers = yield* HistoryTransfer.HistoryTransfer;
  const environmentId = yield* serverEnvironment.getEnvironmentId;
  const layerScope: Scope.Scope = yield* Effect.scope;
  const services = yield* Effect.context<
    | FileSystem.FileSystem
    | Path.Path
    | SecureRandom.SecureRandom
    | ServerConfig.ServerConfig
    | ServerSettings.ServerSettingsService
    | ServerEnvironment.ServerEnvironment
    | RepositoryIdentityResolver.RepositoryIdentityResolver
    | StorageDevices.StorageDevices
    | ServerSecretStore.ServerSecretStore
  >();
  const steps = makeStepRetention(sql);

  const folder = path.join(config.stateDir, "thread-backups");
  const stateFile = path.join(folder, "state.json");
  const uuid = random.uuidV4().pipe(Effect.orDie);

  const state = yield* SubscriptionRef.make<State>(
    Option.getOrElse(
      decodeState(yield* fs.readFileString(stateFile).pipe(Effect.orElseSucceed(() => ""))),
      () => EMPTY_STATE,
    ),
  );
  const { unfinished = {} } = yield* SubscriptionRef.get(state);
  const startedUpAt = DateTime.formatIso(yield* DateTime.now);
  const job = yield* SubscriptionRef.make<ThreadBackupJob | null>(
    unfinished.job === undefined
      ? null
      : cutShort(unfinished.job, LEFT_BY_JOB[unfinished.job.kind], startedUpAt),
  );
  const cutShortTransfer =
    unfinished.transfer === undefined
      ? null
      : cutShort(
          unfinished.transfer,
          "Threads it had added or updated by then stay, and no thread is half done. Run it again.",
          startedUpAt,
        );
  /** What the device held when it was last read. */
  const seen = yield* Ref.make<Manifests | null>(null);
  const running = yield* Ref.make<Fiber.Fiber<void> | null>(null);
  const starting = yield* Semaphore.make(1);
  /** One thing at a time reads and changes the device's copy of this machine's threads. */
  const deviceLock = yield* Semaphore.make(1);

  const updateState = (change: Partial<State>) =>
    SubscriptionRef.updateAndGet(state, (current) => ({ ...current, ...change })).pipe(
      Effect.flatMap((next) =>
        fs
          .makeDirectory(folder, { recursive: true, mode: 0o700 })
          .pipe(
            Effect.andThen(
              writeFileStringAtomically({ filePath: stateFile, contents: encodeState(next) }),
            ),
          ),
      ),
      Effect.provide(services),
      Effect.ignore({ log: true }),
    );

  const updateUnfinished = (change: {
    readonly [K in keyof NonNullable<State["unfinished"]>]:
      | NonNullable<State["unfinished"]>[K]
      | null;
  }) =>
    Effect.flatMap(SubscriptionRef.get(state), (current) => {
      const next = Object.fromEntries(
        Object.entries({ ...current.unfinished, ...change }).filter(([, value]) => value !== null),
      ) as NonNullable<State["unfinished"]>;
      return updateState({ unfinished: next });
    });
  if (Object.keys(unfinished).length > 0) yield* updateState({ unfinished: {} });

  const settings = serverSettings.getSettings.pipe(
    Effect.map((all) => all.threadBackups),
    Effect.mapError(toBackupError("This machine's settings could not be read.")),
  );

  const codesHere = readRecoveryCodes().pipe(
    Effect.provide(services),
    Effect.mapError(toBackupError("This machine could not read its recovery code.")),
  );

  const scopedWorkDir = Effect.acquireRelease(
    Effect.gen(function* () {
      const directory = path.join(folder, `work-${yield* uuid}`);
      yield* fs.makeDirectory(directory, { recursive: true, mode: 0o700 });
      return directory;
    }).pipe(Effect.mapError(toBackupError("Could not create a temporary folder."))),
    (directory) => fs.remove(directory, { recursive: true, force: true }).pipe(Effect.ignore),
  );

  const local = <A>(attempt: () => Promise<A>) =>
    Effect.tryPromise({
      try: attempt,
      catch: toBackupError("This machine could not prepare the backup's files."),
    });

  /** Reads on a worker, so a backup never holds up the server's own queries. */
  const withReader = Effect.provide(
    NodeSqliteClient.layer({ filename: config.dbPath, readonly: true, writerWorker: true }),
    { local: true },
  );
  const rowsHere = readThreadRows.pipe(
    withReader,
    Effect.mapError(toBackupError("This machine's threads could not be read.")),
  );

  /** The threads here, and how far each of `threadIds` went, or each saved one. */
  const threadsHere = Effect.fn("ThreadBackups.threadsHere")(
    function* (manifests: Manifests, ids?: Iterable<string>) {
      const reader = yield* SqlClient.SqlClient;
      const rows = yield* readThreadRows;
      const own = manifests.get(environmentId)?.threads ?? {};
      const marks = new Map<string, ThreadMark>();
      const unread: Array<string> = [];
      for (const id of ids ??
        new Set([...manifests.values()].flatMap((m) => Object.keys(m.threads)))) {
        const row = rows.get(id);
        if (row === undefined || row.deleted) continue;
        const entry = own[id];
        const version =
          entry?.updatedAt === row.updatedAt ? coveringVersion(manifests, id, entry) : undefined;
        if (version === undefined) unread.push(id);
        else marks.set(id, version);
      }
      if (unread.length >= SCAN_MARKS_FROM) {
        const all = yield* readMarks(reader);
        for (const id of unread) marks.set(id, all.get(id) ?? EMPTY_MARK);
      } else {
        for (const id of unread) {
          marks.set(id, (yield* readMarks(reader, id)).get(id) ?? EMPTY_MARK);
        }
      }
      return { rows, marks } satisfies ThreadsHere;
    },
    withReader,
    Effect.mapError(toBackupError("This machine's threads could not be read.")),
  );

  const findDevice = Effect.fnUntraced(function* (deviceId: string) {
    const found = (yield* devices.all).find(({ device }) => device.id === deviceId);
    if (found === undefined) {
      return yield* failure(
        "device",
        "The storage device these backups are on is no longer among this machine's storage devices. Add it again in Settings → Connections.",
      );
    }
    return found.device;
  });

  const connect = Effect.fn("ThreadBackups.connect")(function* (wanted?: string) {
    const deviceId = wanted ?? (yield* settings).deviceId;
    if (deviceId === null) {
      return yield* off;
    }
    const device = yield* findDevice(deviceId);
    const store = yield* makeBackupStore(device, environmentId).pipe(Effect.provide(services));
    const vault = yield* store.readVault;
    if (vault === null) {
      return yield* failure(
        "device",
        "There are no thread backups on the storage device anymore. Check that its disk is connected, or choose the device again in Settings to start new ones.",
      );
    }
    const code = (yield* codesHere)[vault.vaultId];
    if (code === undefined) {
      return yield* failure(
        "needs-code",
        "Enter the recovery code of the backups on the storage device.",
      );
    }
    return { device, store, keys: deriveVaultKeys(code, vault.vaultId) } satisfies Connection;
  });

  const manifestFile = (id: string) => path.join(folder, "manifests", `${id}.json`);

  /** Remembers what the device holds, so details are at hand while it is away. */
  const remember = Effect.fn("ThreadBackups.remember")(
    function* (manifests: Manifests) {
      yield* Ref.set(seen, manifests);
      const own = manifests.get(environmentId);
      const live = Object.values(own?.threads ?? {}).filter(
        (entry) => isLive(entry) && !isChild(entry),
      );
      yield* updateState({
        threads: live.length,
        storedThreads: live.filter((entry) => entry.stored).length,
        bytes: own === undefined ? 0 : totalBytes(own),
      });
      yield* fs.remove(path.dirname(manifestFile("")), { recursive: true, force: true });
      yield* fs.makeDirectory(path.dirname(manifestFile("")), { recursive: true, mode: 0o700 });
      for (const [id, manifest] of manifests) {
        yield* fs.writeFileString(manifestFile(id), yield* encodeManifest(manifest), {
          mode: 0o600,
        });
      }
    },
    Effect.ignore({ log: true }),
  );

  const remembered = Effect.gen(function* () {
    const held = yield* Ref.get(seen);
    if (held !== null) return held;
    const names = yield* fs
      .readDirectory(path.dirname(manifestFile("")))
      .pipe(Effect.orElseSucceed((): Array<string> => []));
    const manifests = new Map<EnvironmentId, MachineManifest>();
    for (const name of names) {
      const manifest = decodeManifest(
        yield* fs
          .readFileString(path.join(path.dirname(manifestFile("")), name))
          .pipe(Effect.orElseSucceed(() => "")),
      );
      if (Option.isSome(manifest)) manifests.set(manifest.value.environmentId, manifest.value);
    }
    yield* Ref.set(seen, manifests);
    return manifests;
  });

  const look = (connection: Connection) =>
    Effect.scoped(
      Effect.gen(function* () {
        const read = yield* connection.store.readManifests(connection.keys, yield* scopedWorkDir);
        yield* remember(read.manifests);
        return read.manifests;
      }),
    );

  const status = Effect.gen(function* () {
    const current = yield* SubscriptionRef.get(state);
    const { deviceId, automatic } = yield* settings.pipe(
      Effect.orElseSucceed(() => ({ deviceId: null, automatic: false })),
    );
    const nothing = {
      state: "off",
      device: null,
      lastBackupAt: null,
      overdue: false,
      threads: 0,
      bytes: 0,
      storedThreads: 0,
      behindThreads: 0,
      error: null,
      job: yield* SubscriptionRef.get(job),
    } satisfies ThreadBackupStatus;
    if (deviceId === null) return nothing;
    const device = (yield* devices.all).find((candidate) => candidate.device.id === deviceId);
    // Chosen, but not set up by this service, such as on settings copied from elsewhere.
    const known = current.deviceId === deviceId;
    const codes = yield* codesHere.pipe(Effect.orElseSucceed((): Record<string, string> => ({})));
    const since = known ? (current.lastBackupAt ?? current.startedAt) : null;
    const late = DateTime.formatIso(
      DateTime.subtract(yield* DateTime.now, { days: THREAD_BACKUP_OVERDUE_DAYS }),
    );
    return {
      ...nothing,
      state:
        device === undefined
          ? "device-missing"
          : known && current.vaultId !== null && codes[current.vaultId] !== undefined
            ? "ready"
            : "needs-code",
      device: { id: deviceId, label: device?.device.label ?? "" },
      lastBackupAt: known ? current.lastBackupAt : null,
      overdue: automatic && since !== null && since < late,
      threads: current.threads,
      bytes: current.bytes,
      storedThreads: current.storedThreads,
      behindThreads: current.behindThreads,
      error: known ? current.error : null,
    } satisfies ThreadBackupStatus;
  }).pipe(Effect.withSpan("ThreadBackups.status"));

  const updateJob = (change: Partial<ThreadBackupJob>) =>
    SubscriptionRef.update(job, (current) => (current === null ? null : { ...current, ...change }));

  const startJob = Effect.fn("ThreadBackups.startJob")(function* (
    kind: ThreadBackupJob["kind"],
    work: Effect.Effect<void, ThreadBackupError>,
    /** The daily backup runs again by itself. */
    isAskedFor = true,
  ) {
    const previous = yield* SubscriptionRef.get(job);
    if (previous?.status === "running") {
      return yield* failure(
        "busy",
        previous.kind === "backup"
          ? "A backup is already running. Wait for it, or stop it first."
          : "Threads are already being moved. Wait for that to finish.",
      );
    }
    const started: ThreadBackupJob = {
      id: yield* uuid,
      kind,
      status: "running",
      phase: "preparing",
      threadsDone: 0,
      threadsTotal: 0,
      bytesSent: 0,
      error: null,
      startedAt: DateTime.formatIso(yield* DateTime.now),
      finishedAt: null,
    };
    yield* SubscriptionRef.set(job, started);
    if (isAskedFor) yield* updateUnfinished({ job: started });
    const fiber = yield* deviceLock
      .withPermit(
        watched({ publish: (progress) => updateJob({ progress }), isContacted: false }, work),
      )
      .pipe(
        Effect.mapError((error) =>
          error.reason === "device"
            ? failure("device", `${error.detail} ${LEFT_BY_JOB[kind]}`, error)
            : error,
        ),
        Effect.onExit((exit) =>
          Effect.gen(function* () {
            const finishedAt = DateTime.formatIso(yield* DateTime.now);
            // `cancel` takes the fiber first. With it still there, T3 Code is closing.
            const isClosing =
              Exit.isFailure(exit) &&
              Cause.hasInterrupts(exit.cause) &&
              (yield* Ref.get(running)) !== null;
            if (isAskedFor && !isClosing) yield* updateUnfinished({ job: null });
            if (Exit.isSuccess(exit)) return yield* updateJob({ status: "completed", finishedAt });
            if (Cause.hasInterrupts(exit.cause)) {
              return yield* updateJob({ status: "cancelled", finishedAt });
            }
            const error = toBackupError(
              "It stopped because of a problem. The server log says why.",
            )(Cause.squash(exit.cause));
            yield* Effect.logWarning("thread backup work failed", { kind, cause: exit.cause });
            yield* updateJob({ status: "failed", error: error.detail, finishedAt });
          }),
        ),
        Effect.ignoreCause,
        Effect.forkIn(layerScope),
      );
    yield* Ref.set(running, fiber);
    return started;
  }, starting.withPermit);

  const save = Effect.fn("ThreadBackups.save")(
    function* (
      { store, keys }: Connection,
      input: Pick<Parameters<typeof saveThreads>[0], "wanted" | "storing" | "prune">,
    ) {
      return yield* saveThreads({
        ...input,
        environmentId,
        store,
        keys,
        workDir: yield* scopedWorkDir,
        onProgress: updateJob,
        onCommitted: remember,
      });
    },
    Effect.scoped,
    withReader,
    Effect.provide(services),
    Effect.mapError(
      toBackupError(
        "The backup stopped because of a problem. The last finished one is still there.",
      ),
    ),
  );

  const attachmentsHere = fs.readDirectory(config.attachmentsDir).pipe(
    Effect.orElseSucceed((): Array<string> => []),
    Effect.map((names) => new Set(names)),
  );
  const attachmentsToFetch = (
    chosen: ReadonlyArray<Pick<Candidate, "version">>,
    here: ReadonlySet<string>,
  ) =>
    [...new Set(chosen.flatMap(({ version }) => version.attachments))].filter(
      (name) => !here.has(name) && path.basename(name) === name,
    );
  /** What is fetched for these, with its sizes. */
  const filesToFetch = (
    from: MachineManifest,
    chosen: ReadonlyArray<Pick<Candidate, "version">>,
    attachments: ReadonlyArray<string>,
  ) =>
    new Map(
      [
        ...chosen.flatMap(({ version }) => [version.head, version.content]),
        ...attachments.flatMap((name) => from.attachments[name] ?? []),
      ].map(({ name, bytes }) => [name, bytes]),
    );
  const bytesOf = (files: ReadonlyMap<string, number>) =>
    [...files.values()].reduce((total, bytes) => total + bytes, 0);

  /** Fetches threads from one machine's folder and writes them as a folder an import reads. */
  const fetchArchive = Effect.fn("ThreadBackups.fetchArchive")(
    function* (
      { store, keys }: Connection,
      from: MachineManifest,
      chosen: ReadonlyArray<Pick<Candidate, "threadId" | "version">>,
      workDir: string,
      options: {
        readonly tasks: boolean;
        readonly attachments: boolean;
        /** Where this part is in all that gets downloaded. */
        readonly part?: { readonly done: number; readonly total: number };
      },
    ) {
      const newer = chosen.find(({ version }) => version.schemaVersion > BUILD_MIGRATION_HEAD);
      if (newer !== undefined) {
        return yield* failure(
          "newer-format",
          "Some of these threads were saved by a newer T3 Code. Update T3 Code here, then try again.",
        );
      }
      const archive = path.join(workDir, `archive-${yield* uuid}`);
      const sealed = path.join(workDir, `sealed-${yield* uuid}`);
      yield* local(async () => {
        await NodeFSP.mkdir(path.join(archive, ARCHIVE_ATTACHMENTS), { recursive: true });
        await NodeFSP.mkdir(sealed);
      });
      const attachments = options.attachments
        ? attachmentsToFetch(chosen, yield* attachmentsHere)
        : [];
      const files = filesToFetch(from, chosen, attachments);
      const monitor = yield* CurrentMonitor;
      yield* monitor.step("downloading", options.part ?? { done: 0, total: bytesOf(files) });
      yield* store.getObjects(from.environmentId, [...files.keys()], sealed);
      yield* Effect.forEach(
        attachments,
        (name) => {
          const saved = from.attachments[name];
          if (saved === undefined) return Effect.void;
          return Effect.tryPromise({
            try: async () => {
              const out = await NodeFSP.open(
                path.join(archive, ARCHIVE_ATTACHMENTS, name),
                "wx",
                0o600,
              );
              try {
                const file = path.join(sealed, saved.name);
                for await (const part of openSealedFile(file, keys.files, saved.name)) {
                  await out.writeFile(part);
                }
              } finally {
                await out.close();
              }
            },
            catch: store.unreadable,
          });
        },
        { concurrency: 4, discard: true },
      );
      yield* buildRestoreArchive({
        folder: archive,
        from,
        archiveId: yield* uuid,
        threads: chosen.map(({ threadId, version }) => ({
          threadId,
          schemaVersion: version.schemaVersion,
          parts: async function* () {
            for (const { name } of [version.head, version.content]) {
              yield* openSealedFile(path.join(sealed, name), keys.files, name);
            }
          },
        })),
        scheduledTasks: options.tasks ? from.scheduledTasks : [],
        damaged: store.unreadable,
      }).pipe(Effect.provide(services));
      yield* fs.remove(sealed, { recursive: true, force: true });
      return archive;
    },
    Effect.mapError(toBackupError("The saved threads could not be prepared here.")),
  );

  /** Project and worktree folders follow when the other machine's home folder has another name. */
  const mapHomeFrom = (from: MachineManifest) => {
    const to = NodeOS.homedir();
    return from.home === to || from.home === "" ? {} : { mapHome: { from: from.home, to } };
  };

  /**
   * Imports threads a bounded part at a time, so a machine needs room for what it restores and not
   * for a second copy of it. Each part goes through the same import as a folder would.
   */
  const importCandidates = Effect.fn("ThreadBackups.importCandidates")(function* (
    connection: Connection,
    plan: RestorePlan,
    options: {
      readonly tasks?: boolean;
      readonly replace?: HistoryImporter.HistoryImportOptions["replace"];
      /** Restored as new threads beside the ones here. */
      readonly copies?: ReadonlySet<string>;
    },
    onProgress: (progress: HistoryImporter.HistoryImportProgress) => Effect.Effect<void>,
  ) {
    const chosen = [...plan.behind, ...plan.replaced, ...plan.fresh];
    yield* requireFreeSpace(
      config.stateDir,
      chosen.reduce((total, { version }) => total + version.rawBytes, 0) * RESTORE_HEADROOM +
        2 * RESTORE_BATCH_BYTES,
    );
    yield* onProgress({
      phase: "threads",
      threadsTotal: chosen.length,
      existingThreads: plan.existing,
    });
    const batches = restoreBatches(chosen, {
      bytes: RESTORE_BATCH_BYTES,
      threads: RESTORE_BATCH_THREADS,
    });
    const sums: Record<(typeof COUNTED)[number], number> = Object.fromEntries(
      COUNTED.map((key) => [key, 0]),
    ) as never;
    const failed: Array<HistoryTransferJob["failedThreads"][number]> = [];
    const kept: Array<HistoryTransferJob["behindThreads"][number]> = [];
    const here = yield* attachmentsHere;
    const sizes = batches.map((batch) =>
      bytesOf(filesToFetch(batch[0]!.from, batch, attachmentsToFetch(batch, here))),
    );
    const total = sizes.reduce((sum, bytes) => sum + bytes, 0);
    let done = 0;
    const monitor = yield* CurrentMonitor;
    for (const [index, batch] of batches.entries()) {
      const { from } = batch[0]!;
      const isLast = batches.slice(index + 1).every((later) => later[0]!.from !== from);
      let latest: HistoryImporter.HistoryImportProgress = {};
      yield* Effect.gen(function* () {
        const archive = yield* fetchArchive(connection, from, batch, yield* scopedWorkDir, {
          tasks: options.tasks === true && isLast,
          attachments: true,
          part: { done, total },
        });
        done += sizes[index]!;
        yield* monitor.step("importing");
        const copied = batch.filter(({ threadId }) => options.copies?.has(threadId));
        if (copied.length > 0) {
          yield* copyAsNewThreads(
            path.join(archive, ARCHIVE_DATABASE),
            new Set(copied.map(({ threadId }) => threadId)),
            (yield* uuid).slice(0, 8),
          );
        }
        yield* importer.import(
          { source: archive, ...mapHomeFrom(from) },
          (progress) => {
            latest = { ...latest, ...progress };
            monitor.move(0);
            return onProgress({
              ...Object.fromEntries(COUNTED.map((key) => [key, sums[key] + (latest[key] ?? 0)])),
              failedThreads: [...failed, ...(latest.failedThreads ?? [])].slice(0, LISTED_THREADS),
              behindThreads: [...kept, ...(latest.behindThreads ?? [])].slice(0, LISTED_THREADS),
            });
          },
          options.replace === undefined ? {} : { replace: options.replace },
        );
      }).pipe(Effect.scoped);
      for (const key of COUNTED) sums[key] += latest[key] ?? 0;
      failed.push(...(latest.failedThreads ?? []));
      kept.push(...(latest.behindThreads ?? []));
    }
    yield* monitor.step("finishing");
    yield* onProgress({ phase: "finishing" });
    const failedIds = new Set<string>(failed.map(({ threadId }) => threadId));
    return {
      failed,
      kept,
      // An import names only so many that failed. With more, none is taken for dealt with.
      tried:
        failed.length < sums.failedThreadCount
          ? []
          : plan.behind.filter(({ threadId }) => !failedIds.has(threadId)),
    };
  });

  const workingThreads = sql
    .unsafe<{ readonly id: string }>(
      `SELECT DISTINCT thread_id AS id FROM ${RUNS} WHERE status IN ${WORKING}`,
    )
    .pipe(
      Effect.map((rows) => new Set(rows.map(({ id }) => id))),
      Effect.mapError(toBackupError("This machine's threads could not be read.")),
    );

  const readThreadRow = Effect.fnUntraced(function* (threadId: string) {
    const [row] = yield* sql.unsafe<{
      readonly payload: string;
      readonly updatedAt: string;
      readonly working: number;
    }>(
      `SELECT payload_json AS payload, updated_at AS updatedAt,
         EXISTS (SELECT 1 FROM ${RUNS} AS run WHERE run.thread_id = ?1 AND run.status IN ${WORKING})
           AS working
       FROM ${THREADS_TABLE} WHERE thread_id = ?1 AND deleted_at IS NULL`,
      [threadId],
    );
    const thread = Option.getOrUndefined(decodeThread(row?.payload));
    return row === undefined || thread === undefined ? null : { ...row, thread };
  });
  type HereRow = NonNullable<Effect.Success<ReturnType<typeof readThreadRow>>>;

  /** Writes a thread's new record, unless it changed or started working since it was read. */
  const writeThread = Effect.fn("ThreadBackups.writeThread")(function* (
    before: HereRow,
    payload: OrchestrationV2AppThread,
    alongside: ReadonlyArray<Statement> = [],
  ) {
    const event = {
      id: EventId.make(`thread-backup:${payload.id}:${yield* uuid}`),
      type: "thread.metadata-updated" as const,
      threadId: payload.id,
      providerInstanceId: payload.providerInstanceId,
      occurredAt: yield* DateTime.now,
      payload,
    };
    const onlyIf = Effect.gen(function* () {
      const current = yield* readThreadRow(payload.id);
      if (current?.payload !== before.payload || current.working === 1) return false;
      yield* runStatements(alongside);
      return true;
    }).pipe(Effect.provideService(SqlClient.SqlClient, sql), Effect.orDie);
    const written = yield* threadCommands.withLock(
      payload.id,
      eventSink.write({ events: [event], onlyIf }),
    );
    return written.length > 0;
  });

  /** Frees the steps of a thread that lives on the device. Safe to repeat. */
  const clearSteps = Effect.fn("ThreadBackups.clearSteps")(function* (threadId: string) {
    const row = yield* readThreadRow(threadId);
    if (row?.thread.storedOn == null) return;
    yield* steps.deleteThreadSteps({ thread_id: threadId, updated_at: row.updatedAt }, Effect.void);
  });

  /**
   * A thread stored from here can be picked up by another machine, which is then where it lives.
   * The one here points there from then on, like any thread that moved. An equal copy another
   * machine had all along picked nothing up.
   */
  const followStored = Effect.fn("ThreadBackups.followStored")(function* (
    manifests: Manifests,
    rows: ReadonlyMap<string, ThreadRow>,
  ) {
    const gone = new Map<string, string>();
    for (const row of rows.values()) {
      const held = manifests.get(environmentId)?.threads[row.threadId]?.versions.at(-1);
      if (row.deleted || row.storedOn === null || held === undefined) continue;
      for (const manifest of manifests.values()) {
        const entry = manifest.threads[row.threadId];
        if (manifest.environmentId === environmentId || entry === undefined) continue;
        if (!isLive(entry) || entry.stored) continue;
        const version = coveringVersion(manifests, row.threadId, entry);
        if (version === undefined) continue;
        const here = yield* readThreadRow(row.threadId);
        if (here?.thread.storedOn == null) break;
        const tookIt =
          version.lastAt > held.lastAt ||
          (version.lastAt === held.lastAt && (entry.movedHereAt ?? "") > here.thread.storedOn.at);
        if (!tookIt) continue;
        const { storedOn: _storedOn, ...thread } = here.thread;
        const moved = yield* writeThread(here, {
          ...thread,
          handoff: {
            state: "departed",
            handoffId: `thread-backup:${yield* uuid}`,
            environmentId: manifest.environmentId,
            label: manifest.label,
            threadId: thread.id,
          },
          updatedAt: yield* DateTime.now,
        });
        if (moved) gone.set(row.threadId, manifest.label);
        break;
      }
    }
    return gone;
  });

  /** Why an import would leave each of these as it is, or null. */
  const leftAlone = Effect.fn("ThreadBackups.leftAlone")(
    function* (behind: ReadonlyArray<Candidate>, here: ThreadsHere, known?: State["leftAlone"]) {
      const remembered = known ?? (yield* SubscriptionRef.get(state)).leftAlone;
      return yield* Effect.forEach(behind, (candidate) =>
        Effect.map(readThreadHere(candidate.threadId), (imported) => {
          // Only an import compares the messages one by one. Short of that, more of them here is a
          // sure sign, and so is an import that left these same copies alone.
          const wentOnHere =
            (here.marks.get(candidate.threadId)?.messages ?? 0) > candidate.version.messages ||
            remembered[candidate.threadId] === copiesOf(candidate, here);
          const reason = imported?.reason ?? (wentOnHere ? ("not-imported" as const) : null);
          return { candidate, reason };
        }),
      );
    },
    withReader,
    Effect.mapError(toBackupError("This machine's threads could not be read.")),
  );

  /**
   * Counts the threads a catch-up has work on. Those an import just tried and left alone are
   * remembered until either copy changes.
   */
  const noteBehind = Effect.fn("ThreadBackups.noteBehind")(function* (
    manifests: Manifests,
    tried: ReadonlyArray<Candidate> = [],
  ) {
    const here = yield* threadsHere(manifests);
    const { behind } = planCatchUp(manifests, here);
    const before = (yield* SubscriptionRef.get(state)).leftAlone;
    const triedMarks = new Map(tried.map(({ threadId, version }) => [threadId, version.mark]));
    const known = Object.fromEntries(
      behind
        .map((candidate) => ({ ...candidate, copies: copiesOf(candidate, here) }))
        .filter(
          ({ threadId, version, copies }) =>
            before[threadId] === copies || triedMarks.get(threadId) === version.mark,
        )
        .map(({ threadId, copies }) => [threadId, copies]),
    );
    const found = yield* leftAlone(behind, here, known);
    yield* updateState({
      behindThreads: found.filter(({ reason }) => reason === null).length,
      leftAlone: known,
    });
  });

  /** Saves what is wanted, and remembers how it went. `daily` is what the schedule looks for. */
  const backUp = Effect.fn("ThreadBackups.backUp")(
    function* (wanted: Parameters<typeof saveThreads>[0]["wanted"], daily: boolean) {
      const connection = yield* connect();
      const { id: deviceId } = connection.device;
      yield* save(connection, { wanted, prune: true }).pipe(
        Effect.tap((manifests) =>
          Effect.gen(function* () {
            const lastBackupAt = DateTime.formatIso(yield* DateTime.now);
            yield* updateState({ deviceId, error: null, ...(daily ? { lastBackupAt } : {}) });
            yield* followStored(manifests, yield* rowsHere);
            yield* noteBehind(manifests);
          }),
        ),
      );
    },
    Effect.tapError((error: unknown) => updateState({ error: errorText(error) })),
  );

  const start: ThreadBackups["Service"]["start"] = Effect.fn("ThreadBackups.start")(
    function* (input) {
      const { deviceId } = yield* settings;
      if (deviceId === null) return yield* off;
      const rows = yield* rowsHere;
      const missing = input.threadIds?.find((id) => rows.get(id)?.deleted !== false);
      if (missing !== undefined) {
        return yield* failure("selection", `There is no thread ${missing} here.`);
      }
      const named = withChildren(rows.values(), input.threadIds ?? []);
      const projects = new Set<string>(input.projectIds ?? []);
      const everything = input.threadIds === undefined && input.projectIds === undefined;
      return yield* startJob(
        "backup",
        backUp(
          (thread, current) =>
            named.has(thread.threadId) ||
            ((everything || projects.has(thread.projectId)) &&
              backupChoice(current, thread) !== "off"),
          everything,
        ).pipe(Effect.mapError(toBackupError("The backup stopped because of a problem."))),
      );
    },
  );

  const saveCode = (vaultId: string, code: string) =>
    addRecoveryCodes({ [vaultId]: code }).pipe(
      Effect.provide(services),
      Effect.mapError(toBackupError("This machine could not save the recovery code.")),
    );

  const setUp: ThreadBackups["Service"]["setUp"] = Effect.fn("ThreadBackups.setUp")(function* ({
    deviceId,
    recoveryCode: given,
  }) {
    const device = yield* findDevice(deviceId);
    const store = yield* makeBackupStore(device, environmentId).pipe(Effect.provide(services));
    const known = Object.values(yield* codesHere);
    const typed = given === undefined ? undefined : parseRecoveryCode(Redacted.value(given));
    const wrongCode = failure(
      "wrong-code",
      "That is not the recovery code of the backups there. Check it for a mistyped character.",
    );
    if (typed === null) return yield* wrongCode;
    let made: string | null = null;
    let vault = yield* store.readVault;
    if (vault === null) {
      const vaultId = yield* uuid;
      // One code opens everything the user has, on every machine and device.
      const reused = typed ?? known[0];
      const code = reused ?? makeRecoveryCode(yield* random.randomBytes(makeRecoveryCode.bytes));
      // Saved first: a vault nobody has the code of could not be used or explained.
      yield* saveCode(vaultId, code);
      vault = yield* store.createVault({
        format: "t3-thread-backups",
        version: BACKUP_FORMAT_VERSION,
        vaultId,
        check: deriveVaultKeys(code, vaultId).check,
      });
      if (vault === null) {
        return yield* failure("device", "The storage device did not keep what was written to it.");
      }
      // Otherwise another machine started the backups there at the same moment.
      if (vault.vaultId === vaultId) {
        known.push(code);
        if (reused === undefined) made = code;
      }
    }
    const { vaultId, check } = vault;
    const code = (typed === undefined ? known : [typed]).find(
      (candidate) => deriveVaultKeys(candidate, vaultId).check === check,
    );
    if (code === undefined) {
      if (typed !== undefined) return yield* wrongCode;
      return yield* failure(
        "needs-code",
        "Another machine already backs up there. Enter the recovery code you saved when you set that up.",
      );
    }
    yield* saveCode(vaultId, code);
    yield* serverSettings
      .updateSettings({ threadBackups: { deviceId } })
      .pipe(Effect.mapError(toBackupError("The choice could not be saved.")));
    const before = yield* SubscriptionRef.get(state);
    if (before.vaultId === vaultId) {
      // The same place, added again.
      yield* updateState({ deviceId });
    } else {
      const startedAt = DateTime.formatIso(yield* DateTime.now);
      yield* Ref.set(seen, null);
      yield* updateState({ ...EMPTY_STATE, deviceId, vaultId, startedAt });
    }
    yield* look({ device, store, keys: deriveVaultKeys(code, vaultId) }).pipe(
      Effect.ignore({ log: true }),
    );
    return { newRecoveryCode: made };
  });

  /** What is at a place that backups are not read from now. Without `manifests`, no code opens it. */
  const lookElsewhere = Effect.fnUntraced(function* (device: StorageDevice) {
    const store = yield* makeBackupStore(device, environmentId).pipe(Effect.provide(services));
    const vault = yield* store.readVault;
    if (vault === null) return { vaultId: null, manifests: new Map() satisfies Manifests };
    const { vaultId, check } = vault;
    const keys = Object.values(yield* codesHere)
      .map((code) => deriveVaultKeys(code, vaultId))
      .find((candidate) => candidate.check === check);
    if (keys === undefined) return { vaultId, manifests: null };
    const { manifests } = yield* store.readManifests(keys, yield* scopedWorkDir);
    if (!manifests.has(environmentId) && (yield* store.machineChecksum(environmentId)) !== "") {
      return yield* failure(
        "failed",
        `What this machine saved on ${device.label} could not be read, so nothing was changed.`,
      );
    }
    return { vaultId, manifests: manifests as Manifests };
  }, Effect.scoped);

  /** What the next backup takes away from what `manifests` has of this machine. */
  const lostTo = Effect.fnUntraced(function* (
    manifests: Manifests,
    keep: { readonly keepVersions: number; readonly keepDeletedDays: number },
  ) {
    const own = manifests.get(environmentId);
    if (own === undefined) return { versions: new Set<object>(), threads: new Set<string>() };
    const reliedOn = reliedOnMarks(manifests, environmentId);
    // A backup takes note of what was deleted here since the last one before it clears out.
    const rows = yield* rowsHere;
    const current: MachineManifest = {
      ...own,
      threads: Object.fromEntries(
        Object.entries(own.threads).map(([id, { deletedAt: then, ...thread }]) => {
          const row = rows.get(id);
          const deletedAt = row === undefined ? then : (row.deletedAt ?? undefined);
          return [id, { ...thread, ...(deletedAt === undefined ? {} : { deletedAt }) }];
        }),
      ),
    };
    const after = pruned(current, {
      versions: keep.keepVersions,
      deletedSince: DateTime.formatIso(
        DateTime.subtract(yield* DateTime.now, { days: keep.keepDeletedDays }),
      ),
      reliedOn,
    }).threads;
    const left = new Set<object>(Object.values(after).flatMap(({ versions }) => versions));
    return {
      versions: new Set<object>(
        Object.values(current.threads).flatMap(({ versions }) =>
          versions.filter((version) => !left.has(version)),
        ),
      ),
      threads: new Set(Object.keys(current.threads).filter((id) => after[id] === undefined)),
    };
  });

  const threadsStoredOn = (deviceId: string) =>
    Effect.map(rowsHere, (rows) =>
      [...rows.values()].filter(
        (row) => !row.deleted && !isChild(row) && row.storedOn === deviceId,
      ),
    );
  const storedOn: ThreadBackups["Service"]["storedOn"] = (deviceId) =>
    Effect.map(threadsStoredOn(deviceId), ({ length }) => length);

  const deviceLabel = (deviceId: string) =>
    Effect.map(
      devices.all,
      (all) =>
        all.find(({ device }) => device.id === deviceId)?.device.label ??
        "the storage device that was removed",
    );

  const planSettings: ThreadBackups["Service"]["planSettings"] = Effect.fn(
    "ThreadBackups.planSettings",
  )(function* (patch) {
    const before = yield* settings;
    const after = { ...before, ...patch };
    const machine = (yield* serverEnvironment.getDescriptor).label;
    const effects: Array<string> = [];
    const questions: Array<string> = [];
    const isSwitched = after.deviceId !== null && before.deviceId !== after.deviceId;
    const { vaultId } = yield* SubscriptionRef.get(state);
    const isCodeMissing =
      patch.deviceId != null && (vaultId === null || (yield* codesHere)[vaultId] === undefined);
    const elsewhere =
      isSwitched || isCodeMissing
        ? (yield* lookElsewhere(yield* findDevice(after.deviceId!))).manifests
        : undefined;
    if (before.deviceId !== after.deviceId) {
      if (after.deviceId === null) {
        const from = yield* deviceLabel(before.deviceId!);
        const stored = yield* storedOn(before.deviceId!);
        const stops = `${machine} then has no backups of its threads from now on. What is already saved stays on ${from}.${stored === 0 ? "" : ` ${stored} of its threads live there and open again once backups are back on.`}`;
        questions.push(`Stop backing up ${machine}? ${stops}`);
        effects.push(stops);
      } else {
        const to = (yield* findDevice(after.deviceId)).label;
        if (before.deviceId !== null) {
          effects.push(
            `What ${machine} saved on ${yield* deviceLabel(before.deviceId)} stays there, and can be restored again after changing back.`,
          );
        }
        effects.push(
          after.automatic
            ? `${machine}'s first backup to ${to} starts by itself within minutes, unless agents are working. Until it is done, ${to} has nothing new of this machine.`
            : `Automatic backups are off, so ${to} gets nothing until a backup is started.`,
        );
      }
    }
    const keepsLess =
      after.keepVersions < before.keepVersions || after.keepDeletedDays < before.keepDeletedDays;
    if (keepsLess || isSwitched) {
      // Without a code for it, this machine never saved anything there.
      let manifests: Manifests = elsewhere ?? new Map();
      if (!isSwitched && before.deviceId !== null) {
        manifests = yield* remembered;
        if (!manifests.has(environmentId)) manifests = yield* look(yield* connect());
      }
      // At a device it comes back to, this machine's next backup clears out what has piled up too.
      const now = isSwitched ? null : yield* lostTo(manifests, before);
      const then = yield* lostTo(manifests, after);
      // One limit may keep what the other loses, so totals would hide a loss.
      const versions = [...then.versions].filter((one) => now?.versions.has(one) !== true).length;
      const deletedThreads = [...then.threads].filter((id) => now?.threads.has(id) !== true).length;
      if (versions > 0) {
        const where = after.deviceId === null ? "" : ` on ${yield* deviceLabel(after.deviceId)}`;
        const loss = `The next backup of ${machine}, which can start within minutes, deletes ${versions} saved ${versions === 1 ? "version" : "versions"} it has${where} now${deletedThreads === 0 ? "" : `, including everything of ${deletedThreads} ${deletedThreads === 1 ? "thread" : "threads"} deleted on it`}. That cannot be undone.`;
        questions.push(
          `${isSwitched ? `Back ${machine} up to ${yield* deviceLabel(after.deviceId!)}, and keep` : "Keep"} ${after.keepVersions} ${after.keepVersions === 1 ? "version" : "versions"} of each thread, and deleted threads for ${after.keepDeletedDays} ${after.keepDeletedDays === 1 ? "day" : "days"}? ${loss}`,
        );
        effects.push(loss);
      } else if (keepsLess) {
        effects.push("Nothing saved now is over these limits. Later backups keep less.");
      }
    }
    if (before.automatic && !after.automatic) {
      const stops =
        "New and changed threads are no longer backed up by themselves, apart from those switched on one by one, and nothing warns when the last backup gets old. What is saved stays.";
      if (after.deviceId !== null && before.deviceId !== null) {
        questions.push(`Stop backing up ${machine} automatically? ${stops}`);
      }
      effects.push(stops);
    }
    if (after.catchUp && !after.automatic && (!before.catchUp || before.automatic)) {
      effects.push(
        "Catching up by itself happens after an automatic backup, so it does not happen while those are off.",
      );
    }
    return {
      settings: after,
      effects,
      question: questions.length === 0 ? null : questions.join("\n\n"),
      needsCode: elsewhere === null,
    };
  });

  const changeSettings: ThreadBackups["Service"]["changeSettings"] = Effect.fn(
    "ThreadBackups.changeSettings",
  )(function* ({ deviceId, recoveryCode: code, ...patch }) {
    let madeRecoveryCode = false;
    if (deviceId !== undefined) {
      // A backup under way keeps what it learns about the device it started with.
      if ((yield* SubscriptionRef.get(job))?.status === "running") {
        return yield* failure(
          "busy",
          "A backup or a move is running. Wait for it, or stop it first.",
        );
      }
      if (deviceId !== null) {
        const { newRecoveryCode } = yield* setUp({
          deviceId,
          ...(code === undefined ? {} : { recoveryCode: code }),
        });
        madeRecoveryCode = newRecoveryCode !== null;
      }
    }
    yield* serverSettings
      .updateSettings({ threadBackups: deviceId === null ? { ...patch, deviceId } : patch })
      .pipe(Effect.mapError(toBackupError("The settings could not be saved.")));
    return { settings: yield* settings, madeRecoveryCode };
  });

  const recoveryCode = Effect.gen(function* () {
    const { deviceId } = yield* settings;
    if (deviceId === null) return yield* off;
    const { vaultId } = yield* SubscriptionRef.get(state);
    const code = vaultId === null ? undefined : (yield* codesHere)[vaultId];
    if (code !== undefined) return code;
    return yield* failure("needs-code", "This machine does not have the recovery code.");
  }).pipe(Effect.withSpan("ThreadBackups.recoveryCode"));

  const manifestsFor = Effect.fnUntraced(function* (refresh: boolean) {
    const held = yield* remembered;
    return !refresh && held.size > 0 ? held : yield* look(yield* connect());
  });

  const library: ThreadBackups["Service"]["library"] = Effect.fn("ThreadBackups.library")(
    function* ({ environmentId: machine, search, cursor = 0, limit = LIBRARY_PAGE, refresh }) {
      const manifests = yield* manifestsFor(refresh === true);
      const wanted = search?.trim().toLowerCase() ?? "";
      const projectTitle = ({ from, entry }: Candidate) =>
        from.projects[entry.projectId]?.title ?? null;
      const matching = [...candidates(manifests, machine).values()]
        .filter(
          (candidate) =>
            !isChild(candidate.entry) &&
            (candidate.entry.title.toLowerCase().includes(wanted) ||
              projectTitle(candidate)?.toLowerCase().includes(wanted) === true),
        )
        .toSorted((left, right) => right.version.updatedAt.localeCompare(left.version.updatedAt));
      const end = cursor + limit;
      const page = matching.slice(cursor, end);
      const here = yield* threadsHere(
        manifests,
        page.map(({ threadId }) => threadId),
      );
      return {
        machines: [...manifests.values()]
          .map((manifest) => ({
            environmentId: manifest.environmentId,
            label: manifest.label,
            lastBackupAt: manifest.writtenAt,
            threads: Object.values(manifest.threads).filter(
              (entry) => isLive(entry) && !isChild(entry),
            ).length,
            bytes: totalBytes(manifest),
            own: manifest.environmentId === environmentId,
          }))
          .toSorted((left, right) => right.lastBackupAt.localeCompare(left.lastBackupAt)),
        threads: page.map((candidate) => ({
          threadId: ThreadId.make(candidate.threadId),
          title: candidate.entry.title,
          projectTitle: projectTitle(candidate),
          environmentId: candidate.from.environmentId,
          savedAt: candidate.version.savedAt,
          updatedAt: candidate.version.updatedAt,
          versions: candidate.entry.versions.length,
          bytes: versionBytes(candidate.from, candidate.version),
          here: compareWithHere(candidate, here),
          stored: candidate.entry.stored === true,
        })),
        total: matching.length,
        nextCursor: end < matching.length ? end : null,
      };
    },
  );

  /** Threads a restore brings back from deletion, as an import wants to know it. */
  const deletedHere = ({ replaced }: RestorePlan) =>
    new Map(replaced.map(({ threadId }) => [threadId, null]));

  const versionId = (manifest: MachineManifest, version: SavedVersion) =>
    `${manifest.environmentId}:${version.content.name}`;

  const describeVersion = (manifest: MachineManifest, version: SavedVersion) => ({
    id: versionId(manifest, version),
    environmentId: manifest.environmentId,
    machineLabel: manifest.label,
    savedAt: version.savedAt,
    updatedAt: version.updatedAt,
    messages: version.messages,
    bytes: versionBytes(manifest, version),
  });

  const thread: ThreadBackups["Service"]["thread"] = Effect.fn("ThreadBackups.thread")(
    function* (threadId, refresh) {
      const { deviceId } = yield* settings;
      if (deviceId === null)
        return { device: null, title: null, versions: [], changedSince: false };
      const device = (yield* devices.all).find((candidate) => candidate.device.id === deviceId);
      const manifests = refresh ? yield* manifestsFor(true) : yield* remembered;
      const saved = [...manifests.values()]
        .flatMap((manifest) =>
          (manifest.threads[threadId]?.versions ?? []).map((version) => ({ manifest, version })),
        )
        .toSorted((left, right) => right.version.updatedAt.localeCompare(left.version.updatedAt));
      const marks = yield* readMarks(sql, threadId).pipe(
        NodeSqliteClient.readOnly,
        Effect.mapError(toBackupError("This machine's threads could not be read.")),
      );
      const { mark } = marks.get(threadId) ?? EMPTY_MARK;
      return {
        device: { id: deviceId, label: device?.device.label ?? "" },
        title: saved[0]?.manifest.threads[threadId]?.title ?? null,
        versions: saved.map(({ manifest, version }) => describeVersion(manifest, version)),
        changedSince: saved.length > 0 && !saved.some(({ version }) => version.mark === mark),
      };
    },
  );

  const copies: ThreadBackups["Service"]["copies"] = Effect.fn("ThreadBackups.copies")(function* (
    threadId,
  ) {
    const { deviceId, keepDeletedDays } = yield* settings;
    const row = (yield* rowsHere).get(threadId);
    // A thread that lives on a device is there, whichever one backups go to now.
    const lookedAt = row?.storedOn ?? deviceId;
    if (lookedAt === null) return { device: null, backup: null, keepDeletedDays, machines: [] };
    const { device, store, keys } = yield* connect(lookedAt);
    const { manifests } = yield* store.readManifests(keys, yield* scopedWorkDir);
    const newest = manifests.get(environmentId)?.threads[threadId]?.versions.at(-1);
    const marks = yield* readMarks(sql, threadId).pipe(
      NodeSqliteClient.readOnly,
      Effect.mapError(toBackupError("This machine's threads could not be read.")),
    );
    return {
      device: device.label,
      backup:
        newest === undefined
          ? null
          : {
              savedAt: newest.savedAt,
              isComplete:
                row?.storedOn != null || newest.mark === (marks.get(threadId) ?? EMPTY_MARK).mark,
            },
      keepDeletedDays,
      machines: [...manifests.values()].flatMap((manifest) => {
        const entry = manifest.threads[threadId];
        return manifest.environmentId !== environmentId && entry !== undefined && isLive(entry)
          ? [manifest.label]
          : [];
      }),
    };
  }, Effect.scoped);

  const behavior: ThreadBackups["Service"]["behavior"] = Effect.fn("ThreadBackups.behavior")(
    function* (threadId, own) {
      const { deviceId, automatic } = yield* settings;
      const rows = yield* rowsHere;
      const found = rows.get(threadId);
      if (found === undefined || found.deleted) {
        return yield* failure("selection", `There is no thread ${threadId} here.`);
      }
      const row = own === undefined ? found : { ...found, backup: own };
      const decider = backupDecider(rows, row);
      return {
        threadId,
        behavior: row.backup ?? "follow",
        applies: decider.backup ?? "follow",
        decidedBy: decider === row ? null : ThreadId.make(decider.threadId),
        daily:
          deviceId !== null &&
          row.storedOn === null &&
          row.handoff !== "departed" &&
          (decider.backup === "on" || (decider.backup === null && automatic)),
      };
    },
  );

  const previewRestore: ThreadBackups["Service"]["previewRestore"] = Effect.fn(
    "ThreadBackups.previewRestore",
  )(
    function* (input) {
      const connection = yield* connect();
      const manifests = yield* look(connection);
      const here = yield* threadsHere(manifests);
      yield* namedThreads({ ...input, mode: "merge" }, manifests);
      const plan = planRestore(input, manifests, here);
      const behindThreads = (yield* leftAlone(plan.behind, here)).flatMap(
        ({ candidate: { threadId, entry }, reason }) =>
          reason === null ? [] : [{ threadId, title: entry.title, reason }],
      );
      const targets: Array<TargetProject> = [];
      for (let cursor: number | null = 0; cursor !== null;) {
        const page: Effect.Success<ReturnType<typeof projects.listPage>> = yield* projects.listPage(
          { cursor, limit: 100 },
        );
        targets.push(
          ...page.projects.map(({ id, title, workspaceRoot, repositoryIdentity }) => ({
            id,
            title,
            workspaceRoot,
            repositoryKey: repositoryIdentity?.canonicalKey ?? null,
          })),
        );
        cursor = page.nextCursor;
      }
      const added = [...plan.fresh, ...plan.replaced];
      const shown = [...added, ...plan.behind];
      const planned: Array<HistoryImportPreview["projects"][number]> = [];
      for (const [id, threads] of Map.groupBy(shown, ({ entry }) => entry.projectId)) {
        const { from } = threads[0]!;
        const project = from.projects[id];
        if (project === undefined) continue;
        const mapPath = yield* makeMapPath(mapHomeFrom(from).mapHome);
        const source = {
          id,
          repositoryKey: project.repositoryKey,
          workspaceRoot: mapPath?.(project.workspaceRoot) ?? project.workspaceRoot,
          realRoot: null,
        };
        const { match, target } = matchProject(source, targets);
        planned.push({
          sourceProjectId: id,
          title: project.title,
          workspaceRoot: source.workspaceRoot,
          match,
          targetTitle: target?.title ?? null,
          targetWorkspaceRoot: target?.workspaceRoot ?? null,
          newThreads: threads.filter((candidate) => added.includes(candidate)).length,
          existingThreads: threads.filter((candidate) => plan.behind.includes(candidate)).length,
        });
      }
      const everything = input.threadIds === undefined && input.projectIds === undefined;
      const machines = [...new Set(shown.map(({ from }) => from))];
      return {
        kind: "archive",
        source: connection.device.label,
        createdAt:
          input.environmentId === undefined
            ? null
            : (manifests.get(input.environmentId)?.writtenAt ?? null),
        needsUpgrade: shown.some(({ version }) => version.schemaVersion < BUILD_MIGRATION_HEAD),
        newThreads: added.length,
        existingThreads: plan.existing,
        updatedThreads: 0,
        caughtUpThreads: plan.behind.length - behindThreads.length,
        behindThreadCount: behindThreads.length,
        behindThreads: behindThreads.slice(0, LISTED_THREADS),
        keptThreads: 0,
        updatedGroups: 0,
        keptGroups: 0,
        deletedThreads: 0,
        scheduledTasks: everything
          ? machines.reduce((total, from) => total + from.scheduledTasks.length, 0)
          : 0,
        projects: planned,
      } satisfies HistoryImportPreview;
    },
    Effect.provideService(SqlClient.SqlClient, sql),
    Effect.mapError(toBackupError("The backups could not be read.")),
  );

  const lastTransfer = yield* Ref.make<string | null>(null);
  const startRestore = <E>(
    { device }: Connection,
    purpose: NonNullable<HistoryTransferJob["purpose"]>,
    work: (
      onProgress: (progress: HistoryImporter.HistoryImportProgress) => Effect.Effect<void>,
    ) => Effect.Effect<unknown, E>,
  ) =>
    transfers
      .startImportWork(device.label, purpose, (onProgress) =>
        Effect.suspend(() => {
          let changed = 0;
          return deviceLock
            .withPermit(
              watched(
                { publish: (progress) => onProgress({ progress }), isContacted: true },
                work((progress) => {
                  changed = progress.threadsDone ?? changed;
                  return onProgress(progress);
                }),
              ),
            )
            .pipe(
              Effect.asVoid,
              Effect.mapError((cause) => {
                const { reason, detail } = toTransferError(cause);
                // Each thread changes all at once, after everything of it arrived.
                const left =
                  changed === 0
                    ? "No thread here was changed."
                    : `${changed} ${changed === 1 ? "thread" : "threads"} here had been added or updated by then, and ${changed === 1 ? "stays" : "stay"}.`;
                return new HistoryTransferError({
                  reason,
                  detail: `${detail} ${left} Run it again once that is solved.`,
                  cause,
                });
              }),
            );
        }),
      )
      .pipe(
        Effect.tap((started) =>
          Effect.gen(function* () {
            yield* Ref.set(lastTransfer, started.id);
            yield* updateUnfinished({ transfer: started });
            // Closing T3 Code ends this before it stops the transfer, which leaves the note there.
            yield* transfers.changes.pipe(
              Stream.filter(
                ({ job: current }) => current?.id !== started.id || current.status !== "running",
              ),
              Stream.runHead,
              Effect.andThen(updateUnfinished({ transfer: null })),
              Effect.forkIn(layerScope),
            );
          }),
        ),
      );

  const transfer = Effect.gen(function* () {
    const last = yield* Ref.get(lastTransfer);
    if (last === null) return cutShortTransfer;
    const { job: current } = yield* transfers.status;
    return current !== null && current.id === last ? current : null;
  });

  /** The saved threads a restore asked for by name, after checking that it makes sense. */
  const namedThreads = Effect.fnUntraced(function* (
    input: ThreadBackupRestoreInput,
    manifests: Manifests,
  ) {
    const only = input.threadIds?.length === 1 ? input.threadIds[0]! : null;
    if ((input.versionId !== undefined || input.mode === "replace") && only === null) {
      return yield* failure("selection", "Choose one thread to restore as it was.");
    }
    if (input.mode === "copy" && input.threadIds === undefined) {
      return yield* failure("selection", "Choose the threads to restore as new ones.");
    }
    const named = new Set<string>(input.threadIds ?? []);
    const saved = candidates(manifests, input.environmentId, named);
    if ([...named].some((id) => !saved.has(id))) {
      return yield* failure("selection", "The storage device has no backup of this thread.");
    }
    return { only, named, saved };
  });

  /** What a `copy` or a `replace` imports. Anything else with a version is a `replace` too. */
  const planExact = Effect.fn("ThreadBackups.planExact")(function* (
    input: ThreadBackupRestoreInput,
    manifests: Manifests,
    here: ThreadsHere,
  ) {
    const { only, named, saved } = yield* namedThreads(input, manifests);
    if (input.versionId !== undefined) {
      const found = [...manifests.values()].flatMap((from) => {
        const entry = from.threads[only!];
        const version = entry?.versions.find((held) => versionId(from, held) === input.versionId);
        return entry === undefined || version === undefined
          ? []
          : [{ threadId: only!, from, entry, version } satisfies Candidate];
      })[0];
      if (found === undefined) {
        return yield* failure("selection", "That version is no longer there. Look again.");
      }
      saved.set(only!, found);
    }
    // Subagents and side chats come along as they were saved last, and what a fork shows of
    // other threads when this machine has none of it.
    const index = [...saved.values()].map(indexRow);
    const family = withChildren(index, named);
    const along = closeThreadSelection(index, ({ threadId }) => family.has(threadId))
      .map(({ threadId }) => saved.get(threadId)!)
      .filter(({ threadId }) => !named.has(threadId));
    const absent = along.filter(({ threadId }) => !here.rows.has(threadId));
    const chosen = [...named].map((id) => saved.get(id)!);
    if (input.mode === "copy") {
      const plan: RestorePlan = {
        fresh: [
          ...absent.filter(({ threadId }) => !family.has(threadId)),
          ...chosen,
          ...along.filter(({ threadId }) => family.has(threadId)),
        ],
        behind: [],
        replaced: [],
        existing: 0,
      };
      return { mode: "copy" as const, chosen, plan, family };
    }

    const row = here.rows.get(only!);
    if (row !== undefined && !row.deleted && row.storedOn !== null) {
      return yield* failure(
        "selection",
        "This thread is on a storage device. Move it to this machine first.",
      );
    }
    if (row?.deleted === false && row.handoff === "departed") {
      return yield* failure(
        "selection",
        "This thread has moved to another machine. Restore it there, or as a new thread here.",
      );
    }
    if (row?.deleted === false && (yield* workingThreads).has(only!)) {
      return yield* failure(
        "selection",
        "An agent is working in this thread. Wait for it, or restore this as a new thread.",
      );
    }
    const plan: RestorePlan = {
      fresh: [...absent, ...(row === undefined ? chosen : [])],
      behind: [],
      replaced: row === undefined ? [] : chosen,
      existing: 0,
    };
    return { mode: "replace" as const, chosen, plan, only: only!, row };
  });

  const previewExact: ThreadBackups["Service"]["previewExact"] = Effect.fn(
    "ThreadBackups.previewExact",
  )(function* (input) {
    const manifests = yield* look(yield* connect());
    const here = yield* threadsHere(manifests);
    const { chosen, plan } = yield* planExact(input, manifests, here);
    return {
      threads: chosen.slice(0, LISTED_THREADS).map((candidate) => ({
        threadId: ThreadId.make(candidate.threadId),
        title: candidate.entry.title,
        version: describeVersion(candidate.from, candidate.version),
        here: compareWithHere(candidate, here),
        messagesHere: here.marks.get(candidate.threadId)?.messages ?? 0,
      })),
      alongside: plan.fresh.length + plan.replaced.length - chosen.length,
    };
  });

  const restore: ThreadBackups["Service"]["restore"] = Effect.fn("ThreadBackups.restore")(
    function* (input) {
      const connection = yield* connect();
      const manifests = yield* look(connection);
      const here = yield* threadsHere(manifests);
      if (input.mode === "merge" && input.versionId === undefined) {
        yield* namedThreads(input, manifests);
        const plan = planRestore(input, manifests, here);
        const options = {
          tasks: input.threadIds === undefined && input.projectIds === undefined,
          replace: deletedHere(plan),
        };
        return yield* startRestore(connection, "restore", (onProgress) =>
          importCandidates(connection, plan, options, onProgress).pipe(
            Effect.andThen(({ tried }) => noteBehind(manifests, tried)),
          ),
        );
      }

      const exact = yield* planExact(input, manifests, here);
      if (exact.mode === "copy") {
        return yield* startRestore(connection, "restore", (onProgress) =>
          importCandidates(connection, exact.plan, { copies: exact.family }, onProgress),
        );
      }
      const { only, plan, row } = exact;
      return yield* startRestore(connection, "restore", (onProgress) =>
        Effect.gen(function* () {
          // What is here now has to be safe before it goes, and no older version makes room for it.
          // Anything it gains after that is not, and keeps it from being replaced.
          const safe =
            row?.deleted === false
              ? (yield* asStep(
                  "saving-here",
                  save(connection, {
                    wanted: ({ threadId }) => threadId === only,
                    prune: false,
                  }),
                )).get(environmentId)?.threads[only]?.updatedAt
              : null;
          const replace = new Map([[only as string, safe ?? null]]);
          const { failed } = yield* importCandidates(connection, plan, { replace }, onProgress);
          const reason = failed.find(({ threadId }) => threadId === only)?.reason;
          if (reason !== undefined) return yield* failure("failed", reason);
        }),
      );
    },
  );

  const notBehind = (
    manifests: Manifests,
    here: ThreadsHere,
    threadIds: ReadonlyArray<ThreadId>,
    behind: ReadonlyArray<Candidate>,
  ) =>
    threadIds
      .filter((threadId) => !behind.some((candidate) => candidate.threadId === threadId))
      .map((threadId) => ({ threadId, ...whyNotBehind(manifests, here, threadId) }));

  const behind: ThreadBackups["Service"]["behind"] = Effect.fn("ThreadBackups.behind")(
    function* (threadIds) {
      const manifests = yield* look(yield* connect());
      const here = yield* threadsHere(manifests);
      const working = yield* workingThreads;
      const plan = planCatchUp(manifests, here, threadIds);
      const found = (yield* leftAlone(plan.behind, here)).map(
        ({ candidate: { threadId, from, entry }, reason }) => ({
          threadId: ThreadId.make(threadId),
          title: entry.title,
          machineLabel: from.label,
          leftAlone: working.has(threadId) ? ("running" as const) : reason,
        }),
      );
      const updated = found.filter((thread) => thread.leftAlone === null).length;
      return {
        threads: found.slice(0, LISTED_THREADS),
        updated,
        leftAlone: found.length - updated,
        ...(threadIds === undefined
          ? {}
          : { notBehind: notBehind(manifests, here, threadIds, plan.behind) }),
      };
    },
  );

  const catchUp: ThreadBackups["Service"]["catchUp"] = Effect.fn("ThreadBackups.catchUp")(
    function* (threadIds) {
      const connection = yield* connect();
      const manifests = yield* look(connection);
      const here = yield* threadsHere(manifests);
      const plan = planCatchUp(manifests, here, threadIds);
      if (threadIds !== undefined && plan.behind.length === 0) {
        const reasons = notBehind(manifests, here, threadIds, []).map(
          ({ threadId, title, because }) => `${title ?? threadId}: ${because}`,
        );
        return yield* failure("selection", ["Nothing was changed.", ...reasons].join(" "));
      }
      return yield* startRestore(connection, "catch-up", (onProgress) =>
        importCandidates(connection, plan, {}, onProgress).pipe(
          Effect.andThen(({ tried }) => noteBehind(manifests, tried)),
        ),
      );
    },
  );

  /** One saved version of a thread, fetched and open to read until the scope ends. */
  const openCopy = Effect.fn("ThreadBackups.openCopy")(function* (
    connection: Connection,
    from: MachineManifest,
    chosen: Pick<Candidate, "threadId" | "version">,
  ) {
    const archive = yield* fetchArchive(connection, from, [chosen], yield* scopedWorkDir, {
      tasks: false,
      attachments: false,
    });
    const database = yield* Layer.build(
      NodeSqliteClient.layer({
        filename: readOnlyDatabaseUri(path.join(archive, ARCHIVE_DATABASE), { immutable: true }),
        readonly: true,
        writerWorker: true,
      }),
    );
    return Context.get(database, SqlClient.SqlClient);
  });

  const compareNow = Effect.fn("ThreadBackups.compareNow")(
    function* ({
      threadId,
      machineId,
      versionId: wanted,
    }: Omit<ThreadBackupCompareInput, "environmentId">) {
      const connection = yield* connect();
      const manifests = yield* look(connection);
      const here = yield* threadsHere(manifests, [threadId]);
      const row = here.rows.get(threadId);
      const isHere = row !== undefined && !row.deleted;
      const mark = here.marks.get(threadId) ?? EMPTY_MARK;
      const describe = (
        machine: MachineManifest,
        from: MachineManifest,
        version: SavedVersion,
        deletedThere: boolean,
      ) => ({
        from,
        version,
        copy: {
          machineId: machine.environmentId,
          machineLabel: machine.label,
          savedAt: version.savedAt,
          lastActivityAt: version.lastAt === "" ? null : version.lastAt,
          messages: version.messages,
          sameAsHere: isHere && version.mark === mark.mark,
          deletedThere,
        },
      });
      const copies = [...manifests.values()]
        .flatMap((machine) => {
          const entry = machine.threads[threadId];
          const version =
            entry === undefined ? undefined : coveringVersion(manifests, threadId, entry);
          if (entry === undefined || version === undefined) return [];
          const from = entry.savedBy === undefined ? machine : manifests.get(entry.savedBy);
          return from === undefined ? [] : [describe(machine, from, version, !isLive(entry))];
        })
        .toSorted((left, right) => right.version.lastAt.localeCompare(left.version.lastAt));
      const versions = [...manifests.values()].flatMap((machine) =>
        (machine.threads[threadId]?.versions ?? []).map((version) =>
          describe(machine, machine, version, false),
        ),
      );
      const elsewhere = copies.filter(({ copy }) => copy.machineId !== environmentId);
      const compared =
        wanted !== undefined
          ? versions.find(({ from, version }) => versionId(from, version) === wanted)
          : machineId !== undefined
            ? copies.find(({ copy }) => copy.machineId === machineId)
            : (elsewhere.find(({ copy }) => !copy.sameAsHere) ?? elsewhere[0] ?? copies[0]);
      if (compared === undefined) {
        return yield* failure(
          "selection",
          copies.length === 0
            ? "The storage device has no copy of this thread."
            : wanted !== undefined
              ? "That version is no longer there. Look again."
              : "That machine has no copy of this thread on the storage device.",
        );
      }
      const title = (isHere ? row.title : compared.from.threads[threadId]?.title) ?? threadId;
      const found = {
        threadId,
        title,
        here: isHere
          ? { messages: mark.messages, lastActivityAt: mark.lastAt === "" ? null : mark.lastAt }
          : null,
        copies: copies.map(({ copy }) => copy),
        comparedWith: compared.copy,
      };
      if (!isHere) return { ...found, difference: null };
      const ours = yield* SqlClient.SqlClient;
      // A copy that is the same as the one here does not have to be fetched to be compared.
      const there = compared.copy.sameAsHere
        ? ours
        : yield* openCopy(connection, compared.from, { threadId, version: compared.version });
      const machine = manifests.get(compared.copy.machineId)!;
      return {
        ...found,
        difference: yield* compareCopies({
          here: ours,
          there,
          threadId,
          forksThere: Object.entries(machine.threads).flatMap(([id, entry]) =>
            entry.forkSourceThreadId === threadId &&
            !entry.sideChat &&
            isLive(entry) &&
            here.rows.get(id) === undefined
              ? [{ threadId: id, title: entry.title }]
              : [],
          ),
        }),
      };
    },
    Effect.scoped,
    withReader,
    Effect.mapError(toBackupError("The two copies could not be compared.")),
  );

  interface Comparing {
    readonly result: Deferred.Deferred<ThreadBackupComparison, ThreadBackupError>;
    progress: TransferProgress | undefined;
  }
  /** Comparisons that are under way, or done and not picked up yet, by what was asked. */
  const comparing = new Map<string, Comparing>();

  const compare: ThreadBackups["Service"]["compare"] = Effect.fn("ThreadBackups.compare")(
    function* (input) {
      const key = [input.threadId, input.machineId, input.versionId].join("|");
      let current = comparing.get(key);
      if (current === undefined) {
        const started: Comparing = {
          result: yield* Deferred.make<ThreadBackupComparison, ThreadBackupError>(),
          progress: undefined,
        };
        comparing.set(key, started);
        current = started;
        const publish = (progress: TransferProgress) =>
          Effect.sync(() => {
            started.progress = progress;
          });
        yield* watched({ publish, isContacted: false }, compareNow(input)).pipe(
          Effect.exit,
          Effect.flatMap((exit) => Deferred.done(started.result, exit)),
          Effect.andThen(Effect.sleep(COMPARISON_KEPT)),
          Effect.ensuring(
            Effect.sync(() => {
              if (comparing.get(key) === started) comparing.delete(key);
            }),
          ),
          Effect.forkIn(layerScope),
        );
      }
      const { result } = current;
      const done = yield* Deferred.await(result).pipe(
        Effect.onExit((exit) =>
          Effect.sync(() => {
            const isOver = Exit.isSuccess(exit) || !Cause.hasInterruptsOnly(exit.cause);
            if (isOver && comparing.get(key) === current) comparing.delete(key);
          }),
        ),
        Effect.timeoutOption(yield* ComparisonWait),
      );
      return Option.match(done, {
        onSome: (comparison) => ({ comparison }),
        onNone: () =>
          current.progress === undefined ? {} : { stillDownloading: current.progress },
      });
    },
  );

  const storeThreads: ThreadBackups["Service"]["storeThreads"] = Effect.fn(
    "ThreadBackups.storeThreads",
  )(function* (threadIds) {
    if ((yield* settings).deviceId === null) return yield* off;
    const rows = yield* rowsHere;
    for (const id of threadIds) {
      const row = rows.get(id);
      if (row === undefined || row.deleted) {
        return yield* failure("selection", `There is no thread ${id} here.`);
      }
      if (row.storedOn !== null) {
        return yield* failure("selection", "This thread does not live on this machine.");
      }
      if (row.handoff !== null && row.handoff !== "failed") {
        return yield* failure(
          "selection",
          "This thread has moved to another machine, or is about to.",
        );
      }
    }
    const family = new Set(
      [...withChildren(rows.values(), threadIds)].filter((id) => rows.get(id)?.storedOn === null),
    );
    const working = yield* workingThreads;
    if ([...family].some((id) => working.has(id))) {
      return yield* failure(
        "running",
        "This thread is running. Stop it or wait for it, then move it.",
      );
    }
    return yield* startJob(
      "store",
      Effect.gen(function* () {
        const connection = yield* connect();
        const { device } = connection;
        const manifest = (yield* save(connection, {
          storing: family,
          wanted: () => false,
          prune: false,
        })).get(environmentId)!;
        // Read back whole before anything here goes.
        const saved = [...family].map((threadId) => {
          const entry = manifest.threads[threadId]!;
          return { threadId, entry, version: entry.versions.at(-1)! };
        });
        yield* asStep(
          "checking",
          fetchArchive(connection, manifest, saved, yield* scopedWorkDir, {
            tasks: false,
            attachments: false,
          }),
        );
        const now = yield* DateTime.now;
        // When its backup was written, so an older state of the device can be told from it.
        const storedOn = { deviceId: device.id, label: device.label, at: manifest.writtenAt };
        const chosen = new Set<string>(threadIds);
        // The chosen ones come first: once they are stored, nothing starts their subagents again.
        for (const { threadId, entry } of saved) {
          const row = yield* readThreadRow(threadId);
          const moved =
            row?.updatedAt === entry.updatedAt &&
            (yield* writeThread(row, {
              ...row.thread,
              storedOn,
              settledOverride: "settled",
              settledAt: row.thread.settledAt ?? now,
              unsettledAt: null,
              pinnedAt: null,
              pinOrderKey: null,
              activeOrderKey: null,
              activeOrderAt: null,
              snoozedUntil: null,
              snoozedAt: null,
            }));
          if (!moved && chosen.has(threadId)) {
            return yield* failure(
              "running",
              `“${entry.title}” changed while it was being moved, so it stays here. Try again.`,
            );
          }
        }
        for (const threadId of family) yield* clearSteps(threadId);
        yield* updateJob({ threadsDone: family.size });
      }).pipe(
        Effect.scoped,
        Effect.mapError(toBackupError("The thread could not be moved. It is still here.")),
      ),
    );
  });

  const movedHere = (
    { storedOn: _storedOn, ...thread }: OrchestrationV2AppThread,
    now: DateTime.Utc,
  ): OrchestrationV2AppThread => ({
    ...thread,
    movedHereAt: DateTime.formatIso(now),
    settledOverride: null,
    archivedAt: null,
    settledAt: null,
    unsettledAt: now,
    updatedAt: now,
  });

  /** Adds the rows that left with a move, and makes the threads live here again. */
  const putStepsBack = Effect.fn("ThreadBackups.putStepsBack")(function* (
    databasePath: string,
    threadIds: ReadonlyArray<string>,
  ) {
    const saved = Context.get(
      yield* Layer.build(
        NodeSqliteClient.layer({
          filename: readOnlyDatabaseUri(databasePath, { immutable: true }),
          readonly: true,
          writerWorker: true,
        }),
      ),
      SqlClient.SqlClient,
    );
    const tables = yield* Effect.forEach(STEP_TABLES, (name) =>
      Effect.gen(function* () {
        const here = new Set(yield* tableColumns(sql, "main", name));
        const columns = (yield* tableColumns(saved, "main", name)).filter((column) =>
          here.has(column),
        );
        return { name, thread: "thread_id", columns };
      }),
    );
    for (const threadId of threadIds) {
      const statements: Array<Statement> = [];
      for (const table of tables) {
        const names = table.columns.map(quoteIdentifier).join(", ");
        const insert = `INSERT OR IGNORE INTO ${table.name} (${names}) VALUES (${table.columns.map(() => "?").join(", ")})`;
        for (const rowIds of yield* readRowChunks(saved, table, threadId)) {
          for (const row of yield* readRows(saved, table, rowIds)) {
            const values = table.columns.map((column) => row[column] as string | number | null);
            statements.push({ sql: insert, values });
          }
        }
      }
      const row = yield* readThreadRow(threadId);
      if (row === null) continue;
      const now = yield* DateTime.now;
      if (!(yield* writeThread(row, movedHere(row.thread, now), statements))) {
        return yield* failure("running", "The thread changed while it was being moved. Try again.");
      }
    }
  }, Effect.scoped);

  const bringBackThreads: ThreadBackups["Service"]["bringBackThreads"] = Effect.fn(
    "ThreadBackups.bringBackThreads",
  )(function* (threadIds) {
    const rows = yield* rowsHere;
    const isHere = (id: string) => rows.get(id)?.deleted === false;
    const stored = [...withChildren(rows.values(), threadIds.filter(isHere))].filter(
      (id) => rows.get(id)?.storedOn != null,
    );
    const storedAt = new Map<string, string>();
    for (const id of stored) {
      const row = yield* readThreadRow(id).pipe(
        Effect.mapError(toBackupError("This machine's threads could not be read.")),
      );
      if (row?.thread.storedOn != null) storedAt.set(id, row.thread.storedOn.at);
    }
    /** Stored from another machine. This one can have a copy from before that. */
    const fromElsewhere = threadIds.filter((id) => !isHere(id) || rows.get(id)!.storedOn === null);
    return yield* startJob(
      "bring-back",
      Effect.gen(function* () {
        yield* updateJob({ threadsTotal: threadIds.length, phase: "threads" });
        for (const [deviceId, ids] of Map.groupBy(stored, (id) => rows.get(id)!.storedOn!)) {
          // Removed and added again, a device has another id and still holds everything.
          const known = (yield* devices.all).some(({ device }) => device.id === deviceId);
          const connection = yield* connect(known ? deviceId : undefined);
          const manifests = yield* look(connection);
          const gone = yield* followStored(manifests, rows);
          const taken = threadIds.find((id) => gone.has(id));
          if (taken !== undefined) {
            return yield* failure(
              "selection",
              `This thread continued on ${gone.get(taken)} since. Open it there, or move it here from there.`,
            );
          }
          const own = manifests.get(environmentId);
          const wanted = ids.filter((id) => !gone.has(id));
          const saved = wanted.flatMap((threadId) => {
            const entry = own?.threads[threadId];
            const version = entry?.stored ? entry.versions.at(-1) : undefined;
            return version === undefined ? [] : [{ threadId, version }];
          });
          const since = wanted.map((id) => storedAt.get(id) ?? "").toSorted();
          if (
            own === undefined ||
            saved.length < wanted.length ||
            own.writtenAt < (since.at(-1) ?? "")
          ) {
            return yield* failure(
              "failed",
              "The storage device no longer has everything of this thread. Its files may have been put back to an earlier day.",
            );
          }
          yield* Effect.gen(function* () {
            const archive = yield* fetchArchive(connection, own, saved, yield* scopedWorkDir, {
              tasks: false,
              attachments: false,
            });
            yield* putStepsBack(path.join(archive, ARCHIVE_DATABASE), wanted);
          }).pipe(Effect.scoped);
        }
        if (fromElsewhere.length > 0) {
          const connection = yield* connect();
          const manifests = yield* look(connection);
          const notStored = fromElsewhere.find(
            (id) =>
              ![...manifests.values()].some(({ threads }) => {
                const entry = threads[id];
                return entry?.stored === true && isLive(entry);
              }),
          );
          if (notStored !== undefined) {
            return yield* failure(
              "selection",
              isHere(notStored)
                ? "This thread is already on this machine."
                : "This thread does not live on the storage device. Restore it from its backups instead.",
            );
          }
          const before = yield* threadsHere(manifests);
          const plan = planRestore({ threadIds: fromElsewhere }, manifests, before);
          const saved = candidates(manifests, undefined, new Set(fromElsewhere));
          const family = withChildren([...saved.values()].map(indexRow), fromElsewhere);
          const carriedOn = failure(
            "selection",
            "This thread was also carried on here, so the one on the storage device stays there. Restore that one as a new thread to have both.",
          );
          for (const id of family) {
            const compared = compareWithHere(saved.get(id)!, before);
            if (compared === "different" || compared === "newer") return yield* carriedOn;
          }
          const { failed, kept } = yield* importCandidates(
            connection,
            plan,
            { replace: deletedHere(plan) },
            () => Effect.void,
          );
          if (failed.length > 0) return yield* failure("failed", failed[0]!.reason);
          if (kept.some(({ threadId }) => family.has(threadId))) return yield* carriedOn;
          for (const threadId of withChildren((yield* rowsHere).values(), fromElsewhere)) {
            const row = yield* readThreadRow(threadId);
            if (row !== null) yield* writeThread(row, movedHere(row.thread, yield* DateTime.now));
          }
        }
        // The other machines read on the device where the thread lives now.
        const moved = withChildren((yield* rowsHere).values(), threadIds);
        const { deviceId: current } = yield* settings;
        const left = new Set(stored.map((id) => rows.get(id)!.storedOn!));
        // The device in use goes last, since what was read last is what settings show.
        for (const deviceId of [...[...left].filter((id) => id !== current), undefined]) {
          yield* asStep(
            "finishing",
            Effect.flatMap(connect(deviceId), (connection) =>
              save(connection, { wanted: ({ threadId }) => moved.has(threadId), prune: false }),
            ),
          ).pipe(Effect.ignore({ log: true }));
        }
        yield* updateJob({ threadsDone: threadIds.length });
      }).pipe(
        Effect.mapError(
          toBackupError("The thread could not be brought back. It is still safe where it is."),
        ),
      ),
    );
  });

  /** What one machine keeps on the device, with a checksum taken before it was read. */
  const lookAtMachine = Effect.fnUntraced(function* (
    connection: Connection,
    machine: EnvironmentId,
  ) {
    const checksum = yield* connection.store.machineChecksum(machine);
    const manifests = yield* look(connection);
    const listed = manifests.get(machine);
    if (checksum !== "" && listed === undefined) {
      return yield* failure(
        "failed",
        "What this machine keeps there could not be read, so nothing was deleted.",
      );
    }
    return { checksum, manifests, listed };
  });

  const describeMachine = Effect.fnUntraced(function* (
    { device }: Connection,
    { checksum, manifests, listed }: Effect.Success<ReturnType<typeof lookAtMachine>>,
  ) {
    if (listed === undefined) {
      return yield* failure("selection", "That machine has no backups on the storage device.");
    }
    const here = yield* threadsHere(manifests);
    return describeDeletion({
      listed,
      checksum,
      manifests,
      here,
      environmentId,
      device: device.label,
    });
  });

  const previewDelete: ThreadBackups["Service"]["previewDelete"] = Effect.fn(
    "ThreadBackups.previewDelete",
  )(function* (machine) {
    const connection = yield* connect();
    return yield* describeMachine(connection, yield* lookAtMachine(connection, machine));
  });

  const deleteMachine: ThreadBackups["Service"]["deleteMachine"] = Effect.fn(
    "ThreadBackups.deleteMachine",
  )(function* (machine, previewId) {
    const connection = yield* connect();
    const looked = yield* lookAtMachine(connection, machine);
    if (previewId !== undefined) {
      const now = yield* describeMachine(connection, looked);
      if (now.refusal !== null) return yield* failure("selection", now.refusal);
      if (now.id !== previewId) {
        return yield* failure(
          "selection",
          "These backups or the other copies of their threads changed since they were shown, so nothing was deleted. Look again.",
        );
      }
    }
    const entries = Object.values(looked.listed?.threads ?? {});
    const stored = entries.filter((entry) => entry.stored && !isChild(entry)).length;
    if (stored > 0) {
      return yield* failure(
        "selection",
        `${stored} of its threads live there. Move them to a machine first.`,
      );
    }
    const deleted = yield* connection.store.deleteMachine(machine, looked.checksum);
    yield* look(connection);
    if (!deleted) {
      return yield* failure(
        "busy",
        "That machine is backing up at the moment, so nothing was deleted. Try again when it is done.",
      );
    }
    if (machine === environmentId) yield* updateState({ lastBackupAt: null });
  }, deviceLock.withPermit);

  const toDeviceError = ({ detail, cause }: ThreadBackupError) =>
    new StorageDeviceError({ reason: "storage", message: detail, cause });

  const changeDevice: ThreadBackups["Service"]["changeDevice"] = Effect.fn(
    "ThreadBackups.changeDevice",
  )(function* (id, fields, hostKey) {
    const inUse = (yield* settings.pipe(Effect.mapError(toDeviceError))).deviceId === id;
    const stored = yield* threadsStoredOn(id).pipe(Effect.mapError(toDeviceError));
    if (inUse && (yield* SubscriptionRef.get(job))?.status === "running") {
      return yield* new StorageDeviceError({
        reason: "in_use",
        message: "A backup or a move is running there. Wait for it, or stop it first.",
      });
    }
    return yield* devices.change(id, fields, {
      ...(hostKey === undefined ? {} : { hostKey }),
      verify: Effect.fnUntraced(function* (device) {
        if (!inUse && stored.length === 0) return;
        const { vaultId, manifests } = yield* lookElsewhere(device);
        const there = manifests?.get(environmentId);
        const known = inUse ? (yield* remembered).get(environmentId) : undefined;
        const expected = inUse
          ? [(yield* SubscriptionRef.get(state)).vaultId]
          : Object.keys(yield* codesHere);
        if (
          vaultId !== null &&
          expected.includes(vaultId) &&
          stored.every(({ threadId }) => there?.threads[threadId]?.stored === true) &&
          // An older copy of the files lacks what was saved since.
          (known === undefined || (there?.writtenAt ?? "") >= known.writtenAt)
        ) {
          return;
        }
        return yield* failure(
          "device",
          "This machine's latest backups are not at that place, so nothing was changed. Move the files there first, or add it as another device.",
        );
      }, Effect.mapError(toDeviceError)),
    });
  });

  const removeDevice: ThreadBackups["Service"]["removeDevice"] = Effect.fn(
    "ThreadBackups.removeDevice",
  )(function* (id) {
    const stored = yield* storedOn(id).pipe(Effect.mapError(toDeviceError));
    if (stored > 0) {
      return yield* new StorageDeviceError({
        reason: "in_use",
        message: `${stored} of this machine's threads live there. Move them back first.`,
      });
    }
    const result = yield* devices.remove(id);
    const { deviceId } = yield* settings.pipe(Effect.orElseSucceed(() => ({ deviceId: null })));
    if (result.removed && deviceId === id) {
      yield* serverSettings
        .updateSettings({ threadBackups: { deviceId: null } })
        .pipe(Effect.ignore({ log: true }));
    }
    return result;
  });

  const lastAttempt = yield* Ref.make(0);
  const runDue = Effect.gen(function* () {
    const { deviceId, automatic, catchUp: followsOthers } = yield* settings;
    if (deviceId === null) return;
    const now = (yield* DateTime.now).epochMilliseconds;
    if (now - (yield* Ref.get(lastAttempt)) < RETRY_MINUTES * 60_000) return;
    const current = yield* SubscriptionRef.get(state);
    const last = current.deviceId === deviceId ? current.lastBackupAt : null;
    const hours = last === null ? LATE_HOURS : (now - Date.parse(last)) / 3_600_000;
    if (hours < DUE_HOURS) return;
    const rows = yield* rowsHere;
    const isOn = (row: ThreadRow) => !row.deleted && backupChoice(rows, row) === "on";
    if (!automatic && ![...rows.values()].some(isOn)) return;
    const [working] = yield* sql.unsafe<{ readonly busy: number }>(
      `SELECT EXISTS (SELECT 1 FROM ${RUNS} WHERE status IN ${WORKING}) AS busy`,
    );
    if (working?.busy === 1 && hours < LATE_HOURS) return;
    yield* Ref.set(lastAttempt, now);
    yield* startJob(
      "backup",
      backUp((row, here) => {
        const choice = backupChoice(here, row);
        return choice === "on" || (automatic && choice === null);
      }, true).pipe(Effect.mapError(toBackupError("The backup stopped because of a problem."))),
      false,
    );
    const fiber = yield* Ref.get(running);
    if (fiber !== null) yield* Fiber.await(fiber);
    if ((yield* SubscriptionRef.get(job))?.status !== "completed") return;
    // A move that was cut short left some steps here.
    for (const row of rows.values()) {
      if (row.storedOn !== null && !row.deleted) yield* clearSteps(row.threadId);
    }
    if (followsOthers && (yield* SubscriptionRef.get(state)).behindThreads > 0) yield* catchUp();
  }).pipe(Effect.ignoreCause({ log: true }), Effect.withSpan("ThreadBackups.runDue"));

  // Left by a server that stopped halfway.
  yield* fs.readDirectory(folder).pipe(
    Effect.flatMap((names) =>
      Effect.forEach(
        names.filter((name) => name.startsWith("work-")),
        (name) => fs.remove(path.join(folder, name), { recursive: true, force: true }),
      ),
    ),
    Effect.ignore,
    Effect.forkIn(layerScope),
  );
  yield* Effect.sleep(FIRST_CHECK).pipe(
    Effect.andThen(runDue.pipe(Effect.repeat(Schedule.spaced(CHECK_EVERY)))),
    Effect.forkIn(layerScope),
  );

  return ThreadBackups.of({
    status,
    changes: Stream.merge(
      SubscriptionRef.changes(state).pipe(Stream.as(null)),
      Stream.merge(
        SubscriptionRef.changes(job).pipe(Stream.as(null)),
        serverSettings.streamChanges.pipe(Stream.as(null)),
      ),
    ).pipe(
      Stream.buffer({ capacity: 1, strategy: "sliding" }),
      Stream.schedule(Schedule.spaced(PROGRESS_INTERVAL)),
      Stream.mapEffect(() => status),
      Stream.changes,
    ),
    setUp,
    recoveryCode,
    start,
    cancel: Ref.getAndSet(running, null).pipe(
      Effect.flatMap((fiber) => (fiber === null ? Effect.void : Fiber.interrupt(fiber))),
      Effect.asVoid,
      Effect.withSpan("ThreadBackups.cancel"),
    ),
    settings,
    library,
    thread,
    behavior,
    copies,
    previewRestore,
    previewExact,
    restore,
    transfer,
    behind,
    catchUp,
    compare,
    storeThreads,
    bringBackThreads,
    previewDelete,
    deleteMachine,
    planSettings,
    changeSettings,
    storedOn,
    changeDevice,
    removeDevice,
    runDue,
  });
});

export const layer = Layer.effect(ThreadBackups, make);
