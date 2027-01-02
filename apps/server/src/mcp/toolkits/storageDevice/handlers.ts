import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import {
  type StorageDevice,
  STORAGE_DEVICE_DEFAULT_FOLDER,
  type StorageDeviceError,
} from "@t3tools/contracts/storageDevice";
import type {
  StorageDeviceUpdateInput,
  StorageDeviceUpdateResult,
} from "@t3tools/contracts/threadBackupTools";
import * as Effect from "effect/Effect";

import * as DesktopBuilds from "../../../desktopBuilds/DesktopBuilds.ts";
import * as SigningCertificate from "../../../desktopBuilds/SigningCertificate.ts";
import * as ServerEnvironment from "../../../environment/ServerEnvironment.ts";
import * as StorageDevices from "../../../storageDevices/StorageDevices.ts";
import type { FoundFile } from "../../../storageDevices/StorageFiles.ts";
import * as ThreadBackups from "../../../threadBackups/ThreadBackups.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as UserConfirmations from "../../UserConfirmations.ts";
import * as userSecrets from "../../userSecrets.ts";
import { StorageDeviceToolkit } from "./tools.ts";

const PASSWORD_PARAM = "passwordRef";
const CONFIRMATION = "storage-device";

const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });
const refused = (error: StorageDeviceError) =>
  new OrchestratorMcpFailure({
    code:
      error.reason === "unreachable" || error.reason === "storage"
        ? "orchestration_error"
        : "invalid_request",
    message: error.message,
  });
const passwordNeeded = invalid(
  "It does not let this machine in yet, so it needs the login's password once. Call `request_secret` for it, without `delivery`, and pass its `secretRef` as `passwordRef`. Never ask for it in chat.",
);

interface Plan {
  readonly effects: ReadonlyArray<string>;
  readonly question: string | null;
  readonly needsPassword: boolean;
  /** Given to what connects there, which accepts this key and no other. */
  readonly hostKey?: string;
}

const machines = (count: number) => `${count} linked ${count === 1 ? "machine" : "machines"}`;

const hostKeyQuestion = (host: string, { hostKey, standing }: StorageDevices.StorageDeviceCheck) =>
  standing === "trusted"
    ? null
    : standing === "new"
      ? `Trust the storage device at ${host}?\nIt answers with the host key ${hostKey}. Check that the device itself shows the same one before you allow this.`
      : `Trust a different storage device at ${host}?\nIt now answers with the host key ${hostKey}, which is not the one trusted before. Something else may be answering in its place. Allow this only if you know why it changed, such as after a reinstall.`;

const planAdd = Effect.fn("storageDevice.planAdd")(function* (
  device: Omit<StorageDevice, "id">,
): Effect.fn.Return<
  Plan,
  OrchestratorMcpFailure,
  | StorageDevices.StorageDevices
  | SigningCertificate.SigningCertificate
  | ServerEnvironment.ServerEnvironment
> {
  const devices = yield* StorageDevices.StorageDevices;
  const checked = yield* devices.check(device).pipe(Effect.mapError(refused));
  const certificates = yield* (yield* SigningCertificate.SigningCertificate).list;
  const { label } = yield* (yield* ServerEnvironment.ServerEnvironment).getDescriptor;
  return {
    effects: [
      `Nothing is backed up to ${device.label} until a machine is set to back up there.`,
      `${label} now also looks for T3 Code updates there, and so do its linked machines. They can back up there too.`,
      ...(certificates === null
        ? []
        : [
            `Your Macs share their signing certificates, so an encrypted copy is kept on ${device.label} as well.`,
          ]),
    ],
    question: hostKeyQuestion(device.host, checked),
    needsPassword: !checked.admitted,
    hostKey: checked.hostKey,
  };
});

