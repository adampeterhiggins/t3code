import { assert, it } from "@effect/vitest";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { TurnTokenUsage } from "@t3tools/contracts/providerRuntime";
import * as Effect from "effect/Effect";

import { Provider, Story, Thread } from "../testkit/story/Story.ts";

function reportUsage(threadId: ThreadId, turnTokenUsage: TurnTokenUsage) {
  const running = Provider.turnRunning(threadId);
  return {
    ...running,
    label: `turn usage (${turnTokenUsage.usageStatus})`,
    build: (turn, context) =>
      running.build(turn, context).pipe(
        Effect.map((built) => ({
          ...built,
          events: built.events.map((event) =>
            event.type === "provider_turn.updated"
              ? {
                  ...event,
                  providerTurn: { ...event.providerTurn, turnTokenUsage },
                }
              : event,
          ),
        })),
      ),
  } satisfies typeof running;
}

it.effect("settles a delegated task with the usage of its own provider turns", () => {
  const story = Story.make({ name: "delegated-child-usage" });
  const parent = Thread.ref("usage-parent");
  const child = Thread.ref("usage-child");
  const workspacePreparation = Provider.turnItem(child, {
    id: "workspace-preparation",
    type: "command_execution",
    status: "completed",
    input: "Preparing workspace",
  });

  return story(
    Story.runningTurn(parent, "delegate a review"),
    Story.emit(
      reportUsage(parent, {
        usageStatus: "complete",
        usageScope: "main_agent",
        inputTokens: 700,
        outputTokens: 70,
        hasSubagents: false,
      }),
    ),
    Story.when(Thread.delegate(parent, "review diff", { as: child, completionWake: "always" })),
    Story.turnStarts(child, /review diff/),
    Story.emit(Provider.turnCompleted(parent)),

    Story.emit({
      ...workspacePreparation,
      build: (turn, context) =>
        workspacePreparation.build(turn, context).pipe(
          Effect.map((built) => ({
            ...built,
            events: built.events.map((event) =>
              event.type === "turn_item.updated"
                ? { ...event, turnItem: { ...event.turnItem, providerTurnId: null } }
                : event,
            ),
          })),
        ),
    }),
    Story.emit(
      Provider.turnItem(child, {
        id: "list-files",
        type: "command_execution",
        status: "completed",
        input: "ls",
      }),
    ),
    Story.emit(
      reportUsage(child, {
        usageStatus: "complete",
        usageScope: "main_agent",
        inputTokens: 1000,
        cachedInputTokens: 600,
        outputTokens: 50,
        reasoningTokens: 10,
        hasSubagents: false,
      }),
    ),
    Story.when(Thread.queue(child, "review the tests")),
    Story.emit(Provider.turnCompleted(child)),

    Story.turnStarts(child, "review the tests"),
    Story.emit(
      reportUsage(child, {
        usageStatus: "partial",
        usageScope: "main_agent",
        inputTokens: 200,
        outputTokens: 5,
        hasSubagents: false,
      }),
    ),
    Story.when(Thread.queue(child, "finish the review")),
    Story.emit(Provider.turnCompleted(child)),

    Story.turnStarts(child, "finish the review"),
    Story.emit(
      reportUsage(child, {
        usageStatus: "unavailable",
        usageScope: "main_agent",
        hasSubagents: false,
      }),
    ),
    Story.emit(
      Provider.turnItem(child, {
        id: "working-directory",
        type: "command_execution",
        status: "completed",
        input: "pwd",
      }),
    ),
    Story.emit(Provider.assistantMessage(child, "REVIEW_COMPLETE")),
    Story.emit(Provider.turnCompleted(child)),
    Story.turnStarts(parent, /REVIEW_COMPLETE/),
    Story.emit(Provider.turnCompleted(parent)),

    Story.projection(parent, (projection) => {
      const task = projection.subagents[0];
      assert.isDefined(task);
      assert.equal(task.status, "completed");
      assert.deepEqual(task.usage, {
        totalTokens: 1255,
        inputTokens: 1200,
        cachedInputTokens: 600,
        outputTokens: 55,
        reasoningOutputTokens: 10,
        toolUses: 2,
      });
    }),
  );
});
