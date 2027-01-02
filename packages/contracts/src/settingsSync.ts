import * as Schema from "effect/Schema";

import {
  EnvironmentId,
  IsoDateTime,
  NonNegativeInt,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { OrchestratorMcpEnvironmentTarget } from "./orchestratorMcp.ts";
import { UserConfirmation } from "./threadBackupTools.ts";

/**
 * Keeps the settings of the user's linked machines the same. Each setting, or each entry of one
 * that is a list of named things, is a register: a value with when and where it was last set. The
 * latest one wins on every machine, so exchanging them in any order and any number of times ends
 * the same. Which settings take part is decided in `@t3tools/shared/settingsSync`.
 */

/** A setting's name: a key of the server settings. */
export const SyncedSettingId = TrimmedNonEmptyString.check(Schema.isMaxLength(200));
/** A setting, or `setting/entry`. Not trimmed: an entry can be named "Work ". */
const RegisterId = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(600));
/** Stands for every machine in an exception. */
export const EVERY_MACHINE = "*";

/** `at` is milliseconds, moved past every other stamp its machine knew, so a slow clock loses nothing. */
const stamp = { at: NonNegativeInt, by: EnvironmentId };
export const SettingsSyncStamp = Schema.Struct(stamp);
export type SettingsSyncStamp = typeof SettingsSyncStamp.Type;

const ValueRegister = Schema.Struct({
  /** Written out even at its default, which versions can differ in. Absent: no such entry. */
  value: Schema.optionalKey(Schema.Unknown),
  ...stamp,
});
export type SettingsSyncValue = typeof ValueRegister.Type;
const SwitchRegister = Schema.Struct({ value: Schema.Boolean, ...stamp });

export const SettingsSyncDoc = Schema.Struct({
  /** New each time sync is turned on. Machines only exchange within one. */
  generation: Schema.String,
  on: SwitchRegister,
  machines: Schema.Record(
    EnvironmentId,
    Schema.Struct({
      value: Schema.Struct({ label: Schema.String, member: Schema.Boolean }),
      ...stamp,
    }),
  ),
  values: Schema.Record(RegisterId, ValueRegister),
  /** By setting, then by machine or `EVERY_MACHINE`. */
  exceptions: Schema.Record(SyncedSettingId, Schema.Record(Schema.String, SwitchRegister)),
});
export type SettingsSyncDoc = typeof SettingsSyncDoc.Type;

/**
 * Why a machine keeps another value for now. `untrusted`: the change would loosen it, and came
 * from a machine without a full-access link there. `provider`: it does not have the one the value
 * names. `version`: its T3 Code does not know the setting or the value.
 */
export const SettingsSyncHeldReason = Schema.Literals([
  "untrusted",
  "provider",
  "version",
  "managed",
  "failed",
]);
export type SettingsSyncHeldReason = typeof SettingsSyncHeldReason.Type;

/** What a change can do that the user should agree to first. */
export const SettingRisk = Schema.Literals([
  "agent_permissions",
  "agent_tools",
  "runs_commands",
  "deletes_worktrees",
  "deletes_files",
  "deletes_history",
  "spending",
  "starts_agents",
  "sends_data",
  "remote_access",
]);
export type SettingRisk = typeof SettingRisk.Type;

export const SettingsSyncReport = Schema.Struct({
  held: Schema.Array(
    Schema.Struct({
      setting: SyncedSettingId,
      // One from a newer version reads as a plain failure.
      reason: Schema.String,
    }),
  ),
  /** Changed there outside T3 Code in a way only the user may pass on, so kept there. */
  unsent: Schema.Array(SyncedSettingId),
});
export type SettingsSyncReport = typeof SettingsSyncReport.Type;

/** Where a machine answers the ones with a full-access link to it. */
export const PEER_LINK_SETTINGS_SYNC_ROUTE = "/api/links/settings-sync";

const from = { from: EnvironmentId, label: Schema.String };
/**
 * With a doc: what in it `from` answers for, as `syncDocKeys` names it. Its name on a change is not
 * enough, since any machine of the sync can write that.
 */
