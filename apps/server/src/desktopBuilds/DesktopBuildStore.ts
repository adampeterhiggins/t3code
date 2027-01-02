import {
  DESKTOP_BUILD_MANIFEST,
  desktopBuildFile,
  isNewerDesktopBuild,
  parseDesktopBuild,
  type DesktopBuild,
} from "@t3tools/shared/desktopBuilds";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import * as MacSigning from "./MacSigning.ts";

/** The manifest of the newest build seen on another machine, so a release can number past it. */
const FLEET_MANIFEST = "fleet-latest-mac.yml";
/** What `make update-build-*` leaves beside a build: its source's fingerprint, then its commit. */
const SOURCE_STAMP = ".source-fingerprint";
/** Rewritten once a build is everywhere it goes. The running server watches it. */
const ANNOUNCEMENT = ".announced";

export class DesktopBuildPublishError extends Schema.TaggedError<DesktopBuildPublishError>()(
  "DesktopBuildPublishError",
  { detail: Schema.String, cause: Schema.optionalKey(Schema.Defect()) },
) {
  override get message(): string {
    return this.detail;
  }
}

/** The newest desktop build made on this machine, kept where its server can serve it. */
export class DesktopBuildStore extends Context.Service<
  DesktopBuildStore,
  {
    readonly newest: Effect.Effect<Option.Option<DesktopBuild>>;
    readonly filePath: (name: string) => string;
    /** Copies the build in `directory` here and drops the one it replaces. */
    readonly publish: (directory: string) => Effect.Effect<DesktopBuild, DesktopBuildPublishError>;
    /** Has the running server tell linked machines about this build, as a release opens no link. */
    readonly announce: (build: DesktopBuild) => Effect.Effect<void>;
    /** Each later call to `announce`, from any process. Listening once this returns. */
    readonly announcements: Effect.Effect<Stream.Stream<void>, never, Scope.Scope>;
    readonly fleetNewest: Effect.Effect<Option.Option<DesktopBuild>>;
    readonly recordFleetNewest: (build: DesktopBuild) => Effect.Effect<void>;
  }
