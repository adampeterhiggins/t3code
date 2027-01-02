import * as Schema from "effect/Schema";

import { EnvironmentId } from "./baseSchemas.ts";
import { OrchestratorMcpEnvironmentTarget } from "./orchestratorMcp.ts";

/** Work that stops when T3 Code restarts there. */
export const MachineUpdateRunningWork = Schema.Struct({
  kind: Schema.Literals(["thread", "background", "terminal"]),
  title: Schema.String,
});
export type MachineUpdateRunningWork = typeof MachineUpdateRunningWork.Type;

export const MachineUpdateDownload = Schema.Struct({
  percent: Schema.Number,
  /** The machine or storage device it comes from. Absent for a public release. */
  from: Schema.optionalKey(Schema.String),
  secondsSinceData: Schema.optionalKey(Schema.Number),
});
export type MachineUpdateDownload = typeof MachineUpdateDownload.Type;

/** One update a machine was asked for. Kept in memory, so a restart that worked clears it. */
export const MachineUpdateProgress = Schema.Struct({
  state: Schema.Literals(["downloading", "installing", "restarting", "failed"]),
  targetVersion: Schema.String,
  error: Schema.NullOr(Schema.String),
  download: Schema.optionalKey(MachineUpdateDownload),
});
export type MachineUpdateProgress = typeof MachineUpdateProgress.Type;

export const MachineUpdateStatus = Schema.Struct({
  environmentId: EnvironmentId,
  label: Schema.String,
  version: Schema.String,
  /** The version it can move to now, or null when none was found. */
  newestVersion: Schema.NullOr(Schema.String),
  /** Why it cannot be updated from here, or why it could not look, in words a user can act on. */
  problem: Schema.NullOr(Schema.String),
  running: Schema.Array(MachineUpdateRunningWork),
  update: Schema.NullOr(MachineUpdateProgress),
});
export type MachineUpdateStatus = typeof MachineUpdateStatus.Type;

export const MachineUpdateStatusInput = Schema.Struct({
  environmentId: OrchestratorMcpEnvironmentTarget,
  wait: Schema.optionalKey(
    Schema.Boolean.annotate({
      description:
        "While an update runs, answer when it moves on, waiting up to 45 seconds through a restart.",
    }),
  ),
});
export type MachineUpdateStatusInput = typeof MachineUpdateStatusInput.Type;

export const MachineUpdateStartInput = Schema.Struct({
  environmentId: OrchestratorMcpEnvironmentTarget,
  stopRunningWork: Schema.optionalKey(
    Schema.Boolean.annotate({
      description: "Update even though it stops the work `running` lists. Only if the user agreed.",
    }),
  ),
});
export type MachineUpdateStartInput = typeof MachineUpdateStartInput.Type;
/** `approved` is what a linked machine's T3 Code says its user confirmed. */
export const MachineUpdateToolInput = Schema.Struct({
  ...MachineUpdateStartInput.fields,
  approved: Schema.optional(Schema.String).annotateKey({ linkOnly: true }),
});

export class MachineUpdateError extends Schema.TaggedError<MachineUpdateError>()(
  "MachineUpdateError",
  { message: Schema.String },
) {}
