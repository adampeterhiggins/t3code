// oxlint-disable effecttsgo/node-builtin-import -- tar archives are read and written as files
import * as NodeFSP from "node:fs/promises";

import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { StorageDevice, StorageDeviceError } from "@t3tools/contracts/storageDevice";
import { ThreadBackupError } from "@t3tools/contracts/threadBackup";
import { shellSingleQuote } from "@t3tools/ssh/command";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Tar from "tar";

import * as StorageDevices from "../storageDevices/StorageDevices.ts";
import {
  BACKUP_FORMAT_VERSION,
  decodeManifestVersion,
  type MachineManifest,
  ManifestJson,
  Vault,
} from "./manifest.ts";
import type { VaultKeys } from "./recoveryCode.ts";
import { readSealedFile, SealedFileError, sealFile } from "./sealedFile.ts";
import { CurrentMonitor, throughDrops } from "./transferMonitor.ts";

/** One command line on the device must not grow past what its shell takes. */
const NAMES_PER_COMMAND = 200;
const OBJECT_NAME = /^[0-9a-f]{64}$/;
const MACHINE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const MANIFEST_PART_BYTES = 4 * 1024 * 1024;

const decodeVault = Schema.decodeUnknownEffect(Schema.fromJsonString(Vault));
const encodeVault = Schema.encodeEffect(Schema.fromJsonString(Vault));
const decodeManifest = Schema.decodeUnknownEffect(ManifestJson);
const encodeManifest = Schema.encodeEffect(ManifestJson);
const isSealedFileError = Schema.is(SealedFileError);

const newerFormat = () =>
  new ThreadBackupError({
    reason: "newer-format",
    detail: "These backups were written by a newer T3 Code. Update T3 Code here, then try again.",
  });

const deviceFailed = (error: StorageDeviceError) =>
  new ThreadBackupError({ reason: "device", detail: error.message, cause: error });

const unreadable = (cause: unknown) =>
  isSealedFileError(cause) && cause.reason === "newer"
    ? newerFormat()
    : new ThreadBackupError({
        reason: "failed",
        detail: "Some of the backups on the storage device are damaged and could not be read.",
        cause,
      });

const manifestName = (environmentId: string) => `manifest:${environmentId}`;

export interface ReadManifests {
  readonly manifests: ReadonlyMap<EnvironmentId, MachineManifest>;
  /** `cksum` of this machine's manifest as it was read, or "" when there was none. */
  readonly ownChecksum: string;
}

/**
 * The files of the backups on one device. Each machine has a folder of its own and is the only one
 * to write there, so machines can back up at the same time without knowing of each other.
 */
