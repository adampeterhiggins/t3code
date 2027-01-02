import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { MachineUpdateStatus } from "@t3tools/contracts/machineUpdate";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as Clock from "effect/Clock";
import * as Console from "effect/Console";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Argument from "effect/cli/Argument";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";
import * as GlobalFlag from "effect/cli/GlobalFlag";

import { readPersistedServerRuntimeState } from "../serverRuntimeState.ts";
import { THIS_MACHINE, updateQuestion } from "../peer/cutOffQuestions.ts";
import { resolveCliAuthConfig } from "./config.ts";
import {
  jsonFlag,
  type LiveRpcClient,
  LiveRpcFailedError,
  LiveUsageError,
  liveLocationFlags,
  printJson,
  reportLiveErrors,
  rpc,
  withLiveRpc,
} from "./liveRpc.ts";
import { askInTerminal } from "./machineTools.ts";

/** A Mac verifies and swaps the whole app before it opens again. */
const RESTART_TIMEOUT = Duration.minutes(5);
const CHECK_EVERY = Duration.seconds(2);
/** Long enough for several machines to download a build over a slow connection. */
const SESSION_TTL = Duration.hours(2);

interface Outcome {
  readonly machine: string;
  readonly from?: string;
  readonly to?: string;
  readonly error?: string;
}

/** Undefined `environmentId` is the machine this command runs on. */
interface Machine {
  readonly environmentId: EnvironmentId | undefined;
  readonly label: string;
}

const describe = (status: MachineUpdateStatus) => {
  const lines = [
    status.newestVersion === null
      ? `${status.label}: ${status.version}${status.problem === null ? ", no update found" : ""}`
      : `${status.label}: ${status.version} → ${status.newestVersion} is ready`,
  ];
  if (status.problem !== null) lines.push(`  ${status.problem}`);
  if (status.running.length > 0) {
    lines.push(
      `  Running: ${status.running.map(({ kind, title }) => `${title} (${kind})`).join(", ")}`,
    );
  }
  if (status.update?.state === "failed") {
    lines.push(`  The last update failed: ${status.update.error ?? "no reason given"}`);
  } else if (status.update !== null) {
    const { state, targetVersion, download } = status.update;
    const from = download?.from === undefined ? "" : ` from ${download.from}`;
    lines.push(
      `  Updating to ${targetVersion}: ${state}${download === undefined ? "" : ` ${download.percent}%${from}`}`,
    );
  }
  return lines;
};

const chosenMachines = Effect.fn("cli.environmentUpdate.chosenMachines")(function* (
  client: LiveRpcClient,
  flags: { readonly machines: ReadonlyArray<string>; readonly all: boolean },
) {
  const here: Machine = { environmentId: undefined, label: "This machine" };
  if (!flags.all && flags.machines.length === 0) return [here];
  const { links } = yield* rpc(client[WS_METHODS.peerLinksNames]({}));
  // This machine goes last: its restart ends the connection the others are followed over.
  if (flags.all) return [...links, here];
  return yield* Effect.forEach(flags.machines, (wanted) => {
    const matching = links.filter(
      ({ label, environmentId }) =>
        environmentId === wanted || label.toLowerCase() === wanted.toLowerCase(),
    );
    return matching.length === 1
      ? Effect.succeed<Machine>(matching[0]!)
      : Effect.fail(
          new LiveUsageError({
            detail: `No single linked machine matches '${wanted}'. There are: ${links.map(({ label, environmentId }) => `${label} (${environmentId})`).join(", ") || "none"}.`,
          }),
        );
  });
});

const target = ({ environmentId }: Machine) =>
  environmentId === undefined ? {} : { environmentId };

