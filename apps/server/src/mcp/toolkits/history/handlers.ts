import { type HistoryTransferError } from "@t3tools/contracts/historyTransfer";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Effect from "effect/Effect";

import * as HistoryTransfer from "../../../historyTransfer/HistoryTransfer.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { HistoryToolkit } from "./tools.ts";

const refused = (error: HistoryTransferError) =>
  new OrchestratorMcpFailure({
    code: error.reason === "failed" ? "orchestration_error" : "invalid_request",
    message: error.detail,
  });

export const layer = McpToolAccess.toLayer(HistoryToolkit, {
  t3_history_export: McpToolAccess.writesEnvironment((input) =>
    Effect.gen(function* () {
      const transfer = yield* HistoryTransfer.HistoryTransfer;
      return yield* transfer.startExport(input).pipe(Effect.mapError(refused));
    }),
  ),
  t3_history_import: McpToolAccess.writesEnvironment(({ dryRun, ...input }) =>
    Effect.gen(function* () {
      const transfer = yield* HistoryTransfer.HistoryTransfer;
      return dryRun
        ? { preview: yield* transfer.preview(input).pipe(Effect.mapError(refused)) }
        : { job: yield* transfer.startImport(input).pipe(Effect.mapError(refused)) };
    }),
  ),
  t3_history_status: McpToolAccess.writesEnvironment(({ cancel }) =>
    Effect.gen(function* () {
      const transfer = yield* HistoryTransfer.HistoryTransfer;
      return yield* cancel === true ? transfer.cancel : transfer.status;
    }),
  ),
});
