import * as DateTime from "effect/DateTime";
import { expect, it } from "vite-plus/test";

import { isSeenResult } from "./ThreadNotificationCoordinator.logic";

it("counts a result as seen once the thread was read or settled after it", () => {
  const at = (time: number) => DateTime.makeUnsafe(time);
  expect(isSeenResult({ lastVisitedAt: at(5), settledAt: null }, 5)).toBe(true);
  expect(isSeenResult({ lastVisitedAt: null, settledAt: at(6) }, 5)).toBe(true);
  expect(isSeenResult({ lastVisitedAt: at(4), settledAt: at(3) }, 5)).toBe(false);
  expect(isSeenResult({}, 5)).toBe(false);
  expect(isSeenResult({ lastVisitedAt: at(5) }, null)).toBe(false);
});
