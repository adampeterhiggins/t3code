import type { StorageDevice } from "@t3tools/contracts/storageDevice";
import { StorageDeviceError } from "@t3tools/contracts/storageDevice";
import type {
  StorageFilesCopyResult,
  StorageFilesListResult,
} from "@t3tools/contracts/threadBackupTools";
import { DESKTOP_BUILD_MANIFEST } from "@t3tools/shared/desktopBuilds";
import { shellSingleQuote, type RunSshCommandOptions } from "@t3tools/ssh/command";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

/** The user's own files on a storage device, for agents. T3 Code's files there are left alone. */
export interface StorageFiles {
  /** A folder's entries, or with `query` everything under it with such a name. */
  readonly list: (
    device: StorageDevice,
    path: string,
    query?: string,
  ) => Effect.Effect<StorageFilesListResult, StorageDeviceError>;
  /** An existing folder as the destination gets the copy inside it, as `cp` does. */
  readonly copyTo: (input: CopyInput) => Effect.Effect<StorageFilesCopyResult, StorageDeviceError>;
  readonly copyFrom: (
    input: CopyInput,
  ) => Effect.Effect<StorageFilesCopyResult, StorageDeviceError>;
  /** Answers with where it is now. */
  readonly move: (
    device: StorageDevice,
    from: string,
    to: string,
  ) => Effect.Effect<string, StorageDeviceError>;
  /** What `remove` would delete. */
  readonly inspect: (
    device: StorageDevice,
    paths: ReadonlyArray<string>,
  ) => Effect.Effect<ReadonlyArray<FoundFile>, StorageDeviceError>;
  readonly remove: (
    device: StorageDevice,
    found: ReadonlyArray<FoundFile>,
  ) => Effect.Effect<void, StorageDeviceError>;
}

interface CopyInput {
  readonly device: StorageDevice;
  /** Absolute, on this machine. */
  readonly localPath: string;
  readonly devicePath: string;
  readonly replace: boolean;
}

export interface FoundFile {
  /** With the links of its folder followed. */
  readonly path: string;
  readonly type: StorageFilesCopyResult["type"];
  /** Files in a folder, and 1 for anything else. */
  readonly files: number;
}

type Handle = ChildProcessSpawner.ChildProcessHandle;

/** How `StorageDevices` reaches a device. */
interface Connection {
  readonly run: (
    device: StorageDevice,
    script: string,
    options?: RunSshCommandOptions,
  ) => Effect.Effect<string, StorageDeviceError>;
  readonly transfer: (
    device: StorageDevice,
    script: string,
    input?: Stream.Stream<Uint8Array, PlatformError.PlatformError>,
  ) => Effect.Effect<Handle, StorageDeviceError, Scope.Scope>;
  /** Folders T3 Code has under this login, each with backups and builds of its own. */
  readonly ownFolders: (device: StorageDevice) => Effect.Effect<ReadonlyArray<string>>;
}

const LISTED = 300;
/** Lines read from a folder with very many files. */
const READ = 20_000;
const SEARCH_TIMEOUT = Duration.seconds(60);
const DELETE_TIMEOUT = Duration.minutes(10);
/** Agents' calls may take 65 minutes. A dropped connection fails sooner. */
const COPY_TIMEOUT = Duration.minutes(60);
/** What a NAS keeps beside the user's files: thumbnails, and what was deleted over the network. */
const HIDDEN = ["@eaDir", "#recycle"];

const refuse = (message: string, cause?: unknown) =>
  new StorageDeviceError({ reason: "folder", message, cause });

/** `./` keeps a name that starts with a dash from passing for an option. */
const normalize = (path: string) => {
  const inHome = path === "~" ? "." : path.startsWith("~/") ? path.slice(2) : path;
  return inHome.startsWith("/") ? inHome : `./${inHome}`;
};
const quoted = (path: string) => shellSingleQuote(normalize(path));
const nameOf = (path: string) => path.replace(/\/+$/, "").split("/").at(-1)!;
const folderOf = (path: string) => path.slice(0, path.lastIndexOf("/")) || "/";

