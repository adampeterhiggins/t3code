import { type EventId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  OrchestrationV2AppThread,
  OrchestrationV2AppThreadJson,
  type OrchestrationV2DomainEvent,
} from "@t3tools/contracts/orchestrationV2";
import { HistoryImportHome } from "@t3tools/contracts/historyTransfer";
import { NamedThreadGroup, ThreadGroups } from "@t3tools/contracts/settings";
import { fromLenientJson } from "@t3tools/shared/schemaJson";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { THREADS_TABLE } from "./tables.ts";

const SourceSettings = Schema.Struct({
  title: OrchestrationV2AppThread.fields.title,
  modelSelection: OrchestrationV2AppThread.fields.modelSelection,
  runtimeMode: OrchestrationV2AppThread.fields.runtimeMode,
  interactionMode: OrchestrationV2AppThread.fields.interactionMode,
  worktreePath: OrchestrationV2AppThread.fields.worktreePath,
  branch: OrchestrationV2AppThread.fields.branch,
  linkedCheckouts: OrchestrationV2AppThread.fields.linkedCheckouts,
  handoff: OrchestrationV2AppThread.fields.handoff,
});
/** What a thread was set to at its source, so a later import can tell what was changed here. */
export type SourceSettings = typeof SourceSettings.Type;

/**
 * How a thread was filed in the history it last came from. A later import changes only what
 * still matches this, so a choice made here since is kept. A missing field is not known.
 */
const ImportedFiling = Schema.Struct({
  groupName: Schema.optionalKey(Schema.NullOr(Schema.String)),
  settled: Schema.optionalKey(Schema.Boolean),
  updatedAt: Schema.optionalKey(Schema.String),
  /** The home folders it was imported with, for a later import that does not name them. */
  home: Schema.optionalKey(HistoryImportHome),
  settings: Schema.optionalKey(SourceSettings),
  /** When that history was written, which can be well before it was imported. */
  sourceAt: Schema.optionalKey(Schema.String),
});
type ImportedFiling = typeof ImportedFiling.Type;

const ImportedGroup = Schema.Struct({
  style: NamedThreadGroup,
  createdAt: Schema.NullOr(Schema.String),
});

const decodeFiling = Schema.decodeUnknownOption(Schema.fromJsonString(ImportedFiling));
const decodeGroup = Schema.decodeUnknownOption(Schema.fromJsonString(ImportedGroup));
const encodeFiling = Schema.encodeSync(Schema.fromJsonString(ImportedFiling));
const encodeGroup = Schema.encodeSync(Schema.fromJsonString(ImportedGroup));
const decodeThread = Schema.decodeUnknownOption(
  Schema.fromJsonString(OrchestrationV2AppThreadJson),
);
const decodeSettingsGroups = Schema.decodeUnknownOption(
  fromLenientJson(Schema.Struct({ threadGroups: Schema.optionalKey(ThreadGroups) })),
);

interface FiledRow {
  readonly id: string;
  readonly groupName: string | null;
  readonly settled: number;
  readonly settledAt: string | null;
  readonly unsettledAt: string | null;
  readonly settledOverride: string | null;
  readonly updatedAt: string;
}

const filedColumns = `
  thread_id AS id,
  json_extract(payload_json, '$.groupName') AS groupName,
  json_extract(payload_json, '$.settledOverride') IS 'settled' AS settled,
  json_extract(payload_json, '$.settledOverride') AS settledOverride,
  json_extract(payload_json, '$.settledAt') AS settledAt,
  json_extract(payload_json, '$.unsettledAt') AS unsettledAt,
  updated_at AS updatedAt`;

export interface FilingUpdate {
  readonly source: FiledRow;
  readonly here: FiledRow;
  readonly known: ImportedFiling;
  readonly group: boolean;
  readonly settled: boolean;
}

