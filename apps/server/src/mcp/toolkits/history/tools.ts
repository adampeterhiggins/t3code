import {
  HistoryExportInput,
  HistoryImportInput,
  HistoryImportPreview,
  HistoryTransferJob,
  HistoryTransferStatus,
} from "@t3tools/contracts/historyTransfer";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Schema from "effect/Schema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as HistoryTransfer from "../../../historyTransfer/HistoryTransfer.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    HistoryTransfer.HistoryTransfer,
  ],
};

const HistoryExportTool = Tool.make("t3_history_export", {
  ...shared,
  description:
    "Export T3 Code's threads to a new folder on this machine, to import on another. Only when the user asks. `destination`: absolute path, new or empty. Omit `projectIds` and `threadIds` for everything. Runs in the background; check `t3_history_status`. Live full-access or default caller thread only.",
  parameters: HistoryExportInput,
  success: HistoryTransferJob,
}).annotate(Tool.Destructive, false);

const HistoryImportTool = Tool.make("t3_history_import", {
  ...shared,
  description:
    "Add the threads of an exported folder, or of a copied T3 Code data folder, to this T3 Code. Only when the user asks. `dryRun: true` returns what it would add and where; show the user that first. Also updates earlier imports not carried on here; `behindThreads` lists the others. `overwrite: true` replaces groups and settled state changed here: only when asked. Runs in the background; check `t3_history_status`. Live full-access or default caller thread only.",
  parameters: Schema.Struct({
    source: HistoryImportInput.fields.source,
    overwrite: HistoryImportInput.fields.overwrite,
    dryRun: Schema.Boolean,
  }),
  success: Schema.Struct({
    preview: Schema.optionalKey(HistoryImportPreview),
    job: Schema.optionalKey(HistoryTransferJob),
  }),
}).annotate(Tool.Destructive, true);

const HistoryStatusTool = Tool.make("t3_history_status", {
  ...shared,
  description:
    "Read the current or last history export or import. `cancel: true` stops it; threads already imported stay.",
  parameters: Schema.Struct({ cancel: Schema.optionalKey(Schema.Boolean) }),
  success: HistoryTransferStatus,
}).annotate(Tool.Destructive, false);

export const HistoryToolkit = Toolkit.make(HistoryExportTool, HistoryImportTool, HistoryStatusTool);
