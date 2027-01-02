import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import type { UserAnswersSendInput, UserConfirmation } from "@t3tools/contracts/threadBackupTools";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import type * as Schema from "effect/Schema";
import * as Flag from "effect/cli/Flag";
import * as Prompt from "effect/cli/Prompt";

import { LiveUsageError, reportLiveErrors, rpc, withLiveRpc } from "./liveRpc.ts";
import { readSecretFlag, stdinIsTerminal } from "./stdinSecret.ts";
import { reportThreadErrors, type ThreadTools, withThreadTools } from "./thread.ts";

export const machineFlag = Flag.String("machine").pipe(
  Flag.withDescription(
    "Do it on this linked machine instead, by name or environment id. Needs a link with full access.",
  ),
  Flag.optional,
);

interface MachineFlags {
  readonly baseDir: Option.Option<string>;
  readonly machine: Option.Option<string>;
  readonly json: boolean;
}

/** Set in the shells agents run commands in. */
const AGENT_SHELL_VARIABLES = ["CLAUDECODE", "CODEX_THREAD_ID", "T3CODE_THREAD_ID"];
export const inAgentShell = HostProcess.Environment.pipe(
  Effect.map((env) => AGENT_SHELL_VARIABLES.some((name) => env[name] !== undefined)),
);

/**
 * Whether the user is at this terminal. An agent that sets out to can still pretend to be, as it
 * can with anything the user's own account may do. This keeps one from confirming by itself.
 */
export const userIsHere = Effect.gen(function* () {
  return (yield* stdinIsTerminal) && !(yield* inAgentShell);
});

/** Ends the command unless the user says yes. `elsewhere` is how else to do it. */
export const askInTerminal = Effect.fn("cli.machineTools.askInTerminal")(function* (
  question: string,
  elsewhere = "do it in T3 Code's Settings",
) {
  if (!(yield* userIsHere)) {
    return yield* new LiveUsageError({
      detail: `${question}\n\nNothing was changed. Only you can confirm this. Run the command yourself in a terminal outside T3 Code, or ${elsewhere}.`,
    });
  }
  yield* Console.error(question);
  const confirmed = yield* Prompt.run(Prompt.Confirm({ message: "Go on?", initial: false })).pipe(
    Effect.catchTags({ QuitError: () => Effect.succeed(false) }),
  );
  if (!confirmed) return yield* new LiveUsageError({ detail: "Nothing was changed." });
});

/** As `askInTerminal`, and tells the server what the user approved. */
export const confirmInTerminal = Effect.fn("cli.machineTools.confirmInTerminal")(function* <E, R>(
  confirmation: UserConfirmation,
  answer: (input: typeof UserAnswersSendInput.Type) => Effect.Effect<unknown, E, R>,
) {
  yield* askInTerminal(confirmation.question);
  yield* answer({ approved: confirmation.id });
});

const findMachine = (flags: MachineFlags, label: string) =>
  Option.match(flags.machine, {
    onNone: () => Effect.undefined,
    onSome: (wanted) =>
      withLiveRpc(
        flags,
        label,
        Effect.fn("cli.machineTools.findMachine")(function* (client) {
          const { links } = yield* rpc(client[WS_METHODS.peerLinksNames]({}));
          const matching = links.filter(
            (link) =>
              link.environmentId === wanted || link.label.toLowerCase() === wanted.toLowerCase(),
          );
          if (matching.length === 1) return matching[0]!.environmentId;
          return yield* new LiveUsageError({
            detail: `No single linked machine matches '${wanted}'. There are: ${links.map((link) => `${link.label} (${link.environmentId})`).join(", ") || "none"}.`,
          });
        }),
      ),
  });

const makeMachineTools = (
  flags: MachineFlags,
  label: string,
  tools: ThreadTools,
  environmentId: EnvironmentId | undefined,
) => {
  const answer = (input: typeof UserAnswersSendInput.Type) =>
    withLiveRpc(flags, label, (client) => rpc(client[WS_METHODS.userAnswersSend](input)));
  return {
    call: <S extends Schema.Decoder<unknown>>(
      tool: string,
      args: Readonly<Record<string, unknown>>,
      schema: S,
    ) => tools.call(tool, environmentId === undefined ? args : { ...args, environmentId }, schema),
    /** Ends the command unless the user says yes to this. */
    confirm: (confirmation: UserConfirmation | null) =>
      confirmation === null ? Effect.void : confirmInTerminal(confirmation, answer),
    /** What to pass in a call in place of `secret`. */
    handOver: Effect.fn("cli.machineTools.handOver")(function* (secret: Redacted.Redacted<string>) {
      const { secretRef } = yield* answer({ secret });
      return secretRef!;
    }),
  };
};
export type MachineTools = ReturnType<typeof makeMachineTools>;

/** The tools agents use, on the machine the command is for, with the user here to answer. */
export const withMachineTools = Effect.fn("cli.withMachineTools")(function* <A, E, R>(
  flags: MachineFlags,
  label: string,
  run: (tools: MachineTools) => Effect.Effect<A, E, R>,
) {
  const environmentId = yield* findMachine(flags, label);
  return yield* withThreadTools({ ...flags, clientLabel: label }, (tools) =>
    run(makeMachineTools(flags, label, tools, environmentId)).pipe(reportLiveErrors),
  );
}, reportThreadErrors);

/**
 * A secret for a tool: what `flag` reads from stdin, or what the user types here unseen. Never
 * the flag's own value, which the shell keeps and other programs can see.
 */
export const readTypedSecret = Effect.fn("cli.machineTools.readTypedSecret")(function* (
  name: string,
  flag: Option.Option<string>,
  prompt: string,
) {
  if (Option.isSome(flag)) {
    if (flag.value !== "-") {
      return yield* new LiveUsageError({
        detail: `--${name} only takes -, which reads it from stdin. Typed into the command, it would stay in your shell's history.`,
      });
    }
    return Redacted.make(yield* readSecretFlag("-", prompt));
  }
  if (!(yield* stdinIsTerminal)) {
    return yield* new LiveUsageError({ detail: `Pass --${name} - and put it on stdin.` });
  }
  return yield* Prompt.run(Prompt.Hidden({ message: prompt })).pipe(
    Effect.catchTags({
      QuitError: () => Effect.fail(new LiveUsageError({ detail: "Nothing was changed." })),
    }),
  );
});
