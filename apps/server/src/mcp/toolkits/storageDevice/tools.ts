import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import {
  StorageDevicesReadInput,
  StorageDevicesReadResult,
  StorageDeviceUpdateInput,
  StorageDeviceUpdateResult,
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
    "List a machine's storage devices, such as a NAS, which keep thread backups, T3 Code updates, and the threads `t3_thread_store` moves there: where each is, whether it answers, and the machine it was added on (`sharedBy`, null for this one).",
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

export const StorageDeviceToolkit = Toolkit.make(StorageDevicesReadTool, StorageDeviceUpdateTool);