export const makeBackupStore = Effect.fn("BackupStore.make")(function* (
  device: StorageDevice,
  environmentId: EnvironmentId,
) {
  const devices = yield* StorageDevices.StorageDevices;
  const path = yield* Path.Path;
  const random = yield* SecureRandom.SecureRandom;
  // A folder can be relative to the login's home, and scripts change directory.
  const inFolder = (script: string) =>
    `T=${shellSingleQuote(device.folder.replace(/\/+$/, ""))}; case "$T" in /*) ;; *) T="$PWD/$T" ;; esac; ${script}`;
  const remote = (...names: ReadonlyArray<string>) =>
    `"$T"/${shellSingleQuote([StorageDevices.THREAD_BACKUPS_FOLDER, ...names].join("/"))}`;
  const own = (...names: ReadonlyArray<string>) => remote("machines", environmentId, ...names);
  const runOnce = (script: string, options?: Parameters<typeof devices.run>[2]) =>
    devices.run(device, inFolder(script), options);
  /** For scripts that can run twice, as the connection can drop after one ran. */
  const run = (script: string, options?: Parameters<typeof devices.run>[2]) =>
    throughDrops(() => runOnce(script, options)).pipe(Effect.mapError(deviceFailed));
  const sizeOf = (file: string) =>
    Effect.promise(() =>
      NodeFSP.stat(file).then(
        ({ size }) => size,
        () => 0,
      ),
    );
  const local = <A>(attempt: () => Promise<A>) =>
    Effect.tryPromise({
      try: attempt,
      catch: (cause) =>
        new ThreadBackupError({
          reason: "failed",
          detail: "This machine could not prepare the backup's files.",
          cause,
        }),
    });

  /**
   * Fetches what `script` writes into `file`. With `isSteady` it writes the same each time, so a
   * dropped connection carries on from the last byte that arrived.
   */
  const download = Effect.fn("BackupStore.download")(function* (
    script: string,
    file: string,
    isSteady: boolean,
  ) {
    const monitor = yield* CurrentMonitor;
    yield* throughDrops((earlier) =>
      Effect.gen(function* () {
        const from = earlier === 0 || !isSteady ? 0 : yield* sizeOf(file);
        yield* devices.receive(
          device,
          inFolder(from === 0 ? script : `${script} | tail -c +${from + 1}`),
          file,
          { from, onBytes: (bytes) => monitor.move(isSteady ? bytes : 0) },
        );
      }),
    );
  }, Effect.mapError(deviceFailed));

  /**
   * Sends `file` to `incoming` there, and runs `then` once all of it arrived. A dropped connection
   * carries on from what the device has. `then` can run twice.
   */
  const upload = Effect.fn("BackupStore.upload")(function* (
    file: string,
    incoming: string,
    then: string,
  ) {
    const monitor = yield* CurrentMonitor;
    const size = yield* sizeOf(file);
    let arrived = 0;
    const arrive = (held: number) => {
      if (held === arrived) return;
      monitor.move(held - arrived);
      arrived = held;
    };
    // What ssh took is not there yet, and may not be for minutes, so the device says what it has.
    // It stops with the connection, as it can no longer print.
    const report = `( while sleep 1 >/dev/null 2>&1 && wc -c < ${incoming}; do :; done ) & reporter=$!`;
    yield* throughDrops((earlier) =>
      Effect.gen(function* () {
        let from = 0;
        if (earlier > 0) {
          const held = yield* runOnce(`if [ -e ${incoming} ]; then wc -c < ${incoming}; fi`);
          // Longer than the file, something of a connection that was given up on came after all.
          from = Number(held) > size ? 0 : Number(held);
          arrive(from);
        }
        yield* devices.send(
          device,
          inFolder(
            [
              `mkdir -p ${own()} || exit 1`,
              ...(from === 0 ? [`: > ${incoming} || exit 1`] : []),
              report,
              `cat >> ${incoming}; saved=$?; kill $reporter 2>/dev/null; [ $saved -eq 0 ] || exit 1`,
              `[ "$(wc -c < ${incoming})" -eq ${size} ] || exit ${StorageDevices.INPUT_CUT_OFF}`,
              then,
            ].join("\n"),
          ),
          file,
          { from, onPrinted: (held) => arrive(Number(held)) },
        );
        arrive(size);
      }),
    );
  }, Effect.mapError(deviceFailed));

  const readVault = Effect.gen(function* () {
    const file = remote("vault.json");
    const text = yield* run(`if [ -e ${file} ]; then cat ${file}; fi`);
    if (text.trim() === "") return null;
    const vault = yield* decodeVault(text).pipe(Effect.mapError(unreadable));
    if (vault.version > BACKUP_FORMAT_VERSION) return yield* newerFormat();
    return vault;
  }).pipe(Effect.withSpan("BackupStore.readVault"));

  /** Starts the backups there. When another machine just did, its vault stays and is returned. */
  const createVault = Effect.fn("BackupStore.createVault")(function* (vault: Vault) {
    const text = yield* encodeVault(vault).pipe(Effect.orDie);
    const incoming = remote(`.incoming-vault-${environmentId}`);
    // `ln` fails when the name is taken, so two machines starting at once keep one vault.
    yield* run(
      `mkdir -p ${remote("machines")} && cat > ${incoming} && { ln ${incoming} ${remote("vault.json")} 2>/dev/null || [ -e ${remote("vault.json")} ] || mv ${incoming} ${remote("vault.json")}; }; rm -f ${incoming}`,
      { stdin: text },
    );
    return yield* readVault;
  });

  const unpack = (archive: string, folder: string, wanted: (name: string) => boolean) =>
    local(() =>
      Tar.extract({
        file: archive,
        cwd: folder,
        strict: true,
        filter: (name, entry) =>
          "type" in entry && entry.type === "File" && wanted(name.replace(/^\.\//, "")),
      }),
    );

  /** What every machine keeps there. One that cannot be read is left out, unless it is our own. */
  const readManifests = Effect.fn("BackupStore.readManifests")(function* (
    keys: VaultKeys,
    workDir: string,
  ) {
    const folder = path.join(workDir, "manifests");
    yield* local(() => NodeFSP.mkdir(folder, { recursive: true }));
    const archive = path.join(workDir, "manifests.tar");
    yield* download(
      // An empty list would make tar fail, and the folder is missing before the first backup.
      `cd ${remote("machines")} 2>/dev/null || exit 0; set -- */manifest; [ -e "$1" ] || exit 0; tar -cf - "$@"`,
      archive,
      // Other machines write theirs at any time.
      false,
    );
    const manifests = new Map<EnvironmentId, MachineManifest>();
    const { size } = yield* local(() => NodeFSP.stat(archive));
    if (size > 0) {
      yield* unpack(archive, folder, (name) => {
        const [machine, file, ...rest] = name.split("/");
        return MACHINE_NAME.test(machine ?? "") && file === "manifest" && rest.length === 0;
      });
      for (const machine of yield* local(() => NodeFSP.readdir(folder))) {
        const read = Effect.tryPromise({
          try: () =>
            readSealedFile(
              path.join(folder, machine, "manifest"),
              keys.files,
              manifestName(machine),
            ),
          catch: unreadable,
        }).pipe(
          Effect.flatMap((bytes) =>
            Effect.gen(function* () {
              const text = bytes.toString("utf8");
              const { version } = yield* decodeManifestVersion(text);
              if (version > BACKUP_FORMAT_VERSION) return yield* newerFormat();
              return yield* decodeManifest(text);
            }).pipe(Effect.catchTags({ SchemaError: (cause) => unreadable(cause) })),
          ),
        );
        const manifest = yield* machine === environmentId
          ? read
          : read.pipe(
              Effect.catch((error) =>
                Effect.logWarning("another machine's thread backups could not be read", {
                  environmentId: machine,
                  cause: error,
                }).pipe(Effect.as(null)),
              ),
            );
        if (manifest !== null) manifests.set(manifest.environmentId, manifest);
      }
    }
    const checksum = manifests.has(environmentId)
      ? (yield* run(`cksum < ${own("manifest")}`)).trim()
      : "";
    return { manifests, ownChecksum: checksum } satisfies ReadManifests;
  });

  /** This machine's files there, with their sizes. */
  const listObjects = Effect.gen(function* () {
    const listing = yield* run(
      `cd ${own("objects")} 2>/dev/null || exit 0; rm -rf ${own()}/.incoming-*; ls -ln`,
      { timeoutMs: 60_000 },
    );
    const objects = new Map<string, number>();
    for (const line of listing.split("\n")) {
      const fields = line.trim().split(/\s+/);
      const name = fields.at(-1) ?? "";
      if (fields.length >= 9 && OBJECT_NAME.test(name)) objects.set(name, Number(fields[4]));
    }
    return objects;
  }).pipe(Effect.withSpan("BackupStore.listObjects"));

  /**
   * Sends the files of `folder`, each named as it is to be kept. They appear under their names only
   * once all have arrived at full size.
   */
  const putObjects = Effect.fn("BackupStore.putObjects")(function* (
    folder: string,
    files: ReadonlyMap<string, number>,
    batch: string,
  ) {
    const sizes = [...files].map(([name, bytes]) => `${bytes} ${name}\n`).join("");
    yield* local(() => NodeFSP.writeFile(path.join(folder, "sizes"), sizes));
    const archive = `${folder}.tar`;
    yield* local(() =>
      Tar.create({ file: archive, cwd: folder, portable: true }, ["sizes", ...files.keys()]),
    );
    const incoming = own(`.incoming-${batch}`);
    const arrived = own(`.incoming-${batch}.tar`);
    yield* upload(
      archive,
      arrived,
      // An archive that was cut off can look whole, so the sizes decide.
      `mkdir -p ${own("objects")} ${incoming} && cd ${incoming} && tar -xf ${arrived} && while read -r size name; do [ "$(wc -c < "$name")" -eq "$size" ] || exit 1; done < sizes && rm sizes && mv -f * ${own("objects")}/ && cd / && rmdir ${incoming} && rm -f ${arrived}`,
    );
    yield* local(() => NodeFSP.rm(archive));
  });

  /**
   * Replaces this machine's manifest, which is what makes sent files part of the backup. Refused
   * when someone else wrote it since it was read, such as a clone of this machine.
   */
  const commitManifest = Effect.fn("BackupStore.commitManifest")(function* (
    keys: VaultKeys,
    manifest: MachineManifest,
    previousChecksum: string,
    workDir: string,
  ) {
    const text = Buffer.from(yield* encodeManifest(manifest).pipe(Effect.orDie));
    const file = path.join(workDir, "manifest.outgoing");
    yield* local(async () => {
      await NodeFSP.rm(file, { force: true });
      await sealFile(
        file,
        keys.files,
        manifestName(environmentId),
        (function* () {
          for (let at = 0; at < text.length; at += MANIFEST_PART_BYTES) {
            yield text.subarray(at, at + MANIFEST_PART_BYTES);
          }
        })(),
      );
    });
    const incoming = own(`.incoming-manifest-${yield* random.uuidV4().pipe(Effect.orDie)}`);
    const current = own("manifest");
    yield* upload(file, incoming, "true");
    const answer = yield* run(
      // Gone already, it is in place: the connection dropped before the answer to an earlier try.
      `if [ ! -e ${incoming} ]; then cksum < ${current}; exit; fi; held=; if [ -e ${current} ]; then held=$(cksum < ${current}); fi; if [ "$held" = ${shellSingleQuote(previousChecksum)} ]; then mv -f ${incoming} ${current} && cksum < ${current}; else echo changed; fi`,
    );
    if (answer.trim() === "changed") {
      return yield* new ThreadBackupError({
        reason: "failed",
        detail:
          "Another T3 Code with the same identity is backing up to the same storage device. Only one of them can.",
      });
    }
    return answer.trim();
  });

  /** Deletes files of this machine's own folder by name. */
  const deleteObjects = Effect.fn("BackupStore.deleteObjects")(function* (
    names: ReadonlyArray<string>,
  ) {
    const safe = names.filter((name) => OBJECT_NAME.test(name));
    if (safe.length === 0) return;
    yield* run(`cd ${own("objects")} && while read -r name; do rm -f -- "$name"; done`, {
      stdin: safe.map((name) => `${name}\n`).join(""),
      timeoutMs: 120_000,
    });
  });

  /** Fetches files one machine keeps, into `folder`. Missing ones fail. */
  const getObjects = Effect.fn("BackupStore.getObjects")(function* (
    from: EnvironmentId,
    names: ReadonlyArray<string>,
    folder: string,
  ) {
    for (let at = 0; at < names.length; at += NAMES_PER_COMMAND) {
      const wanted = new Set(names.slice(at, at + NAMES_PER_COMMAND));
      const archive = path.join(folder, "incoming.tar");
      yield* download(
        `cd ${remote("machines", from, "objects")} && tar -cf - ${[...wanted].filter((name) => OBJECT_NAME.test(name)).join(" ")}`,
        archive,
        true,
      );
      yield* unpack(archive, folder, (name) => wanted.has(name));
      yield* local(() => NodeFSP.rm(archive));
    }
  });

  /** `cksum` of what a machine last wrote, or "" when it has nothing there. */
  const machineChecksum = Effect.fn("BackupStore.machineChecksum")(function* (
    machine: EnvironmentId,
  ) {
    if (!MACHINE_NAME.test(machine)) return "";
    const file = remote("machines", machine, "manifest");
    return (yield* run(`if [ -e ${file} ]; then cksum < ${file}; fi`)).trim();
  });

  /**
   * Removes everything one machine saved there, unless it wrote something since `checksum`. The
   * folder is moved aside first, so nothing can be added between the check and the removal.
   */
  const deleteMachine = Effect.fn("BackupStore.deleteMachine")(function* (
    machine: EnvironmentId,
    checksum: string,
  ) {
    if (!MACHINE_NAME.test(machine)) return true;
    const folder = remote("machines", machine);
    const aside = remote("machines", `.removing-${machine}`);
    // Not twice: after a drop partway, nothing there would look like nothing to delete.
    const answer = yield* runOnce(
      `[ -e ${folder} ] || exit 0; rm -rf ${aside} && mv ${folder} ${aside} || exit 1; held=; if [ -e ${aside}/manifest ]; then held=$(cksum < ${aside}/manifest); fi; if [ "$held" = ${shellSingleQuote(checksum)} ]; then rm -rf ${aside}; else mv ${aside} ${folder} && echo changed; fi`,
      { timeoutMs: 120_000 },
    ).pipe(Effect.mapError(deviceFailed));
    return answer.trim() !== "changed";
  });

  return {
    device,
    readVault,
    createVault,
    readManifests,
    listObjects,
    putObjects,
    commitManifest,
    deleteObjects,
    getObjects,
    machineChecksum,
    deleteMachine,
    unreadable: unreadable,
  };
});
export type BackupStore = Effect.Success<ReturnType<typeof makeBackupStore>>;
