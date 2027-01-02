import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import {
  StorageDevicesReadInput,
  StorageDevicesReadResult,
  StorageDeviceUpdateInput,
  StorageDeviceUpdateResult,
  StorageFilesCopyInput,
  StorageFilesCopyResult,
  StorageFilesDeleteInput,
  StorageFilesDeleteResult,
  StorageFilesListInput,
  StorageFilesListResult,
  StorageFilesMoveInput,
  StorageFilesMoveResult,
} from "@t3tools/contracts/threadBackupTools";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as DesktopBuilds from "../../../desktopBuilds/DesktopBuilds.ts";
import * as SigningCertificate from "../../../desktopBuilds/SigningCertificate.ts";
import * as ServerEnvironment from "../../../environment/ServerEnvironment.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as SecretRequests from "../../../secrets/SecretRequests.ts";
import * as StorageDevices from "../../../storageDevices/StorageDevices.ts";
import * as ThreadBackups from "../../../threadBackups/ThreadBackups.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    ServerEnvironment.ServerEnvironment,
    StorageDevices.StorageDevices,
    ThreadBackups.ThreadBackups,
    DesktopBuilds.DesktopBuilds,
    SigningCertificate.SigningCertificate,
    SecretRequests.SecretRequests,
  ],
};

const StorageDevicesReadTool = Tool.make("t3_storage_devices_read", {
  ...shared,
  description:
    "List the user's storage devices, such as a NAS. They only keep files and run no agents, so `t3_environment_links` leaves them out: a name that is not there may be one of these. Work with files there through `t3_storage_files_*`. They also keep thread backups, T3 Code updates, and the threads `t3_thread_store` moves there. `sharedBy`: the machine it was added on, null for this one. `status` is whether the asked machine reaches the device now: when a backup or restore there cannot, pass that machine's `environmentId`.",
  parameters: StorageDevicesReadInput,
  success: StorageDevicesReadResult,
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

const StorageDeviceUpdateTool = Tool.make("t3_storage_device_update", {
  ...shared,
  description:
    "Add, change or remove a storage device reached over SSH, only as the user asked. To add, leave out `deviceId` and give at least `host` and `username`. To change, give only what differs. `device: null` removes it; what is saved there stays. For a login that needs a password, call `request_secret` and pass its `secretRef` as `passwordRef`. T3 Code asks the user itself about a host key it does not know. Tell the user every entry of `effects`.",
  parameters: StorageDeviceUpdateInput,
  success: StorageDeviceUpdateResult,
}).annotate(Tool.Destructive, true);

const StorageFilesListTool = Tool.make("t3_storage_files_list", {
  ...shared,
  description:
    "List a folder on a storage device, or search under it by name with `query`. Look here first to find a file, or a fitting folder when the user named none. `more`: entries left out.",
  parameters: StorageFilesListInput,
  success: StorageFilesListResult,
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

const StorageFilesCopyTool = Tool.make("t3_storage_files_copy", {
  ...shared,
  description:
    'Copy a file or a whole folder from a machine to a storage device, or with `to: "here"` from there to the machine. Use it instead of ssh, scp or a mounted drive. To read or edit a file kept there, copy it here, then back with `replace`. A destination that is a folder gets the copy inside it. Missing folders are made. Tell the user the `path` it returns. With `environmentId`, "here" is that machine.',
  parameters: StorageFilesCopyInput,
  success: StorageFilesCopyResult,
}).annotate(Tool.Destructive, true);

const StorageFilesMoveTool = Tool.make("t3_storage_files_move", {
  ...shared,
  description:
    "Move or rename a file or folder within a storage device. Missing folders are made, and nothing is overwritten.",
  parameters: StorageFilesMoveInput,
  success: StorageFilesMoveResult,
}).annotate(Tool.Destructive, false);

const StorageFilesDeleteTool = Tool.make("t3_storage_files_delete", {
  ...shared,
  description:
    "Delete files or folders from a storage device for good. Only when the user asks for exactly this, never to clean up. T3 Code asks them to confirm, so put everything in one call.",
  parameters: StorageFilesDeleteInput,
  success: StorageFilesDeleteResult,
}).annotate(Tool.Destructive, true);

export const StorageDeviceToolkit = Toolkit.make(
  StorageDevicesReadTool,
  StorageDeviceUpdateTool,
  StorageFilesListTool,
  StorageFilesCopyTool,
  StorageFilesMoveTool,
  StorageFilesDeleteTool,
);
