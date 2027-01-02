import {
  StorageDevicesReadResult,
  StorageDeviceUpdateResult,
} from "@t3tools/contracts/threadBackupTools";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Argument from "effect/cli/Argument";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";

import { jsonFlag, LiveUsageError, liveLocationFlags, printJson } from "./liveRpc.ts";
import {
  machineFlag,
  type MachineTools,
  readTypedSecret,
  withMachineTools,
} from "./machineTools.ts";

const CLIENT = "t3 storage-devices cli";

const commonFlags = { ...liveLocationFlags, machine: machineFlag, json: jsonFlag };
const fieldFlags = {
  label: Flag.String("name").pipe(
    Flag.withDescription("What to call it. Its address otherwise."),
    Flag.optional,
  ),
  port: Flag.Int("port").pipe(Flag.withDescription("SSH port, if not 22."), Flag.optional),
  folder: Flag.String("folder").pipe(
    Flag.withDescription(
      "The folder T3 Code uses there: absolute, or within the login's home folder. Otherwise t3code.",
    ),
    Flag.optional,
  ),
  password: Flag.String("password").pipe(
    Flag.withDescription(
      "Only takes -, which reads the login's password from stdin. Otherwise you are asked for it, if it is needed. It is used once and not saved.",
    ),
    Flag.optional,
  ),
};
const deviceArgument = Argument.String("device").pipe(
  Argument.withDescription("The storage device, by name or id."),
);

const given = (fields: Readonly<Record<string, Option.Option<unknown>>>) =>
  Object.fromEntries(
    Object.entries(fields).flatMap(([name, value]) =>
      Option.isNone(value) ? [] : [[name, value.value]],
    ),
  );

const readDevices = (tools: MachineTools) =>
  tools.call("t3_storage_devices_read", {}, StorageDevicesReadResult);

const findDeviceId = Effect.fn("cli.storageDevices.findDeviceId")(function* (
  tools: MachineTools,
  wanted: string,
) {
  const { devices } = yield* readDevices(tools);
  const matching = devices.filter(({ label, id }) => label === wanted || id === wanted);
  if (matching.length === 1) return matching[0]!.id;
  return yield* new LiveUsageError({
    detail: `No single storage device matches '${wanted}'. There are: ${devices.map(({ label, id }) => `${label} (${id})`).join(", ") || "none"}.`,
  });
});

/** Plans, asks for what it needs, then changes. */
const update = Effect.fn("cli.storageDevices.update")(function* (
  tools: MachineTools,
  change: Readonly<Record<string, unknown>>,
  password: Option.Option<string>,
) {
  const call = (args: Readonly<Record<string, unknown>>) =>
    tools.call("t3_storage_device_update", args, StorageDeviceUpdateResult);
  const { confirmation, needsPassword } = yield* call({ ...change, dryRun: true });
  yield* tools.confirm(confirmation);
  const typed = needsPassword
    ? yield* readTypedSecret("password", password, "Password for the storage device:")
    : undefined;
  const result = yield* call({
    ...change,
    ...(typed === undefined ? {} : { passwordRef: yield* tools.handOver(typed) }),
  });
  for (const effect of result.effects) yield* Console.error(effect);
  return result;
});

const listCommand = Command.make("list", commonFlags).pipe(
  Command.withDescription("List the storage devices a machine knows, and whether each answers."),
  Command.withHandler((flags) =>
    withMachineTools(
      flags,
      CLIENT,
      Effect.fn("cli.storageDevices.list")(function* (tools) {
        const { devices } = yield* readDevices(tools);
        if (flags.json) return yield* printJson(devices);
        if (devices.length === 0) return yield* Console.log("There are no storage devices.");
        for (const device of devices) {
          yield* Console.log(
            `${device.label}  ${device.id}  ${device.username}@${device.host}${device.port === null ? "" : `:${device.port}`} ${device.folder}${device.sharedBy === null ? "" : `, added on ${device.sharedBy.label}`}${device.status === "reachable" ? "" : `: ${device.message ?? "does not answer"}`}`,
          );
        }
      }),
    ),
  ),
);

const addCommand = Command.make("add", {
  ...commonFlags,
  ...fieldFlags,
  host: Argument.String("host").pipe(
    Argument.withDescription("Its name or address on your network."),
  ),
  username: Flag.String("user").pipe(
    Flag.withDescription("The login there. It needs a home folder."),
  ),
}).pipe(
  Command.withDescription(
    "Add a device you can reach over SSH, such as a NAS, for thread backups and T3 Code updates. Asks you whether its host key is right.",
  ),
  Command.withHandler((flags) =>
    withMachineTools(
      flags,
      CLIENT,
      Effect.fn("cli.storageDevices.add")(function* (tools) {
        const { device } = yield* update(
          tools,
          {
            device: {
              host: flags.host,
              username: flags.username,
              ...given({ label: flags.label, port: flags.port, folder: flags.folder }),
            },
          },
          flags.password,
        );
        if (flags.json) return yield* printJson(device);
        yield* Console.log(`Added ${device?.label ?? flags.host}.`);
      }),
    ),
  ),
);

const changeCommand = Command.make("change", {
  ...commonFlags,
  ...fieldFlags,
  device: deviceArgument,
  host: Flag.String("host").pipe(
    Flag.withDescription("Its new name or address on your network."),
    Flag.optional,
  ),
  username: Flag.String("user").pipe(Flag.withDescription("Another login there."), Flag.optional),
}).pipe(
  Command.withDescription(
    "Change a storage device's name or address. With nothing to change, connect to it again, such as after a reinstall.",
  ),
  Command.withHandler((flags) =>
    withMachineTools(
      flags,
      CLIENT,
      Effect.fn("cli.storageDevices.change")(function* (tools) {
        const { label, host, port, username, folder } = flags;
        const { device } = yield* update(
          tools,
          {
            deviceId: yield* findDeviceId(tools, flags.device),
            device: given({ label, host, port, username, folder }),
          },
          flags.password,
        );
        if (flags.json) return yield* printJson(device);
        yield* Console.log(`Changed ${device?.label ?? flags.device}.`);
      }),
    ),
  ),
);

const removeCommand = Command.make("remove", { ...commonFlags, device: deviceArgument }).pipe(
  Command.withDescription(
    "Stop using a storage device. What is saved there stays. Refused while threads live on it.",
  ),
  Command.withHandler((flags) =>
    withMachineTools(
      flags,
      CLIENT,
      Effect.fn("cli.storageDevices.remove")(function* (tools) {
        const result = yield* update(
          tools,
          { deviceId: yield* findDeviceId(tools, flags.device), device: null },
          Option.none(),
        );
        if (flags.json) return yield* printJson({ effects: result.effects });
        yield* Console.log(`Removed ${flags.device}.`);
      }),
    ),
  ),
);

export const storageDevicesCommand = Command.make("storage-devices").pipe(
  Command.withDescription("List, add, change and remove storage devices, such as a NAS."),
  Command.withSubcommands([listCommand, addCommand, changeCommand, removeCommand]),
);
