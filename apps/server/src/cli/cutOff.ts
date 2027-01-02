/** Questions a command asks before it stops other machines from reaching this one. */
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as Effect from "effect/Effect";
import type * as Option from "effect/Option";

import { MCP_CLIENT_SUBJECT } from "../auth/EnvironmentAuth.ts";
import { runWithEnvironmentAuth } from "./auth.ts";
import { reportLiveErrors } from "./liveRpc.ts";
import { askInTerminal, inAgentShell } from "./machineTools.ts";
import { stdinIsTerminal } from "./stdinSecret.ts";

interface Flags {
  readonly baseDir: Option.Option<string>;
}

/**
 * The machines linked to this one, and other programs that connect to it as an agent would, which
 * cannot be told apart. Null when that cannot be read.
 */
export const machinesReachingHere = (flags: Flags) =>
  runWithEnvironmentAuth(flags, (auth) => auth.listSessions(), { quietLogs: true }).pipe(
    Effect.map((sessions): ReadonlyArray<string> | null => [
      ...new Set(
        sessions
          .filter(({ subject }) => subject === MCP_CLIENT_SUBJECT)
          .map(({ client }) => client.label ?? "an unnamed one"),
      ),
    ]),
    Effect.orElseSucceed(() => null),
    Effect.provide(NodeCrypto.layer),
  );

/** Asks the user who is here, refuses an agent, and lets a script of the user's own go on. */
export const askUnlessScript = Effect.fn("cli.cutOff.askUnlessScript")(function* (
  question: string,
) {
  if ((yield* inAgentShell) || (yield* stdinIsTerminal)) {
    yield* askInTerminal(question, "leave it as it is").pipe(reportLiveErrors);
  }
});

/** As `askUnlessScript`, where other machines reach this one, or may. */
export const confirmCutOff = Effect.fn("cli.cutOff.confirmCutOff")(function* (
  flags: Flags,
  question: (machines: ReadonlyArray<string> | null) => string,
) {
  const machines = yield* machinesReachingHere(flags);
  if (machines === null || machines.length > 0) yield* askUnlessScript(question(machines));
});

/** For a command that asks the user itself, unless told not to, which an agent can do as well. */
export const refuseAgentCutOff = Effect.fn("cli.cutOff.refuseAgentCutOff")(function* (
  flags: Flags,
  question: (machines: ReadonlyArray<string> | null) => string,
) {
  if (yield* inAgentShell) yield* confirmCutOff(flags, question);
});