/** A device added on the machine that is asked. Only that one can change it. */
const ownDevice = Effect.fn("storageDevice.ownDevice")(function* (id: string) {
  const devices = yield* StorageDevices.StorageDevices;
  const known = (yield* devices.all).find(({ device }) => device.id === id);
  if (known === undefined) {
    return yield* invalid("There is no storage device with that `deviceId` on this machine.");
  }
  if (known.sharedBy !== null) {
    return yield* invalid(
      `${known.device.label} was added on ${known.sharedBy.label}, so change it there: pass \`environmentId\` "${known.sharedBy.environmentId}".`,
    );
  }
  const { deviceId } = yield* (yield* ThreadBackups.ThreadBackups).settings.pipe(
    Effect.mapError((error) => invalid(error.detail)),
  );
  return { ...known, isBackedUpTo: deviceId === id };
});
type OwnDevice = Effect.Success<ReturnType<typeof ownDevice>>;

const planRemove = Effect.fn("storageDevice.planRemove")(function* ({
  device,
  sharedWith,
  isBackedUpTo,
}: OwnDevice) {
  const backups = yield* ThreadBackups.ThreadBackups;
  const stored = yield* backups
    .storedOn(device.id)
    .pipe(Effect.mapError((error) => invalid(error.detail)));
  if (stored > 0) {
    return yield* invalid(
      `${stored} of this machine's threads live on ${device.label}. Move them back with \`t3_thread_store\` first.`,
    );
  }
  const certificates = yield* (yield* SigningCertificate.SigningCertificate).list;
  const { label } = yield* (yield* ServerEnvironment.ServerEnvironment).getDescriptor;
  const losses = [
    ...(isBackedUpTo
      ? [`${label} then has no backups of its threads from now on, until another device is chosen.`]
      : []),
    ...(sharedWith === 0
      ? []
      : [
          `${machines(sharedWith)} ${sharedWith === 1 ? "uses" : "use"} it through ${label} and ${sharedWith === 1 ? "loses" : "lose"} it too. Any that back up there stop, and threads of theirs that live there cannot be opened until they have it again.`,
        ]),
  ];
  return {
    effects: [
      ...losses,
      `What is saved on ${device.label} stays there, and can be used again after adding it again.`,
      `${label} no longer looks for T3 Code updates there.`,
      ...(certificates === null
        ? []
        : [
            `The encrypted copy of your signing certificates there is deleted. The Macs keep theirs, and one that still uses ${device.label} puts a copy back.`,
          ]),
    ],
    question:
      losses.length === 0
        ? null
        : [`Remove the storage device ${device.label}?`, ...losses].join("\n"),
    needsPassword: false,
  } satisfies Plan;
});

const planChange = Effect.fn("storageDevice.planChange")(function* (
  { device: before, isBackedUpTo, sharedWith }: OwnDevice,
  after: StorageDevice,
  fields: NonNullable<StorageDeviceUpdateInput["device"]>,
) {
  const hasMoved = StorageDevices.placeOf(before) !== StorageDevices.placeOf(after);
  // With nothing named, it is to connect again, such as after the device was reinstalled.
  if (!hasMoved && fields.label !== undefined) {
    return { effects: [], question: null, needsPassword: false } satisfies Plan;
  }
  const devices = yield* StorageDevices.StorageDevices;
  const checked = yield* devices.check(after).pipe(Effect.mapError(refused));
  const certificates = yield* (yield* SigningCertificate.SigningCertificate).list;
  const others = `${machines(sharedWith)} may back up there or keep threads there. Unless all the files are at the new place, those backups stop and those threads cannot be opened.`;
  return {
    effects: hasMoved
      ? [
          "Nothing is moved: what is at the old place stays there.",
          ...(isBackedUpTo
            ? ["Backups carry on at the new place, which has to hold the same backups already."]
            : []),
          "T3 Code updates are looked for at the new place from now on.",
          ...(certificates === null
            ? []
            : [
                "An encrypted copy of your signing certificates is kept at the new place too. The one at the old place stays.",
              ]),
          ...(before.host === after.host && before.username === after.username
            ? []
            : ["The old login still accepts this machine's key, marked `t3code-updates`."]),
          ...(sharedWith === 0
            ? []
            : [
                `${machines(sharedWith)} can use it again after ${sharedWith === 1 ? "its" : "their"} next check for updates.`,
                others,
              ]),
        ]
      : [],
    question:
      [
        hostKeyQuestion(after.host, checked) ?? [],
        hasMoved && sharedWith > 0 ? `Move ${before.label} for other machines too?\n${others}` : [],
      ]
        .flat()
        .join("\n\n") || null,
    needsPassword: !checked.admitted,
    hostKey: checked.hostKey,
  } satisfies Plan;
});

