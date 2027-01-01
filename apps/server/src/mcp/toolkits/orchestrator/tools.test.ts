import { assert, describe, expect, it } from "@effect/vitest";
import * as Tool from "effect/ai/Tool";
import * as Schema from "effect/Schema";
import { T3_CODE_ORCHESTRATION_INSTRUCTIONS } from "@t3tools/provider-core/server/orchestrationInstructions";

import { OrchestratorToolkit } from "./tools.ts";
const {
  create_threads: CreateThreadsTool,
  delegate_task: DelegateTaskTool,
  schedule_task: ScheduleTaskTool,
  t3_thread_update: ThreadUpdateTool,
} = OrchestratorToolkit.tools;

describe("orchestrator MCP tool guidance", () => {
  it("directs subagent requests to delegation instead of ordinary threads", () => {
    assert.include(DelegateTaskTool.description ?? "", "Start one child agent");
    assert.include(CreateThreadsTool.description ?? "", "not delegation");
    assert.include(CreateThreadsTool.description ?? "", "call delegate_task");
    assert.include(T3_CODE_ORCHESTRATION_INSTRUCTIONS, "another provider's model");
    assert.include(
      T3_CODE_ORCHESTRATION_INSTRUCTIONS,
      "Reviews and re-checks: a new `delegate_task` by default",
    );
    assert.include(
      T3_CODE_ORCHESTRATION_INSTRUCTIONS,
      "`t3_thread_send` to the delegate's thread even after it ends",
    );
    // Subagents can get their own worktree without leaving the caller's lineage.
    assert.include(DelegateTaskTool.description ?? "", "workspaceStrategy");
    assert.include(
      OrchestratorToolkit.tools.orchestrator_capabilities.description ?? "",
      "use delegate_task with workspaceStrategy",
    );
    assert.property(
      (Tool.getJsonSchema(DelegateTaskTool) as { readonly properties?: object }).properties ?? {},
      "workspaceStrategy",
    );
    assert.include(
      OrchestratorToolkit.tools.t3_thread_send.description ?? "",
      "A send to a finished child thread starts a new task",
    );
    assert.include(
      OrchestratorToolkit.tools.task_cancel.description ?? "",
      "including later runs in its child thread",
    );
  });

  it("documents wait timeout as a parent budget, not a child failure", () => {
    const schema = Tool.getJsonSchema(DelegateTaskTool) as {
      readonly properties?: Readonly<
        Record<
          string,
          {
            readonly description?: unknown;
            readonly anyOf?: ReadonlyArray<{ readonly description?: unknown }>;
          }
        >
      >;
    };
    const mode = schema.properties?.mode;
    const timeoutMs = schema.properties?.timeoutMs;
    const modeText = [mode?.description, ...(mode?.anyOf ?? []).map((entry) => entry.description)]
      .filter((value) => typeof value === "string")
      .join(" ");
    const timeoutText = [
      timeoutMs?.description,
      ...(timeoutMs?.anyOf ?? []).map((entry) => entry.description),
    ]
      .filter((value) => typeof value === "string")
      .join(" ");
    assert.include(modeText, "Default 'async'");
    assert.include(timeoutText, "does not cancel the child");
  });

  it("publishes an actionable schedule schema and compatibility string branch", () => {
    const decode = Schema.decodeUnknownSync(ScheduleTaskTool.parametersSchema);
    const schedule = { type: "interval", everyMs: 60_000 } as const;
    assert.deepEqual(decode({ prompt: "Check upstream", schedule }).schedule, schedule);
    assert.deepEqual(
      decode({ prompt: "Check upstream", schedule: JSON.stringify(schedule) }).schedule,
      schedule,
    );
    const update = decode({ scheduledTaskId: "task-1", enabled: false });
    assert.equal(update.scheduledTaskId, "task-1");
    assert.isFalse(update.enabled);
    assert.include(ScheduleTaskTool.description ?? "", "object `schedule`");
    assert.include(ScheduleTaskTool.description ?? "", "next run");
  });

  it("publishes thread metadata actions from an object-root schema", () => {
    const schema = Tool.getJsonSchema(ThreadUpdateTool) as {
      readonly type?: unknown;
      readonly properties?: Readonly<Record<string, unknown>>;
    };

    assert.equal(schema.type, "object");
    assert.hasAllKeys(schema.properties ?? {}, [
      "threadId",
      "action",
      "title",
      "clientRequestId",
      "environmentId",
    ]);
    assert.include(ThreadUpdateTool.description ?? "", "Workspace and branch cannot change here");
  });
});
import * as Exit from "effect/Exit";

it("refuses a t3_thread_update whose fields do not fit its action", () => {
  const decode = Schema.decodeUnknownExit(
    OrchestratorToolkit.tools.t3_thread_update.parametersSchema,
  );
  expect(Exit.isFailure(decode({ action: "rename" }))).toBe(true);
  expect(Exit.isFailure(decode({ action: "regenerate_title", title: "New" }))).toBe(true);
  expect(Exit.isSuccess(decode({ action: "rename", title: "New", environmentId: undefined }))).toBe(
    true,
  );
});
