import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

const HOST_KEY = Buffer.from("the host key of the nas").toString("base64");
/** Written to this file in the home folder, another key answers from then on. */
export const HOST_KEY_FILE = ".host-key";

/** What lies between a machine and the device. Change it at any time. */
export interface Network {
  isDown: boolean;
  bytesPerSecond: number;
  /** Each hangs up on the next connection that carries more than this many bytes. */
  drops: ReadonlyArray<number>;
  /** The device reported success before the end of its output crossed, so a cut exits with 0. */
  isSuccessFirst: boolean;
  /** How much went through so far. */
  carried: number;
}
export const makeNetwork = (): Network => ({
  isDown: false,
  bytesPerSecond: Number.POSITIVE_INFINITY,
  drops: [],
  isSuccessFirst: false,
  carried: 0,
});

const PACKET = 16_384;
/** One connection over `network`: `over` passes bytes on for as long as it lasts. */
const connect = (network: Network) => {
  let isCut = false;
  let passed = 0;
  return {
    isCut: () => isCut,
    over: <E>(bytes: Stream.Stream<Uint8Array, E>) =>
      bytes.pipe(
        Stream.flatMap((chunk) =>
          Stream.fromIterable(
            Array.from({ length: Math.ceil(chunk.length / PACKET) }, (_, index) =>
              chunk.subarray(index * PACKET, (index + 1) * PACKET),
            ),
          ),
        ),
        Stream.mapEffect((packet) =>
          Effect.gen(function* () {
            const delay = (packet.length * 1000) / network.bytesPerSecond;
            if (delay >= 1) yield* Effect.sleep(delay);
            const [drop] = network.drops;
            if (drop !== undefined && passed + packet.length > drop) {
              network.drops = network.drops.slice(1);
              isCut = true;
            }
            isCut ||= network.isDown;
            if (isCut) return new Uint8Array();
            passed += packet.length;
            network.carried += packet.length;
            return packet;
          }),
        ),
        Stream.takeUntil(() => isCut),
      ),
  };
};

/**
 * A storage device whose login shell is a real one, in a home folder of its own. Only the network
 * and sshd are stood in for: a key is let in when `authorized_keys` there names it, and its host
 * key is trusted the first time, as `accept-new` does. Every address is the same device.
 */
export const layerSshTo = (home: string, password: string, network = makeNetwork()) =>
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
          if (network.isDown) return yield* refuse("connect to host nas: Operation timed out");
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
          const connection = connect(network);
          const { stdin } = command.options;
          const handle = yield* spawner.spawn(
            ChildProcess.make("sh", ["-c", command.args.at(-1)!], {
              ...command.options,
              ...(typeof stdin === "object" && "stream" in stdin && Stream.isStream(stdin.stream)
                ? { stdin: { ...stdin, stream: connection.over(stdin.stream) } }
                : {}),
              cwd: home,
              env: { HOME: home },
              extendEnv: true,
            }),
          );
          const cutExit = () => ChildProcessSpawner.ExitCode(network.isSuccessFirst ? 0 : 255);
          return ChildProcessSpawner.makeHandle({
            ...handle,
            stderr: Stream.concat(
              handle.stderr,
              Stream.suspend(() =>
                connection.isCut()
                  ? Stream.make(Buffer.from(`Connection to ${host} closed by remote host.\r\n`))
                  : Stream.empty,
              ),
            ),
            stdout: connection.over(handle.stdout).pipe(
              // It would wait for ever for someone to read the rest.
              Stream.onEnd(
                Effect.suspend(() =>
                  connection.isCut() ? Effect.ignore(handle.kill()) : Effect.void,
                ),
              ),
            ),
            exitCode: Effect.suspend(() =>
              connection.isCut()
                ? Effect.succeed(cutExit())
                : Effect.map(handle.exitCode, (code) => (connection.isCut() ? cutExit() : code)),
            ),
          });
        }),
      );
    }),
  ).pipe(Layer.provide(NodeServices.layer));