/** Which threads that are already here should take their group or settled state from `source`. */
export const planFilingUpdates = Effect.fn("HistoryImport.planFilingUpdates")(function* (
  source: SqlClient.SqlClient,
  threadIds: ReadonlySet<string>,
  overwrite: boolean,
) {
  const sql = yield* SqlClient.SqlClient;
  const here = new Map(
    (yield* sql.unsafe<
      FiledRow & {
        readonly importedAt: string | null;
        readonly filing: string | null;
        readonly lastRunAt: string | null;
        readonly working: number;
      }
    >(`
      SELECT ${filedColumns}, imported.imported_at AS importedAt, imported.filing_json AS filing,
        (SELECT MAX(requested_at) FROM orchestration_v2_projection_runs AS run
         WHERE run.thread_id = thread.thread_id) AS lastRunAt,
        EXISTS (SELECT 1 FROM orchestration_v2_projection_runs AS run
         WHERE run.thread_id = thread.thread_id
           AND run.status IN ('preparing', 'queued', 'starting', 'running', 'waiting')) AS working
      FROM ${THREADS_TABLE} AS thread
      LEFT JOIN fork_history_imports AS imported
        ON imported.kind = 'thread' AND imported.id = thread.thread_id
      WHERE deleted_at IS NULL AND json_valid(payload_json)
    `)).map((row) => [row.id, row]),
  );
  const rows = yield* source.unsafe<FiledRow>(
    `SELECT ${filedColumns} FROM ${THREADS_TABLE} WHERE deleted_at IS NULL AND json_valid(payload_json)`,
  );
  const updates: Array<FilingUpdate> = [];
  let kept = 0;
  for (const row of rows) {
    const local = threadIds.has(row.id) ? here.get(row.id) : undefined;
    if (local === undefined) continue;
    const groupDiffers = row.groupName !== local.groupName;
    const settledDiffers = row.settled !== local.settled;
    if (!groupDiffers && !settledDiffers) continue;
    const known = Option.getOrElse(decodeFiling(local.filing), (): ImportedFiling => ({}));
    // An archive older than the one imported last has nothing newer to say.
    const follows =
      local.importedAt !== null &&
      (known.updatedAt === undefined || row.updatedAt >= known.updatedAt);
    const group =
      groupDiffers &&
      (overwrite ||
        (follows && local.groupName === (known.groupName === undefined ? null : known.groupName)));
    const workedOnHere =
      local.lastRunAt !== null && local.importedAt !== null && local.lastRunAt > local.importedAt;
    const settled =
      settledDiffers &&
      local.working === 0 &&
      (overwrite ||
        (follows &&
          !workedOnHere &&
          (known.settled === undefined
            ? local.settled === 0 && local.unsettledAt === null
            : (local.settled === 1) === known.settled)));
    if (group || settled) updates.push({ source: row, here: local, known, group, settled });
    if (group !== groupDiffers || settled !== settledDiffers) kept += 1;
  }
  return { updates, kept };
});

/** Files one thread as its source has it. False when it changed here since the plan was made. */
export const applyFilingUpdate = Effect.fn("HistoryImport.applyFilingUpdate")(function* <E>(
  { source, here, known, group, settled }: FilingUpdate,
  eventId: EventId,
  write: (event: OrchestrationV2DomainEvent) => Effect.Effect<unknown, E>,
) {
  const sql = yield* SqlClient.SqlClient;
  const now = yield* DateTime.now;
  return yield* sql.withTransaction(
    Effect.gen(function* () {
      const [row] = yield* sql.unsafe<FiledRow & { readonly payload: string }>(
        `SELECT ${filedColumns}, payload_json AS payload FROM ${THREADS_TABLE}
         WHERE thread_id = ? AND deleted_at IS NULL`,
        [source.id],
      );
      const thread = Option.getOrUndefined(decodeThread(row?.payload));
      if (
        row === undefined ||
        thread === undefined ||
        row.groupName !== here.groupName ||
        row.settled !== here.settled ||
        row.updatedAt !== here.updatedAt
      ) {
        return false;
      }
      const settledAt = DateTime.make(source.settledAt ?? source.updatedAt);
      const payload: OrchestrationV2AppThread = {
        ...thread,
        ...(group ? { groupName: source.groupName } : {}),
        ...(!settled
          ? {}
          : source.settled === 1
            ? {
                settledOverride: "settled",
                settledAt: Option.getOrElse(settledAt, () => now),
                unsettledAt: null,
                pinnedAt: null,
                pinOrderKey: null,
                activeOrderKey: null,
                activeOrderAt: null,
                snoozedUntil: null,
                snoozedAt: null,
              }
            : {
                settledOverride: source.settledOverride === "active" ? "active" : null,
                settledAt: null,
                unsettledAt:
                  source.unsettledAt === null
                    ? null
                    : Option.getOrNull(DateTime.make(source.unsettledAt)),
              }),
        // Filing, not activity here, so the thread keeps its place in recency order.
        updatedAt: DateTime.max(
          thread.updatedAt,
          Option.getOrElse(DateTime.make(source.updatedAt), () => thread.updatedAt),
        ),
      };
      // Not `thread.settled`: that queues the settle script, which the source already ran.
      yield* write({
        id: eventId,
        type: "thread.metadata-updated",
        threadId: ThreadId.make(source.id),
        providerInstanceId: thread.providerInstanceId,
        occurredAt: now,
        payload,
      });
      const filing: ImportedFiling = {
        ...known,
        ...(group ? { groupName: source.groupName } : {}),
        ...(settled ? { settled: source.settled === 1 } : {}),
        updatedAt: source.updatedAt,
      };
      yield* sql`
        UPDATE fork_history_imports SET filing_json = ${encodeFiling(filing)}
        WHERE kind = 'thread' AND id = ${source.id}
      `;
      return true;
    }),
  );
});