>()("t3/desktopBuilds/DesktopBuildStore") {}

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const config = yield* ServerConfig.ServerConfig;
  const signing = yield* MacSigning.MacSigning;
  const context = yield* Effect.context<FileSystem.FileSystem | Path.Path>();
  const root = path.join(config.stateDir, "desktop-builds");

  const read = (filePath: string) =>
    fs.readFileString(filePath).pipe(Effect.option, Effect.map(Option.flatMap(parseDesktopBuild)));
  const write = (name: string, contents: string) =>
    writeFileStringAtomically({ filePath: path.join(root, name), contents }).pipe(
      Effect.provide(context),
    );
  const filePath = (name: string) => path.join(root, name);
  const newest = read(filePath(DESKTOP_BUILD_MANIFEST));
  const fleetNewest = read(filePath(FLEET_MANIFEST));

  const publish: DesktopBuildStore["Service"]["publish"] = Effect.fn("DesktopBuildStore.publish")(
    function* (directory) {
      const source = yield* read(path.join(directory, DESKTOP_BUILD_MANIFEST));
      if (Option.isNone(source)) {
        return yield* new DesktopBuildPublishError({
          detail: `No readable ${DESKTOP_BUILD_MANIFEST} in ${directory}.`,
        });
      }
      const held = Option.getOrUndefined(yield* newest);
      if (held !== undefined && isNewerDesktopBuild(held, source.value)) {
        return yield* new DesktopBuildPublishError({
          detail: `This machine already has a newer build, ${held.manifest.version}.`,
        });
      }
      const stamp = yield* fs
        .readFileString(path.join(directory, SOURCE_STAMP))
        .pipe(Effect.orElseSucceed(() => ""));
      const [fingerprint, commit] = stamp.split("\n").map((line) => line.trim());
      const hex = /^[0-9a-f]{40,64}$/;
      const signer = yield* signing.signerOfBuild(path.join(directory, source.value.manifest.path));
      // The updater ignores keys it does not know.
      const text = [
        source.value.text.trimEnd(),
        ...(fingerprint && hex.test(fingerprint) && !source.value.manifest.sourceFingerprint
          ? [`sourceFingerprint: "${fingerprint}"`]
          : []),
        ...(commit && hex.test(commit) && !source.value.manifest.sourceCommit
          ? [`sourceCommit: "${commit}"`]
          : []),
        ...(signer && !source.value.manifest.signingRequirement
          ? [
              `signingRequirement: "${signer.requirement}"`,
              ...(signer.team ? [`signingTeam: "${signer.team}"`] : []),
              ...(signer.expiresAt ? [`signingExpires: "${signer.expiresAt}"`] : []),
            ]
          : []),
        "",
      ].join("\n");
      const build = parseDesktopBuild(text);
      if (Option.isNone(build)) {
        return yield* new DesktopBuildPublishError({
          detail: `Could not stamp ${DESKTOP_BUILD_MANIFEST}.`,
        });
      }

      yield* fs.makeDirectory(root, { recursive: true });
      for (const file of build.value.manifest.files) {
        const incoming = filePath(`.incoming-${file.url}`);
        yield* fs.copyFile(path.join(directory, file.url), incoming);
        const size = Number((yield* fs.stat(incoming)).size);
        if (size !== file.size) {
          yield* fs.remove(incoming, { force: true });
          return yield* new DesktopBuildPublishError({
            detail: `${file.url} is ${size} bytes, but its manifest says ${file.size}.`,
          });
        }
        yield* fs.rename(incoming, filePath(file.url));
      }
      // Last, so the manifest never names a file that has not finished copying.
      yield* write(DESKTOP_BUILD_MANIFEST, text);
      for (const name of yield* fs.readDirectory(root)) {
        if (name.endsWith(".zip") && desktopBuildFile(build.value, name) === undefined) {
          yield* fs.remove(filePath(name), { force: true });
        }
      }
      return build.value;
    },
    Effect.catchTags({
      PlatformError: (cause) =>
        Effect.fail(
          new DesktopBuildPublishError({
            detail: `Could not copy the build: ${cause.message}`,
            cause,
          }),
        ),
    }),
  );

  const recordFleetNewest: DesktopBuildStore["Service"]["recordFleetNewest"] = (build) =>
    fleetNewest.pipe(
      Effect.flatMap((seen) =>
        isNewerDesktopBuild(build, Option.getOrUndefined(seen))
          ? write(FLEET_MANIFEST, build.text)
          : Effect.void,
      ),
      Effect.ignore({ log: true }),
    );

  const announce: DesktopBuildStore["Service"]["announce"] = Effect.fn(
    "DesktopBuildStore.announce",
  )(function* (build) {
    yield* write(ANNOUNCEMENT, build.manifest.version).pipe(Effect.ignore({ log: true }));
  });

  const announcements = Effect.gen(function* () {
    const heard = yield* Queue.sliding<void>(1);
    const listening = yield* Deferred.make<void>();
    const markListening = () => Deferred.doneUnsafe(listening, Exit.void);
    yield* fs.makeDirectory(root, { recursive: true }).pipe(
      Effect.as(fs.watch(root, { onReady: markListening })),
      Stream.unwrap,
      Stream.filter((event) => path.basename(event.path) === ANNOUNCEMENT),
      // One write can arrive as several events.
      Stream.debounce("200 millis"),
      Stream.runForEach(() => Queue.offer(heard, undefined)),
      Effect.ignoreCause({ log: true }),
      Effect.ensuring(Effect.sync(markListening)),
      Effect.forkScoped,
    );
    yield* Deferred.await(listening);
    return Stream.fromQueue(heard);
  });

  return DesktopBuildStore.of({
    newest,
    filePath,
    publish,
    announce,
    announcements,
    fleetNewest,
    recordFleetNewest,
  });
});

export const layer = Layer.effect(DesktopBuildStore, make);
