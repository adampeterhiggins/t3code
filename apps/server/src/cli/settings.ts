import {
  DEFAULT_SERVER_SETTINGS,
  PROJECT_SCOPED_SERVER_SETTING_KEYS,
  ServerSettings,
  ServerSettingsPatch,
} from "@t3tools/contracts/settings";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Argument from "effect/cli/Argument";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";

import {
  jsonFlag,
  reportLiveErrors,
  loadLiveShell,
  LiveUsageError,
  resolveLiveProject,
  liveLocationFlags,
  printJson,
  rpc,
  withLiveRpc,
  loadLiveSettings,
  type LiveRpcClient,
} from "./liveRpc.ts";
import { confirmInTerminal, machineFlag, withMachineTools } from "./machineTools.ts";
import {
  formatReadings,
  readOn,
  SETTINGS_CLIENT,
  settingsCompareCommand,
  settingsSyncCommand,
  updateOn,
} from "./settingsMachines.ts";

type JsonObject = Readonly<Record<string, unknown>>;

const isObject = (value: unknown): value is JsonObject =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const encodeSettings = Schema.encodeSync(ServerSettings);
const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));
const decodePatch = Schema.decodeUnknownEffect(ServerSettingsPatch);
const WRITABLE_KEYS: ReadonlySet<string> = new Set(Object.keys(ServerSettingsPatch.fields));
const PROJECT_KEYS: ReadonlySet<string> = new Set([
  ...PROJECT_SCOPED_SERVER_SETTING_KEYS,
  "providerInstances",
]);
const DEFAULTS: JsonObject = encodeSettings(DEFAULT_SERVER_SETTINGS);

/** Plain JSON when the text parses as JSON, so `true`, `3`, and `null` keep their types. */
export const parseSettingValue = (raw: string): unknown =>
  Option.getOrElse(decodeJson(raw), () => raw);

/**
 * Map keys such as `sourceControlHosts.github.com` contain dots, so each step
 * takes the longest run of segments that names an existing key.
 */
export const splitKeyPath = (root: unknown, key: string): ReadonlyArray<string> => {
  const parts = key.split(".");
  const segments: Array<string> = [];
  let node = root;
  let index = 0;
  while (index < parts.length) {
    let end = index + 1;
    if (isObject(node)) {
      for (let candidate = parts.length; candidate > index + 1; candidate -= 1) {
        if (Object.hasOwn(node, parts.slice(index, candidate).join("."))) {
          end = candidate;
          break;
        }
      }
    }
    const segment = parts.slice(index, end).join(".");
    segments.push(segment);
    node = isObject(node) ? node[segment] : undefined;
    index = end;
  }
  return segments;
};

const getAtPath = (root: unknown, segments: ReadonlyArray<string>): unknown => {
  let node = root;
  for (const segment of segments) {
    if (!isObject(node) || !Object.hasOwn(node, segment)) return undefined;
    node = node[segment];
  }
  return node;
};

const setAtPath = (root: unknown, segments: ReadonlyArray<string>, value: unknown): unknown => {
  const [head, ...rest] = segments;
  if (head === undefined) return value;
  const node = isObject(root) ? root : {};
  return { ...node, [head]: setAtPath(node[head], rest, value) };
};

const deleteAtPath = (root: unknown, segments: ReadonlyArray<string>): unknown => {
  const [head, ...rest] = segments;
  if (head === undefined || !isObject(root) || !Object.hasOwn(root, head)) return root;
  if (rest.length === 0) {
    const { [head]: _removed, ...remaining } = root;
    return remaining;
  }
  return { ...root, [head]: deleteAtPath(root[head], rest) };
};

const usage = (detail: string) => new LiveUsageError({ detail });

/**
 * Sends the whole top-level value with the one path changed. Keys differ in
 * how the server applies a patch (deep merge, whole replacement, per-entry
 * merge), and a full value means the same thing under all three. Secrets come
 * back from `getSettings` as the redaction marker, which the server keeps.
 */
