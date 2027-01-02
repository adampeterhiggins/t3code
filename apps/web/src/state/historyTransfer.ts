import { createHistoryTransferEnvironmentAtoms } from "@t3tools/client-runtime/state/history-transfer";
import { createEnvironmentRpcCommand } from "@t3tools/client-runtime/state/runtime";
import { WS_METHODS } from "@t3tools/contracts/rpc";

import { connectionAtomRuntime } from "../connection/runtime";

/** The environment's running or last export, import, restore or catch-up, and how to stop it. */
export const { status: historyTransferStatus, cancel: historyCancel } =
  createHistoryTransferEnvironmentAtoms(connectionAtomRuntime);

export const historyPreviewImport = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:history:preview-import",
  tag: WS_METHODS.historyPreviewImport,
});

export const historyStartExport = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:history:start-export",
  tag: WS_METHODS.historyStartExport,
});

export const historyStartImport = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:history:start-import",
  tag: WS_METHODS.historyStartImport,
});