/**
 * For every script: `no` ends it with a reason, `at` gives a full path with the links of its folder
 * followed, and `free` refuses what T3 Code and sshd need, and every folder those are in.
 */
const prelude = (ownFolders: ReadonlyArray<string>) => `
LC_ALL=C; export LC_ALL
home=$(pwd -P)
no() { printf '%s\\n' "$@"; exit 0; }
at() {
  case "$1" in
    */.|*/..|*/./|*/../|/) (cd "$1" 2>/dev/null && pwd -P); return;;
  esac
  d=$(cd "$(dirname "$1")" 2>/dev/null && pwd -P) || return 1
  printf '%s\\n' "\${d%/}/$(basename "$1")"
}
free() {
  w="\${1%/}/"
  case "$w" in "$home/.ssh/"*) no own;; esac
  case "$home/.ssh/" in "$w"*) no own;; esac
  for own in ${ownFolders.map(quoted).join(" ")}; do
    own=$(cd "$own" 2>/dev/null && pwd -P) || continue
    case "$w" in "$own"/thread-backups/*|"$own"/.t3code-*|"$own"/.incoming-*|"$own"/T3-Code-*|"$own"/${DESKTOP_BUILD_MANIFEST}/*) no own;; esac
    case "$own/thread-backups/" in "$w"*) no own;; esac
  done
}
kind() { if [ -L "$1" ]; then echo link; elif [ -d "$1" ]; then echo folder; elif [ -f "$1" ]; then echo file; else echo other; fi; }
there() { [ -e "$1" ] || [ -L "$1" ]; }
# The place for something called $2 that is to go to $1, with the folders it needs.
place() {
  case "$1" in */) to="\${1%/}/$2";; *) if [ -d "$1" ]; then to="\${1%/}/$2"; else to=$1; fi;; esac
  said=$(mkdir -p "$(dirname "$to")" 2>&1) || no denied "$said"
  to=$(at "$to") || no denied
  free "$to"
}
`;

/** What a script said, or why it stopped. Everything after the first line is its answer. */
const answerOf = (path: string, printed: string) => {
  const [word = "", ...lines] = printed.replace(/\n$/, "").split("\n");
  switch (word) {
    case "ok":
      return Effect.succeed(lines);
    case "missing":
      return Effect.fail(refuse(`There is no ${lines[0] ?? path} on the storage device.`));
    case "not-a-folder":
      return Effect.fail(refuse(`${path} is not a folder.`));
    case "exists":
      return Effect.fail(
        refuse(
          `${lines[0] ?? path} already exists, so nothing was changed. Choose another name, or ask the user what to do with it.`,
        ),
      );
    case "own":
      return Effect.fail(
        refuse(
          "T3 Code keeps backups, updates or its login there, so files there cannot be changed this way. Nothing was changed.",
        ),
      );
    default:
      return Effect.fail(
        refuse(
          `The storage device's login cannot do that at ${path}.${lines[0] ? ` It said: ${lines.join(" ").slice(0, 300)}` : ""}`,
        ),
      );
  }
};

const typeOf = (word: string): FoundFile["type"] =>
  word === "file" || word === "folder" || word === "link" ? word : "other";

/** GNU and BSD name the same things differently, such as `directory` and `Directory`. */
const listedType = (word: string): FoundFile["type"] => {
  const kind = word.toLowerCase();
  if (kind.startsWith("regular")) return "file";
  if (kind === "directory") return "folder";
  return kind === "symbolic link" ? "link" : "other";
};

const namePattern = (query: string) => {
  const pattern = query.replaceAll("\\", "\\\\").replaceAll("[", "\\[");
  return shellSingleQuote(/[*?]/.test(query) ? pattern : `*${pattern}*`);
};

