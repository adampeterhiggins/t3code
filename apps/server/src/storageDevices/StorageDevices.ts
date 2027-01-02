// oxlint-disable-next-line effecttsgo/node-builtin-import -- authenticated encryption, which Effect has none of.
import * as NodeCrypto from "node:crypto";

import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  StorageDevice,
  StorageDeviceError,
  StorageDeviceSealingKey,
  type StorageDeviceAddInput,
  type StorageDeviceRemoveResult,
  type StorageDeviceSummary,
  type PeerLinkStorageDevicesResponse,
} from "@t3tools/contracts/storageDevice";
import { isSshAuthFailure } from "@t3tools/ssh/auth";
import {
  baseSshArgs,
  resolveSshCommand,
  runSshCommand,
  shellSingleQuote,
  type RunSshCommandOptions,
} from "@t3tools/ssh/command";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import {
  DESKTOP_BUILD_MANIFEST,
  isNewerDesktopBuild,
  parseDesktopBuild,
  type DesktopBuild,
} from "@t3tools/shared/desktopBuilds";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ServerConfig from "../config.ts";
import { Vault } from "../threadBackups/manifest.ts";
import { deriveVaultKeys } from "../threadBackups/recoveryCode.ts";
import type { RecoveryCodes } from "../threadBackups/recoveryCodes.ts";
import * as StorageFiles from "./StorageFiles.ts";

const KEY_FILE = "storage-devices-ed25519";
/** Builds a device keeps, so an older one can still be installed by hand. */
const KEPT_BUILDS = 3;
/** One slow device must not hold up an update check. */
const READ_TIMEOUT = Duration.seconds(12);
/** A 250 MB build over a slow uplink. A dropped connection fails sooner. */
const UPLOAD_TIMEOUT = Duration.minutes(30);
/** A slow transfer takes as long as it takes. One where nothing moves for this long is cut off. */
const RECEIVE_IDLE_MS = Duration.toMillis(Duration.minutes(2));
/** Longer, as the end of a file can still be on its way long after the last of it was read. */
const SEND_IDLE_MS = Duration.toMillis(Duration.minutes(10));
/** What ssh exits with when the connection is what failed. */
const SSH_FAILED = 255;
const CONNECTION_LOST = "The connection to the storage device was lost.";
/** What a script exits with when its input ended early, as it does when the connection drops. */
export const INPUT_CUT_OFF = 74;
/** Where thread backups are, under the device's folder. */
export const THREAD_BACKUPS_FOLDER = "thread-backups";
const VAULT_FILE = `${THREAD_BACKUPS_FOLDER}/vault.json`;
/** Separates files printed one after another. None of them can contain it. */
const SEPARATOR = "----";

const decodeVault = Schema.decodeUnknownOption(Schema.fromJsonString(Vault));

const OwnDevice = Schema.Struct({
  device: StorageDevice,
  /** Linked machines' public keys this machine has let in there. */
  sharedKeys: Schema.Array(Schema.String),
  sealingKey: Schema.optionalKey(StorageDeviceSealingKey),
});
const SharedDevices = Schema.Struct({
  environmentId: EnvironmentId,
  label: Schema.String,
  devices: Schema.Array(StorageDevice),
  sealingKeys: Schema.optionalKey(Schema.Record(Schema.String, StorageDeviceSealingKey)),
});
const State = Schema.Struct({
  own: Schema.Array(OwnDevice),
  shared: Schema.Array(SharedDevices),
});
type State = typeof State.Type;
const StateJson = Schema.fromJsonString(State);
const decodeState = Schema.decodeUnknownEffect(StateJson);
const encodeState = Schema.encodeEffect(StateJson);
const EMPTY: State = { own: [], shared: [] };

/**
 * Whether ssh says it lost the connection. It can still exit with 0: the device reports that the
 * command finished as soon as it has, before the last of its output has crossed.
 */
const lostConnection = (said: string) =>
  /^(Connection to .* closed by remote host|Read from remote host |Timeout, server |client_loop: )/m.test(
    said,
  );

/** Why a command on the device failed, by what ssh exited with and said. */
const deviceFailure = (failed: {
  readonly exitCode: number | null;
  readonly said: string;
  /** What to say when the connection is what failed. */
  readonly lost: string;
  readonly cause: unknown;
}) => {
  const { cause, exitCode, said } = failed;
  const fail = (reason: StorageDeviceError["reason"], message: string) =>
    new StorageDeviceError({ reason, message, cause });
  if (exitCode !== null && exitCode !== SSH_FAILED && exitCode !== INPUT_CUT_OFF) {
    return fail(
      "folder",
      /no space left|quota exceeded|disk full/i.test(said)
        ? "The storage device is full."
        : "The storage device answered, but its folder could not be used. Its disk may be missing, or the login may not be allowed to write there.",
    );
  }
  if (isSshAuthFailure(said)) {
    return fail(
      "key_rejected",
      "The storage device no longer accepts this machine's key. Remove it and add it again.",
    );
  }
  return said.includes("REMOTE HOST IDENTIFICATION HAS CHANGED")
    ? fail("host_key", "The storage device answered with a different host key than before.")
    : fail("unreachable", failed.lost);
};

export interface TransferOptions {
  /** How much of the local file an earlier attempt already received. */
  readonly from?: number;
  /** Called with the size of every piece that goes by. */
  readonly onBytes?: (bytes: number) => void;
}

/** A device with where it came from, as the list shows it. */
export interface KnownStorageDevice {
  readonly device: StorageDevice;
  readonly sharedBy: StorageDeviceSummary["sharedBy"];
  /** Missing until the machine it was added on has made one and shared it. */
  readonly sealingKey: string | undefined;
  /** Linked machines this one let in there, which lose it when it is removed here. */
  readonly sharedWith: number;
}