/** Follows a linked machine through its restart, while it does not answer. */
const followLinked = Effect.fn("cli.environmentUpdate.followLinked")(function* (
  client: LiveRpcClient,
  machine: Machine,
  before: string,
) {
  let heardAt = yield* Clock.currentTimeMillis;
  while (true) {
    yield* Effect.sleep(CHECK_EVERY);
    const asked = yield* rpc(
      client[WS_METHODS.machineUpdatesStatus]({ ...target(machine), wait: true }),
    ).pipe(Effect.result);
    const now = yield* Clock.currentTimeMillis;
    if (Result.isFailure(asked)) {
      if (now - heardAt < Duration.toMillis(RESTART_TIMEOUT)) continue;
      return yield* new LiveRpcFailedError({
        detail: `It stopped answering: ${asked.failure.message}`,
      });
    }
    const { version, update } = asked.success;
    if (version !== before) return version;
    if (update?.state === "failed") {
      return yield* new LiveRpcFailedError({ detail: update.error ?? "The update failed." });
    }
    // Progress is kept in memory, so none left means it restarted without the update.
    if (update === null) {
      return yield* new LiveRpcFailedError({ detail: `It restarted and still runs ${before}.` });
    }
    if (update.state !== "restarting") heardAt = now;
    else if (now - heardAt >= Duration.toMillis(RESTART_TIMEOUT)) {
      return yield* new LiveRpcFailedError({ detail: "It never restarted to install the update." });
    }
  }
});

/** Follows this machine until its server goes away to install. */
const followHere = Effect.fn("cli.environmentUpdate.followHere")(function* (client: LiveRpcClient) {
  while (true) {
    const asked = yield* rpc(client[WS_METHODS.machineUpdatesStatus]({ wait: true })).pipe(
      Effect.result,
    );
    if (Result.isFailure(asked)) return;
    const { update } = asked.success;
    if (update?.state === "failed") {
      return yield* new LiveRpcFailedError({ detail: update.error ?? "The update failed." });
    }
    if (update === null || update.state === "restarting") return;
  }
});

/** The server writes its version down as it starts, so this needs no connection to it. */
const awaitRestartHere = Effect.fn("cli.environmentUpdate.awaitRestartHere")(function* (
  flags: { readonly baseDir: Option.Option<string> },
  before: string,
) {
  const config = yield* resolveCliAuthConfig(flags, yield* GlobalFlag.LogLevel);
  const started = readPersistedServerRuntimeState(config.serverRuntimeStatePath).pipe(
    Effect.map(Option.flatMapNullishOr(({ serverVersion }) => serverVersion)),
    Effect.orElseSucceed(() => Option.none<string>()),
  );
  const deadline = (yield* Clock.currentTimeMillis) + Duration.toMillis(RESTART_TIMEOUT);
  while ((yield* Clock.currentTimeMillis) < deadline) {
    const version = Option.getOrUndefined(yield* started);
    if (version !== undefined && version !== before) return version;
    yield* Effect.sleep(CHECK_EVERY);
  }
  return yield* new LiveRpcFailedError({
    detail: `This machine has not come back on a new version. It ran ${before}. Open T3 Code to check.`,
  });
});

