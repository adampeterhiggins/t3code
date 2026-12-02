import { createWebPageEnvironmentAtoms } from "@t3tools/client-runtime/state/webPage";

import { connectionAtomRuntime } from "../connection/runtime";

export const webPageEnvironment = createWebPageEnvironmentAtoms(connectionAtomRuntime);