const vouched = { vouched: Schema.Array(Schema.String) };
export const PeerLinkSettingsSyncRequest = Schema.Union([
  Schema.Struct({ type: Schema.Literal("snapshot"), ...from }),
  Schema.Struct({
    type: Schema.Literal("join"),
    ...from,
    ...vouched,
    doc: SettingsSyncDoc,
    /** Generations `from` knows to be over, so the machine asked can leave one of them. */
    ended: Schema.Array(Schema.String),
  }),
  Schema.Struct({
    type: Schema.Literal("exchange"),
    ...from,
    generation: Schema.String,
    digest: Schema.String,
    report: SettingsSyncReport,
    ...vouched,
    /** Left out to only ask whether both have the same. */
    doc: Schema.optionalKey(SettingsSyncDoc),
  }),
]);
export type PeerLinkSettingsSyncRequest = typeof PeerLinkSettingsSyncRequest.Type;

/** Every setting of a machine that can sync, with no secret among them. */
export const SettingsSyncSnapshot = Schema.Struct({
  environmentId: EnvironmentId,
  label: Schema.String,
  /** By register, with defaults written out. */
  values: Schema.Record(Schema.String, Schema.Unknown),
  /** Every setting its version syncs and its administrator leaves alone. */
  settings: Schema.Array(Schema.String),
  /** The provider instances it can use, for values that name one. */
  providers: Schema.Array(Schema.String),
  /** The generation it takes part in. */
  generation: Schema.NullOr(Schema.String),
});
export type SettingsSyncSnapshot = typeof SettingsSyncSnapshot.Type;

export const PeerLinkSettingsSyncResponse = Schema.Union([
  Schema.Struct({ status: Schema.Literal("snapshot"), snapshot: SettingsSyncSnapshot }),
  /** Its settings file cannot be read, so it neither sends nor takes anything. */
  Schema.Struct({ status: Schema.Literal("unreadable") }),
  /** It takes no part, or not in this generation. */
  Schema.Struct({
    status: Schema.Literal("apart"),
    /** The generation asked about was turned off. */
    ended: Schema.optionalKey(Schema.Boolean),
  }),
  Schema.Struct({
    status: Schema.Literal("ok"),
    digest: Schema.String,
    report: SettingsSyncReport,
    /** Left out when both have the same. */
    doc: Schema.optionalKey(SettingsSyncDoc),
  }),
]);
export type PeerLinkSettingsSyncResponse = typeof PeerLinkSettingsSyncResponse.Type;

/**
 * How a machine stands, as the one asked sees it. `no_link`: neither links to the other.
 * `limited`: the link has less than full access. `old`: its T3 Code is from before settings sync.
 * `other_sync`: it syncs already, without the one asked. `lost_track`: it cannot read what it kept
 * about the sync, so it takes no part until sync is turned on again.
 */
export const SettingsSyncMachineState = Schema.Literals([
  "synced",
  "waiting",
  "offline",
  "not_added",
  "no_link",
  "limited",
  "expired",
  "old",
  "unreadable",
  "other_sync",
  "lost_track",
]);
export type SettingsSyncMachineState = typeof SettingsSyncMachineState.Type;

export const SettingsSyncMachine = Schema.Struct({
  environmentId: EnvironmentId,
  label: Schema.String,
  here: Schema.Boolean,
  state: SettingsSyncMachineState,
  /** When the two last had the same settings. */
  syncedAt: Schema.NullOr(IsoDateTime),
  /** Settings changed elsewhere that it has yet to hear of. */
  waiting: Schema.Array(SyncedSettingId),
  held: SettingsSyncReport.fields.held,
  unsent: SettingsSyncReport.fields.unsent,
});
export type SettingsSyncMachine = typeof SettingsSyncMachine.Type;

export const SettingsSyncException = Schema.Struct({
  setting: SyncedSettingId,
  /** The machine that keeps its own value, or null when every one does. */
  environmentId: Schema.NullOr(EnvironmentId),
});
export type SettingsSyncException = typeof SettingsSyncException.Type;

