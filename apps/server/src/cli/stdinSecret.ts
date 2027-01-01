import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stdio from "effect/Stdio";
import * as Stream from "effect/Stream";

import { LiveUsageError } from "./liveRpc.ts";

export const stdinLines = Stdio.Stdio.pipe(
  Effect.map((stdio) => stdio.stdin.pipe(Stream.decodeText(), Stream.splitLines)),
  Stream.unwrap,
);

export const stdinIsTerminal = Stdio.Stdio.pipe(Effect.flatMap((stdio) => stdio.stdinIsTerminal));

/** One non-empty line, so a terminal user can paste and press Enter without Ctrl-D. */
const readSecretLine = Effect.fn("cli.readSecretLine")(function* (prompt: string) {
  if (yield* stdinIsTerminal) yield* Console.error(prompt);
  const line = yield* stdinLines.pipe(
    Stream.map((value) => value.trim()),
    Stream.filter((value) => value.length > 0),
    Stream.runHead,
  );
  if (Option.isNone(line)) {
    return yield* new LiveUsageError({ detail: "Nothing was read from stdin." });
  }
  return line.value;
});

/** `-` reads the value from stdin, keeping it out of shell history. */
export const readSecretFlag = (value: string, prompt: string) =>
  value === "-" ? readSecretLine(prompt) : Effect.succeed(value);