export const environmentUpdateCommand = Command.make("update", {
  ...liveLocationFlags,
  machines: Argument.String("machine").pipe(
    Argument.withDescription(
      "A linked machine, by name or environment id. Repeatable. Leave it out for this machine.",
    ),
    Argument.atLeast(0),
  ),
  all: Flag.Boolean("all").pipe(
    Flag.withDescription("Every linked machine, then this one."),
    Flag.withDefault(false),
  ),
  check: Flag.Boolean("check").pipe(
    Flag.withDescription("Only say what each machine runs and what it can update to."),
    Flag.withDefault(false),
  ),
  stopRunningWork: Flag.Boolean("stop-running-work").pipe(
    Flag.withDescription(
      "Update even where threads, background work or terminal commands are running. Threads can be resumed afterwards.",
    ),
    Flag.withDefault(false),
  ),
  json: jsonFlag,
}).pipe(
  Command.withDescription(
    "Update T3 Code on this machine or linked ones, and wait until each runs the new version.",
  ),
  Command.withHandler((flags) =>
    Effect.gen(function* () {
      if (flags.all && flags.machines.length > 0) {
        return yield* new LiveUsageError({
          detail: "Name machines or use --all, not both.",
        }).pipe(reportLiveErrors);
      }
      const say = (line: string) => (flags.json ? Console.error(line) : Console.log(line));
      const outcomes: Array<Outcome> = [];
      const note = (outcome: Outcome) => {
        outcomes.push(outcome);
        return say(
          outcome.error !== undefined
            ? `${outcome.machine}: ${outcome.error}`
            : outcome.to === undefined
              ? `${outcome.machine}: no update found, still on ${outcome.from}`
              : `${outcome.machine}: updated from ${outcome.from} to ${outcome.to}`,
        );
      };

      const restarting = yield* withLiveRpc(
        flags,
        "t3 environment update cli",
        Effect.fn("cli.environmentUpdate")(function* (client) {
          const machines = yield* chosenMachines(client, flags);
          const ask = (machine: Machine) =>
            rpc(client[WS_METHODS.machineUpdatesStatus](target(machine)));

          if (flags.check) {
            const checked = yield* Effect.forEach(
              machines,
              (machine) =>
                ask(machine).pipe(
                  Effect.catch(({ message }) =>
                    Effect.succeed({ label: machine.label, error: message }),
                  ),
                ),
              { concurrency: 8 },
            );
            if (flags.json) {
              yield* printJson(checked);
              return undefined;
            }
            for (const status of checked) {
              const lines =
                "error" in status ? [`${status.label}: ${status.error}`] : describe(status);
              for (const line of lines) yield* Console.log(line);
            }
            return undefined;
          }

          const due = yield* Effect.forEach(
            machines,
            (machine) =>
              ask(machine).pipe(
                Effect.map(({ newestVersion, update }) =>
                  newestVersion !== null && (update === null || update.state === "failed")
                    ? [machine]
                    : [],
                ),
                // `begin` says why.
                Effect.orElseSucceed((): ReadonlyArray<Machine> => []),
              ),
            { concurrency: 8 },
          ).pipe(Effect.map((all) => all.flat()));
          if (due.length > 0) {
            const names = due.map(({ environmentId, label }) =>
              environmentId === undefined ? THIS_MACHINE : label,
            );
            yield* askInTerminal(updateQuestion(names, flags.stopRunningWork));
          }

          /** Undefined when there is nothing to follow: it is up to date, or refused. */
          const begin = Effect.fn("cli.environmentUpdate.begin")(
            function* (machine: Machine) {
              const found = yield* ask(machine);
              const underway = found.update !== null && found.update.state !== "failed";
              if (!underway && found.newestVersion === null && found.problem === null) {
                yield* note({ machine: found.label, from: found.version });
                return undefined;
              }
              if (!underway && !due.includes(machine)) {
                yield* note({
                  machine: found.label,
                  from: found.version,
                  error:
                    found.problem ?? "Its update turned up after you were asked. Run this again.",
                });
                return undefined;
              }
              const started = underway
                ? found
                : yield* rpc(
                    client[WS_METHODS.machineUpdatesStart]({
                      ...target(machine),
                      ...(flags.stopRunningWork ? { stopRunningWork: true } : {}),
                    }),
                  );
              yield* say(
                `${started.label}: updating from ${started.version} to ${started.update?.targetVersion}…`,
              );
              return started;
            },
            (effect, machine) =>
              effect.pipe(
                Effect.catch(({ message }) =>
                  note({ machine: machine.label, error: message }).pipe(Effect.as(undefined)),
                ),
              ),
          );

          yield* Effect.forEach(
            machines.filter(({ environmentId }) => environmentId !== undefined),
            (machine) =>
              Effect.gen(function* () {
                const started = yield* begin(machine);
                if (started === undefined) return;
                const followed = yield* followLinked(client, machine, started.version).pipe(
                  Effect.result,
                );
                yield* note({
                  machine: started.label,
                  from: started.version,
                  ...(Result.isSuccess(followed)
                    ? { to: followed.success }
                    : { error: followed.failure.message }),
                });
              }),
            { concurrency: 8, discard: true },
          );

          const here = machines.find(({ environmentId }) => environmentId === undefined);
          const started = here === undefined ? undefined : yield* begin(here);
          if (started === undefined) return undefined;
          return yield* followHere(client).pipe(
            Effect.as(started),
            Effect.catch(({ message }) =>
              note({ machine: started.label, from: started.version, error: message }).pipe(
                Effect.as(undefined),
              ),
            ),
          );
        }),
        { ttl: SESSION_TTL },
      );
      if (flags.check) return;
      if (restarting !== undefined) {
        const back = yield* awaitRestartHere(flags, restarting.version).pipe(Effect.result);
        yield* note({
          machine: restarting.label,
          from: restarting.version,
          ...(Result.isSuccess(back) ? { to: back.success } : { error: back.failure.message }),
        });
      }
      if (flags.json) yield* printJson(outcomes);
      const failed = outcomes.filter(({ error }) => error !== undefined).length;
      if (failed > 0) {
        return yield* new LiveRpcFailedError({
          detail: `${failed} of ${outcomes.length} machines did not update.`,
        }).pipe(reportLiveErrors);
      }
    }),
  ),
);