export const SettingsSyncOverview = Schema.Struct({
  environmentId: EnvironmentId,
  on: Schema.Boolean,
  /** This machine first. While off, the ones that could take part. */
  machines: Schema.Array(SettingsSyncMachine),
  exceptions: Schema.Array(SettingsSyncException),
});
export type SettingsSyncOverview = typeof SettingsSyncOverview.Type;

export const SettingsSyncPreviewInput = Schema.Struct({
  /** Whose values every machine gets. */
  startFrom: EnvironmentId,
  /** The machines that take part, besides the ones that do already. */
  machines: Schema.Array(EnvironmentId),
  exceptions: Schema.optionalKey(Schema.Array(SettingsSyncException)),
});
export type SettingsSyncPreviewInput = typeof SettingsSyncPreviewInput.Type;

export const SettingsSyncChange = Schema.Struct({
  setting: SyncedSettingId,
  entry: Schema.NullOr(Schema.String),
  /** Undefined values are left out: the default, or no such entry. */
  before: Schema.optionalKey(Schema.Unknown),
  after: Schema.optionalKey(Schema.Unknown),
  /** A `SettingRisk`, when it loosens something or can delete data. */
  risk: Schema.NullOr(Schema.String),
  /** Why the machine would keep its own value. */
  held: Schema.NullOr(SettingsSyncHeldReason),
});
export type SettingsSyncChange = typeof SettingsSyncChange.Type;

export const SettingsSyncPreview = Schema.Struct({
  /** Names exactly these changes. */
  id: Schema.String,
  startFrom: EnvironmentId,
  machines: Schema.Array(
    Schema.Struct({
      environmentId: EnvironmentId,
      label: Schema.String,
      /** Why it cannot take part now. A member that is away gets `changes` when it is back. */
      problem: Schema.NullOr(SettingsSyncMachineState),
      changes: Schema.Array(SettingsSyncChange),
    }),
  ),
});
export type SettingsSyncPreview = typeof SettingsSyncPreview.Type;

export const SettingsSyncUpdateInput = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("turn_on"),
    ...SettingsSyncPreviewInput.fields,
    /** The preview the user saw. Refused when it would now do something else. */
    previewId: Schema.String,
  }),
  Schema.Struct({ type: Schema.Literal("turn_off") }),
  Schema.Struct({ type: Schema.Literal("remove_machine"), environmentId: EnvironmentId }),
  Schema.Struct({
    type: Schema.Literal("except"),
    setting: SyncedSettingId,
    /** Null is every machine. */
    environmentId: Schema.NullOr(EnvironmentId),
    excepted: Schema.Boolean,
  }),
  /** Passes on a change from `unsent`, which the user now agrees to. */
  Schema.Struct({ type: Schema.Literal("share"), setting: SyncedSettingId }),
  /** Asks every machine again now. */
  Schema.Struct({ type: Schema.Literal("sync_now") }),
]);
export type SettingsSyncUpdateInput = typeof SettingsSyncUpdateInput.Type;

export class SettingsSyncError extends Schema.TaggedError<SettingsSyncError>()(
  "SettingsSyncError",
  {
    reason: Schema.Literals(["invalid", "changed", "off", "unreachable", "storage"]),
    message: Schema.String,
    cause: Schema.optionalKey(Schema.Defect()),
  },
) {}

/** Answers the `t3` command in place of a change that only the user may make. */
export class SettingConfirmationNeeded extends Schema.TaggedError<SettingConfirmationNeeded>()(
  "SettingConfirmationNeeded",
  { confirmation: UserConfirmation },
) {
  override get message(): string {
    return this.confirmation.question;
  }
}

const SettingName = Schema.String.annotate({
  description:
    "Name as in settings.json. One entry of a setting that is a record: `threadGroups/Work`.",
});

export const SettingsReadInput = Schema.Struct({
  environmentId: OrchestratorMcpEnvironmentTarget,
  settings: Schema.optionalKey(
    Schema.Array(SettingName).annotate({
      description: "Only these. Without it, every setting that is not at its default.",
    }),
  ),
  compare: Schema.optionalKey(
    Schema.Boolean.annotate({
      description: "Ask the linked machines too, and list only settings that differ.",
    }),
  ),
});

