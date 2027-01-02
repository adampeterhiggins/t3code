/** `t3 settings` on other machines: the same tools agents use, with the user here to confirm. */
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  type SettingReading,
  SettingsReadResult,
  type SettingsSyncMachineState,
  type SettingsSyncOverview,
  SettingsSyncToolResult,
  SettingsUpdateToolResult,
} from "@t3tools/contracts/settingsSync";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Argument from "effect/cli/Argument";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";

import { jsonFlag, liveLocationFlags, LiveUsageError, printJson } from "./liveRpc.ts";
import { machineFlag, type MachineTools, withMachineTools } from "./machineTools.ts";

export const SETTINGS_CLIENT = "t3 settings";

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const shown = (value: unknown) => (value === undefined ? "(not set)" : encodeJson(value));

export const readOn = (tools: MachineTools, args: Readonly<Record<string, unknown>> = {}) =>
  tools.call("t3_settings_read", args, SettingsReadResult);

/** Changes settings, asking first when the machine says only the user may. */
export const updateOn = Effect.fn("cli.settings.updateOn")(function* (
  tools: MachineTools,
  change: Readonly<Record<string, unknown>>,
) {
  const call = (args: Readonly<Record<string, unknown>>) =>
    tools.call("t3_settings_update", args, SettingsUpdateToolResult);
  const { confirmation } = yield* call({ ...change, dryRun: true });
  yield* tools.confirm(confirmation);
  return yield* call(change);
});

const SYNC_NOTE: Readonly<Record<SettingReading["sync"], string>> = {
  synced: "synced",
  kept_here: "keeps its own",
  waiting_for_user: "changed here; `t3 settings sync pass-on` sends it to the other machines",
  held: "another machine's value could not be used here",
  off: "",
  never: "",
};

export const formatReadings = (settings: ReadonlyArray<SettingReading>) =>
  settings.flatMap(({ setting, value, hidden, source, sync, elsewhere }) => {
    const notes = [
      ...(source === "administrator" ? ["set by your administrator"] : []),
      ...(SYNC_NOTE[sync] === "" ? [] : [SYNC_NOTE[sync]]),
    ];
    return [
      `${setting} = ${hidden ?? shown(value)}${notes.length === 0 ? "" : `  # ${notes.join("; ")}`}`,
      ...(elsewhere ?? []).map((other) => `  ${other.machine}: ${shown(other.value)}`),
    ];
  });

const STATES: Readonly<Record<SettingsSyncMachineState, string>> = {
  synced: "up to date",
  waiting: "waiting to hear of the latest changes",
  offline: "offline; it gets the changes when it is back",
  not_added: "not syncing",
  no_link: "not linked to this machine",
  limited: "linked without full access, so settings cannot sync",
  expired: "its link ended; link it again",
  old: "runs a T3 Code without settings sync; update it",
  unreadable: "its settings.json cannot be read",
  other_sync: "syncs with other machines already; add this one from there, or turn that off first",
  lost_track: "lost what it kept about settings sync; turn sync on again",
};

const HELD: Readonly<Record<string, string>> = {
  untrusted: "loosens something, and came from a machine without a full-access link to it",
  provider: "names a provider it does not have",
  version: "its T3 Code does not know this value",
  managed: "set by its administrator",
  failed: "could not be saved",
};

const formatSync = (sync: SettingsSyncOverview) => {
  const label = (id: EnvironmentId | null) =>
    id === null
      ? "every machine"
      : (sync.machines.find(({ environmentId }) => environmentId === id)?.label ?? id);
  return [
    sync.on ? "Settings sync is on." : "Settings sync is off.",
    ...sync.machines.flatMap((machine) => [
      `${machine.label}${machine.here ? " (this machine)" : ""}: ${STATES[machine.state]}`,
      ...(machine.waiting.length === 0 ? [] : [`  not there yet: ${machine.waiting.join(", ")}`]),
      ...machine.held.map(
        ({ setting, reason }) => `  keeps its own ${setting}: ${HELD[reason] ?? reason}`,
      ),
      ...(machine.unsent.length === 0
        ? []
        : [`  changed there outside T3 Code, not passed on: ${machine.unsent.join(", ")}`]),
    ]),
    ...(sync.exceptions.length === 0
      ? []
      : [
          "Exceptions:",
          ...sync.exceptions.map(
            ({ setting, environmentId }) =>
              `  ${setting}: ${label(environmentId)} keeps its own value`,
          ),
        ]),
  ];
};