/** How a device answers before it is trusted with anything. */
export interface StorageDeviceCheck {
  /** As `ssh-keygen -l` prints it, such as `SHA256:…`. */
  readonly hostKey: string;
  /** `changed` answers with another key than the one trusted for that address. */
  readonly standing: "trusted" | "new" | "changed";
  /** Whether it already lets this machine's own key in. */
  readonly admitted: boolean;
}

export type StorageDevicePlace = Omit<StorageDevice, "id" | "label">;

/**
 * A sealed file on a device, by what opens it: a key only linked machines pass each other, or the
 * recovery code of the thread backups there, which is enough on a machine that knows nothing else.
 */
export interface DeviceSecret {
  readonly place: string;
  readonly key: string;
  /** None when nothing is there, or nothing this key opens. */
  readonly contents: Option.Option<string>;
}
export interface DeviceSecrets {
  readonly byLink: DeviceSecret | undefined;
  /** Undefined without thread backups there, or without their code here. */
  readonly byRecoveryCode: DeviceSecret | undefined;
}

/**
 * Devices that keep desktop builds and thread backups, such as a NAS, reached over SSH with a key
 * made for this and nothing else. They live beside linked environments, not among them, so nothing that
 * picks where an agent works can offer one.
 */
export class StorageDevices extends Context.Service<
  StorageDevices,
  {
    /** Added here, then shared by linked environments, each place once. */
    readonly all: Effect.Effect<ReadonlyArray<KnownStorageDevice>>;
    readonly list: Effect.Effect<ReadonlyArray<StorageDeviceSummary>>;
    readonly add: (
      input: StorageDeviceAddInput,
      /** The one host key to accept. Left out, the first one seen is trusted from then on. */
      hostKey?: string,
    ) => Effect.Effect<StorageDeviceSummary, StorageDeviceError>;
    /**
     * Another name or place for a device added here, which keeps its id. `verify` can refuse the
     * new place before anything is saved.
     */
    readonly change: (
      id: string,
      fields: Partial<StorageDeviceAddInput>,
      options: {
        readonly hostKey?: string;
        readonly verify: (device: StorageDevice) => Effect.Effect<void, StorageDeviceError>;
      },
    ) => Effect.Effect<StorageDeviceSummary, StorageDeviceError>;
    /**
     * Asks for the host key without trusting it, and refuses a place another device has, as `add`
     * and `change` do. Saves nothing.
     */
    readonly check: (
      /** With the id of the device that is to be there, unless it is a new one. */
      place: StorageDevicePlace & { readonly id?: string },
    ) => Effect.Effect<StorageDeviceCheck, StorageDeviceError>;
    readonly remove: (id: string) => Effect.Effect<StorageDeviceRemoveResult, StorageDeviceError>;
    readonly publicKey: Effect.Effect<string, StorageDeviceError>;
    /** Lets a linked environment's key in to the devices added here, and names those it can use. */
    readonly shareWith: (publicKey: string) => Effect.Effect<PeerLinkStorageDevicesResponse>;
    /** Replaces what one linked environment shares. */
    readonly keepShared: (from: {
      readonly environmentId: EnvironmentId;
      readonly label: string;
      readonly shared: PeerLinkStorageDevicesResponse;
    }) => Effect.Effect<void>;
    /** Forgets devices shared by environments no longer linked. */
    readonly retainSharedBy: (environmentIds: ReadonlyArray<EnvironmentId>) => Effect.Effect<void>;
    readonly newestBuild: (
      device: StorageDevice,
    ) => Effect.Effect<Option.Option<DesktopBuild>, StorageDeviceError>;
    /** The file's bytes. Fails before the first byte when the device does not hold it. */
    readonly openFile: (
      device: StorageDevice,
      name: string,
    ) => Effect.Effect<Stream.Stream<Uint8Array, StorageDeviceError>, StorageDeviceError>;
    /** Runs a short script there and answers with what it printed. Names go through `remotePath`. */
    readonly run: (
      device: StorageDevice,
      script: string,
      options?: RunSshCommandOptions,
    ) => Effect.Effect<string, StorageDeviceError>;
    /**
     * Runs a script with a local file on its input. Succeeds only when the script does. Fails as
     * `unreachable` when the connection dropped, and it may be worth carrying on.
     */
    readonly send: (
      device: StorageDevice,
      script: string,
      file: string,
      options?: {
        readonly from?: number;
        /** Each line the script prints meanwhile. What was sent can still be on its way for long. */
        readonly onPrinted?: (line: string) => void;
      },
    ) => Effect.Effect<void, StorageDeviceError>;
    /** Runs a script and writes what it sends to a local file. Fails as `send` does. */
    readonly receive: (
      device: StorageDevice,
      script: string,
      file: string,
      options?: TransferOptions,
    ) => Effect.Effect<void, StorageDeviceError>;
    /** Copies a build there unless it already holds that one or a newer one. */
    readonly saveBuild: (
      device: StorageDevice,
      build: DesktopBuild,
      filePath: (name: string) => string,
    ) => Effect.Effect<"saved" | "already_there" | "newer_there", StorageDeviceError>;
    /** Makes the keys that `all` and `shareWith` then give, for devices added here. */
    readonly ensureSealingKeys: Effect.Effect<void>;
    /**
     * What the user's machines leave for each other. The device holds only the sealed form, so
     * nobody reads it there.
     */
    readonly readSecrets: (
      known: KnownStorageDevice,
      codes: RecoveryCodes,
    ) => Effect.Effect<DeviceSecrets, StorageDeviceError>;
    /** Succeeds once the device gives back what was written. */
    readonly writeSecret: (
      device: StorageDevice,
      secret: DeviceSecret,
      contents: string,
    ) => Effect.Effect<void, StorageDeviceError>;
    /** The user's own files there. */
    readonly files: StorageFiles.StorageFiles;
  }
