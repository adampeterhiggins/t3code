import {
  OrchestrationV2AppThreadJson,
  OrchestrationV2CheckpointJson,
  OrchestrationV2CheckpointScopeJson,
  OrchestrationV2ContextHandoffJson,
  OrchestrationV2ContextTransferJson,
  OrchestrationV2ConversationMessageJson,
  OrchestrationV2ExecutionNodeJson,
  OrchestrationV2PlanArtifact,
  OrchestrationV2ProviderThreadJson,
  OrchestrationV2ProviderTurnJson,
  OrchestrationV2RunAttemptJson,
  OrchestrationV2RunJson,
  OrchestrationV2RuntimeRequestJson,
  OrchestrationV2SubagentJson,
  OrchestrationV2TurnItemJson,
} from "@t3tools/contracts/orchestrationV2";
import { type ProjectId } from "@t3tools/contracts/baseSchemas";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import type { MapPath } from "./homePaths.ts";

type Json = Record<string, unknown>;
export type ImportedRow = Record<string, unknown>;

/** A row that cannot be imported. Its thread is left out as a whole. */
export class UnreadableRow {
  readonly reason: string;
  constructor(reason: string) {
    this.reason = reason;
  }
}

interface PayloadTable {
  readonly schema: Schema.Decoder<unknown>;
  readonly id: string;
  /** Ends whatever the row says is still going on. `endedAt` is when its thread last changed. */
  readonly settle?: (payload: Json, endedAt: string) => Json;
  /** Moves the folders the app works in. Paths in messages and tool calls are a record, so they stay. */
  readonly relocate?: (payload: Json, mapPath: MapPath) => Json;
  /** The fields `relocate` moves. A row already here keeps its own when it is brought up to date. */
  readonly folders?: ReadonlyArray<string>;
  /** Columns that repeat a payload field, so a settled payload updates both. */
  readonly columns?: (payload: Json) => ImportedRow;
}

const UNFINISHED = new Set(["preparing", "queued", "pending", "starting", "running", "waiting"]);
const unfinished = (payload: Json) =>
  typeof payload.status === "string" && UNFINISHED.has(payload.status);

const interrupted = (payload: Json, endedAt: string): Json =>
  unfinished(payload)
    ? { ...payload, status: "interrupted", completedAt: payload.completedAt ?? endedAt }
    : payload;

const statusColumns = (payload: Json): ImportedRow => ({
  status: payload.status,
  completed_at: payload.completedAt ?? null,
});

const isRecord = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function without(payload: Json, ...keys: ReadonlyArray<string>): Json {
  const rest = { ...payload };
  for (const key of keys) delete rest[key];
  return rest;
}

const relocateFields =
  (...fields: ReadonlyArray<string>) =>
  (payload: Json, mapPath: MapPath): Json => {
    const moved = { ...payload };
    for (const field of fields) {
      const value = moved[field];
      if (typeof value === "string") moved[field] = mapPath(value);
    }
    return moved;
  };

/** Where a run or a scheduled task works: a worktree, and the folders that get one. */
export function relocateStrategy(strategy: unknown, mapPath: MapPath): unknown {
  if (!isRecord(strategy)) return strategy;
  const { repositories } = strategy;
  return {
    ...relocateFields("worktreePath")(strategy, mapPath),
    ...(Array.isArray(repositories)
      ? {
          repositories: repositories.map((repository: unknown) =>
            isRecord(repository) ? relocateFields("path")(repository, mapPath) : repository,
          ),
        }
      : {}),
  };
}

const relocateRun = (payload: Json, mapPath: MapPath): Json =>
  payload.workspacePreparation === undefined
    ? payload
    : {
        ...payload,
        workspacePreparation: relocateStrategy(payload.workspacePreparation, mapPath),
      };

function settleRun(payload: Json, endedAt: string): Json {
  // A waiting run has its answer and only awaits a checkpoint, which will not come here.
  const ended =
    payload.status === "waiting"
      ? { ...payload, status: "completed", completedAt: payload.completedAt ?? endedAt }
      : interrupted(payload, endedAt);
  const settled =
    ended === payload
      ? payload
      : without(ended, "queueHeld", "queuePosition", "steerWhenReadyRunId");
  const cohort = settled.delegatedCompletion;
  return isRecord(cohort) && cohort.disposition === "open"
    ? { ...settled, delegatedCompletion: { ...cohort, disposition: "disposed", delivery: null } }
    : settled;
}

function settleSubagent(payload: Json, endedAt: string): Json {
  const settled = without(interrupted(payload, endedAt), "parked");
  const delivery = settled.completionDelivery;
  return isRecord(delivery) && (delivery.state === "pending" || delivery.state === "claimed")
    ? { ...settled, completionDelivery: { ...delivery, state: "disposed" } }
    : settled;
}