export const SettingReading = Schema.Struct({
  setting: Schema.String,
  /** Left out with `hidden`, and where the built-in default has no value. */
  value: Schema.optionalKey(Schema.Unknown),
  hidden: Schema.optionalKey(
    Schema.String.annotate({ description: "Why the value is not shown, and where to look." }),
  ),
  source: Schema.Literals(["default", "user", "administrator"]),
  sync: Schema.Literals([
    "synced",
    "kept_here",
    "waiting_for_user",
    "held",
    "off",
    "never",
  ]).annotate({
    description:
      "`kept_here`: the user excepted it. `held`: another machine's value could not be taken. `waiting_for_user`: changed outside T3 Code, so not passed on until the user agrees. `never`: belongs to one machine.",
  }),
  elsewhere: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({ machine: Schema.String, value: Schema.optionalKey(Schema.Unknown) }),
    ),
  ),
});
export type SettingReading = typeof SettingReading.Type;

export const SettingsReadResult = Schema.Struct({
  settings: Schema.Array(SettingReading),
  sync: SettingsSyncOverview,
  /** Machines `compare` got no answer from. */
  unanswered: Schema.Array(Schema.String),
});

const approvedParameter = Schema.optional(Schema.String).annotateKey({ linkOnly: true });

export const SettingsUpdateToolInput = Schema.Struct({
  environmentId: OrchestratorMcpEnvironmentTarget,
  set: Schema.optionalKey(
    Schema.Record(Schema.String, Schema.Unknown).annotate({
      description: "New values by setting name, as `t3_settings_read` shows them.",
    }),
  ),
  reset: Schema.optionalKey(
    Schema.Array(SettingName).annotate({ description: "Back to the default." }),
  ),
  onlyHere: Schema.optionalKey(
    Schema.Boolean.annotate({
      description: "With sync on, this machine keeps its own value from now on.",
    }),
  ),
  dryRun: Schema.optionalKey(Schema.Boolean),
  approved: approvedParameter,
});

export const SettingsUpdateToolResult = Schema.Struct({
  changes: Schema.Array(
    Schema.Struct({
      setting: Schema.String,
      before: Schema.optionalKey(Schema.Unknown),
      after: Schema.optionalKey(Schema.Unknown),
    }),
  ),
  /** Every machine the change is for, this one first. */
  machines: Schema.Array(
    Schema.Struct({ machine: Schema.String, state: SettingsSyncMachineState }),
  ),
  changed: Schema.Boolean,
  confirmation: Schema.NullOr(UserConfirmation),
});

export const SettingsSyncToolInput = Schema.Struct({
  environmentId: OrchestratorMcpEnvironmentTarget,
  action: Schema.Literals([
    "turn_on",
    "turn_off",
    "remove_machine",
    "keep_own",
    "follow",
    "pass_on",
  ]).annotate({
    description:
      "`turn_on` also adds machines later. `keep_own`: `setting` stops syncing to `machine`, or anywhere without it. `follow` undoes that. `pass_on`: send a `waiting_for_user` setting.",
  }),
  startFrom: Schema.optionalKey(
    EnvironmentId.annotate({
      description: "For `turn_on`: the machine whose values all get. Ask the user which.",
    }),
  ),
  machines: Schema.optionalKey(
    Schema.Array(EnvironmentId).annotate({
      description: "For `turn_on`. Without it, every linked machine.",
    }),
  ),
  setting: Schema.optionalKey(SyncedSettingId),
  machine: Schema.optionalKey(EnvironmentId),
  dryRun: Schema.optionalKey(Schema.Boolean),
  approved: approvedParameter,
});
export type SettingsSyncToolInput = typeof SettingsSyncToolInput.Type;

export const SettingsSyncToolResult = Schema.Struct({
  sync: SettingsSyncOverview,
  /** For `turn_on`: what it changes on each machine. */
  preview: Schema.NullOr(SettingsSyncPreview),
  changed: Schema.Boolean,
  confirmation: Schema.NullOr(UserConfirmation),
});
