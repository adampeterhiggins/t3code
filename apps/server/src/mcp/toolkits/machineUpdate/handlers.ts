import type { MachineUpdateError } from "@t3tools/contracts/machineUpdate";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Effect from "effect/Effect";

import * as MachineUpdates from "../../../desktopUpdate/MachineUpdates.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { MachineUpdateToolkit } from "./tools.ts";

const refused = (error: MachineUpdateError) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message: error.message });

export const layer = McpToolAccess.toLayer(MachineUpdateToolkit, {
  t3_environment_update_status: McpToolAccess.reads(({ wait }) =>
    Effect.flatMap(MachineUpdates.MachineUpdates, (updates) => updates.status({ wait })),
  ),
  t3_environment_update: McpToolAccess.writesEnvironment(({ stopRunningWork }) =>
    Effect.gen(function* () {
      const updates = yield* MachineUpdates.MachineUpdates;
      const { thread } = yield* McpInvocationContext.McpInvocationContext;
      return yield* updates
        .start({ stopRunningWork, askedBy: thread?.threadId })
        .pipe(Effect.mapError(refused));
    }),
  ),
});