function settleProviderThread(payload: Json): Json {
  const native = isRecord(payload.nativeThreadRef) ? payload.nativeThreadRef.nativeId : undefined;
  const goal = payload.goal;
  return {
    ...payload,
    providerSessionId: null,
    pendingBackgroundTasks: [],
    ...(isRecord(goal) && goal.status === "active"
      ? { goal: { ...without(goal, "resumeOnWake"), status: "paused" } }
      : {}),
    // `error` with a foreign native session makes the next run start a fresh one, given the
    // thread's history as context; see ProviderTurnStartService.
    ...(typeof native === "string" && native.trim() !== ""
      ? {
          status: "error",
          nativeMetadata: {
            ...(isRecord(payload.nativeMetadata) ? payload.nativeMetadata : {}),
            foreignNativeId: native,
          },
        }
      : payload.status === "active"
        ? { status: "idle" }
        : {}),
  };
}

const REQUEST_STATUS_FIELDS = ["secretStatus", "linkStatus", "handoffStatus", "feedbackStatus"];

function settleTurnItem(payload: Json, endedAt: string): Json {
  const settled = interrupted(payload, endedAt);
  const request = REQUEST_STATUS_FIELDS.find((field) => settled[field] === "pending");
  return {
    ...settled,
    ...(request === undefined
      ? {}
      : {
          [request]: "cancelled",
          status: "cancelled",
          completedAt: settled.completedAt ?? endedAt,
        }),
    ...(settled.streaming === true ? { streaming: false } : {}),
  };
}

function settleRuntimeRequest(payload: Json, endedAt: string): Json {
  return payload.status === "pending"
    ? {
        ...payload,
        status: "expired",
        resolvedAt: payload.resolvedAt ?? endedAt,
        responseCapability: {
          type: "not_resumable",
          reason: "This question was open on the machine the thread was imported from.",
        },
      }
    : payload;
}

const PAYLOAD_TABLES: Readonly<Record<string, PayloadTable>> = {
  orchestration_v2_projection_runs: {
    schema: OrchestrationV2RunJson,
    id: "run_id",
    settle: settleRun,
    relocate: relocateRun,
    folders: ["workspacePreparation"],
    columns: statusColumns,
  },
  orchestration_v2_projection_run_attempts: {
    schema: OrchestrationV2RunAttemptJson,
    id: "attempt_id",
    settle: interrupted,
    columns: (payload) => ({ status: payload.status }),
  },
  orchestration_v2_projection_nodes: {
    schema: OrchestrationV2ExecutionNodeJson,
    id: "node_id",
    settle: interrupted,
    columns: statusColumns,
  },
  orchestration_v2_projection_subagents: {
    schema: OrchestrationV2SubagentJson,
    id: "subagent_id",
    settle: settleSubagent,
    columns: (payload) => ({
      ...statusColumns(payload),
      completion_delivery_state: isRecord(payload.completionDelivery)
        ? payload.completionDelivery.state
        : null,
    }),
  },
  orchestration_v2_projection_provider_threads: {
    schema: OrchestrationV2ProviderThreadJson,
    id: "provider_thread_id",
    settle: settleProviderThread,
    columns: (payload) => ({ status: payload.status, provider_session_id: null }),
  },
  orchestration_v2_projection_provider_turns: {
    schema: OrchestrationV2ProviderTurnJson,
    id: "provider_turn_id",
    settle: interrupted,
    columns: statusColumns,
  },
  orchestration_v2_projection_messages: {
    schema: OrchestrationV2ConversationMessageJson,
    id: "message_id",
    settle: (payload) => (payload.streaming === true ? { ...payload, streaming: false } : payload),
    columns: (payload) => ({ streaming: payload.streaming === true ? 1 : 0 }),
  },
  orchestration_v2_projection_turn_items: {
    schema: OrchestrationV2TurnItemJson,
    id: "turn_item_id",
    settle: settleTurnItem,
    columns: (payload) => ({ status: payload.status }),
  },
  orchestration_v2_projection_runtime_requests: {
    schema: OrchestrationV2RuntimeRequestJson,
    id: "runtime_request_id",
    settle: settleRuntimeRequest,
    columns: (payload) => ({ status: payload.status, resolved_at: payload.resolvedAt ?? null }),
  },
  orchestration_v2_projection_plans: { schema: OrchestrationV2PlanArtifact, id: "plan_id" },
  orchestration_v2_projection_context_handoffs: {
    schema: OrchestrationV2ContextHandoffJson,
    id: "context_handoff_id",
  },
  orchestration_v2_projection_context_transfers: {
    schema: OrchestrationV2ContextTransferJson,
    id: "context_transfer_id",
  },
  orchestration_v2_projection_checkpoint_scopes: {
    schema: OrchestrationV2CheckpointScopeJson,
    id: "scope_id",
    relocate: relocateFields("cwd", "repositoryPath"),
    folders: ["cwd", "repositoryPath"],
  },
  orchestration_v2_projection_checkpoints: {
    schema: OrchestrationV2CheckpointJson,
    id: "checkpoint_id",
  },
};

const readers = new Map(
  Object.entries(PAYLOAD_TABLES).map(([table, definition]) => [
    table,
    { ...definition, isReadable: Schema.decodeUnknownOption(definition.schema) },
  ]),
);

function parseJson(value: unknown): unknown {
  if (typeof value !== "string") return undefined;
  try {
    return JSON.parse(value);
  } catch {
    return undefined;
  }
}

