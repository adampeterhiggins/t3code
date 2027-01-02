import * as Schema from "effect/Schema";

import { EnvironmentId, TrimmedNonEmptyString } from "./baseSchemas.ts";

/**
 * A device that only keeps files for the user's machines, such as a NAS. It runs no T3 Code, so
 * it is kept apart from linked environments: nothing that picks where an agent works reads this
 * list. It holds copies of desktop builds, which the machines update from, and backups of their
 * threads.
 */
export const StorageDevice = Schema.Struct({
  id: TrimmedNonEmptyString,
  label: TrimmedNonEmptyString.check(Schema.isMaxLength(64)),
  /** A name or address `ssh` can reach. The patterns keep these out of ssh's option parsing. */
  host: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9.:-]{0,252}$/)),
  port: Schema.NullOr(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65535 }))),
  username: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_][A-Za-z0-9._-]{0,63}$/)),
  /** Absolute, or within the login's home folder. */
  folder: TrimmedNonEmptyString.check(
    Schema.isMaxLength(512),
    Schema.isPattern(/^(?![-~])(?!(?:.*\/)?\.\.(?:\/|$))[^\u0000-\u001f\u007f]+$/),
  ),
});
export type StorageDevice = typeof StorageDevice.Type;

export const STORAGE_DEVICE_DEFAULT_FOLDER = "t3code";

export const StorageDeviceSummary = Schema.Struct({
  ...StorageDevice.fields,
  /** The linked environment it was added on, or null when it was added on this one. */
  sharedBy: Schema.NullOr(Schema.Struct({ environmentId: EnvironmentId, label: Schema.String })),
  status: Schema.Literals(["reachable", "unreachable"]),
  /** Why it could not be read, in words a user can act on. */
  message: Schema.NullOr(Schema.String),
  /** The newest desktop build it holds. */
  buildVersion: Schema.NullOr(Schema.String),
  /** Whether any machine backs its threads up there. Left out when that is not known. */
  hasThreadBackups: Schema.optionalKey(Schema.Boolean),
});
export type StorageDeviceSummary = typeof StorageDeviceSummary.Type;

export const StorageDeviceAddInput = Schema.Struct({
  label: StorageDevice.fields.label,
  host: StorageDevice.fields.host,
  port: StorageDevice.fields.port,
  username: StorageDevice.fields.username,
  folder: StorageDevice.fields.folder,
  /** Used once, to let this machine's own key in. Never stored. */
  password: Schema.optionalKey(Schema.RedactedFromValue(Schema.String)),
});
export type StorageDeviceAddInput = typeof StorageDeviceAddInput.Type;

export const StorageDeviceRemoveInput = Schema.Struct({ id: TrimmedNonEmptyString });
export type StorageDeviceRemoveInput = typeof StorageDeviceRemoveInput.Type;

export const StorageDeviceRemoveResult = Schema.Struct({
  removed: Schema.Boolean,
  /** Whether the device still accepts the keys: it did not answer when asked to drop them. */
  keysRemain: Schema.Boolean,
});
export type StorageDeviceRemoveResult = typeof StorageDeviceRemoveResult.Type;

export class StorageDeviceError extends Schema.TaggedError<StorageDeviceError>()(
  "StorageDeviceError",
  {
    reason: Schema.Literals([
      "already_added",
      "unreachable",
      "password_required",
      "password_rejected",
      "key_rejected",
      "host_key",
      "folder",
      "in_use",
      "storage",
    ]),
    message: Schema.String,
    cause: Schema.optionalKey(Schema.Defect()),
  },
) {}

/**
 * Where an environment shares the devices added on it with one linked to it. The caller sends its
 * own public key, so no private key ever leaves the machine that made it.
 */
export const PEER_LINK_STORAGE_DEVICES_ROUTE = "/api/links/storage-devices";

export const PeerLinkStorageDevicesRequest = Schema.Struct({
  publicKey: Schema.String.check(Schema.isPattern(/^ssh-ed25519 [A-Za-z0-9+/]{68}$/)),
});
export type PeerLinkStorageDevicesRequest = typeof PeerLinkStorageDevicesRequest.Type;

/** 32 bytes in base64. Kept off the device, and out of anything a client is sent. */
export const StorageDeviceSealingKey = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9+/]{43}=$/),
);

export const PeerLinkStorageDevicesResponse = Schema.Struct({
  devices: Schema.Array(StorageDevice),
  /** By device id: what opens the secrets the user's machines leave for each other there. */
  sealingKeys: Schema.optionalKey(Schema.Record(Schema.String, StorageDeviceSealingKey)),
  /** Recovery codes of the thread backups there, by vault, so the user types one only once. */
  backupCodes: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
});
export type PeerLinkStorageDevicesResponse = typeof PeerLinkStorageDevicesResponse.Type;
