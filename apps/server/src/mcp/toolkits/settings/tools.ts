import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import {
  SettingsReadInput,
  SettingsReadResult,
  SettingsSyncToolInput,
  SettingsSyncToolResult,
  SettingsUpdateToolInput,
  SettingsUpdateToolResult,
} from "@t3tools/contracts/settingsSync";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import * as SettingsSync from "../../../settingsSync/SettingsSync.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    ServerSettings.ServerSettingsService,
    SettingsSync.SettingsSync,
  ],
};

const SettingsReadTool = Tool.make("t3_settings_read", {
  ...shared,
  description:
    "Read T3 Code's settings on this or a linked machine: value, where it comes from, whether it syncs, and how sync stands on every machine. `compare` shows where machines differ. Secrets are never shown.",
  parameters: SettingsReadInput,
  success: SettingsReadResult,
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

const SettingsUpdateTool = Tool.make("t3_settings_update", {
  ...shared,
  description:
    "Change T3 Code's settings as the user asked. Read them first. With sync on, a change reaches every synced machine, so make it once; with sync off, call once per machine with its `environmentId`. T3 Code itself asks the user before a change that loosens or deletes something: just make the call. Live full-access or default caller only.",
  parameters: SettingsUpdateToolInput,
  success: SettingsUpdateToolResult,
}).annotate(Tool.Destructive, true);

const SettingsSyncTool = Tool.make("t3_settings_sync", {
  ...shared,
  description:
    "Keep T3 Code's settings the same across the user's linked machines, or except some. Only as the user asked. Tell them what `turn_on` with `dryRun` would change on each machine; T3 Code then asks them itself. How it stands: `t3_settings_read`. Live full-access or default caller only.",
  parameters: SettingsSyncToolInput,
  success: SettingsSyncToolResult,
}).annotate(Tool.Destructive, true);

export const SettingsToolkit = Toolkit.make(SettingsReadTool, SettingsUpdateTool, SettingsSyncTool);
