import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import {
  decodeSparseServerSettings,
  encodeSparseServerSettings,
  resolveTextGenerationSelectionEnabled,
  ServerSettings as ServerSettingsSchema,
  SPARSE_NESTED_SETTINGS_KEYS,
  type ServerSettings as Settings,
  type ServerSettingsError,
} from "@t3tools/contracts/settings";
import type {
  SettingReading,
  SettingsSyncError,
  SettingsSyncOverview,
  SettingsSyncSnapshot,
  SettingsSyncToolInput,
} from "@t3tools/contracts/settingsSync";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  entryOfRegister,
  machinesReached,
  providersIn,
  sameRegister,
  sameValue,
  settingOfRegister,
  settingSyncKind,
  settingSyncs,
  withDefault,
  withMirroredSettings,
  withSyncedValues,
} from "@t3tools/shared/settingsSync";
import type { UserConfirmation } from "@t3tools/contracts/threadBackupTools";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as ServerSettings from "../../../serverSettings.ts";
import * as Confirmations from "../../../settingsSync/confirmations.ts";
import * as SettingsSync from "../../../settingsSync/SettingsSync.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as UserConfirmations from "../../UserConfirmations.ts";
import { SettingsToolkit } from "./tools.ts";

const KEY = "settings";

const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });
const failed = (error: SettingsSyncError | ServerSettingsError) => invalid(error.message);

/** What sets the settings these tools leave alone. */
const ELSEWHERE: Readonly<Record<string, string>> = {
  mcpServers: "Use `t3_mcp_servers_read` and `t3_mcp_server_update`.",
  threadBackups: "Use `t3_backup_status` and `t3_backup_settings_update`.",
  projectSettingsOverrides: "Use `t3_project_read` and `t3_project_update`.",
  codexMcpToolApprovals: "The user gives these when an agent asks to use a tool.",
};

/** Why agents neither see nor set a setting, or null. */
const outOfBounds = (setting: string): string | null => {
  const kind = settingSyncKind(setting);
  if (kind === undefined) {
    return "There is no such setting. `t3_settings_read` lists their names.";
  }
  if (ELSEWHERE[setting] !== undefined) return ELSEWHERE[setting];
  if (kind === "secret") return "It can hold secrets. The user sets it in T3 Code's Settings.";
  if (kind === "project") return ELSEWHERE.projectSettingsOverrides!;
  if (kind === "mirror") return "It follows another setting. Set that one instead.";
  return kind === "state" ? "T3 Code keeps track of this itself." : null;
};

/** These hold several choices in one value, so a change names only its own. */
const MERGED = SPARSE_NESTED_SETTINGS_KEYS;

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const readAt = (sparse: Readonly<Record<string, unknown>>, name: string): unknown => {
  const entry = entryOfRegister(name);
  const value = sparse[settingOfRegister(name)];
  return entry === null ? value : isRecord(value) ? value[entry] : undefined;
};

/** The saved settings as an agent may see them: credentials are out, and so are their places. */
const readSaved = Effect.gen(function* () {
  const service = yield* ServerSettings.ServerSettingsService;
  const { settings } = yield* service.savedSettings.pipe(Effect.mapError(failed));
  return settings;
});

const syncOf = (
  overview: SettingsSyncOverview,
  setting: string,
  lockedHere: boolean,
): SettingReading["sync"] => {
  if (!settingSyncs(setting) || lockedHere) return "never";
  if (!overview.on) return "off";
  if (
    overview.exceptions.some(
      (one) =>
        one.setting === setting &&
        (one.environmentId === null || one.environmentId === overview.environmentId),
    )
  ) {
    return "kept_here";
  }
  const here = overview.machines.find((machine) => machine.here);
  if (here?.unsent.includes(setting)) return "waiting_for_user";
  return here?.held.some((one) => one.setting === setting) ? "held" : "synced";
};