function parsePayload(value: unknown): Json | null {
  const parsed = parseJson(value);
  return isRecord(parsed) ? parsed : null;
}

/** The attachments a row shows. An id is also a file name, so one shaped like a path is refused. */
function attachmentIds(attachments: unknown): ReadonlyArray<string> | UnreadableRow {
  if (!Array.isArray(attachments)) return [];
  const ids: Array<string> = [];
  for (const attachment of attachments) {
    const id = isRecord(attachment) ? attachment.id : undefined;
    if (typeof id !== "string") continue;
    if (/[/\\]|\.\./.test(id)) {
      return new UnreadableRow("It names an attachment outside the attachments folder.");
    }
    ids.push(id);
  }
  return ids;
}

/**
 * Checks one copied row as if a stranger wrote it, and ends any work it says is running. The
 * payload is checked against the schema the app reads it with, because one unreadable row can
 * break the thread list for every thread.
 */
export function importedRow(
  table: string,
  row: ImportedRow,
  input: {
    readonly threadId: string;
    readonly threadColumn: string;
    readonly endedAt: string;
    readonly mapPath: MapPath | null;
  },
): { readonly row: ImportedRow; readonly attachmentIds: ReadonlyArray<string> } | UnreadableRow {
  if (row[input.threadColumn] !== input.threadId) {
    return new UnreadableRow(`A row of ${table} belongs to another thread.`);
  }
  const reader = readers.get(table);
  if (reader === undefined) {
    // Drafts and V1 messages keep their attachments in a column of their own.
    const ids = attachmentIds(parseJson(row.attachments_json));
    return ids instanceof UnreadableRow ? ids : { row, attachmentIds: ids };
  }
  const payload = parsePayload(row.payload_json);
  if (payload === null) return new UnreadableRow(`A row of ${table} is not valid JSON.`);
  const owner = payload.threadId ?? payload.targetThreadId ?? payload.appThreadId;
  if (payload.id !== row[reader.id] || (owner != null && owner !== input.threadId)) {
    return new UnreadableRow(`A row of ${table} does not match its contents.`);
  }
  const ids = attachmentIds(payload.attachments);
  if (ids instanceof UnreadableRow) return ids;
  const ended = reader.settle?.(payload, input.endedAt) ?? payload;
  const settled =
    input.mapPath === null ? ended : (reader.relocate?.(ended, input.mapPath) ?? ended);
  if (Option.isNone(reader.isReadable(settled))) {
    return new UnreadableRow(`A row of ${table} is in a form this T3 Code cannot read.`);
  }
  return {
    row: {
      ...row,
      ...reader.columns?.(settled),
      ...(settled === payload ? {} : { payload_json: JSON.stringify(settled) }),
    },
    attachmentIds: ids,
  };
}

export const isPayloadTable = (table: string) => readers.has(table);

/** A newer copy of a row that is already here, still pointing at the folders it has here. */
export function keepFolders(table: string, row: ImportedRow, here: ImportedRow): ImportedRow {
  const folders = readers.get(table)?.folders ?? [];
  const payload = parsePayload(row.payload_json);
  const local = parsePayload(here.payload_json);
  if (payload === null || local === null) return row;
  const kept = folders.filter(
    (field) =>
      payload[field] !== undefined &&
      local[field] !== undefined &&
      JSON.stringify(payload[field]) !== JSON.stringify(local[field]),
  );
  return kept.length === 0
    ? row
    : {
        ...row,
        payload_json: JSON.stringify({
          ...payload,
          ...Object.fromEntries(kept.map((field) => [field, local[field]])),
        }),
      };
}

const decodeThread = Schema.decodeUnknownOption(OrchestrationV2AppThreadJson);

/**
 * The thread as it should appear here: in its new project, with nothing pending and nothing
 * watching for it. Links, tags, pins and read state stay.
 */
export function importedThread(
  payloadJson: unknown,
  input: {
    readonly threadId: string;
    readonly projectId: ProjectId;
    readonly mapPath: MapPath | null;
  },
) {
  const payload = parsePayload(payloadJson);
  if (payload === null || payload.id !== input.threadId) {
    return new UnreadableRow("The thread's own record is damaged.");
  }
  const handoff = isRecord(payload.handoff) ? payload.handoff.state : undefined;
  const settled: Json = {
    ...without(
      payload,
      "limitRecovery",
      "guestShare",
      "titleRegeneration",
      "rollbackRequestId",
      // It lives here from now on.
      "storedOn",
      "movedHereAt",
      ...(handoff === "pending" || handoff === "departing" ? ["handoff"] : []),
    ),
    projectId: input.projectId,
    ...(Array.isArray(payload.pullRequests)
      ? {
          pullRequests: payload.pullRequests.map((link: unknown) =>
            isRecord(link) ? without(link, "watch") : link,
          ),
        }
      : {}),
  };
  return Option.getOrElse(
    decodeThread(
      input.mapPath === null ? settled : relocateFields("worktreePath")(settled, input.mapPath),
    ),
    () => new UnreadableRow("The thread's own record is in a form this T3 Code cannot read."),
  );
}
