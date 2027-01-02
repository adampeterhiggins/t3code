import { expect, it } from "@effect/vitest";
import { StorageDeviceError } from "@t3tools/contracts/storageDevice";
import type { TransferProgress } from "@t3tools/contracts/transferProgress";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";

import { CurrentMonitor, throughDrops, watched } from "./transferMonitor.ts";

const lost = new StorageDeviceError({ reason: "unreachable", message: "The connection was lost." });

/** A job that only runs `work`, and what it last said about itself. */
const job = <A, E>(work: Effect.Effect<A, E>) =>
  Effect.gen(function* () {
    let last: TransferProgress | undefined;
    const fiber = yield* Effect.forkChild(
      watched(
        { publish: (progress) => Effect.sync(() => void (last = progress)), isContacted: true },
        work,
      ).pipe(Effect.result),
    );
    yield* TestClock.adjust("1 second");
    return { fiber, progress: () => last! };
  });

it.effect("tells slow from stuck", () =>
  Effect.gen(function* () {
    const { progress } = yield* job(
      Effect.gen(function* () {
        const monitor = yield* CurrentMonitor;
        yield* monitor.step("downloading", { total: 100_000, done: 0 });
        for (let piece = 0; piece < 10; piece += 1) {
          yield* Effect.sleep("50 seconds");
          monitor.move(1000);
        }
        return yield* Effect.never;
      }),
    );
    for (let piece = 1; piece < 10; piece += 1) {
      yield* TestClock.adjust("50 seconds");
      expect(progress()).toMatchObject({ state: "moving", bytesDone: piece * 1000 });
    }
    yield* TestClock.adjust("2 minutes");
    expect(progress()).toMatchObject({ state: "quiet", bytesDone: 10_000, bytesTotal: 100_000 });
  }),
);

it.effect("keeps trying for 15 minutes, and again after anything arrived", () =>
  Effect.gen(function* () {
    let attempts = 0;
    /** The connection works for a moment. */
    let isBack = false;
    const { fiber, progress } = yield* job(
      throughDrops(() =>
        Effect.gen(function* () {
          attempts += 1;
          if (isBack) (yield* CurrentMonitor).move(10);
          isBack = false;
          return yield* lost;
        }),
      ),
    );
    yield* TestClock.adjust("14 minutes");
    expect(progress()).toMatchObject({
      state: "reconnecting",
      reconnect: { reason: "The connection was lost." },
    });
    isBack = true;
    yield* TestClock.adjust("14 minutes");
    expect(progress()).toMatchObject({ state: "reconnecting", bytesDone: 10 });
    expect(fiber.pollUnsafe()).toBeUndefined();
    yield* TestClock.adjust("2 minutes");
    expect(yield* Fiber.join(fiber)).toMatchObject({ failure: { reason: "unreachable" } });
    // Not in a hurry once it is clear that it takes a while.
    expect(attempts).toBeLessThan(80);
  }),
);