const read = Effect.fn("settingsToolkit.read")(function* (
  wanted: ReadonlyArray<string> | undefined,
  compare: boolean,
) {
  const service = yield* ServerSettings.ServerSettingsService;
  const sync = yield* SettingsSync.SettingsSync;
  const saved = encodeSparseServerSettings(yield* readSaved);
  const effective = encodeSparseServerSettings(
    yield* service.getSettings.pipe(
      Effect.map((settings) =>
        ServerSettings.redactServerSettingsForClient(settings, {
          secretReferences: false,
          httpUsageLimitSources: false,
        }),
      ),
      Effect.mapError(failed),
    ),
  );
  const locked = new Set(
    (service.managedPolicy?.lockedSettings ?? []).map((path) => path.split(".")[0]!),
  );
  const overview = yield* sync.overview;
  const others: Array<SettingsSyncSnapshot> = [];
  const unanswered: Array<string> = [];
  if (compare) {
    yield* Effect.forEach(
      overview.machines.filter(({ here }) => !here),
      (machine) =>
        sync.snapshotOf(machine.environmentId).pipe(
          Effect.map((answer) => {
            if (answer.status === "snapshot") {
              others.push({ ...answer.snapshot, label: machine.label });
            } else unanswered.push(machine.label);
          }),
        ),
      { concurrency: 8, discard: true },
    );
  }
  const registerOf = (one: SettingsSyncSnapshot, name: string) =>
    settingSyncKind(name) === "entries"
      ? Object.fromEntries(
          Object.entries(one.values).flatMap(([register, value]) =>
            settingOfRegister(register) === name ? [[entryOfRegister(register)!, value]] : [],
          ),
        )
      : one.values[name];

  const names =
    wanted ??
    Object.keys(ServerSettingsSchema.fields).filter(
      (setting) =>
        !["mirror", "state", "project"].includes(settingSyncKind(setting) ?? "") &&
        (compare || saved[setting] !== undefined || locked.has(setting)),
    );
  const settings: Array<SettingReading> = [];
  for (const name of names) {
    const setting = settingOfRegister(name);
    if (settingSyncKind(setting) === undefined)
      return yield* invalid(`${name}: ${outOfBounds(setting)}`);
    const hidden = outOfBounds(setting);
    const value = locked.has(setting) ? readAt(effective, name) : readAt(saved, name);
    const reading = {
      setting: name,
      source: locked.has(setting)
        ? ("administrator" as const)
        : value === undefined
          ? ("default" as const)
          : ("user" as const),
      sync: syncOf(overview, setting, locked.has(setting)),
    };
    if (hidden !== null) {
      if (!compare) settings.push({ ...reading, hidden });
      continue;
    }
    const visible = entryOfRegister(name) === null ? withDefault(setting, value) : value;
    if (!compare) {
      settings.push({ ...reading, ...(visible === undefined ? {} : { value: visible }) });
      continue;
    }
    if (!settingSyncs(setting)) continue;
    const entry = entryOfRegister(name);
    const elsewhere = others
      .filter((one) => one.settings.includes(setting))
      .map((one) => {
        const there = entry === null ? registerOf(one, setting) : one.values[name];
        return {
          machine: one.label,
          // An empty record is how one with no entries reads.
          value: isRecord(there) && Object.keys(there).length === 0 ? undefined : there,
        };
      });
    if (wanted === undefined && elsewhere.every((one) => sameRegister(name, one.value, value)))
      continue;
    settings.push({
      ...reading,
      ...(visible === undefined ? {} : { value: visible }),
      elsewhere: elsewhere.map((one) => {
        const there = entry === null ? withDefault(setting, one.value) : one.value;
        return { machine: one.machine, ...(there === undefined ? {} : { value: there }) };
      }),
    });
  }
  return { settings, sync: overview, unanswered };
});

/** A question too long to be read would be agreed to unread. */
const askable = (confirmation: UserConfirmation | null) =>
  confirmation !== null && confirmation.question.length > Confirmations.MAX_QUESTION_LENGTH
    ? Effect.fail(
        invalid(
          "Nothing was changed. This changes too much to ask about in a chat. The user can do it in T3 Code's Settings.",
        ),
      )
    : Effect.succeed(confirmation);

