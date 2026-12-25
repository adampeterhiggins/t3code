import { WS_METHODS } from "@t3tools/contracts/rpc";
import type * as Atom from "effect/reactivity/Atom";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { createEnvironmentRpcCommand } from "./runtime.ts";

export { webPageContextRecord } from "@t3tools/source-control-definitions/integrationContextRecords";

export function createWebPageEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return {
    getPage: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:web-page:get",
      tag: WS_METHODS.webPageGet,
    }),
  };
}
