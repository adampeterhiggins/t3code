import * as Schema from "effect/Schema";

import { IsoDateTime, NonNegativeInt } from "./baseSchemas.ts";

/** What a backup, move, restore or catch-up does at the moment. */
export const TransferStep = Schema.Literals([
  /** Finds out what the storage device holds. */
  "preparing",
  /** Backs up the thread that is about to be replaced. */
  "saving-here",
  "uploading",
  "downloading",
  /** Writes downloaded threads into this machine's history. Each thread changes all at once. */
  "importing",
  /** Reads a moved thread back from the device before anything here goes. */
  "checking",
  "finishing",
]);
export type TransferStep = typeof TransferStep.Type;

/** How far a job is that depends on a connection, which may be slow or come and go. */
export const TransferProgress = Schema.Struct({
  step: TransferStep,
  /** Of this step. `bytesTotal` is null where it is not known ahead. */
  bytesDone: NonNegativeInt,
  bytesTotal: Schema.NullOr(NonNegativeInt),
  /** Over the last few seconds. */
  bytesPerSecond: NonNegativeInt,
  lastMovedAt: IsoDateTime,
  /** As of this answer. Only tools fill it in, as the clocks of two machines can differ. */
  secondsSinceMoved: Schema.optionalKey(NonNegativeInt),
  /**
   * `moving`, however slowly. `quiet` is connected with nothing moving for a minute. `reconnecting`
   * lost the connection and carries on from where it was once it is back.
   */
  state: Schema.Literals(["moving", "quiet", "reconnecting"]),
  /** Only while `reconnecting`. */
  reconnect: Schema.NullOr(
    Schema.Struct({
      since: IsoDateTime,
      attempts: NonNegativeInt,
      /** When the job fails unless the connection is back. */
      givesUpAt: IsoDateTime,
      reason: Schema.String,
    }),
  ),
});
export type TransferProgress = typeof TransferProgress.Type;
