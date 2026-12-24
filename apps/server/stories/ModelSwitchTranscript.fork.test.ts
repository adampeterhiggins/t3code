import { assert, it } from "@effect/vitest";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";

import { Provider, Story, Thread } from "../testkit/story/Story.ts";

const instanceId = ProviderInstanceId.make("codex");
const initialModel = { instanceId, model: "initial-model" };
const replacementModel = { instanceId, model: "replacement-model" };

it.effect.each(["active restart", "idle selection"] as const)(
  "shows the model change on the visible prompt after an %s",
  (mode) => {
    const active = mode === "active restart";
    const story = Story.make({
      name: active ? "model-switch-transcript-active" : "model-switch-transcript-idle",
      defaultModel: initialModel,
      providers: {
        codex: {
          driver: "codex",
          capabilities: active
            ? {}
            : {
                sessions: {
                  supportsMultipleProviderThreadsPerSession: false,
                  supportsModelSwitchInSession: false,
                },
              },
          planSelectionTransition: ({ current, target }) =>
            Effect.succeed(
              current.model === target.model
                ? { type: "apply_on_next_turn" }
                : { type: "restart_session" },
            ),
        },
      },
    });
    const thread = Thread.ref("model-switch-transcript");
    return story(
      Story.runningTurn(thread, "first"),
      ...(active
        ? [
            Story.when(Thread.restart(thread, "second", { modelSelection: replacementModel })),
            Story.turnInterrupts(thread),
          ]
        : [
            Story.emit(Provider.turnCompleted(thread)),
            Story.when(Thread.setModel(thread, replacementModel)),
            Story.when(Thread.send(thread, "second", { modelSelection: replacementModel })),
          ]),
      Story.turnStarts(thread, "second", { model: replacementModel.model }),
      Story.emit(Provider.turnCompleted(thread)),
      Story.runs(thread, active ? ["completed"] : ["completed", "completed"]),
      Story.projection(thread, (projection) => {
        const messageId = projection.messages.find((message) => message.text === "second")?.id;
        assert.isDefined(messageId);
        const markers = projection.visibleTurnItems.flatMap(({ item }) =>
          item.type === "user_message" && item.modelSwitch !== undefined
            ? [{ messageId: item.messageId, modelSwitch: item.modelSwitch }]
            : [],
        );
        assert.deepEqual(markers, [
          { messageId, modelSwitch: { from: initialModel, to: replacementModel } },
        ]);
      }),
    );
  },
);
