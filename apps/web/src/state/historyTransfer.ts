import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "@t3tools/client-runtime/state/runtime";
import { WS_METHODS } from "@t3tools/contracts/rpc";

import { connectionAtomRuntime } from "../connection/runtime";

/** The environment's running or last history export or import. */
export const historyTransferStatus = createEnvironmentRpcSubscriptionAtomFamily(
  connectionAtomRuntime,
  { label: "environment-data:history:status", tag: WS_METHODS.historySubscribe },
);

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

export const historyCancel = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:history:cancel",
  tag: WS_METHODS.historyCancel,
});