type PlanServices = Effect.Services<ReturnType<typeof ownDevice> | ReturnType<typeof planRemove>>;

const update = Effect.fn("storageDevice.update")(function* (
  {
    deviceId,
    device: fields,
    dryRun,
    passwordRef,
    password: sentPassword,
    approved,
  }: StorageDeviceUpdateInput,
  check: Effect.Effect<unknown, OrchestratorMcpFailure, McpToolAccess.CheckServices>,
) {
  yield* userSecrets.check(PASSWORD_PARAM, passwordRef, sentPassword);
  const devices = yield* StorageDevices.StorageDevices;
  const backups = yield* ThreadBackups.ThreadBackups;

  /** Ends with what was planned, or with everything the change needs. */
  const settle = Effect.fnUntraced(function* (
    plan: Plan,
    device: StorageDevice | null,
    again?: Effect.Effect<Plan, OrchestratorMcpFailure, PlanServices>,
  ) {
    const confirmationOf = ({ question }: Plan) =>
      question === null
        ? null
        : UserConfirmations.makeConfirmation(question, [deviceId ?? null, device]);
    const confirmation = confirmationOf(plan);
    if (dryRun === true) {
      return {
        planned: {
          device,
          effects: plan.effects,
          needsPassword: plan.needsPassword,
          confirmation,
          changed: false,
        } satisfies StorageDeviceUpdateResult,
      };
    }
    if (plan.needsPassword && passwordRef === undefined && sentPassword === undefined) {
      return yield* passwordNeeded;
    }
    yield* UserConfirmations.require(
      CONFIRMATION,
      confirmation,
      approved,
      again && Effect.map(again, confirmationOf),
    );
    yield* check;
    const password = plan.needsPassword
      ? yield* userSecrets.read(PASSWORD_PARAM, passwordRef, sentPassword)
      : undefined;
    return { password: password === undefined ? {} : { password } };
  });
  const changed = (device: StorageDevice | null, effects: ReadonlyArray<string>) =>
    ({
      device,
      effects,
      needsPassword: false,
      confirmation: null,
      changed: true,
    }) satisfies StorageDeviceUpdateResult;

  if (deviceId === undefined) {
    const { host, username } = fields ?? {};
    if (host === undefined || username === undefined) {
      return yield* invalid("To add a storage device, give at least its `host` and `username`.");
    }
    const added = {
      label: fields?.label ?? host,
      host,
      username,
      port: fields?.port ?? null,
      folder: fields?.folder ?? STORAGE_DEVICE_DEFAULT_FOLDER,
    };
    const plan = yield* planAdd(added);
    const ready = yield* settle(plan, { id: "new", ...added });
    if (ready.planned !== undefined) return ready.planned;
    const device = yield* devices
      .add({ ...added, ...ready.password }, plan.hostKey)
      .pipe(Effect.mapError(refused));
    return changed(device, plan.effects);
  }

  const own = yield* ownDevice(deviceId);
  if (fields === null) {
    const plan = yield* planRemove(own);
    const ready = yield* settle(plan, null, Effect.flatMap(ownDevice(deviceId), planRemove));
    if (ready.planned !== undefined) return ready.planned;
    const { removed, keysRemain } = yield* backups
      .removeDevice(deviceId)
      .pipe(Effect.mapError(refused));
    if (!removed) return yield* invalid("It was already removed.");
    return changed(null, [
      ...plan.effects,
      ...(keysRemain
        ? [
            `${own.device.label} could not be reached, so it still accepts the keys of your machines. To stop that, delete the \`t3code-updates\` lines from ~/.ssh/authorized_keys there.`,
          ]
        : []),
    ]);
  }

  const after: StorageDevice = { ...own.device, ...fields };
  const plan: Plan = yield* planChange(own, after, fields);
  const ready = yield* settle(plan, after);
  if (ready.planned !== undefined) return ready.planned;
  // All of it, as another call may have changed the device while this one waited for an answer.
  const { id: _, ...place } = after;
  const device = yield* backups
    .changeDevice(deviceId, { ...place, ...ready.password }, plan.hostKey)
    .pipe(Effect.mapError(refused));
  return changed(device, plan.effects);
});