/** What `planFilingUpdates` compares with on the next import of this thread. */
export const importedFiling = (thread: OrchestrationV2AppThread, source: FilingSource) =>
  encodeFiling({
    groupName: thread.groupName ?? null,
    settled: thread.settledOverride === "settled",
    ...sourceFiling(thread, source),
  });

/** For a thread that was not imported: everything up to `sourceAt` is known here already. */
export const startedHereFiling = (sourceAt: string) => encodeFiling({ sourceAt });

interface FilingSource {
  readonly updatedAt: string;
  readonly sourceAt: string;
  readonly home: HistoryImportHome | undefined;
}

const sourceFiling = (
  thread: OrchestrationV2AppThread,
  { updatedAt, sourceAt, home }: FilingSource,
) => ({
  updatedAt,
  sourceAt,
  settings: thread,
  ...(home === undefined ? {} : { home }),
});

export const readFiling = (filing: string | null | undefined) =>
  Option.getOrElse(decodeFiling(filing), (): ImportedFiling => ({}));

/** The same filing, for a thread that now has everything its source had. */
export const caughtUpFiling = (
  filing: string | null,
  thread: OrchestrationV2AppThread,
  source: FilingSource,
) => encodeFiling({ ...readFiling(filing), ...sourceFiling(thread, source) });

/** The thread groups in a settings file, and nothing else from it. */
export const readThreadGroups = Effect.fn("HistoryImport.readThreadGroups")(function* (
  settingsPath: string,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const text = yield* fileSystem.readFileString(settingsPath).pipe(Effect.orElseSucceed(() => ""));
  return Option.getOrUndefined(decodeSettingsGroups(text))?.threadGroups ?? {};
});

const sameGroup = Equal.asEquivalence<NamedThreadGroup>();

export interface GroupOrigin {
  readonly environmentId: string | null;
  readonly createdAt: string | null;
}

/** Which of the source's thread groups to add here, or to bring up to date. */
export const planGroupUpdates = Effect.fn("HistoryImport.planGroupUpdates")(function* (
  source: ThreadGroups,
  here: ThreadGroups,
  origin: GroupOrigin,
  overwrite: boolean,
) {
  const sql = yield* SqlClient.SqlClient;
  const known = new Map(
    (yield* sql<{
      readonly id: string;
      readonly environmentId: string | null;
      readonly filing: string | null;
    }>`
      SELECT id, source_environment_id AS environmentId, filing_json AS filing
      FROM fork_history_imports WHERE kind = 'thread_group'
    `).map((row) => [row.id, row]),
  );
  const changed: Record<string, NamedThreadGroup> = {};
  const same: Array<string> = [];
  let kept = 0;
  for (const [name, style] of Object.entries(source)) {
    const local = Object.hasOwn(here, name) ? here[name] : undefined;
    if (local !== undefined && sameGroup(local, style)) {
      same.push(name);
      continue;
    }
    const record = known.get(name);
    const last =
      record === undefined ? undefined : Option.getOrUndefined(decodeGroup(record.filing));
    const untouched =
      record === undefined
        ? local === undefined || Object.keys(local).length === 0
        : local !== undefined &&
          last !== undefined &&
          record.environmentId === origin.environmentId &&
          sameGroup(local, last.style) &&
          (last.createdAt === null ||
            origin.createdAt === null ||
            origin.createdAt >= last.createdAt);
    if (overwrite || untouched) changed[name] = style;
    else kept += 1;
  }
  return { changed, same, kept };
});

/** Remembers what these groups looked like in the source, so a later import can tell what changed. */
export const recordGroups = Effect.fn("HistoryImport.recordGroups")(function* (
  source: ThreadGroups,
  names: ReadonlyArray<string>,
  origin: GroupOrigin,
) {
  const sql = yield* SqlClient.SqlClient;
  const now = DateTime.formatIso(yield* DateTime.now);
  for (const name of names) {
    const filing = encodeGroup({ style: source[name]!, createdAt: origin.createdAt });
    yield* sql`
      INSERT OR REPLACE INTO fork_history_imports
        (kind, id, state, source_environment_id, filing_json, imported_at)
      VALUES ('thread_group', ${name}, 'complete', ${origin.environmentId}, ${filing}, ${now})
    `;
  }
});
