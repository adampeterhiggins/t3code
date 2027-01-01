import {
  createStorageDeviceEnvironmentAtoms,
  offersStorageDevices,
} from "@t3tools/client-runtime/state/storageDevices";
import { AuthAccessReadScope } from "@t3tools/contracts/auth";

import { connectionAtomRuntime } from "../connection/runtime";
import { useEnvironments } from "./environments";
import { useEnvironmentsWithScope } from "./session";

export const storageDeviceEnvironment = createStorageDeviceEnvironmentAtoms(connectionAtomRuntime);

/** Connected environments whose storage devices this client may read. */
export function useStorageDeviceHosts() {
  const { environments } = useEnvironments();
  const supported = environments.filter(
    (environment) =>
      environment.connection.phase === "connected" &&
      offersStorageDevices(environment.serverConfig),
  );
  const readable = useEnvironmentsWithScope(supported, AuthAccessReadScope);
  return supported.filter((environment) => readable.has(environment.environmentId));
}
