import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

/**
 * A storage device whose login shell is a real one, in a home folder of its own. Only the network
 * and sshd are stood in for: a key is let in when `authorized_keys` there names it.
 */
export const layerSshTo = (home: string, password: string) =>
  Layer.effect(
    ChildProcessSpawner.ChildProcessSpawner,
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const fs = yield* FileSystem.FileSystem;
      const denied = "echo 'adam@nas: Permission denied (publickey,password).' >&2; exit 255";
      return ChildProcessSpawner.make((command) =>
        Effect.gen(function* () {
          if (command._tag !== "StandardCommand" || command.command !== "ssh") {
            return yield* spawner.spawn(command);
          }
          const { args } = command;
          const key = args[args.indexOf("-i") + 1]!;
          const admitted = args.includes("PubkeyAuthentication=no")
            ? command.options.env?.T3_SSH_AUTH_SECRET === password
            : (yield* fs
                .readFileString(`${home}/.ssh/authorized_keys`)
                .pipe(Effect.orElseSucceed(() => ""))).includes(
                (yield* fs.readFileString(`${key}.pub`)).split(" ")[1]!,
              );
          return yield* spawner.spawn(
            ChildProcess.make("sh", ["-c", admitted ? args.at(-1)! : denied], {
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
