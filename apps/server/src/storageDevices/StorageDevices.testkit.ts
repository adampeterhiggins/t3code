import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

export const HOST_KEY = Buffer.from("the host key of the nas").toString("base64");
/** Written to this file in the home folder, another key answers from then on. */
export const HOST_KEY_FILE = ".host-key";

/**
 * A storage device whose login shell is a real one, in a home folder of its own. Only the network
 * and sshd are stood in for: a key is let in when `authorized_keys` there names it, and its host
 * key is trusted the first time, as `accept-new` does. Every address is the same device.
 */
export const layerSshTo = (home: string, password: string) =>
  Layer.effect(
    ChildProcessSpawner.ChildProcessSpawner,
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const fs = yield* FileSystem.FileSystem;
      return ChildProcessSpawner.make((command) =>
        Effect.gen(function* () {
          if (command._tag !== "StandardCommand" || command.command !== "ssh") {
            return yield* spawner.spawn(command);
          }
          const args = command.args.map(String);
          const refuse = (reason: string) =>
            spawner.spawn(
              ChildProcess.make("sh", ["-c", `echo '${reason}' >&2; exit 255`], command.options),
            );
          const knownHosts = args
            .find((arg) => arg.startsWith("UserKnownHostsFile="))!
            .split('"')[1]!;
          const host = args.at(-2)!.split("@").at(-1)!;
          const answers = yield* fs
            .readFileString(`${home}/${HOST_KEY_FILE}`)
            .pipe(Effect.orElseSucceed(() => HOST_KEY));
          const known = yield* fs.readFileString(knownHosts).pipe(Effect.orElseSucceed(() => ""));
          const trusted = known.split("\n").find((line) => line.split(" ")[0] === host);
          if (trusted === undefined) {
            yield* fs.writeFileString(knownHosts, `${known}${host} ssh-ed25519 ${answers}\n`);
          } else if (trusted.split(" ")[2] !== answers) {
            return yield* refuse("WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!");
          }
          const key = args[args.indexOf("-i") + 1]!;
          const admitted = args.includes("PubkeyAuthentication=no")
            ? command.options.env?.T3_SSH_AUTH_SECRET === password
            : (yield* fs
                .readFileString(`${home}/.ssh/authorized_keys`)
                .pipe(Effect.orElseSucceed(() => ""))).includes(
                (yield* fs.readFileString(`${key}.pub`)).split(" ")[1]!,
              );
          if (!admitted)
            return yield* refuse("someone@nas: Permission denied (publickey,password).");
          return yield* spawner.spawn(
            ChildProcess.make("sh", ["-c", command.args.at(-1)!], {
              ...command.options,
              cwd: home,
              env: { HOME: home },
              extendEnv: true,
            }),
          );
        }),
      );
    }),
  ).pipe(Layer.provide(NodeServices.layer));