export const buildSettingsPatch = (
  current: JsonObject,
  key: string,
  value: unknown,
): Effect.Effect<JsonObject, LiveUsageError> => {
  const [top, ...rest] = splitKeyPath(current, key);
  if (top === undefined || !WRITABLE_KEYS.has(top)) {
    return Effect.fail(usage(`'${top ?? key}' is not a setting t3 can change.`));
  }
  return Effect.succeed({
    [top]: rest.length === 0 ? value : setAtPath(current[top], rest, value),
  });
};

export const buildResetPatch = (
  current: JsonObject,
  key: string,
): Effect.Effect<JsonObject, LiveUsageError> => {
  const segments = splitKeyPath(current, key);
  const fallback = getAtPath(DEFAULTS, segments);
  if (fallback === undefined) {
    return Effect.fail(
      usage(`'${key}' has no default. Set it instead, for example to null or {}.`),
    );
  }
  return buildSettingsPatch(current, key, fallback);
};

/**
 * A project's entry replaces the stored one whole, so the edited entry is sent
 * complete; an emptied entry is sent as null, which removes it.
 */
export const buildProjectOverridePatch = (
  current: JsonObject,
  projectId: string,
  key: string,
  value: { readonly set: unknown } | "unset",
): Effect.Effect<JsonObject, LiveUsageError> => {
  const entry = getAtPath(current, ["projectSettingsOverrides", projectId]) ?? {};
  const segments = splitKeyPath(entry, key);
  const top = segments[0];
  if (top === undefined || !PROJECT_KEYS.has(top)) {
    return Effect.fail(usage(`'${top ?? key}' cannot be overridden per project.`));
  }
  // An entry without `providerInstances` keeps the stored map, so clearing it sends an empty one.
  const next =
    value !== "unset"
      ? setAtPath(entry, segments, value.set)
      : top === "providerInstances" && segments.length === 1
        ? setAtPath(entry, segments, {})
        : deleteAtPath(entry, segments);
  const empty =
    isObject(next) &&
    Object.entries(next).every(
      ([field, fieldValue]) =>
        field === "providerInstances" &&
        isObject(fieldValue) &&
        Object.keys(fieldValue).length === 0,
    );
  return Effect.succeed({ projectSettingsOverrides: { [projectId]: empty ? null : next } });
};

/** One `path = json` line per leaf, so every printed path works with `set`. */
export const flattenSettings = (
  value: unknown,
  prefix: string,
): ReadonlyArray<readonly [string, string]> => {
  if (isObject(value) && (prefix === "" || Object.keys(value).length > 0)) {
    return Object.entries(value).flatMap(([key, child]) =>
      flattenSettings(child, prefix === "" ? key : `${prefix}.${key}`),
    );
  }
  return [[prefix, value === undefined ? "(not set)" : encodeJson(value)]];
};

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

const validatePatch = (patch: JsonObject) =>
  decodePatch(patch).pipe(
    Effect.mapError((error) => usage(`Invalid value: ${oneLine(error.message)}`)),
  );

const readSettings = (client: LiveRpcClient) =>
  loadLiveSettings(client).pipe(Effect.map(encodeSettings));

const resolveProjectId = Effect.fn("cli.settings.resolveProject")(function* (
  client: LiveRpcClient,
  identifier: string,
) {
  const shell = yield* loadLiveShell(client);
  return (yield* resolveLiveProject(shell.projects, identifier)).id;
});

const projectFlag = Flag.String("project").pipe(
  Flag.withDescription(
    "Project id or a path inside the project: read or write that project's override instead.",
  ),
  Flag.optional,
);
const keyArgument = Argument.String("key").pipe(
  Argument.withDescription("Setting key; nested values use dots, like worktreeCleanup.mode."),
);