const fileDevice = Effect.fn("storageDevice.fileDevice")(function* (id: string) {
  const devices = yield* StorageDevices.StorageDevices;
  const known = (yield* devices.all).find(({ device }) => device.id === id);
  if (known === undefined) {
    return yield* invalid(
      "There is no storage device with that `deviceId` on this machine. Look in `t3_storage_devices_read`.",
    );
  }
  return { device: known.device, files: devices.files };
});

const deleteQuestion = (label: string, found: ReadonlyArray<FoundFile>) =>
  [
    `Delete ${found.length === 1 ? "this" : `these ${found.length}`} from ${label}?`,
    ...found.map(
      ({ path, type, files }) =>
        `- ${path}${type === "folder" ? ` (folder with ${files} ${files === 1 ? "file" : "files"})` : ""}`,
    ),
    "This cannot be undone.",
  ].join("\n");

export const layer = McpToolAccess.toLayer(StorageDeviceToolkit, {
  t3_storage_files_list: McpToolAccess.writesEnvironment(({ deviceId, path, query }) =>
    Effect.gen(function* () {
      const { device, files } = yield* fileDevice(deviceId);
      return yield* files.list(device, path ?? "~", query).pipe(Effect.mapError(refused));
    }),
  ),
  t3_storage_files_copy: McpToolAccess.writesEnvironment(
    ({ deviceId, to, localPath, devicePath, replace }) =>
      Effect.gen(function* () {
        const { device, files } = yield* fileDevice(deviceId);
        const copy = to === "device" ? files.copyTo : files.copyFrom;
        return yield* copy({ device, localPath, devicePath, replace: replace === true }).pipe(
          Effect.mapError(refused),
        );
      }),
  ),
  t3_storage_files_move: McpToolAccess.writesEnvironment(({ deviceId, from, to }) =>
    Effect.gen(function* () {
      const { device, files } = yield* fileDevice(deviceId);
      return { path: yield* files.move(device, from, to).pipe(Effect.mapError(refused)) };
    }),
  ),
  t3_storage_files_delete: McpToolAccess.writesEnvironment(({ deviceId, paths }, check) =>
    Effect.gen(function* () {
      const { device, files } = yield* fileDevice(deviceId);
      const look = files.inspect(device, paths).pipe(Effect.mapError(refused));
      const confirmationOf = (found: ReadonlyArray<FoundFile>) =>
        UserConfirmations.makeConfirmation(deleteQuestion(device.label, found), deviceId);
      const found = yield* look;
      yield* UserConfirmations.require(
        "storage-files-delete",
        confirmationOf(found),
        undefined,
        Effect.map(look, confirmationOf),
        "They can do it on the device itself.",
      );
      yield* check;
      yield* files.remove(device, found).pipe(Effect.mapError(refused));
      return { deleted: found.map((file) => file.path) };
    }),
  ),
  t3_storage_devices_read: McpToolAccess.writesEnvironment(() =>
    Effect.gen(function* () {
      const builds = yield* DesktopBuilds.DesktopBuilds;
      return { devices: yield* builds.storageDevices };
    }),
  ),
  t3_storage_device_update: McpToolAccess.beforeForwarding(
    McpToolAccess.writesEnvironment(update),
    (params, ask) =>
      Effect.gen(function* () {
        yield* userSecrets.check(PASSWORD_PARAM, params.passwordRef, params.password);
        if (params.dryRun === true) return {};
        const { confirmation, needsPassword } = yield* ask({ ...params, dryRun: true });
        if (needsPassword && params.passwordRef === undefined) return yield* passwordNeeded;
        if (confirmation !== null) yield* UserConfirmations.ask(CONFIRMATION, confirmation);
        return {
          approved: confirmation?.id,
          password: needsPassword
            ? yield* userSecrets.read(PASSWORD_PARAM, params.passwordRef)
            : undefined,
        };
      }),
  ),
});
