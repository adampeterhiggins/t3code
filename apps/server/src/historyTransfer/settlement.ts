import type { OrchestrationV2AppThread } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";

/** The last time a thread was settled or un-settled, and which of the two it was. */
export const Settlement = Schema.Struct({
  override: Schema.NullOr(Schema.Literals(["settled", "active"])),
  at: Schema.String,
});
export type Settlement = typeof Settlement.Type;

/** Null when it is not known when that was, so it can neither win over another copy's nor lose. */
export function settlementOf(thread: {
  readonly settledOverride: "settled" | "active" | null;
  readonly settledAt: string | null;
  readonly unsettledAt: string | null;
}): Settlement | null {
  const { settledOverride: override, settledAt, unsettledAt } = thread;
  const at = override === "settled" ? settledAt : unsettledAt;
  return at === null ? null : { override, at };
}

/** Whether another copy's choice replaces this one's: it says something else, and came later. */
export const replacesSettlement = (
  there: Settlement | null,
  here: Parameters<typeof settlementOf>[0],
): there is Settlement =>
  there !== null &&
  (there.override === "settled") !== (here.settledOverride === "settled") &&
  there.at > (settlementOf(here)?.at ?? "");

/**
 * What another copy's choice changes in a thread. Write it as `thread.metadata-updated`, never
 * `thread.settled`: that queues the settle script, which ran where the thread was settled.
 */
export const settlementFields = (
  override: Settlement["override"],
  at: DateTime.Utc | null,
): Partial<OrchestrationV2AppThread> =>
  override === "settled"
    ? {
        settledOverride: "settled",
        settledAt: at,
        unsettledAt: null,
        pinnedAt: null,
        pinOrderKey: null,
        activeOrderKey: null,
        activeOrderAt: null,
        snoozedUntil: null,
        snoozedAt: null,
      }
    : { settledOverride: override, settledAt: null, unsettledAt: at };
