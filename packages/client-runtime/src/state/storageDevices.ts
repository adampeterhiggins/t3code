import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import type { ServerConfig } from "@t3tools/contracts/server";
import {
  STORAGE_DEVICE_DEFAULT_FOLDER,
  StorageDevice,
  type StorageDeviceAddInput,
  type StorageDeviceRemoveResult,
  type StorageDeviceSummary,
} from "@t3tools/contracts/storageDevice";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import type * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { mSource, msg, type M } from "gt-i18n";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { createEnvironmentRpcCommand, createEnvironmentRpcQueryAtomFamily } from "./runtime.ts";

export function createStorageDeviceEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  const list = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:storage-devices:list",
    tag: WS_METHODS.storageDevicesList,
    // Listing signs in to every device, so a list stays fresh briefly.
    staleTimeMs: 10_000,
  });
  const refreshList = (registry: AtomRegistry.AtomRegistry, environmentId: EnvironmentId) =>
    Effect.sync(() => registry.refresh(list({ environmentId, input: {} })));
  return {
    list,
    add: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:storage-devices:add",
      tag: WS_METHODS.storageDevicesAdd,
      onSuccess: ({ environmentId }, registry) => refreshList(registry, environmentId),
    }),
    remove: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:storage-devices:remove",
      tag: WS_METHODS.storageDevicesRemove,
      onSuccess: ({ environmentId }, registry) => refreshList(registry, environmentId),
    }),
  };
}

/** Whether an environment keeps storage devices. */
export const offersStorageDevices = (
  config: Pick<ServerConfig, "environment"> | null | undefined,
): boolean => config?.environment.capabilities.desktopBuilds === true;

/** What someone filled in to add a device. The password is not kept here. */
export interface StorageDeviceDraft {
  readonly label: string;
  /** A host, or `host:port`. */
  readonly address: string;
  readonly username: string;
  readonly folder: string;
}

export const EMPTY_STORAGE_DEVICE_DRAFT: StorageDeviceDraft = {
  label: "",
  address: "",
  username: "",
  folder: STORAGE_DEVICE_DEFAULT_FOLDER,
};

const { host: Host, port: Port, username: Username, folder: Folder } = StorageDevice.fields;
const isHost = Schema.is(Host);
const isPort = Schema.is(Port);
const isUsername = Schema.is(Username);
const isFolder = Schema.is(Folder);
const isLabel = Schema.is(StorageDevice.fields.label);

/** An IPv6 address has more than one colon and takes no port here. */
function splitAddress(address: string) {
  const match = /^([^:]+):(\d+)$/.exec(address);
  return match === null
    ? { host: address, port: null }
    : { host: match[1]!, port: Number(match[2]) };
}

function readDraft(draft: StorageDeviceDraft) {
  const { host, port } = splitAddress(draft.address.trim());
  const username = draft.username.trim();
  const folder = draft.folder.trim();
  // An IP address has no name in it, so it stands whole.
  const name = /^[\d.]+$|:/.test(host) ? host : host.split(".")[0]!;
  const label = draft.label.trim() || name;
  const invalid: ReadonlyArray<keyof StorageDeviceDraft> = [
    ...(isHost(host) && isPort(port) ? [] : (["address"] as const)),
    ...(isLabel(label) ? [] : (["label"] as const)),
    ...(isUsername(username) ? [] : (["username"] as const)),
    ...(isFolder(folder) ? [] : (["folder"] as const)),
  ];
  return { device: { label, host, port, username, folder }, invalid };
}

/** The device to add, or null while a field is missing or cannot be used. */
export function storageDeviceInput(
  draft: StorageDeviceDraft,
  password: string,
): StorageDeviceAddInput | null {
  const { device, invalid } = readDraft(draft);
  if (invalid.length > 0) return null;
  return { ...device, ...(password === "" ? {} : { password: Redacted.make(password) }) };
}

/** What to say about a filled-in field that cannot be used. An empty one is only missing. */
export function storageDeviceDraftProblem(
  draft: StorageDeviceDraft,
  resolve: M = mSource,
): string | null {
  const field = readDraft(draft).invalid.find((name) => draft[name].trim() !== "");
  switch (field) {
    case undefined:
      return null;
    case "address":
      return resolve(msg("Enter a name or IP address, such as nas.local or nas.local:2222."));
    case "username":
      return resolve(msg("A username has only letters, numbers, dots, dashes and underscores."));
    case "folder":
      return resolve(msg("Enter a folder without ~ or .. in it."));
    case "label":
      return resolve(msg("Use a shorter name."));
  }
}

/** Where it is, as `ssh` would name it. */
export const storageDevicePlace = (device: StorageDevice): string =>
  `${device.username}@${device.host}${device.port === null ? "" : `:${device.port}`} · ${device.folder}`;

/** Whether it answers, and what it holds. */
export function storageDeviceStatusText(
  device: StorageDeviceSummary,
  resolve: M = mSource,
): string {
  if (device.status === "unreachable") {
    return device.message ?? resolve(msg("Not answering right now."));
  }
  const holds = [
    device.hasThreadBackups === true ? resolve(msg("Keeps thread backups")) : null,
    device.buildVersion === null
      ? null
      : resolve(msg`Newest update: ${{ version: device.buildVersion }}`),
  ].filter((text) => text !== null);
  return holds.length === 0 ? resolve(msg("Reachable. Nothing saved yet.")) : holds.join(" · ");
}

/** What to tell someone after removing a device, or null when nothing is left to do. */
export function storageDeviceRemovalNotice(
  label: string,
  result: StorageDeviceRemoveResult,
  resolve: M = mSource,
): { readonly title: string; readonly detail: string } | null {
  return result.removed && result.keysRemain
    ? {
        title: resolve(msg`${{ label }} still accepts your machines' keys`),
        detail: resolve(
          msg(
            "To end that, delete the lines ending in t3code-updates from ~/.ssh/authorized_keys there.",
          ),
        ),
      }
    : null;
}
