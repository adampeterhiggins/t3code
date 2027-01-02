import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { MachineUpdateError } from "@t3tools/contracts/machineUpdate";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Effect from "effect/Effect";

import * as MachineUpdates from "../../../desktopUpdate/MachineUpdates.ts";
import { THIS_MACHINE, updateQuestion } from "../../../peer/cutOffQuestions.ts";
import * as PeerLinks from "../../../peer/PeerLinks.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as UserConfirmations from "../../UserConfirmations.ts";
import { MachineUpdateToolkit } from "./tools.ts";

const refused = (error: MachineUpdateError) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message: error.message });

const KEY = "environment-update";

/** Both machines make the same id of it, whatever each calls the other. */
const confirmationOf = (
  environmentId: EnvironmentId,
  machine: string,
  stopRunningWork: boolean | undefined,
) => ({
  id: UserConfirmations.makeConfirmation(KEY, [environmentId, stopRunningWork === true]).id,
  question: updateQuestion([machine], stopRunningWork === true),
});

export const layer = McpToolAccess.toLayer(MachineUpdateToolkit, {
  t3_environment_update_status: McpToolAccess.reads(({ wait }) =>
    Effect.flatMap(MachineUpdates.MachineUpdates, (updates) => updates.status({ wait })),
  ),
  t3_environment_update: McpToolAccess.beforeForwarding(
    McpToolAccess.writesEnvironment(({ stopRunningWork, approved }, check) =>
      Effect.gen(function* () {
        const updates = yield* MachineUpdates.MachineUpdates;
        const { thread, environmentId } = yield* McpInvocationContext.McpInvocationContext;
        yield* UserConfirmations.require(
          KEY,
          confirmationOf(environmentId, THIS_MACHINE, stopRunningWork),
          approved,
        );
        yield* check;
        return yield* updates
          .start({ stopRunningWork, askedBy: thread?.threadId })
          .pipe(Effect.mapError(refused));
      }),
    ),
    ({ environmentId, stopRunningWork }) =>
      Effect.gen(function* () {
        if (environmentId === undefined) return {};
        const links = yield* PeerLinks.PeerLinks;
        const linked = yield* links.linked.pipe(
          Effect.mapError(
            ({ message }) => new OrchestratorMcpFailure({ code: "orchestration_error", message }),
          ),
        );
        const label = linked.find((one) => one.environmentId === environmentId)?.label;
        const confirmation = confirmationOf(
          environmentId,
          label ?? "a linked machine",
          stopRunningWork,
        );
        yield* UserConfirmations.ask(KEY, confirmation);
        return { approved: confirmation.id };
      }),
  ),
});