export const make = Effect.fn("StorageFiles.make")(function* ({
  run,
  transfer,
  ownFolders,
}: Connection) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const random = yield* SecureRandom.SecureRandom;

  const ask = Effect.fn("StorageFiles.ask")(function* (
    device: StorageDevice,
    about: string,
    script: string,
    timeout?: Duration.Duration,
  ) {
    const started = prelude(yield* ownFolders(device));
    const printed = yield* run(
      device,
      `${started}${script}`,
      timeout === undefined ? {} : { timeoutMs: Duration.toMillis(timeout) },
    );
    return yield* answerOf(about, printed);
  });

  const list: StorageFiles["list"] = Effect.fn("StorageFiles.list")(
    function* (device, folder, query) {
      const hidden = HIDDEN.map((name) => `-name ${shellSingleQuote(name)}`).join(" -o ");
      const names =
        query === undefined
          ? `find . ! -name . -prune ! \\( ${hidden} \\) -print0`
          : `find . \\( ${hidden} \\) -prune -o ! -name . -iname ${namePattern(query)} -print0`;
      const lines = yield* ask(
        device,
        folder,
        `
p=${quoted(folder)}
there "$p" || no missing
[ -d "$p" ] || no not-a-folder
cd "$p" 2>/dev/null && [ -r . ] || no denied
echo ok; pwd -P
df -Pk . 2>/dev/null | awk 'NR == 2 { print $4; found = 1 } END { if (!found) print "-" }'
if stat -c %s . >/dev/null 2>&1; then set -- -c '%F|%s|%Y|%n'; else set -- -f '%HT|%z|%m|%N'; fi
${names} 2>/dev/null | xargs -0 stat "$@" 2>/dev/null | head -n ${READ}
`,
        query === undefined ? undefined : SEARCH_TIMEOUT,
      ).pipe(
        Effect.mapError((error) =>
          query !== undefined && String(error.cause).includes("timed out")
            ? refuse("The search took over a minute. Name a folder further down in `path`.", error)
            : error,
        ),
      );
      const [at = folder, free = "", ...files] = lines;
      const entries = files
        .flatMap((line) => {
          const [, kind, bytes, seconds, name] =
            /^([^|]+)\|(\d+)\|(\d+)\|\.\/(.+)$/.exec(line) ?? [];
          if (kind === undefined || name === undefined) return [];
          const type = listedType(kind);
          return [
            {
              name,
              type,
              bytes: type === "folder" ? null : Number(bytes),
              modifiedAt: DateTime.formatIso(DateTime.makeUnsafe(Number(seconds) * 1000)),
            },
          ];
        })
        .sort((one, other) => (one.name < other.name ? -1 : 1));
      return {
        path: at,
        entries: entries.slice(0, LISTED),
        more: Math.max(0, entries.length - LISTED),
        freeBytes: /^\d+$/.test(free) ? Number(free) * 1024 : null,
      };
    },
  );

  const localFailed = (cause: PlatformError.PlatformError) =>
    refuse(`This machine could not read or write the files: ${cause.message}`, cause);

  /** One archive carries a file and a folder alike, with names, dates and links. */
  const tar = (args: ReadonlyArray<string>, input?: Handle["stdout"]) =>
    spawner
      .spawn(
        ChildProcess.make("tar", [...args], {
          // Without it, a Mac adds a `._` file for each one with attributes.
          env: { COPYFILE_DISABLE: "1" },
          extendEnv: true,
          forceKillAfter: "1 second",
          ...(input === undefined
            ? { stdin: "ignore" as const }
            : { stdout: "ignore" as const, stdin: { stream: input, endOnDone: true } }),
        }),
      )
      .pipe(Effect.mapError(localFailed));

  /** Ends once it has, with what it complained about when it failed. Warnings alone do not count. */
  const finished = (handle: Handle) =>
    Effect.all(
      [
        handle.exitCode.pipe(
          Effect.map(Number),
          Effect.orElseSucceed(() => -1),
        ),
        handle.stderr.pipe(
          Stream.decodeText(),
          Stream.runFold(
            () => "",
            (said, text) => `${said}${text}`.slice(-2000),
          ),
          Effect.orElseSucceed(() => ""),
        ),
      ],
      { concurrency: "unbounded" },
    ).pipe(Effect.map(([code, said]) => (code === 0 ? null : said.trim() || `exit ${code}`)));

  /**
   * Both ends have to succeed: an archive that stops early can still look whole. The sender is not
   * waited for once the receiver is gone, as nothing takes what it sends.
   */
  const delivered = Effect.fnUntraced(function* (sender: Handle, receiver: Handle) {
    const sending = yield* Effect.forkScoped(finished(sender));
    const received = yield* finished(receiver);
    const sent = yield* received === null
      ? Fiber.join(sending)
      : Fiber.join(sending).pipe(Effect.timeoutOption("2 seconds"), Effect.map(Option.getOrNull));
    const problems = [sent, received].filter((said) => said !== null);
    if (problems.length > 0) {
      return yield* new StorageDeviceError({
        reason: "unreachable",
        message: `The copy did not finish, and nothing was kept of it. ${problems.join(" ").slice(-500)}`,
      });
    }
  });
  const timed = Effect.timeoutOrElse({
    duration: COPY_TIMEOUT,
    orElse: () =>
      Effect.fail(
        new StorageDeviceError({
          reason: "unreachable",
          message: "The copy took over an hour and was stopped. Nothing was kept of it.",
        }),
      ),
  });

  const requireAbsolute = (localPath: string) =>
    path.isAbsolute(localPath)
      ? Effect.void
      : Effect.fail(refuse("`localPath` has to be absolute."));

  const copyTo: StorageFiles["copyTo"] = Effect.fn("StorageFiles.copyTo")(
    function* ({ device, localPath, devicePath, replace }) {
      yield* requireAbsolute(localPath);
      const source = yield* fs
        .realPath(localPath)
        .pipe(
          Effect.mapError((cause) => refuse(`There is no ${localPath} on this machine.`, cause)),
        );
      const type = (yield* fs.stat(source)).type === "Directory" ? "folder" : "file";
      const name = path.basename(localPath);
      const mayReplace = replace && type === "file";
      const taken = (to: string) =>
        `if there ${to}; then ${mayReplace ? `[ -f ${to} ] && [ ! -L ${to} ] || ` : ""}no exists ${to}; fi`;
      const copy = `.t3code-copy-${yield* random.uuidV4()}`;
      // Beside its place, so that it gets there whole or not at all.
      return yield* Effect.acquireUseRelease(
        ask(
          device,
          devicePath,
          `place ${quoted(devicePath)} ${shellSingleQuote(name)}
${taken('"$to"')}
into="$(dirname "$to")/${copy}"
said=$(mkdir "$into" 2>&1) || no denied "$said"
no ok "$to" "$into"`,
        ),
        ([to = "", into = ""]) =>
          Effect.gen(function* () {
            const packed = yield* tar([
              "-C",
              path.dirname(source),
              "-cf",
              "-",
              `./${path.basename(source)}`,
            ]);
            const unpacked = yield* transfer(
              device,
              `tar -C ${shellSingleQuote(into)} -xf -`,
              packed.stdout,
            );
            yield* delivered(packed, unpacked);
            yield* ask(
              device,
              to,
              `to=${shellSingleQuote(to)}
${taken('"$to"')}
said=$(mv -f ${shellSingleQuote(`${into}/${path.basename(source)}`)} "$to" 2>&1) || no denied "$said"
no ok`,
            );
            return { path: to, type } satisfies StorageFilesCopyResult;
          }).pipe(Effect.scoped, timed),
        ([, into = ""]) =>
          run(device, `rm -rf ${shellSingleQuote(into)}`).pipe(Effect.ignore({ log: true })),
      );
    },
    Effect.catchTags({ PlatformError: (cause) => Effect.fail(localFailed(cause)) }),
  );

  const copyFrom: StorageFiles["copyFrom"] = Effect.fn("StorageFiles.copyFrom")(
    function* ({ device, localPath, devicePath, replace }) {
      yield* requireAbsolute(localPath);
      const [source = "", kind = ""] = yield* ask(
        device,
        devicePath,
        `p=${quoted(devicePath)}
[ -e "$p" ] || no missing
[ -r "$p" ] || no denied
if [ -L "$p" ]; then p=$(readlink -f "$p") || no denied; fi
p=$(at "$p") || no denied
no ok "$p" "$(kind "$p")"`,
      );
      const isFolder = (at: string) =>
        fs.stat(at).pipe(
          Effect.map((info) => info.type === "Directory"),
          Effect.orElseSucceed(() => false),
        );
      const name = devicePath.match(/(^|\/)\.{0,2}\/*$/) ? nameOf(source) : nameOf(devicePath);
      const target =
        /[\\/]$/.test(localPath) || (yield* isFolder(localPath))
          ? path.join(localPath, name)
          : localPath;
      const requireFree = Effect.gen(function* () {
        if (!(yield* fs.exists(target))) return;
        if (replace && kind === "file" && !(yield* isFolder(target))) return;
        yield* answerOf(target, `exists\n${target}`);
      });
      yield* requireFree;
      const folder = path.dirname(target);
      yield* fs.makeDirectory(folder, { recursive: true });
      const into = yield* fs.makeTempDirectoryScoped({
        directory: folder,
        prefix: ".t3code-copy-",
      });
      const skipped = HIDDEN.map((hidden) => `--exclude ${shellSingleQuote(hidden)}`).join(" ");
      const packed = yield* transfer(
        device,
        `COPYFILE_DISABLE=1 tar ${kind === "folder" ? skipped : ""} -C ${shellSingleQuote(folderOf(source))} -cf - ${shellSingleQuote(`./${nameOf(source)}`)}`,
      );
      const unpacked = yield* tar(["-C", into, "-xf", "-"], packed.stdout);
      yield* delivered(packed, unpacked);
      yield* requireFree;
      yield* fs.rename(path.join(into, nameOf(source)), target);
      return { path: target, type: typeOf(kind) };
    },
    Effect.scoped,
    timed,
    Effect.catchTags({ PlatformError: (cause) => Effect.fail(localFailed(cause)) }),
  );

  const move: StorageFiles["move"] = Effect.fn("StorageFiles.move")(function* (device, from, to) {
    const [moved = to] = yield* ask(
      device,
      `${from} or ${to}`,
      `from=${quoted(from)}
there "$from" || no missing ${shellSingleQuote(from)}
from=$(at "$from") || no denied
free "$from"
place ${quoted(to)} "$(basename "$from")"
there "$to" && no exists "$to"
said=$(mv "$from" "$to" 2>&1) || no denied "$said"
no ok "$to"`,
      // To another volume, the device copies it.
      DELETE_TIMEOUT,
    );
    return moved;
  });

  const inspect: StorageFiles["inspect"] = Effect.fn("StorageFiles.inspect")(
    function* (device, paths) {
      const lines = yield* ask(
        device,
        paths.join(", "),
        `
look() {
  there "$1" || no missing "$1"
  full=$(at "$1") || no denied "$1"
  free "$full"
  what=$(kind "$full"); count=1
  if [ "$what" = folder ]; then count=$(find "$full" ! -type d 2>/dev/null | wc -l); fi
  found="$found
$what $((count)) $full"
}
found=
${paths.map((one) => `look ${quoted(one)}`).join("\n")}
no "ok$found"`,
        SEARCH_TIMEOUT,
      );
      return lines.flatMap((line) => {
        const [, kind, files, full] = /^(\S+) (\d+) (.+)$/.exec(line) ?? [];
        return kind === undefined || full === undefined
          ? []
          : [{ path: full, type: typeOf(kind), files: Number(files) }];
      });
    },
  );

  const remove: StorageFiles["remove"] = Effect.fn("StorageFiles.remove")(
    function* (device, found) {
      yield* ask(
        device,
        found.map((file) => file.path).join(", "),
        `
drop() { free "$1"; said=$(rm -rf "$1" 2>&1) || no denied "$said"; }
${found.map((file) => `drop ${shellSingleQuote(file.path)}`).join("\n")}
no ok`,
        DELETE_TIMEOUT,
      );
    },
  );

  return { list, copyTo, copyFrom, move, inspect, remove } satisfies StorageFiles;
});
