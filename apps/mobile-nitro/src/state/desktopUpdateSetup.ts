import { createDesktopUpdateSetupEnvironmentAtoms } from "@t3tools/client-runtime/state/desktopUpdateSetup";

import { connectionAtomRuntime } from "../connection/runtime.ts";

export const desktopUpdateSetupEnvironment =
  createDesktopUpdateSetupEnvironmentAtoms(connectionAtomRuntime);
