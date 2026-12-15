import { assert, it } from "@effect/vitest";

import { Story, Thread } from "../testkit/story/Story.ts";

const story = Story.make({ name: "stop-keep-background" });

it.effect("Stop can hold the queue and keep delegated tasks and watches running", () => {
  const parent = Thread.ref("stop-keep-parent");
  const child = Thread.ref("stop-keep-child");
  return story(
    Story.runningTurn(parent, "parent work"),
    Story.when(Thread.watchPr(parent, 20)),
    Story.when(Thread.delegate(parent, "child work", { as: child, completionWake: "always" })),
    Story.turnStarts(child, /child work/),
    Story.when(Thread.queue(parent, "follow-up")),

    Story.when(Thread.interrupt(parent, { holdQueue: true, keepBackgroundWork: true })),
    Story.turnInterrupts(parent),

    Story.runs(parent, ["interrupted", "queued:held"]),
    Story.runs(child, ["running"]),
    Story.projection(parent, (projection) => {
      const watched = (projection.thread.pullRequests ?? []).filter((link) => link.watch);
      assert.deepEqual(
        watched.map((link) => link.number),
        [20],
      );
      assert.notEqual(projection.subagents[0]?.completionDelivery?.state, "disposed");
      assert.equal(
        projection.turnItems.find((item) => item.type === "subagent")?.status,
        "running",
      );
    }),
  );
});