const printValues = (root: unknown, keys: ReadonlyArray<string>, json: boolean) => {
  const selected =
    keys.length === 0
      ? [["", root] as const]
      : keys.map((key) => [key, getAtPath(root, splitKeyPath(root, key))] as const);
  if (json) {
    return printJson(keys.length === 0 ? root : Object.fromEntries(selected));
  }
  return Effect.forEach(
    selected.flatMap(([key, value]) => flattenSettings(value, key)),
    ([key, value]) => Console.log(`${key} = ${value}`),
    { discard: true },
  );
};

const noProject = reportLiveErrors(
  Effect.fail(usage("--project goes with this machine only. Leave out --machine and --only-here.")),
);

/** Only what is not at its default, as a linked machine lists it. */
const showOnMachine = Effect.fn("cli.settings.showOnMachine")(function* (flags: {
  readonly baseDir: Option.Option<string>;
  readonly machine: Option.Option<string>;
  readonly project: Option.Option<string>;
  readonly keys: ReadonlyArray<string>;
  readonly json: boolean;
}) {
  if (Option.isSome(flags.project)) return yield* noProject;
  yield* withMachineTools(
    flags,
    SETTINGS_CLIENT,
    Effect.fn("cli.settings.showOnMachine.read")(function* (tools) {
      const { settings } = yield* readOn(
        tools,
        flags.keys.length === 0 ? {} : { settings: flags.keys },
      );
      if (flags.json) return yield* printJson(settings);
      for (const line of formatReadings(settings)) yield* Console.log(line);
    }),
  );
});

const settingsShowCommand = Command.make("show", {
  ...liveLocationFlags,
  keys: Argument.String("key").pipe(
    Argument.withDescription("Keys to print. Prints every setting when omitted."),
    Argument.variadic(),
  ),
  project: projectFlag,
  machine: machineFlag,
  json: jsonFlag,
}).pipe(
  Command.withDescription("Print the running server's settings. Secrets are never shown."),
  Command.withHandler((flags) => {
    if (Option.isSome(flags.machine)) return showOnMachine(flags);
    return withLiveRpc(
      flags,
      SETTINGS_CLIENT,
      Effect.fn("cli.settings.show")(function* (client) {
        const settings = yield* readSettings(client);
        const root = yield* Option.match(flags.project, {
          onNone: () => Effect.succeed<unknown>(settings),
          onSome: (identifier) =>
            Effect.map(
              resolveProjectId(client, identifier),
              (projectId) => getAtPath(settings, ["projectSettingsOverrides", projectId]) ?? {},
            ),
        });
        const missing = flags.keys.find(
          (key) => getAtPath(root, splitKeyPath(root, key)) === undefined,
        );
        if (missing !== undefined && Option.isNone(flags.project)) {
          return yield* usage(`No setting named '${missing}'.`);
        }
        yield* printValues(root, flags.keys, flags.json);
      }),
    );
  }),
);

const writeSettings = Effect.fn("cli.settings.write")(function* (
  client: LiveRpcClient,
  input: {
    readonly key: string;
    readonly project: Option.Option<string>;
    readonly value: { readonly set: unknown } | "unset";
  },
) {
  const current = yield* readSettings(client);
  const projectId = Option.isSome(input.project)
    ? yield* resolveProjectId(client, input.project.value)
    : undefined;
  const patch =
    projectId !== undefined
      ? yield* buildProjectOverridePatch(current, projectId, input.key, input.value)
      : input.value === "unset"
        ? yield* buildResetPatch(current, input.key)
        : yield* buildSettingsPatch(current, input.key, input.value.set);
  const decoded = yield* validatePatch(patch);
  const update = client[WS_METHODS.serverUpdateSettings]({ patch: decoded });
  const saved = encodeSettings(
    yield* rpc(
      update.pipe(
        Effect.catchTags({
          SettingConfirmationNeeded: ({ confirmation }) =>
            confirmInTerminal(confirmation, (input) =>
              rpc(client[WS_METHODS.userAnswersSend](input)),
            ).pipe(Effect.andThen(update)),
        }),
      ),
    ),
  );
  const root =
    projectId === undefined
      ? saved
      : (getAtPath(saved, ["projectSettingsOverrides", projectId]) ?? {});
  yield* printValues(root, [input.key], false);
});