const planUpdate = Effect.fn("settingsToolkit.planUpdate")(function* (input: {
  readonly set?: Readonly<Record<string, unknown>> | undefined;
  readonly reset?: ReadonlyArray<string> | undefined;
  readonly onlyHere?: boolean | undefined;
}) {
  const sync = yield* SettingsSync.SettingsSync;
  const saved = yield* readSaved;
  const sparse = encodeSparseServerSettings(saved);
  const values = new Map<string, unknown>();
  for (const name of [...Object.keys(input.set ?? {}), ...(input.reset ?? [])]) {
    const refusal = outOfBounds(settingOfRegister(name));
    if (refusal !== null) return yield* invalid(`Nothing was changed. ${name}: ${refusal}`);
    if (entryOfRegister(name) !== null && settingSyncKind(settingOfRegister(name)) !== "entries") {
      return yield* invalid(`Nothing was changed. ${name}: set the whole setting instead.`);
    }
    if (values.has(name)) return yield* invalid(`Nothing was changed. ${name} is there twice.`);
    values.set(name, undefined);
  }
  if (values.size === 0) return yield* invalid("Name a setting in `set` or `reset`.");
  for (const [name, value] of Object.entries(input.set ?? {})) {
    const before = sparse[name];
    values.set(
      name,
      MERGED.has(name) && isRecord(value) && isRecord(before) ? { ...before, ...value } : value,
    );
  }
  const names = new Set([...values.keys()].map(settingOfRegister));
  // Decoded and encoded again, so what is asked about is what is then saved.
  const next = yield* Effect.try({
    try: () =>
      encodeSparseServerSettings(decodeSparseServerSettings(withSyncedValues(sparse, values))),
    catch: (cause) =>
      invalid(
        `Nothing was changed. That is not a value T3 Code takes: ${String(cause instanceof Error ? cause.message : cause).replace(/\s+/g, " ")}`,
      ),
  });
  for (const setting of names) {
    const missing = providersIn(next[setting]).find(
      (id) => !resolveTextGenerationSelectionEnabled(saved, null, ProviderInstanceId.make(id)),
    );
    if (missing !== undefined) {
      return yield* invalid(
        `Nothing was changed. ${setting}: provider ${missing} is not set up on this machine. \`orchestrator_capabilities\` lists those that are.`,
      );
    }
  }
  const overview = yield* sync.overview;
  const changes = yield* Effect.forEach(names, (setting) =>
    Effect.gen(function* () {
      const shared = (yield* sync.sharedValue(setting)).pipe(
        // Where this machine keeps its own, a change here goes nowhere else.
        Option.filter(
          () => input.onlyHere !== true && machinesReached(overview, setting).length > 1,
        ),
        Option.getOrUndefined,
      );
      const change = { setting, before: sparse[setting], after: next[setting], shared };
      // One made outside T3 Code is here already, but not on the others.
      return sameValue(change.before, change.after) &&
        (shared === undefined || sameRegister(setting, shared.value, change.after))
        ? []
        : [change];
    }),
  ).pipe(Effect.map((all) => all.flat()));
  const reached = new Set(
    changes.flatMap(({ setting }) =>
      machinesReached(overview, setting)
        .filter(({ here }) => here || input.onlyHere !== true)
        .map(({ environmentId }) => environmentId),
    ),
  );
  const machines = overview.machines.filter(
    ({ here, environmentId }) => here || reached.has(environmentId),
  );
  return {
    changes,
    machines,
    overview,
    next,
    names,
    confirmation: yield* askable(
      Confirmations.settingsQuestion(
        changes,
        machines.map(({ label }) => label),
      ),
    ),
  };
});