>()("t3/storageDevices/StorageDevices") {}

export const placeOf = (device: StorageDevicePlace) =>
  JSON.stringify([device.host.toLowerCase(), device.port ?? 22, device.username, device.folder]);

const isSameLogin = (one: StorageDevice, other: StorageDevice) =>
  placeOf({ ...one, folder: "" }) === placeOf({ ...other, folder: "" });

/** Within quotes, so a folder's spaces and quotes stay part of its name. */
const remotePath = (device: StorageDevice, name: string) =>
  shellSingleQuote(`${device.folder.replace(/\/+$/, "")}/${name}`);

/** Named by id: the same folder added on two machines has a key from each. */
const secretPath = (device: StorageDevice) => remotePath(device, `.t3code-secret-${device.id}`);
/** Named the same for every machine, so one that adds the device anew finds it. */
const recoverablePath = (device: StorageDevice) =>
  remotePath(device, `${THREAD_BACKUPS_FOLDER}/signing-certificates`);

const CIPHER = "aes-256-gcm";
const IV_BYTES = 12;
const TAG_BYTES = 16;

const seal = (key: string, secret: string) => {
  const iv = NodeCrypto.randomBytes(IV_BYTES);
  const cipher = NodeCrypto.createCipheriv(CIPHER, Buffer.from(key, "base64"), iv);
  const body = Buffer.concat([cipher.update(secret, "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64");
};

/** Throws when the key is another one, or the device changed the contents. */
const unseal = (key: string, sealed: string) => {
  const bytes = Buffer.from(sealed, "base64");
  const decipher = NodeCrypto.createDecipheriv(
    CIPHER,
    Buffer.from(key, "base64"),
    bytes.subarray(0, IV_BYTES),
    { authTagLength: TAG_BYTES },
  );
  decipher.setAuthTag(bytes.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
  return (
    decipher.update(bytes.subarray(IV_BYTES + TAG_BYTES), undefined, "utf8") +
    decipher.final("utf8")
  );
};

const ssh = (script: string) => `sh -c ${shellSingleQuote(script)}`;

const authorizeScript = (publicKey: string) => {
  const blob = publicKey.split(" ")[1]!;
  const file = '"$HOME/.ssh/authorized_keys"';
  return [
    "umask 077",
    'mkdir -p "$HOME/.ssh"',
    `touch ${file}`,
    // sshd ignores the file when others can write to it.
    `chmod go-w "$HOME/.ssh" ${file}`,
    // Another tool may have left the last line unfinished.
    `if [ -s ${file} ] && [ -n "$(tail -c 1 ${file})" ]; then echo >> ${file}; fi`,
    `{ grep -qF ${shellSingleQuote(blob)} ${file} || printf '%s\\n' ${shellSingleQuote(`restrict ${publicKey} t3code-updates`)} >> ${file}; }`,
  ].join(" && ");
};

const revokeScript = (publicKeys: ReadonlyArray<string>) => {
  const file = '"$HOME/.ssh/authorized_keys"';
  const patterns = publicKeys.map((key) => `-e ${shellSingleQuote(key.split(" ")[1]!)}`).join(" ");
  // grep exits 1 when it drops every line. Written in place to keep the file's owner and mode.
  return `umask 077; kept=$(grep -vF ${patterns} ${file}); [ $? -le 1 ] || exit 1; if [ -n "$kept" ]; then printf '%s\\n' "$kept" > ${file}; else : > ${file}; fi`;
};

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const config = yield* ServerConfig.ServerConfig;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const random = yield* SecureRandom.SecureRandom;
  const context = yield* Effect.context<
    ChildProcessSpawner.ChildProcessSpawner | FileSystem.FileSystem | Path.Path
  >();
  const stateFile = path.join(config.stateDir, "storage-devices.json");
  const keyPath = path.join(config.secretsDir, KEY_FILE);
  const writeLock = yield* Semaphore.make(1);
  const keyLock = yield* Semaphore.make(1);

  const storageFailed = (cause: unknown) =>
    new StorageDeviceError({
      reason: "storage",
      message: "This machine could not read or save its storage devices.",
      cause,
    });

  // Read each time: the CLI reads the same file, and it is small.
  const read: Effect.Effect<State, StorageDeviceError> = fs.exists(stateFile).pipe(
    Effect.flatMap((exists) =>
      exists
        ? fs.readFileString(stateFile).pipe(Effect.flatMap(decodeState))
        : Effect.succeed(EMPTY),
    ),
    Effect.mapError(storageFailed),
  );
  const update = (change: (state: State) => State) =>
    writeLock.withPermits(1)(
      Effect.gen(function* () {
        const before = yield* read;
        const contents = yield* encodeState(change(before)).pipe(Effect.mapError(storageFailed));
        if (contents === (yield* encodeState(before).pipe(Effect.mapError(storageFailed)))) return;
        yield* writeFileStringAtomically({ filePath: stateFile, contents: `${contents}\n` }).pipe(
          Effect.provide(context),
          Effect.mapError(storageFailed),
        );
      }),
    );

  const publicKey: StorageDevices["Service"]["publicKey"] = keyLock
    .withPermits(1)(
      Effect.gen(function* () {
        if (!(yield* fs.exists(keyPath))) {
          yield* fs.makeDirectory(config.secretsDir, { recursive: true });
          const code = yield* spawner.exitCode(
            ChildProcess.make(
              "ssh-keygen",
              ["-q", "-t", "ed25519", "-N", "", "-C", "t3code-updates", "-f", keyPath],
              { stdin: "ignore", stdout: "ignore", stderr: "ignore" },
            ),
          );
          if (Number(code) !== 0) {
            return yield* new StorageDeviceError({
              reason: "storage",
              message: "Could not make an SSH key. Check that ssh-keygen is installed.",
            });
          }
        }
        const [type, blob] = (yield* fs.readFileString(`${keyPath}.pub`)).trim().split(/\s+/);
        return `${type} ${blob}`;
      }),
    )
    .pipe(
      Effect.catchTags({ PlatformError: (cause) => Effect.fail(storageFailed(cause)) }),
      Effect.withSpan("StorageDevices.publicKey"),
    );

  /**
   * Nothing from the user's own ssh setup applies: not its aliases, and not its agent, which
   * would offer keys that have nothing to do with this or ask for a fingerprint each hour.
   */
  const knownHostsFile = path.join(config.stateDir, "storage-devices-known-hosts");
  const isolatedArgs = (knownHosts = knownHostsFile) => [
    "-F",
    "none",
    "-o",
    `UserKnownHostsFile="${knownHosts}"`,
    // Trusts a device's host key the first time and refuses a different one after that.
    "-o",
    "StrictHostKeyChecking=accept-new",
    "-o",
    "IdentityAgent=none",
  ];
  const keyArgs = (knownHosts?: string) => [
    ...isolatedArgs(knownHosts),
    "-o",
    "IdentitiesOnly=yes",
    "-o",
    "PreferredAuthentications=publickey",
    "-i",
    keyPath,
  ];
  const transferFailed = (cause: unknown) =>
    new StorageDeviceError({
      reason: "unreachable",
      message: CONNECTION_LOST,
      cause,
    });

  const targetOf = (device: StorageDevice) => ({
    alias: device.host,
    hostname: device.host,
    username: device.username,
    port: device.port,
  });

  const run = (device: StorageDevice, script: string, options: RunSshCommandOptions = {}) =>
    runSshCommand(targetOf(device), {
      preHostArgs: keyArgs(),
      batchMode: "yes",
      timeoutMs: Duration.toMillis(READ_TIMEOUT),
      ...options,
      remoteCommandArgs: [ssh(script)],
    }).pipe(
      Effect.provide(context),
      Effect.mapError((cause) =>
        deviceFailure({
          exitCode: cause._tag === "SshCommandError" ? cause.exitCode : null,
          said: cause.message,
          lost: "The storage device did not answer. It may be off, or not reachable from this machine's network.",
          cause,
        }),
      ),
      Effect.flatMap(({ stderr, stdout }) =>
        lostConnection(stderr) ? Effect.fail(transferFailed(stderr)) : Effect.succeed(stdout),
      ),
    );

  const all = read.pipe(
    Effect.map((state) => {
      const known = new Map<string, KnownStorageDevice>();
      for (const { device, sealingKey, sharedKeys } of state.own) {
        known.set(placeOf(device), {
          device,
          sharedBy: null,
          sealingKey,
          sharedWith: sharedKeys.length,
        });
      }
      for (const { environmentId, label, devices, sealingKeys } of state.shared) {
        for (const device of devices) {
          const place = placeOf(device);
          if (!known.has(place)) {
            known.set(place, {
              device,
              sharedBy: { environmentId, label },
              sealingKey: sealingKeys?.[device.id],
              sharedWith: 0,
            });
          }
        }
      }
      return [...known.values()];
    }),
    Effect.catch((error) =>
      Effect.logWarning(error.message, { cause: error.cause }).pipe(Effect.as([])),
    ),
  );

  const newestBuild: StorageDevices["Service"]["newestBuild"] = Effect.fn(
    "StorageDevices.newestBuild",
  )(function* (device) {
    const manifest = remotePath(device, DESKTOP_BUILD_MANIFEST);
    return parseDesktopBuild(yield* run(device, `if [ -e ${manifest} ]; then cat ${manifest}; fi`));
  });

  const summarize = ({ device, sharedBy }: Pick<KnownStorageDevice, "device" | "sharedBy">) => {
    const manifest = remotePath(device, DESKTOP_BUILD_MANIFEST);
    const vault = remotePath(device, VAULT_FILE);
    return run(
      device,
      `[ ! -e ${vault} ]; echo $?; if [ -e ${manifest} ]; then cat ${manifest}; fi`,
    ).pipe(
      Effect.map((text): StorageDeviceSummary => ({
        ...device,
        sharedBy,
        status: "reachable",
        message: null,
        buildVersion: Option.getOrNull(
          Option.map(
            parseDesktopBuild(text.slice(text.indexOf("\n") + 1)),
            (build) => build.manifest.version,
          ),
        ),
        hasThreadBackups: text.startsWith("1"),
      })),
      Effect.catch((error) =>
        Effect.succeed<StorageDeviceSummary>({
          ...device,
          sharedBy,
          status: "unreachable",
          message: error.message,
          buildVersion: null,
        }),
      ),
    );
  };

  const noAnswer = (host: string) => (cause: unknown) =>
    new StorageDeviceError({
      reason: "unreachable",
      message: `Could not reach ${host} over SSH. Check its address and that SSH is turned on there.`,
      cause,
    });

  /** `ssh` itself says which key it would trust, by trusting it in a file of its own. */
  const askHostKey = Effect.fn("StorageDevices.askHostKey")(
    function* (place: StorageDevicePlace) {
      yield* publicKey;
      const device: StorageDevice = { ...place, id: "", label: "" };
      const answered = path.join(yield* fs.makeTempDirectoryScoped(), "known-hosts");
      const admitted = yield* run(device, "true", { preHostArgs: keyArgs(answered) }).pipe(
        Effect.result,
      );
      const line = (yield* fs.readFileString(answered).pipe(Effect.orElseSucceed(() => ""))).trim();
      const [names, type, blob] = line.split(/\s+/);
      if (names === undefined || type === undefined || blob === undefined) {
        return yield* noAnswer(place.host)(
          Result.isFailure(admitted) ? admitted.failure.cause : undefined,
        );
      }
      const trusted = (yield* fs
        .readFileString(knownHostsFile)
        .pipe(Effect.orElseSucceed(() => "")))
        .split("\n")
        .filter((entry) => entry.trim() !== "");
      const isSameHost = (entry: string) =>
        entry
          .split(/\s+/)[0]!
          .split(",")
          .some((name) => names.split(",").includes(name));
      const ours = trusted.filter(isSameHost);
      const check: StorageDeviceCheck = {
        hostKey: `SHA256:${NodeCrypto.createHash("sha256").update(blob, "base64").digest("base64").replace(/=+$/, "")}`,
        standing: ours.some((entry) => entry.includes(`${type} ${blob}`))
          ? "trusted"
          : ours.length > 0
            ? "changed"
            : "new",
        admitted: Result.isSuccess(admitted),
      };
      return {
        check,
        trust: writeFileStringAtomically({
          filePath: knownHostsFile,
          contents: `${[...trusted.filter((entry) => !isSameHost(entry)), line].join("\n")}\n`,
        }).pipe(Effect.provide(context), Effect.mapError(storageFailed)),
      };
    },
    Effect.scoped,
    Effect.catchTags({ PlatformError: (cause) => Effect.fail(storageFailed(cause)) }),
  );
  const check: StorageDevices["Service"]["check"] = (place) =>
    read.pipe(
      Effect.flatMap((state) => requireFree(state, place)),
      Effect.andThen(askHostKey(place)),
      Effect.map((asked) => asked.check),
    );

  /** Trusts `hostKey` when that is what answers, and nothing else. */
  const trustHostKey = Effect.fnUntraced(function* (place: StorageDevicePlace, hostKey: string) {
    const asked = yield* askHostKey(place);
    if (asked.check.standing === "trusted") return;
    if (asked.check.hostKey !== hostKey) {
      return yield* new StorageDeviceError({
        reason: "host_key",
        message: `${place.host} answered with another host key than the one that was confirmed, so nothing was sent to it.`,
      });
    }
    yield* asked.trust;
  });

  /** Gets this machine's key accepted there and the folder made. */
  const letIn = Effect.fn("StorageDevices.letIn")(function* (
    device: StorageDevice,
    password: StorageDeviceAddInput["password"],
  ) {
    const key = yield* publicKey;
    // It may already let this key in: added before, or shared by a linked machine.
    const admitted = yield* run(device, "true").pipe(
      Effect.as(true),
      Effect.catchIf(
        (error) => error.reason === "key_rejected",
        () => Effect.succeed(false),
      ),
      Effect.mapError((error) => noAnswer(device.host)(error.cause)),
    );
    if (!admitted) {
      if (password === undefined || Redacted.value(password).length === 0) {
        return yield* new StorageDeviceError({
          reason: "password_required",
          message: `Enter the password for ${device.username} on ${device.host}. It is used once and not saved.`,
        });
      }
      yield* runSshCommand(targetOf(device), {
        preHostArgs: [
          ...isolatedArgs(),
          "-o",
          "PubkeyAuthentication=no",
          "-o",
          "PreferredAuthentications=password,keyboard-interactive",
          "-o",
          "NumberOfPasswordPrompts=1",
        ],
        authSecret: Redacted.value(password),
        interactiveAuth: true,
        timeoutMs: 30_000,
        remoteCommandArgs: [ssh(authorizeScript(key))],
      }).pipe(
        Effect.provide(context),
        Effect.mapError((cause) =>
          isSshAuthFailure(cause)
            ? new StorageDeviceError({
                reason: "password_rejected",
                message: `${device.host} did not accept that username and password.`,
                cause,
              })
            : new StorageDeviceError({
                reason: "key_rejected",
                message: `Signed in to ${device.host}, but could not save a key there, because ${device.username} has no home folder it can write to. On a Synology NAS, turn on the user home service in Control Panel → User & Group → Advanced.`,
                cause,
              }),
        ),
      );
      yield* run(device, "true").pipe(
        Effect.mapError(
          (error) =>
            new StorageDeviceError({
              reason: "key_rejected",
              message: `${device.host} saved this machine's key but does not accept it. Its home folder may be writable by others, which SSH refuses.`,
              cause: error.cause,
            }),
        ),
      );
    }
    const folder = shellSingleQuote(device.folder);
    yield* run(device, `mkdir -p ${folder} && [ -w ${folder} ]`).pipe(
      Effect.mapError(
        (error) =>
          new StorageDeviceError({
            reason: "folder",
            message: `${device.username} cannot write to ${device.folder} on ${device.host}.`,
            cause: error.cause,
          }),
      ),
    );
  });

  /**
   * `all` gives each place once, so a second id for one would hide the first, and backups and
   * threads find their device by id. A device that is at the place already can stay.
   */
  const requireFree = (state: State, device: StorageDevicePlace & { readonly id?: string }) => {
    const isThere = (other: StorageDevice) => placeOf(other) === placeOf(device);
    const own = state.own.find((entry) => isThere(entry.device));
    const isShared = state.shared.some(({ devices }) => devices.some(isThere));
    if (own === undefined ? !isShared : own.device.id === device.id) return Effect.void;
    return Effect.fail(
      new StorageDeviceError({
        reason: "already_added",
        message:
          own === undefined
            ? "That folder is already in your storage devices, through a linked machine. Use that one."
            : `That folder on ${device.host} is already added.`,
      }),
    );
  };

  const add: StorageDevices["Service"]["add"] = Effect.fn("StorageDevices.add")(function* (
    { password, ...fields },
    hostKey,
  ) {
    const device: StorageDevice = { ...fields, id: yield* random.uuidV4() };
    yield* requireFree(yield* read, device);
    if (hostKey !== undefined) yield* trustHostKey(device, hostKey);
    yield* letIn(device, password);
    yield* update((state) => ({ ...state, own: [...state.own, { device, sharedKeys: [] }] }));
    return yield* summarize({ device, sharedBy: null });
  });

  const change: StorageDevices["Service"]["change"] = Effect.fn("StorageDevices.change")(function* (
    id,
    { password, ...fields },
    { hostKey, verify },
  ) {
    const state = yield* read;
    const own = state.own.find((entry) => entry.device.id === id);
    if (own === undefined) {
      return yield* new StorageDeviceError({
        reason: "storage",
        message: "That storage device was not added on this machine.",
      });
    }
    const { device: before, sharedKeys } = own;
    const device: StorageDevice = { ...before, ...fields, id };
    const isReconnected = placeOf(device) !== placeOf(before) || hostKey !== undefined;
    if (isReconnected) {
      yield* requireFree(state, device);
      if (hostKey !== undefined) yield* trustHostKey(device, hostKey);
      yield* letIn(device, password);
      yield* verify(device);
      // It may be another login, or have been set up anew. Linked machines still use it.
      yield* Effect.forEach(sharedKeys, (key) => run(device, authorizeScript(key)), {
        discard: true,
      });
    }
    yield* update((current) => ({
      ...current,
      own: current.own.map((entry) =>
        entry.device.id === id
          ? {
              ...entry,
              device,
              // One let in meanwhile is let in again at its next check.
              sharedKeys: isReconnected
                ? entry.sharedKeys.filter((key) => sharedKeys.includes(key))
                : entry.sharedKeys,
            }
          : entry,
      ),
    }));
    return yield* summarize({ device, sharedBy: null });
  });

  const remove: StorageDevices["Service"]["remove"] = Effect.fn("StorageDevices.remove")(
    function* (id) {
      const state = yield* read;
      const own = state.own.find(({ device }) => device.id === id);
      if (own === undefined) return { removed: false, keysRemain: false };
      yield* update((current) => ({
        ...current,
        own: current.own.filter(({ device }) => device.id !== id),
      }));
      // Another folder under the same login still needs the keys, as does a linked machine's device.
      const forgetSecret = `rm -f ${secretPath(own.device)} ${recoverablePath(own.device)}`;
      const others = [
        ...state.own.filter((other) => other !== own).map(({ device }) => device),
        ...state.shared.flatMap(({ devices }) => devices),
      ];
      if (others.some((other) => isSameLogin(other, own.device))) {
        yield* run(own.device, forgetSecret).pipe(Effect.ignore({ log: true }));
        return { removed: true, keysRemain: false };
      }
      const keysRemain = yield* publicKey.pipe(
        Effect.flatMap((key) =>
          run(own.device, `${forgetSecret}; ${revokeScript([key, ...own.sharedKeys])}`),
        ),
        Effect.as(false),
        Effect.orElseSucceed(() => true),
      );
      return { removed: true, keysRemain };
    },
  );

  const ensureSealingKeys = update((state) => ({
    ...state,
    own: state.own.map((entry) =>
      entry.sealingKey === undefined
        ? { ...entry, sealingKey: NodeCrypto.randomBytes(32).toString("base64") }
        : entry,
    ),
  })).pipe(Effect.ignore({ log: true }));

  const readSecrets: StorageDevices["Service"]["readSecrets"] = Effect.fn(
    "StorageDevices.readSecrets",
  )(function* ({ device, sealingKey }, codes) {
    const places = [remotePath(device, VAULT_FILE), recoverablePath(device), secretPath(device)];
    const printed = yield* run(
      device,
      places
        .map((file) => `if [ -e ${file} ]; then cat ${file} || exit 1; fi`)
        .join(`; echo; echo ${SEPARATOR}; `),
    );
    const [vaultText = "", recoverable = "", linked = ""] = printed
      .split(`\n${SEPARATOR}\n`)
      .map((text) => text.trim());
    const secret = (place: string, key: string | undefined, sealed: string) =>
      key === undefined
        ? undefined
        : { place, key, contents: Option.liftThrowable(() => unseal(key, sealed))() };
    const vault = Option.getOrUndefined(decodeVault(vaultText));
    const code = vault === undefined ? undefined : codes[vault.vaultId];
    return {
      byLink: secret(secretPath(device), sealingKey, linked),
      byRecoveryCode: secret(
        recoverablePath(device),
        vault === undefined || code === undefined
          ? undefined
          : deriveVaultKeys(code, vault.vaultId).certificates.toString("base64"),
        recoverable,
      ),
    };
  });

  const writeSecret: StorageDevices["Service"]["writeSecret"] = Effect.fn(
    "StorageDevices.writeSecret",
  )(function* (device, { place, key }, contents) {
    // Two machines can write at once, so each has a file of its own until it is complete.
    const incoming = remotePath(device, `.incoming-${yield* random.uuidV4()}`);
    const sealed = seal(key, contents);
    const written = yield* run(
      device,
      `umask 077; mkdir -p ${shellSingleQuote(device.folder)} && cat > ${incoming} && mv -f ${incoming} ${place} && cat ${place}`,
      { stdin: sealed },
    );
    if (written.trim() !== sealed) {
      return yield* new StorageDeviceError({
        reason: "unreachable",
        message: "The storage device did not keep what was saved there.",
      });
    }
  });

  const shareWith: StorageDevices["Service"]["shareWith"] = Effect.fn("StorageDevices.shareWith")(
    function* (key) {
      yield* ensureSealingKeys;
      const { own } = yield* read.pipe(Effect.orElseSucceed(() => EMPTY));
      const admitted = yield* Effect.forEach(
        own,
        ({ device, sharedKeys }) =>
          sharedKeys.includes(key)
            ? Effect.succeedSome(device)
            : run(device, authorizeScript(key)).pipe(
                Effect.andThen(
                  update((state) => ({
                    ...state,
                    own: state.own.map((entry) =>
                      entry.device.id === device.id && !entry.sharedKeys.includes(key)
                        ? { ...entry, sharedKeys: [...entry.sharedKeys, key] }
                        : entry,
                    ),
                  })),
                ),
                Effect.as(device),
                // Asked again at the linked machine's next check.
                Effect.option,
              ),
        { concurrency: 4 },
      );
      const shared = admitted.flatMap(Option.toArray);
      return {
        devices: shared,
        sealingKeys: Object.fromEntries(
          own.flatMap(({ device, sealingKey }) =>
            sealingKey !== undefined && shared.includes(device) ? [[device.id, sealingKey]] : [],
          ),
        ),
      };
    },
  );

  const keepShared: StorageDevices["Service"]["keepShared"] = ({ environmentId, label, shared }) =>
    update((state) => {
      const entry = { environmentId, label, ...shared };
      const held = state.shared.some((shared) => shared.environmentId === environmentId);
      if (shared.devices.length === 0) {
        return {
          ...state,
          shared: state.shared.filter((shared) => shared.environmentId !== environmentId),
        };
      }
      return {
        ...state,
        shared: held
          ? state.shared.map((shared) => (shared.environmentId === environmentId ? entry : shared))
          : [...state.shared, entry],
      };
    }).pipe(Effect.ignore({ log: true }));

  const retainSharedBy: StorageDevices["Service"]["retainSharedBy"] = (environmentIds) =>
    update((state) => ({
      ...state,
      shared: state.shared.filter(({ environmentId }) => environmentIds.includes(environmentId)),
    })).pipe(Effect.ignore({ log: true }));

  /** Runs `script` with the file's bytes on one of its pipes, which `runSshCommand` reads as text. */
  const spawnTransfer = Effect.fn("StorageDevices.spawnTransfer")(function* (
    device: StorageDevice,
    script: string,
    input?: Stream.Stream<Uint8Array, PlatformError.PlatformError>,
    /** Piped, it has to be read, or a script with a lot to say waits for that. */
    output: Partial<Record<"stdout" | "stderr", "ignore" | "pipe">> = {},
  ): Effect.fn.Return<ChildProcessSpawner.ChildProcessHandle, StorageDeviceError, Scope.Scope> {
    const command = yield* resolveSshCommand;
    return yield* spawner
      .spawn(
        ChildProcess.make(
          command,
          [
            ...baseSshArgs(targetOf(device), { batchMode: "yes" }),
            "-o",
            "ServerAliveInterval=15",
            "-o",
            "ServerAliveCountMax=3",
            ...keyArgs(),
            "--",
            `${device.username}@${device.host}`,
            ssh(script),
          ],
          {
            forceKillAfter: "1 second",
            stderr: output.stderr ?? "ignore",
            ...(input === undefined
              ? { stdin: "ignore" as const }
              : {
                  stdout: output.stdout ?? "ignore",
                  stdin: { stream: input, endOnDone: true },
                }),
          },
        ),
      )
      .pipe(Effect.mapError(transferFailed));
  });
  const succeeded = (handle: ChildProcessSpawner.ChildProcessHandle) =>
    handle.exitCode.pipe(
      Effect.mapError(transferFailed),
      Effect.flatMap((code) =>
        Number(code) === 0 ? Effect.void : Effect.fail(transferFailed(`exit ${code}`)),
      ),
    );

  const openFile: StorageDevices["Service"]["openFile"] = Effect.fn("StorageDevices.openFile")(
    function* (device, name) {
      const file = remotePath(device, name);
      yield* run(device, `[ -r ${file} ]`);
      return Stream.unwrap(
        spawnTransfer(device, `cat ${file}`).pipe(
          Effect.map((handle) =>
            handle.stdout.pipe(
              Stream.mapError(transferFailed),
              Stream.concat(Stream.fromEffectDrain(succeeded(handle))),
            ),
          ),
        ),
      );
    },
  );

  /** Runs `meanwhile`, waits for the script, and says why it failed if it did. */
  const finished = Effect.fnUntraced(function* (
    handle: ChildProcessSpawner.ChildProcessHandle,
    meanwhile: Effect.Effect<void, StorageDeviceError> = Effect.void,
  ) {
    const [said] = yield* Effect.all(
      [
        handle.stderr.pipe(
          Stream.decodeText(),
          Stream.runFold(
            () => "",
            (before, text) => `${before}${text}`.slice(-2000),
          ),
          Effect.orElseSucceed(() => ""),
        ),
        meanwhile,
      ],
      { concurrency: "unbounded" },
    );
    const exitCode = Number(yield* handle.exitCode.pipe(Effect.mapError(transferFailed)));
    if (exitCode === 0) return said;
    return yield* deviceFailure({
      exitCode,
      said,
      lost: CONNECTION_LOST,
      cause: `exit ${exitCode}: ${said}`,
    });
  });

  /** Cuts a transfer off once nothing has moved for a while, however long it takes in all. */
  const whileMoving = Effect.fnUntraced(function* <A, R>(
    idleMs: number,
    transfer: (onBytes: (bytes: number) => void) => Effect.Effect<A, StorageDeviceError, R>,
  ) {
    const clock = yield* Clock.clockWith(Effect.succeed);
    let movedAt = clock.currentTimeMillisUnsafe();
    const isIdle = Effect.sync(() => clock.currentTimeMillisUnsafe() - movedAt > idleMs);
    const idle = Effect.sleep("5 seconds").pipe(
      Effect.andThen(isIdle),
      Effect.repeat({ until: (over: boolean) => over }),
      Effect.andThen(Effect.fail(transferFailed("nothing moved"))),
    );
    return yield* Effect.raceFirst(
      transfer(() => {
        movedAt = clock.currentTimeMillisUnsafe();
      }),
      idle,
    );
  });

  const send: StorageDevices["Service"]["send"] = Effect.fn("StorageDevices.send")(
    (device, script, file, { from = 0, onPrinted } = {}) =>
      whileMoving(SEND_IDLE_MS, (moved) =>
        spawnTransfer(
          device,
          script,
          fs
            .stream(file, { offset: from })
            .pipe(Stream.tap((part) => Effect.sync(() => moved(part.length)))),
          { stderr: "pipe", stdout: onPrinted === undefined ? "ignore" : "pipe" },
        ).pipe(
          Effect.flatMap((handle) =>
            finished(
              handle,
              onPrinted === undefined
                ? Effect.void
                : handle.stdout.pipe(
                    Stream.decodeText(),
                    Stream.splitLines,
                    Stream.runForEach((line) => Effect.sync(() => onPrinted(line))),
                    Effect.mapError(transferFailed),
                  ),
            ),
          ),
          Effect.scoped,
        ),
      ),
  );

  const receive: StorageDevices["Service"]["receive"] = Effect.fn("StorageDevices.receive")(
    (device, script, file, options) =>
      whileMoving(RECEIVE_IDLE_MS, (moved) =>
        spawnTransfer(device, script, undefined, { stderr: "pipe" }).pipe(
          Effect.flatMap((handle) =>
            finished(
              handle,
              handle.stdout.pipe(
                Stream.tap((part) =>
                  Effect.sync(() => {
                    moved(part.length);
                    options?.onBytes?.(part.length);
                  }),
                ),
                Stream.run(fs.sink(file, { flag: (options?.from ?? 0) > 0 ? "a" : "w" })),
                Effect.mapError(transferFailed),
              ),
            ),
          ),
          Effect.flatMap((said) =>
            lostConnection(said) ? Effect.fail(transferFailed(said)) : Effect.void,
          ),
          Effect.scoped,
        ),
      ),
  );

  const saveBuild: StorageDevices["Service"]["saveBuild"] = Effect.fn("StorageDevices.saveBuild")(
    function* (device, build, filePath) {
      const held = Option.getOrUndefined(yield* newestBuild(device));
      if (held !== undefined && !isNewerDesktopBuild(build, held)) {
        return held.manifest.sha512 === build.manifest.sha512 ? "already_there" : "newer_there";
      }
      const folder = shellSingleQuote(device.folder);
      for (const { url, size } of build.manifest.files) {
        const incoming = remotePath(device, `.incoming-${url}`);
        // A dropped connection ends cat as the file's end would, so the size decides.
        yield* spawnTransfer(
          device,
          `mkdir -p ${folder} && cat > ${incoming} && [ "$(wc -c < ${incoming})" -eq ${size} ] && mv -f ${incoming} ${remotePath(device, url)}`,
          fs.stream(filePath(url)),
        ).pipe(
          Effect.flatMap((handle) => succeeded(handle)),
          Effect.scoped,
          Effect.timeout(UPLOAD_TIMEOUT),
          Effect.catchTags({ TimeoutError: (cause) => Effect.fail(transferFailed(cause)) }),
        );
      }
      // The manifest goes last, so it never names a file that has not finished copying.
      const incoming = remotePath(device, `.incoming-${DESKTOP_BUILD_MANIFEST}`);
      yield* run(
        device,
        `cat > ${incoming} && mv -f ${incoming} ${remotePath(device, DESKTOP_BUILD_MANIFEST)}`,
        { stdin: build.text },
      );
      // Only names builds use, as the folder may hold the user's own files too.
      yield* run(
        device,
        `cd ${folder} && ls -t T3-Code-*.zip | tail -n +${KEPT_BUILDS + 1} | while IFS= read -r old; do rm -f -- "$old"; done`,
      ).pipe(Effect.ignore({ log: true }));
      return "saved";
    },
  );

  const files = yield* StorageFiles.make({
    run,
    transfer: (device, script, input) => spawnTransfer(device, script, input, { stderr: "pipe" }),
    ownFolders: (device) =>
      Effect.map(all, (known) => [
        device.folder,
        ...known.flatMap((other) =>
          isSameLogin(other.device, device) ? [other.device.folder] : [],
        ),
      ]),
  });

  return StorageDevices.of({
    all,
    list: all.pipe(
      Effect.flatMap((known) => Effect.forEach(known, summarize, { concurrency: 8 })),
      Effect.withSpan("StorageDevices.list"),
    ),
    add,
    change,
    check,
    remove,
    publicKey,
    shareWith,
    keepShared,
    retainSharedBy,
    newestBuild,
    openFile,
    run,
    send,
    receive,
    saveBuild,
    ensureSealingKeys,
    readSecrets,
    writeSecret,
    files,
  });
});

export const layer = Layer.effect(StorageDevices, make);
