import * as HostProcess from "@t3tools/shared/HostProcess";
import type * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stdio from "effect/Stdio";
import * as Terminal from "effect/Terminal";

/** Runs a command as the user does in their own terminal, where they answer every question. */
export const atTerminal =
  (answer: "y" | "n") =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.updateService(Stdio.Stdio, (stdio) =>
        Stdio.make({ ...stdio, stdinIsTerminal: Effect.succeed(true) }),
      ),
      Effect.provideService(HostProcess.Environment, {}),
      Effect.provideService(
        Terminal.Terminal,
        Terminal.make({
          columns: Effect.succeed(80),
          rows: Effect.succeed(24),
          size: Queue.unbounded<Terminal.Size, Cause.Done>(),
          readInput: Effect.gen(function* () {
            const input = yield* Queue.unbounded<Terminal.UserInput, Cause.Done>();
            yield* Queue.offer(input, {
              input: Option.some(answer),
              key: { name: answer, ctrl: false, meta: false, shift: false },
            });
            return input;
          }),
          readLine: Effect.succeed(answer),
          display: () => Effect.void,
        }),
      ),
    );