const findMachine = Effect.fn("cli.settings.findMachine")(function* (
  { machines }: SettingsSyncOverview,
  wanted: string,
) {
  const matching = machines.filter(
    ({ environmentId, label }) =>
      environmentId === wanted || label.toLowerCase() === wanted.toLowerCase(),
  );
  if (matching.length === 1) return matching[0]!.environmentId;
  return yield* new LiveUsageError({
    detail: `No single machine matches '${wanted}'. There are: ${machines.map(({ label, environmentId }) => `${label} (${environmentId})`).join(", ")}.`,
  });
});

const changeSync = Effect.fn("cli.settings.changeSync")(function* (
  flags: { readonly json: boolean },
  tools: MachineTools,
  change: Readonly<Record<string, unknown>>,
) {
  const call = (args: Readonly<Record<string, unknown>>) =>
    tools.call("t3_settings_sync", args, SettingsSyncToolResult);
  const planned = yield* call({ ...change, dryRun: true });
  yield* tools.confirm(planned.confirmation);
  const { sync } = yield* call(change);
  if (flags.json) return yield* printJson(sync);
  for (const line of formatSync(sync)) yield* Console.log(line);
});

const commonFlags = { ...liveLocationFlags, machine: machineFlag, json: jsonFlag };

const settingArgument = Argument.String("setting").pipe(
  Argument.withDescription("The setting's name, as `t3 settings show` prints it."),
);
const forFlag = Flag.String("for").pipe(
  Flag.withDescription("Only for this machine, by name or environment id."),
  Flag.optional,
);

const syncStatusCommand = Command.make("status", commonFlags).pipe(
  Command.withDescription("Say which machines are up to date, and what keeps its own value."),
  Command.withHandler((flags) =>
    withMachineTools(
      flags,
      SETTINGS_CLIENT,
      Effect.fn("cli.settings.syncStatus")(function* (tools) {
        const { sync } = yield* readOn(tools, { settings: [] });
        if (flags.json) return yield* printJson(sync);
        for (const line of formatSync(sync)) yield* Console.log(line);
      }),
    ),
  ),
);

const syncOnCommand = Command.make("on", {
  ...commonFlags,
  from: Flag.String("from").pipe(
    Flag.withDescription("The machine whose settings the others get, by name or environment id."),
    Flag.optional,
  ),
  with: Flag.String("with").pipe(
    Flag.withDescription("Only sync with this machine. Repeatable. Without it, all linked ones."),
    Flag.atLeast(0),
  ),
}).pipe(
  Command.withDescription(
    "Keep the settings of your machines the same, or add machines. Shows what changes on each first.",
  ),
  Command.withHandler((flags) =>
    withMachineTools(
      flags,
      SETTINGS_CLIENT,
      Effect.fn("cli.settings.syncOn")(function* (tools) {
        const { sync } = yield* readOn(tools, { settings: [] });
        if (Option.isNone(flags.from) && !sync.on) {
          return yield* new LiveUsageError({
            detail: `Say whose settings the others get, with --from. There are: ${sync.machines.map(({ label }) => label).join(", ")}.`,
          });
        }
        yield* changeSync(flags, tools, {
          action: "turn_on",
          startFrom: Option.isSome(flags.from)
            ? yield* findMachine(sync, flags.from.value)
            : sync.environmentId,
          ...(flags.with.length === 0
            ? {}
            : { machines: yield* Effect.forEach(flags.with, (name) => findMachine(sync, name)) }),
        });
      }),
    ),
  ),
);

