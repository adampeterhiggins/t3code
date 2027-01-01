import {
  createDesktopUpdateSetupEnvironmentAtoms,
  macDesktopApp,
} from "@t3tools/client-runtime/state/desktopUpdateSetup";
import { AuthAccessReadScope } from "@t3tools/contracts/auth";

import { connectionAtomRuntime } from "../connection/runtime";
import { useEnvironments } from "./environments";
import { useEnvironmentsWithScope } from "./session";

export const desktopUpdateSetupEnvironment =
  createDesktopUpdateSetupEnvironmentAtoms(connectionAtomRuntime);

/** Connected Macs running the desktop app, and whether each can be set up from here. */
export function useMacDesktopApps() {
  const { environments } = useEnvironments();
  const macs = environments.flatMap((environment) => {
    const app =
      environment.connection.phase === "connected" ? macDesktopApp(environment.serverConfig) : null;
    return app === null ? [] : [{ ...environment, app }];
  });
  const readable = useEnvironmentsWithScope(macs, AuthAccessReadScope);
  return macs.filter(({ environmentId }) => readable.has(environmentId));
}
