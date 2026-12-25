import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";

import {
  isSameSchedule,
  makeSlotCorrections,
  missedRunCatchUpAt,
  rezonedFixedTimeSlot,
  nextScheduledRunAt,
} from "./Schedule.ts";

const LONDON = "Europe/London";

function londonAt(year: number, month: number, day: number, hour: number, minute: number) {
  return DateTime.makeZonedUnsafe(
    { year, month, day, hour, minute, second: 0, millisecond: 0 },
    { timeZone: LONDON, adjustForTimeZone: true },
  );
}

function isoOrNull(value: DateTime.DateTime | null) {
  return value === null ? null : DateTime.formatIso(DateTime.toUtc(value));
}

describe("missed fixed-time run catch-up", () => {
  const eodBrief = {
    type: "fixed_time",
    timeOfDay: "16:57",
    weekdays: [1, 2, 3, 4, 5],
    catchUpMissed: true,
  } as const;

  it("catches up a run missed earlier the same local day", () => {
    // Tuesday 2026-10-20, 16:57 BST is 15:57Z.
    const dueAt = londonAt(2026, 10, 20, 16, 57);
    expect(isoOrNull(missedRunCatchUpAt(eodBrief, dueAt, londonAt(2026, 10, 20, 19, 0)))).toBe(
      "2026-10-20T15:57:00.000Z",
    );
    expect(isoOrNull(missedRunCatchUpAt(eodBrief, dueAt, londonAt(2026, 10, 20, 23, 59)))).toBe(
      "2026-10-20T15:57:00.000Z",
    );
  });

  it("does not catch up once the local day has ended", () => {
    const dueAt = londonAt(2026, 10, 20, 16, 57);
    expect(missedRunCatchUpAt(eodBrief, dueAt, londonAt(2026, 10, 21, 8, 0))).toBeNull();
    // Even a short delay over midnight is a different day.
    const lateNight = { type: "fixed_time", timeOfDay: "23:50", catchUpMissed: true } as const;
    expect(
      missedRunCatchUpAt(lateNight, londonAt(2026, 10, 20, 23, 50), londonAt(2026, 10, 21, 0, 20)),
    ).toBeNull();
  });

  it("runs only the most recent missed occurrence after a long sleep", () => {
    // Asleep from Monday's run until Wednesday evening: one run for Wednesday.
    const dueAt = londonAt(2026, 10, 19, 16, 57);
    expect(isoOrNull(missedRunCatchUpAt(eodBrief, dueAt, londonAt(2026, 10, 21, 19, 0)))).toBe(
      "2026-10-21T15:57:00.000Z",
    );
  });

  it("does not catch up a weekday run on a day the task does not run", () => {
    // Friday's run missed, noticed on Saturday evening.
    const dueAt = londonAt(2026, 10, 23, 16, 57);
    expect(missedRunCatchUpAt(eodBrief, dueAt, londonAt(2026, 10, 24, 19, 0))).toBeNull();
  });

  it("uses local wall-clock time across a daylight-saving change", () => {
    // London leaves BST at 02:00 on Sunday 2026-10-25; 16:57 that day is GMT.
    const daily = { type: "fixed_time", timeOfDay: "16:57", catchUpMissed: true } as const;
    const caughtUp = missedRunCatchUpAt(
      daily,
      londonAt(2026, 10, 24, 16, 57),
      londonAt(2026, 10, 25, 17, 30),
    );
    expect(isoOrNull(caughtUp)).toBe("2026-10-25T16:57:00.000Z");
    expect(caughtUp === null ? null : DateTime.toParts(caughtUp).hour).toBe(16);
  });

  it("skips missed runs unless the task opts in", () => {
    const dueAt = londonAt(2026, 10, 20, 16, 57);
    const now = londonAt(2026, 10, 20, 19, 0);
    expect(missedRunCatchUpAt({ ...eodBrief, catchUpMissed: false }, dueAt, now)).toBeNull();
    expect(missedRunCatchUpAt({ type: "fixed_time", timeOfDay: "16:57" }, dueAt, now)).toBeNull();
    expect(missedRunCatchUpAt({ type: "interval", everyMs: 60_000 }, dueAt, now)).toBeNull();
  });

  it("ignores the catch-up flag when comparing schedules", () => {
    expect(isSameSchedule(eodBrief, { ...eodBrief, catchUpMissed: false })).toBe(true);
  });
});

