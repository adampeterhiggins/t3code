import { OrchestrationV2DispatchCommandResult } from "@t3tools/contracts/orchestrationV2";
import {
  OrchestratorMcpEnvironmentTarget,
  OrchestratorMcpFailure,
} from "@t3tools/contracts/orchestratorMcp";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { UserConfirmation } from "@t3tools/contracts/threadBackupTools";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Schema from "effect/Schema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as ServerEnvironment from "../../../environment/ServerEnvironment.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ThreadBackups from "../../../threadBackups/ThreadBackups.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

/**
 * Deletes a thread as the user would from the sidebar. Served only on
 * `/mcp/operate`, to an agent holding an agent access token, which acts as the
 * user. `/mcp` serves the one below. Fork-only; see docs/fork-differences.md.
 */
const ThreadDeleteTool = Tool.make("t3_thread_delete", {
  description:
    "Permanently delete a thread, as the user would in the app. Running work stops and pending requests are cancelled. This cannot be undone; prefer t3_thread_organize's archive, which can be reversed.",
  parameters: Schema.Struct({ threadId: ThreadId }),
  success: OrchestrationV2DispatchCommandResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    SecureRandom.SecureRandom,
  ],
})
  .annotate(Tool.Title, "Delete a thread")
  .annotate(Tool.Destructive, true);

export const ThreadDeleteToolkit = Toolkit.make(ThreadDeleteTool);

/** The same for an agent inside a thread, here or on a linked machine: the user confirms each one. */
const ConfirmedThreadDeleteTool = Tool.make("t3_thread_delete", {
  description:
    "Permanently delete a thread with its subagents and side chats. Only when the user asks for exactly that, never to tidy up: archive with `t3_thread_organize` instead. T3 Code then asks them to confirm, and tells them what is lost.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    threadId: ThreadId,
    /** Which question the user said yes to where the agent runs. */
    approved: Schema.optional(Schema.String).annotateKey({ linkOnly: true }),
  }),
  success: Schema.Struct({
    deleted: Schema.Boolean,
    sequence: Schema.optionalKey(OrchestrationV2DispatchCommandResult.fields.sequence),
    /** For a linked machine's T3 Code, which has to ask this first. */
    confirmation: Schema.optionalKey(UserConfirmation),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    ThreadBackups.ThreadBackups,
    ServerEnvironment.ServerEnvironment,
    SecureRandom.SecureRandom,
  ],
})
  .annotate(Tool.Title, "Delete a thread")
  .annotate(Tool.Destructive, true);

export const ConfirmedThreadDeleteToolkit = Toolkit.make(ConfirmedThreadDeleteTool);
