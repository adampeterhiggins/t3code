import { createStorageDeviceEnvironmentAtoms } from "@t3tools/client-runtime/state/storageDevices";

import { connectionAtomRuntime } from "../connection/runtime.ts";

export const storageDeviceEnvironment = createStorageDeviceEnvironmentAtoms(connectionAtomRuntime);