const shownChange = ({
  setting,
  before,
  after,
}: {
  setting: string;
  before: unknown;
  after: unknown;
}) => {
  const from = withDefault(setting, before);
  const to = withDefault(setting, after);
  return {
    setting,
    ...(from === undefined ? {} : { before: from }),
    ...(to === undefined ? {} : { after: to }),
  };
};

const labelsOf = (overview: SettingsSyncOverview, ids?: ReadonlySet<EnvironmentId>) =>
  overview.machines
    .filter(
      ({ environmentId, here, state }) =>
        ids?.has(environmentId) ?? (here || state !== "not_added"),
    )
    .map(({ label }) => label);

/** What the user has to agree to before `action`, worked out again once they did. */
const planSync = Effect.fn("settingsToolkit.planSync")(function* (input: SettingsSyncToolInput) {
  const sync = yield* SettingsSync.SettingsSync;
  const overview = yield* sync.overview;
  const plain = { overview, preview: null, confirmation: null, seen: undefined };
  const needs = <V>(value: V | undefined, name: string) =>
    value === undefined
      ? Effect.fail(invalid(`\`${input.action}\` needs \`${name}\`.`))
      : Effect.succeed(value);
  if (input.action === "turn_on") {
    const startFrom = yield* needs(input.startFrom, "startFrom");
    const machines =
      input.machines ??
      overview.machines.filter(({ here }) => !here).map(({ environmentId }) => environmentId);
    const preview = yield* sync.preview({ startFrom, machines }).pipe(Effect.mapError(failed));
    return {
      overview,
      preview,
      seen: undefined,
      confirmation: yield* askable(Confirmations.turnOnQuestion(preview)),
      update: { type: "turn_on" as const, startFrom, machines, previewId: preview.id },
    };
  }
  if (!overview.on) return yield* invalid("Settings sync is off. `turn_on` turns it on.");
  if (input.action === "turn_off") return { ...plain, update: { type: "turn_off" as const } };
  if (input.action === "remove_machine") {
    const environmentId = yield* needs(input.machine, "machine");
    return { ...plain, update: { type: "remove_machine" as const, environmentId } };
  }
  const setting = yield* needs(input.setting, "setting");
  if (!settingSyncs(setting)) {
    return yield* invalid(
      `${setting} does not sync. ${outOfBounds(setting) ?? "It belongs to one machine."}`,
    );
  }
  const value = encodeSparseServerSettings(yield* readSaved)[setting];
  if (input.action === "pass_on") {
    return {
      ...plain,
      seen: { value },
      confirmation: yield* askable(
        Confirmations.spreadQuestion(setting, [value], labelsOf(overview)),
      ),
      update: { type: "share" as const, setting },
    };
  }
  const environmentId = input.machine ?? null;
  const excepted = input.action === "keep_own";
  const update = { type: "except" as const, setting, environmentId, excepted };
  if (excepted) return { ...plain, update };
  const shared = yield* sync.sharedValue(setting);
  if (environmentId !== null && Option.isNone(shared)) {
    return yield* invalid(
      `Every machine keeps its own ${setting}. \`follow\` without \`machine\` ends that.`,
    );
  }
  return {
    ...plain,
    seen: environmentId === null ? { value } : undefined,
    confirmation: yield* askable(
      Confirmations.spreadQuestion(
        setting,
        // Ending the exception for all starts from this machine. For one, it takes the others'.
        [environmentId === null ? value : Option.getOrUndefined(shared)?.value],
        environmentId === null ? labelsOf(overview) : labelsOf(overview, new Set([environmentId])),
      ),
    ),
    update,
  };
});

/** So the answer says how it went. A machine that takes longer shows as waiting. */
const reachOthers = Effect.flatMap(SettingsSync.SettingsSync, (sync) =>
  sync.syncNow.pipe(Effect.timeoutOption("5 seconds"), Effect.asVoid),
);

