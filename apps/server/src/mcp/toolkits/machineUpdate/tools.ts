import {
  MachineUpdateStatus,
  MachineUpdateStatusInput,
  MachineUpdateToolInput,
} from "@t3tools/contracts/machineUpdate";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as MachineUpdates from "../../../desktopUpdate/MachineUpdates.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as PeerLinks from "../../../peer/PeerLinks.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  success: MachineUpdateStatus,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    MachineUpdates.MachineUpdates,
    PeerLinks.PeerLinks,
  ],
};

const UpdateStatusTool = Tool.make("t3_environment_update_status", {
  ...shared,
  description:
    "Check which T3 Code version this or a linked machine runs, whether a newer one is ready, and how its update is going. Follow an update with `wait: true` until `version` changes. `download` shows whether it is still moving, so do not look on the machine itself.",
  parameters: MachineUpdateStatusInput,
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

const UpdateTool = Tool.make("t3_environment_update", {
  ...shared,
  description:
    "Update T3 Code on this or a linked machine and restart it there, as its update button does. Only when the user asks; T3 Code asks them to confirm. Refused while work runs there. Runs in the background; follow it with `t3_environment_update_status`. Update this machine last: this thread pauses, and the user resumes it. Live full-access or default caller only.",
  parameters: MachineUpdateToolInput,
}).annotate(Tool.Destructive, true);

export const MachineUpdateToolkit = Toolkit.make(UpdateStatusTool, UpdateTool);