describe("scheduled task schedule calculation", () => {
  it("skips to the next matching fixed-time weekday", () => {
    const next = nextScheduledRunAt(
      { type: "fixed_time", timeOfDay: "09:00", weekdays: [1, 2, 3, 4, 5] },
      DateTime.makeZonedUnsafe(
        {
          year: 2026,
          month: 7,
          day: 3,
          hour: 10,
          minute: 0,
          second: 0,
          millisecond: 0,
        },
        { timeZone: "America/Los_Angeles", adjustForTimeZone: true },
      ),
    );
    const parts = next ? DateTime.toParts(next) : null;
    expect(parts?.weekDay).toBe(1);
    expect(parts?.hour).toBe(9);
    expect(parts?.minute).toBe(0);
  });

  it("does not lose a Saturday run when a clock change skips the starting wall hour", () => {
    const next = nextScheduledRunAt(
      { type: "fixed_time", timeOfDay: "09:00", weekdays: [6] },
      // Friday at 23:30. The following Saturday has no 23:30 because the clock jumps to Sunday.
      DateTime.makeZonedUnsafe("2026-03-28T01:30:00.000Z", { timeZone: "America/Nuuk" }),
    );
    expect(next ? DateTime.formatIso(next) : null).toBe("2026-03-28T11:00:00.000Z");
  });

  it.each([
    { from: "2026-11-01T05:00:00.000Z", expected: "2026-11-01T05:30:00.000Z" },
    { from: "2026-11-01T05:31:00.000Z", expected: "2026-11-08T06:30:00.000Z" },
    { from: "2026-11-01T06:00:00.000Z", expected: "2026-11-08T06:30:00.000Z" },
  ])("schedules a repeated fall-back time once from $from", ({ from, expected }) => {
    const next = nextScheduledRunAt(
      { type: "fixed_time", timeOfDay: "01:30", weekdays: [0] },
      DateTime.makeZonedUnsafe(from, { timeZone: "America/New_York" }),
    );
    expect(next ? DateTime.formatIso(next) : null).toBe(expected);
  });

  it("keeps an interval on the cadence of the slot that was due", () => {
    const hourly = { type: "interval", everyMs: 3_600_000 } as const;
    const dueAt = DateTime.makeUnsafe("2026-07-01T09:00:00.000Z");
    const at = (iso: string) =>
      DateTime.formatIso(
        nextScheduledRunAt(hourly, DateTime.makeUnsafe(iso), dueAt) ?? DateTime.makeUnsafe(0),
      );
    // A run that started late still leads to the next whole slot.
    expect(at("2026-07-01T09:00:02.000Z")).toBe("2026-07-01T10:00:00.000Z");
    // After a long delay, slots that already passed are skipped, not run back to back.
    expect(at("2026-07-01T11:30:00.000Z")).toBe("2026-07-01T12:00:00.000Z");
    // A slot still ahead, such as one saved by an edit during the run, is kept.
    expect(at("2026-07-01T08:59:00.000Z")).toBe("2026-07-01T09:00:00.000Z");
  });

  it.each([
    // The next Monday slot, saved in UTC+8, moves an hour later for UTC+7 instead of adding a run.
    { saved: "2026-12-13T23:30:00.000Z", zone: "Asia/Bangkok", moved: "2026-12-14T00:30:00.000Z" },
    { saved: "2026-12-14T00:30:00.000Z", zone: "Asia/Shanghai", moved: "2026-12-13T23:30:00.000Z" },
    // No Monday 07:30 is near a slot saved in UTC-8, so the saved slot stands.
    { saved: "2026-12-14T15:30:00.000Z", zone: "Asia/Tokyo", moved: null },
    { saved: "2026-12-13T23:30:00.000Z", zone: "Asia/Shanghai", moved: null },
  ])("moves a slot saved at $saved to the nearest one in $zone", ({ saved, zone, moved }) => {
    const slot = rezonedFixedTimeSlot(
      { type: "fixed_time", timeOfDay: "07:30", weekdays: [1] },
      DateTime.makeUnsafe(saved),
      DateTime.makeZonedUnsafe("2026-12-12T00:00:00.000Z", { timeZone: zone }),
    );
    expect(slot ? DateTime.formatIso(slot) : null).toBe(moved);
  });

  it("does not schedule a day again when the zone moves west after that day's run", () => {
    // Monday's 07:30 ran in UTC+8; at 06:45 Monday in UTC+7 the saved slot is Tuesday's.
    const slot = rezonedFixedTimeSlot(
      { type: "fixed_time", timeOfDay: "07:30" },
      DateTime.makeUnsafe("2026-12-14T23:30:00.000Z"),
      DateTime.makeZonedUnsafe("2026-12-13T23:45:00.000Z", { timeZone: "Asia/Bangkok" }),
    );
    expect(slot ? DateTime.formatIso(slot) : null).toBe("2026-12-15T00:30:00.000Z");
  });

  it.each([
    // A day ahead, the clock passed over the next day's run.
    { savedAt: "2026-12-25T23:13:00.000Z", now: "2026-12-24T23:13:10.000Z", slot: 26, moved: 25 },
    // Seconds ahead, today's 22:13 has just run and must not run again.
    { savedAt: "2026-12-24T22:13:02.000Z", now: "2026-12-24T22:12:58.000Z", slot: 25, moved: null },
  ])("a daily slot saved at $savedAt moves to $moved at $now", ({ savedAt, now, slot, moved }) => {
    const corrected = makeSlotCorrections().correct(
      "daily",
      { type: "fixed_time", timeOfDay: "22:13" },
      DateTime.makeUnsafe(`2026-12-${slot}T22:13:00.000Z`),
      DateTime.makeZonedUnsafe(now, { timeZone: "UTC" }),
      DateTime.makeUnsafe(savedAt),
    );
    expect(corrected ? DateTime.formatIso(corrected) : null).toBe(
      moved === null ? null : `2026-12-${moved}T22:13:00.000Z`,
    );
  });

  it("compares schedules structurally", () => {
    expect(
      isSameSchedule(
        { type: "once", runAt: "2026-11-01T03:00:00-05:00" },
        { type: "once", runAt: "2026-11-01T08:00:00.000Z" },
      ),
    ).toBe(true);
    expect(
      isSameSchedule({ type: "interval", everyMs: 60_000 }, { type: "interval", everyMs: 60_000 }),
    ).toBe(true);
    expect(
      isSameSchedule({ type: "interval", everyMs: 60_000 }, { type: "interval", everyMs: 30_000 }),
    ).toBe(true);
    expect(
      isSameSchedule({ type: "interval", everyMs: 60_000 }, { type: "interval", everyMs: 120_000 }),
    ).toBe(false);
    expect(
      isSameSchedule(
        { type: "fixed_time", timeOfDay: "09:00", weekdays: [1, 2] },
        { type: "fixed_time", timeOfDay: "09:00", weekdays: [1, 2] },
      ),
    ).toBe(true);
    expect(
      isSameSchedule(
        { type: "fixed_time", timeOfDay: "09:00", weekdays: [5, 1] },
        { type: "fixed_time", timeOfDay: "09:00", weekdays: [1, 5, 5] },
      ),
    ).toBe(true);
    expect(
      isSameSchedule(
        { type: "fixed_time", timeOfDay: "09:00" },
        { type: "fixed_time", timeOfDay: "09:00", weekdays: [0, 1, 2, 3, 4, 5, 6] },
      ),
    ).toBe(true);
    expect(
      isSameSchedule(
        { type: "fixed_time", timeOfDay: "09:00", weekdays: [] },
        { type: "fixed_time", timeOfDay: "09:00" },
      ),
    ).toBe(true);
    expect(
      isSameSchedule(
        { type: "fixed_time", timeOfDay: "09:00", weekdays: [1, 2] },
        { type: "fixed_time", timeOfDay: "09:00", weekdays: [1, 3] },
      ),
    ).toBe(false);
    expect(
      isSameSchedule(
        { type: "fixed_time", timeOfDay: "09:00" },
        { type: "fixed_time", timeOfDay: "09:30" },
      ),
    ).toBe(false);
    expect(
      isSameSchedule(
        { type: "interval", everyMs: 60_000 },
        { type: "fixed_time", timeOfDay: "09:00" },
      ),
    ).toBe(false);
  });
});