/** On a linked machine, or for this one alone: the way agents do it, which takes whole settings. */
const writeOnMachine = Effect.fn("cli.settings.writeOnMachine")(function* (
  flags: {
    readonly baseDir: Option.Option<string>;
    readonly machine: Option.Option<string>;
    readonly project: Option.Option<string>;
    readonly onlyHere: boolean;
    readonly key: string;
  },
  value: { readonly set: unknown } | "unset",
) {
  if (Option.isSome(flags.project)) return yield* noProject;
  yield* withMachineTools(
    { ...flags, json: false },
    SETTINGS_CLIENT,
    Effect.fn("cli.settings.writeOnMachine.update")(function* (tools) {
      const [top = flags.key] = flags.key.split(".");
      const { settings } = yield* readOn(tools, { settings: [top] });
      const current = { [top]: settings[0]?.value };
      const [, ...rest] = splitKeyPath(current, flags.key);
      const next =
        value !== "unset"
          ? setAtPath(current[top], rest, value.set)
          : rest.length === 0
            ? undefined
            : deleteAtPath(current[top], rest);
      const { changes, machines, changed } = yield* updateOn(tools, {
        ...(next === undefined ? { reset: [top] } : { set: { [top]: next } }),
        ...(flags.onlyHere ? { onlyHere: true } : {}),
      });
      for (const change of changes) {
        yield* Console.log(
          `${change.setting} = ${change.after === undefined ? "(not set)" : encodeJson(change.after)}`,
        );
      }
      if (!changed) yield* Console.log("Nothing to change.");
      else if (machines.length > 1) {
        yield* Console.error(`For ${machines.map(({ machine }) => machine).join(", ")}.`);
      } else if (flags.onlyHere) {
        yield* Console.error("This machine keeps its own value from now on.");
      }
    }),
  );
});

const onlyHereFlag = Flag.Boolean("only-here").pipe(
  Flag.withDescription("While settings sync: this machine keeps its own value from now on."),
  Flag.withDefault(false),
);

const settingsSetCommand = Command.make("set", {
  ...liveLocationFlags,
  key: keyArgument,
  value: Argument.String("value").pipe(
    Argument.withDescription("New value, read as JSON when it parses (true, 3, null, {...})."),
  ),
  project: projectFlag,
  machine: machineFlag,
  onlyHere: onlyHereFlag,
}).pipe(
  Command.withDescription(
    "Change a setting. While settings sync, the change reaches your other machines too.",
  ),
  Command.withHandler((flags) => {
    const value = { set: parseSettingValue(flags.value) };
    return Option.isSome(flags.machine) || flags.onlyHere
      ? writeOnMachine(flags, value)
      : withLiveRpc(flags, SETTINGS_CLIENT, (client) =>
          writeSettings(client, { key: flags.key, project: flags.project, value }),
        );
  }),
);

const settingsUnsetCommand = Command.make("unset", {
  ...liveLocationFlags,
  key: keyArgument,
  project: projectFlag,
  machine: machineFlag,
  onlyHere: onlyHereFlag,
}).pipe(
  Command.withDescription(
    "Reset a setting to its default, or with --project remove the project's override.",
  ),
  Command.withHandler((flags) =>
    Option.isSome(flags.machine) || flags.onlyHere
      ? writeOnMachine(flags, "unset")
      : withLiveRpc(flags, SETTINGS_CLIENT, (client) =>
          writeSettings(client, { key: flags.key, project: flags.project, value: "unset" }),
        ),
  ),
);

export const settingsCommand = Command.make("settings").pipe(
  Command.withDescription("Read and change settings, here or on your linked machines."),
  Command.withSubcommands([
    settingsShowCommand,
    settingsSetCommand,
    settingsUnsetCommand,
    settingsCompareCommand,
    settingsSyncCommand,
  ]),
);
