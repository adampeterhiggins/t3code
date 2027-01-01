import { createDesktopUpdateSetupEnvironmentAtoms } from "@t3tools/client-runtime/state/desktopUpdateSetup";

import { connectionAtomRuntime } from "../connection/runtime";

export const desktopUpdateSetupEnvironment =
  createDesktopUpdateSetupEnvironmentAtoms(connectionAtomRuntime);
