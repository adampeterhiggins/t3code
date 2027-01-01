import { createStorageDeviceEnvironmentAtoms } from "@t3tools/client-runtime/state/storageDevices";

import { connectionAtomRuntime } from "../connection/runtime";

export const storageDeviceEnvironment = createStorageDeviceEnvironmentAtoms(connectionAtomRuntime);
