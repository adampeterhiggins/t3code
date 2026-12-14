import { assert, it } from "@effect/vitest";
import { makeProviderFailure } from "@t3tools/provider-core/server/failure";
import { SubscriptionLimitStopError } from "@t3tools/provider-core/server/SubscriptionLimitPolicy";
import { Provider, Story, Thread } from "../testkit/story/Story.ts";

const story = Story.make({ name: "run-execution-regressions" });

it.effect("records the guard's usage limit when a provider refuses to start", () => {
  const thread = Thread.ref("subscription-limit-guard");
  const failure = makeProviderFailure({
    class: "usage_limit",
    code: "subscription_limit_guard",
    message: "Codex subscription limit reached.",
    resetAt: "2026-10-25T00:00:00.000Z",
  });
  return story(
    Story.when(Thread.create(thread)),
    Story.when(Thread.send(thread, "first")),
    Story.call(Provider.startTurn, { threadId: thread }),
    Story.fail(
      Provider.startTurn,
      Provider.startError(new SubscriptionLimitStopError({ failure }), {
        refusedBeforePrompt: true,
      }),
    ),
    Story.runs(thread, ["failed"]),
    Story.projection(thread, ({ turnItems }) => {
      const error = turnItems.find((item) => item.type === "error");
      assert.deepEqual(error?.type === "error" ? error.failure : undefined, failure);
    }),
  );
});