export const layer = McpToolAccess.toLayer(SettingsToolkit, {
  t3_settings_read: McpToolAccess.reads(({ settings, compare }) =>
    read(settings, compare === true),
  ),
  t3_settings_update: McpToolAccess.beforeForwarding(
    McpToolAccess.writesEnvironment(({ environmentId: _, dryRun, approved, ...input }, check) =>
      Effect.gen(function* () {
        const plan = yield* planUpdate(input);
        const result = {
          changes: plan.changes.map(shownChange),
          machines: plan.machines.map(({ label, state }) => ({ machine: label, state })),
          confirmation: plan.confirmation,
          changed: false,
        };
        if (dryRun === true) return result;
        yield* UserConfirmations.require(
          KEY,
          plan.confirmation,
          approved,
          planUpdate(input).pipe(Effect.map(({ confirmation }) => confirmation)),
        );
        yield* check;
        const service = yield* ServerSettings.ServerSettingsService;
        const sync = yield* SettingsSync.SettingsSync;
        if (input.onlyHere === true && plan.overview.on) {
          for (const setting of plan.names) {
            if (!settingSyncs(setting)) continue;
            yield* sync
              .update({
                type: "except",
                setting,
                environmentId: plan.overview.environmentId,
                excepted: true,
              })
              .pipe(Effect.mapError(failed));
          }
        }
        yield* setSaved(service, plan);
        // Only what was just asked about, or needed no asking, and only as it then was.
        yield* sync.vouch(new Map(plan.changes.map(({ setting, after }) => [setting, after])));
        yield* reachOthers;
        const after = yield* sync.overview;
        return {
          ...result,
          machines: after.machines
            .filter(({ environmentId }) =>
              plan.machines.some((machine) => machine.environmentId === environmentId),
            )
            .map(({ label, state }) => ({ machine: label, state })),
          confirmation: null,
          changed: plan.changes.length > 0 || (input.onlyHere === true && plan.overview.on),
        };
      }),
    ),
    (params, ask) =>
      Effect.gen(function* () {
        if (params.dryRun === true) return {};
        const { confirmation } = yield* ask({ ...params, dryRun: true });
        if (confirmation === null) return {};
        yield* UserConfirmations.ask(KEY, confirmation);
        return { approved: confirmation.id };
      }),
  ),
  t3_settings_sync: McpToolAccess.beforeForwarding(
    McpToolAccess.writesEnvironment((input, check) =>
      Effect.gen(function* () {
        const plan = yield* planSync(input);
        if (input.dryRun === true) {
          return {
            sync: plan.overview,
            preview: plan.preview,
            confirmation: plan.confirmation,
            changed: false,
          };
        }
        yield* UserConfirmations.require(
          KEY,
          plan.confirmation,
          input.approved,
          planSync(input).pipe(Effect.map(({ confirmation }) => confirmation)),
        );
        yield* check;
        const sync = yield* SettingsSync.SettingsSync;
        yield* sync.update(plan.update, plan.seen).pipe(Effect.mapError(failed));
        yield* reachOthers;
        return {
          sync: yield* sync.overview,
          preview: plan.preview,
          confirmation: null,
          changed: true,
        };
      }),
    ),
    (params, ask) =>
      Effect.gen(function* () {
        if (params.dryRun === true) return {};
        const { confirmation } = yield* ask({ ...params, dryRun: true });
        if (confirmation === null) return {};
        yield* UserConfirmations.ask(KEY, confirmation);
        return { approved: confirmation.id };
      }),
  ),
});

const setSaved = (
  service: ServerSettings.ServerSettingsService["Service"],
  plan: { readonly names: ReadonlySet<string>; readonly next: Readonly<Record<string, unknown>> },
) =>
  service
    .updateSavedSettings((saved) => {
      const decoded = decodeSparseServerSettings(
        Object.fromEntries(Object.entries(plan.next).filter(([key]) => plan.names.has(key))),
      );
      const picked = Object.fromEntries(
        Object.entries(decoded).filter(([key]) => plan.names.has(key)),
      );
      return withMirroredSettings({ ...saved, ...picked } as Settings, plan.names);
    })
    .pipe(Effect.mapError(failed));
