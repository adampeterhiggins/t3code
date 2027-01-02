import type { StorageDeviceError } from "@t3tools/contracts/storageDevice";
import type { TransferProgress, TransferStep } from "@t3tools/contracts/transferProgress";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";

const TICK = Duration.seconds(1);
/** How many ticks the speed is measured over. */
const SPEED_TICKS = 5;
const QUIET_AFTER_MS = 60_000;
/** A job outlasts a tunnel or a train ride. Each byte that arrives starts this again. */
export const JobPatience = Context.Reference<Duration.Duration>(
  "t3/threadBackups/transferMonitor/JobPatience",
  { defaultValue: () => Duration.minutes(15) },
);
/** Before a device has answered at all it is probably away, and who asked is waiting. */
const FIRST_CONTACT_PATIENCE_MS = 5_000;
const LONGEST_DELAY_MS = 30_000;

/** What a job's transfers report to, so that it can say how far it is. */
export interface TransferMonitor {
  /** How long to keep trying without anything moving. */
  readonly patienceMs: () => number;
  /** Everything that moved so far, over all steps. */
  readonly moved: () => number;
  /** `done` is what earlier parts of the same step already moved. */
  readonly step: (
    step: TransferStep,
    bytes?: { readonly total: number; readonly done: number },
  ) => Effect.Effect<void>;
  /** Called for every piece, so it has to stay cheap. Nothing but a sign of life counts as 0. */
  readonly move: (bytes: number) => void;
  readonly drop: (drop: {
    readonly reason: string;
    readonly attempts: number;
    readonly givesUpAtMs: number;
  }) => Effect.Effect<void>;
  /** The device answered. */
  readonly answered: () => void;
}

const unwatched: TransferMonitor = {
  patienceMs: () => FIRST_CONTACT_PATIENCE_MS,
  moved: () => 0,
  step: () => Effect.void,
  move: () => {},
  drop: () => Effect.void,
  answered: () => {},
};

/** The job a transfer is part of. Outside of one nobody watches, and a dead device fails soon. */
export const CurrentMonitor = Context.Reference<TransferMonitor>(
  "t3/threadBackups/transferMonitor/CurrentMonitor",
  { defaultValue: () => unwatched },
);

/** Everything `work` does counts as one step, whichever steps it is made of. */
export const asStep = <A, E, R>(step: TransferStep, work: Effect.Effect<A, E, R>) =>
  Effect.flatMap(CurrentMonitor, (monitor) =>
    monitor.step(step).pipe(
      Effect.andThen(work),
      Effect.provideService(CurrentMonitor, {
        ...monitor,
        step: (_, bytes) => (bytes === undefined ? Effect.void : monitor.step(step, bytes)),
      }),
    ),
  );

/** Runs a job's work and publishes how it gets on, at most once a second between steps. */
export const watched = Effect.fn("transferMonitor.watched")(function* <A, E, R>(
  input: {
    readonly publish: (progress: TransferProgress) => Effect.Effect<void>;
    /** The device answered just now. */
    readonly isContacted: boolean;
  },
  work: Effect.Effect<A, E, R>,
) {
  const clock = yield* Clock.clockWith(Effect.succeed);
  const jobPatienceMs = Duration.toMillis(yield* JobPatience);
  const now = () => clock.currentTimeMillisUnsafe();
  const iso = (ms: number) => DateTime.formatIso(DateTime.makeUnsafe(ms));
  let step: TransferStep = "preparing";
  let done = 0;
  let total: number | null = null;
  let all = 0;
  let movedAt = now();
  let reconnect: TransferProgress["reconnect"] = null;
  let isContacted = input.isContacted;
  let samples: ReadonlyArray<{ readonly at: number; readonly all: number }> = [{ at: now(), all }];

  let published: TransferProgress | null = null;
  const publish = Effect.suspend(() => {
    const at = now();
    const oldest = samples[0] ?? { at, all };
    const progress: TransferProgress = {
      step,
      bytesDone: total === null ? done : Math.min(done, total),
      bytesTotal: total,
      bytesPerSecond:
        at > oldest.at && reconnect === null
          ? Math.round(((all - oldest.all) * 1000) / (at - oldest.at))
          : 0,
      lastMovedAt: iso(movedAt),
      state:
        reconnect !== null ? "reconnecting" : at - movedAt >= QUIET_AFTER_MS ? "quiet" : "moving",
      reconnect,
    };
    if (Equal.equals(progress, published)) return Effect.void;
    published = progress;
    return input.publish(progress);
  });
  const answered = () => {
    isContacted = true;
    movedAt = now();
    reconnect = null;
  };
  const monitor: TransferMonitor = {
    patienceMs: () => (isContacted ? jobPatienceMs : FIRST_CONTACT_PATIENCE_MS),
    moved: () => all,
    step: (next, bytes) =>
      Effect.suspend(() => {
        step = next;
        done = bytes?.done ?? 0;
        total = bytes?.total ?? null;
        movedAt = now();
        return publish;
      }),
    move: (bytes) => {
      done += bytes;
      all += bytes;
      answered();
    },
    drop: ({ reason, attempts, givesUpAtMs }) =>
      Effect.suspend(() => {
        reconnect = {
          since: reconnect?.since ?? iso(now()),
          attempts,
          givesUpAt: iso(givesUpAtMs),
          reason,
        };
        return publish;
      }),
    answered,
  };
  const tick = Effect.suspend(() => {
    samples = [...samples, { at: now(), all }].slice(-SPEED_TICKS);
    return publish;
  });
  yield* publish;
  yield* Effect.forkScoped(Effect.forever(Effect.andThen(Effect.sleep(TICK), tick)));
  return yield* work.pipe(
    Effect.provideService(CurrentMonitor, monitor),
    Effect.onExit(() => publish),
  );
}, Effect.scoped);

/**
 * Repeats `attempt` while the connection is what fails, for as long as the monitor has patience.
 * An attempt is told how many came before it, to carry on from what they left.
 */
export const throughDrops = Effect.fn("transferMonitor.throughDrops")(function* <A, R>(
  attempt: (earlier: number) => Effect.Effect<A, StorageDeviceError, R>,
) {
  const monitor = yield* CurrentMonitor;
  let lastGood = yield* Clock.currentTimeMillis;
  let drops = 0;
  for (let earlier = 0; ; earlier += 1) {
    const movedBefore = monitor.moved();
    const result = yield* Effect.result(attempt(earlier));
    if (result._tag === "Success") {
      monitor.answered();
      return result.success;
    }
    const error = result.failure;
    if (error.reason !== "unreachable") return yield* error;
    const now = yield* Clock.currentTimeMillis;
    if (monitor.moved() > movedBefore) {
      lastGood = now;
      drops = 0;
    }
    const delay = Math.min(1000 * 2 ** drops, LONGEST_DELAY_MS);
    const givesUpAtMs = lastGood + monitor.patienceMs();
    if (now + delay > givesUpAtMs) return yield* error;
    drops += 1;
    yield* monitor.drop({ reason: error.message, attempts: drops, givesUpAtMs });
    yield* Effect.sleep(delay);
  }
});