const syncOffCommand = Command.make("off", commonFlags).pipe(
  Command.withDescription("Stop syncing. Every machine keeps the settings it has now."),
  Command.withHandler((flags) =>
    withMachineTools(flags, SETTINGS_CLIENT, (tools) =>
      changeSync(flags, tools, { action: "turn_off" }),
    ),
  ),
);

const syncRemoveCommand = Command.make("remove", {
  ...commonFlags,
  name: Argument.String("name").pipe(
    Argument.withDescription("The machine, by name or environment id."),
  ),
}).pipe(
  Command.withDescription("Stop syncing one machine. It keeps the settings it has now."),
  Command.withHandler((flags) =>
    withMachineTools(
      flags,
      SETTINGS_CLIENT,
      Effect.fn("cli.settings.syncRemove")(function* (tools) {
        const { sync } = yield* readOn(tools, { settings: [] });
        const machine = yield* findMachine(sync, flags.name);
        yield* changeSync(flags, tools, { action: "remove_machine", machine });
      }),
    ),
  ),
);

const exceptionCommand = (
  name: "keep-own" | "follow",
  action: "keep_own" | "follow",
  description: string,
) =>
  Command.make(name, { ...commonFlags, setting: settingArgument, for: forFlag }).pipe(
    Command.withDescription(description),
    Command.withHandler((flags) =>
      withMachineTools(
        flags,
        SETTINGS_CLIENT,
        Effect.fn("cli.settings.syncException")(function* (tools) {
          const { sync } = yield* readOn(tools, { settings: [] });
          yield* changeSync(flags, tools, {
            action,
            setting: flags.setting,
            ...(Option.isNone(flags.for)
              ? {}
              : { machine: yield* findMachine(sync, flags.for.value) }),
          });
        }),
      ),
    ),
  );

const syncPassOnCommand = Command.make("pass-on", {
  ...commonFlags,
  setting: settingArgument,
}).pipe(
  Command.withDescription("Send a change made outside T3 Code to the other machines."),
  Command.withHandler((flags) =>
    withMachineTools(flags, SETTINGS_CLIENT, (tools) =>
      changeSync(flags, tools, { action: "pass_on", setting: flags.setting }),
    ),
  ),
);

export const settingsSyncCommand = Command.make("sync").pipe(
  Command.withDescription("Keep settings the same on your linked machines, or except some."),
  Command.withSubcommands([
    syncStatusCommand,
    syncOnCommand,
    syncOffCommand,
    syncRemoveCommand,
    exceptionCommand(
      "keep-own",
      "keep_own",
      "Stop syncing one setting: with --for to one machine, without it to any.",
    ),
    exceptionCommand("follow", "follow", "Sync a setting again after `keep-own`."),
    syncPassOnCommand,
  ]),
);

export const settingsCompareCommand = Command.make("compare", {
  ...commonFlags,
  keys: Argument.String("key").pipe(
    Argument.withDescription("Settings to compare. Without any, all that differ."),
    Argument.variadic(),
  ),
}).pipe(
  Command.withDescription("Show where your machines' settings differ."),
  Command.withHandler((flags) =>
    withMachineTools(
      flags,
      SETTINGS_CLIENT,
      Effect.fn("cli.settings.compare")(function* (tools) {
        const { settings, unanswered } = yield* readOn(tools, {
          compare: true,
          ...(flags.keys.length === 0 ? {} : { settings: flags.keys }),
        });
        if (flags.json) return yield* printJson({ settings, unanswered });
        for (const line of formatReadings(settings)) yield* Console.log(line);
        if (settings.length === 0) yield* Console.log("No settings differ.");
        if (unanswered.length > 0) {
          yield* Console.error(
            `No answer from ${unanswered.join(", ")}. \`t3 settings sync status\` says why.`,
          );
        }
      }),
    ),
  ),
);
