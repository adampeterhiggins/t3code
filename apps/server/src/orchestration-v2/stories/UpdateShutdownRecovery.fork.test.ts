import { it } from "@effect/vitest";

import { Story, Thread } from "../testkit/story/Story.ts";

const story = Story.make({
  name: "update-shutdown-recovery",
  continueThreadsAfterServerUpdate: false,
});

it.effect("interrupts the running turn when shutting down for an application update", () => {
  const thread = Thread.ref("update-shutdown");
  return story(
    Story.runningTurn(thread, "finish the migration"),
    Story.reconcile("shutdown", { pausedForUpdate: true }),
    Story.runs(thread, ["interrupted"]),
  );
});
