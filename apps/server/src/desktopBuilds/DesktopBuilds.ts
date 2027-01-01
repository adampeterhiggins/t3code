import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  PEER_LINK_STORAGE_DEVICES_ROUTE,
  PeerLinkStorageDevicesResponse,
  type StorageDeviceSummary,
} from "@t3tools/contracts/storageDevice";
import {
  desktopBuildFile,
  newestDesktopBuild,
  parseDesktopBuild,
  PEER_LINK_DESKTOP_BUILD_ROUTE,
  type DesktopBuild,
} from "@t3tools/shared/desktopBuilds";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import * as DesktopBuildStore from "./DesktopBuildStore.ts";
import * as StorageDevices from "./StorageDevices.ts";

/** An update check waits this long on a machine that is asleep, then goes on without it. */
const SOURCE_TIMEOUT = Duration.seconds(12);
/** Letting a new machine in to a slow device takes longer than answering an update check. */
const SHARING_TIMEOUT = Duration.seconds(30);
/** How long opening the devices list waits for linked machines to say what they share. */
const LIST_SHARING_TIMEOUT = Duration.seconds(5);

const decodeSharedDevices = Schema.decodeUnknownEffect(PeerLinkStorageDevicesResponse);

export class DesktopBuildUnavailable extends Schema.TaggedError<DesktopBuildUnavailable>()(
  "DesktopBuildUnavailable",
  { source: Schema.String, cause: Schema.optionalKey(Schema.Defect()) },
) {
  override get message(): string {
    return `${this.source} did not provide the desktop build.`;
  }
}

/** A place that holds a build, and how to read a file of it from there. */
interface BuildSource {
  readonly name: string;
  readonly build: DesktopBuild;
  readonly open: (
    file: string,
  ) => Effect.Effect<
    Stream.Stream<Uint8Array, DesktopBuildUnavailable>,
    DesktopBuildUnavailable,
    Scope.Scope
  >;
}

const unavailable = (source: string) => (cause: unknown) =>
  new DesktopBuildUnavailable({ source, cause });

/**
 * The newest desktop build across the user's machines: this one's, those its linked environments
 * hold, and those on storage devices. The desktop app's update feed is served from here.
 */
export class DesktopBuilds extends Context.Service<
  DesktopBuilds,
  {
    /** Asks every source now. None when none of them has a build. */
    readonly newest: Effect.Effect<Option.Option<DesktopBuild>>;
    /** A file of the newest build, from the first source that gives it. None for any other name. */
    readonly file: (name: string) => Effect.Effect<
      Option.Option<{
        readonly size: number;
        readonly stream: Stream.Stream<Uint8Array, DesktopBuildUnavailable>;
      }>
    >;
    /** Storage devices, after asking linked environments what they share. */
    readonly storageDevices: Effect.Effect<ReadonlyArray<StorageDeviceSummary>>;
  }
>()("t3/desktopBuilds/DesktopBuilds") {}

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const store = yield* DesktopBuildStore.DesktopBuildStore;
  const devices = yield* StorageDevices.StorageDevices;
  const links = yield* PeerLinks.PeerLinks;
  const httpClient = yield* HttpClient.HttpClient;
  const layerScope = yield* Scope.Scope;
  /** The sources of the build last offered, which is what the app then downloads. */
  const offered = yield* Ref.make<ReadonlyArray<BuildSource>>([]);

  const linkedEnvironments =
    links.disabled === undefined
      ? links.names.pipe(Effect.orElseSucceed(() => []))
      : Effect.succeed([]);

  /** Sends a request over a link, and records what using the link did to it. */
  const request = Effect.fn("DesktopBuilds.request")(function* (
    environmentId: EnvironmentId,
    build: (url: string) => HttpClientRequest.HttpClientRequest,
  ) {
    const peer = yield* links.resolve(environmentId);
    // One from before builds were shared would answer with the web app.
    if (peer.capabilities.desktopBuilds !== true) return undefined;
    const response = yield* HttpClient.withScope(httpClient).execute(
      build(peer.url).pipe(HttpClientRequest.setHeaders({ authorization: `Bearer ${peer.token}` })),
    );
    const renewed = Option.flatMap(
      Option.fromNullishOr(response.headers[McpInvocationContext.LINK_EXPIRES_AT_HEADER]),
      DateTime.make,
    );
    if (Option.isSome(renewed)) yield* links.recordExpiry(environmentId, renewed.value);
    return response.status === 200 ? response : undefined;
  });

  const localSource = store.newest.pipe(
    Effect.map(
      Option.map((build): BuildSource => ({
        name: "this machine",
        build,
        open: (file) =>
          Effect.succeed(
            fs.stream(store.filePath(file)).pipe(Stream.mapError(unavailable("this machine"))),
          ),
      })),
    ),
  );

  const deviceSource = ({ device }: StorageDevices.KnownStorageDevice) =>
    devices.newestBuild(device).pipe(
      Effect.map(
        Option.map((build): BuildSource => ({
          name: device.label,
          build,
          open: (file) =>
            devices
              .openFile(device, file)
              .pipe(
                Effect.map(Stream.mapError(unavailable(device.label))),
                Effect.mapError(unavailable(device.label)),
              ),
        })),
      ),
      Effect.mapError(unavailable(device.label)),
    );

  const linkSource = (environmentId: EnvironmentId, label: string) =>
    request(environmentId, (url) =>
      HttpClientRequest.get(`${url}${PEER_LINK_DESKTOP_BUILD_ROUTE}`),
    ).pipe(
      Effect.flatMap((response) => (response === undefined ? Effect.succeed("") : response.text)),
      Effect.map(parseDesktopBuild),
      Effect.map(
        Option.map((build): BuildSource => ({
          name: label,
          build,
          open: Effect.fnUntraced(
            function* (file) {
              const response = yield* request(environmentId, (url) =>
                HttpClientRequest.get(
                  `${url}${PEER_LINK_DESKTOP_BUILD_ROUTE}?file=${encodeURIComponent(file)}`,
                ),
              );
              if (response === undefined) {
                return yield* new DesktopBuildUnavailable({ source: label });
              }
              return response.stream.pipe(Stream.mapError(unavailable(label)));
            },
            Effect.mapError(unavailable(label)),
          ),
        })),
      ),
      Effect.scoped,
      Effect.mapError(unavailable(label)),
    );

  /** Asks each linked environment for the devices added on it, so one is only ever added once. */
  const learnDevices = Effect.gen(function* () {
    // Fails rather than reading as no links, which would forget every shared device.
    const linked = links.disabled === undefined ? yield* links.names : [];
    yield* devices.retainSharedBy(linked.map(({ environmentId }) => environmentId));
    if (linked.length === 0) return;
    const publicKey = yield* devices.publicKey;
    yield* Effect.forEach(
      linked,
      ({ environmentId, label }) =>
        request(environmentId, (url) =>
          HttpClientRequest.post(`${url}${PEER_LINK_STORAGE_DEVICES_ROUTE}`).pipe(
            HttpClientRequest.bodyJsonUnsafe({ publicKey }),
          ),
        ).pipe(
          Effect.flatMap((response) =>
            response === undefined
              ? Effect.void
              : response.json.pipe(
                  Effect.flatMap(decodeSharedDevices),
                  Effect.flatMap((shared) =>
                    devices.keepShared({ environmentId, label, devices: shared.devices }),
                  ),
                ),
          ),
          Effect.scoped,
          Effect.timeout(SHARING_TIMEOUT),
          // One that is asleep keeps what it shared before.
          Effect.ignore,
        ),
      { concurrency: 8, discard: true },
    );
  }).pipe(Effect.ignore({ log: true }), Effect.withSpan("DesktopBuilds.learnDevices"));

  const gather = Effect.gen(function* () {
    // Not awaited: a device learned now is asked at the next check.
    yield* learnDevices.pipe(Effect.forkIn(layerScope));
    const { known, linked } = yield* Effect.all({
      known: devices.all,
      linked: linkedEnvironments,
    });
    // In order of preference: a storage device is on the user's network, a link may go by a relay.
    const asked: ReadonlyArray<Effect.Effect<Option.Option<BuildSource>, DesktopBuildUnavailable>> =
      [
        localSource,
        ...known.map(deviceSource),
        ...linked.map(({ environmentId, label }) => linkSource(environmentId, label)),
      ];
    const answers = yield* Effect.forEach(
      asked,
      (ask) =>
        ask.pipe(
          Effect.timeoutOption(SOURCE_TIMEOUT),
          Effect.map(Option.flatten),
          Effect.tapError((error) => Effect.logDebug(error.message, { cause: error.cause })),
          Effect.orElseSucceed(() => Option.none<BuildSource>()),
        ),
      { concurrency: "unbounded" },
    );
    const sources = answers.flatMap(Option.toArray);
    const newest = newestDesktopBuild(sources);
    if (newest === undefined) {
      yield* Ref.set(offered, []);
      return [];
    }
    // Two machines can hold different builds under one version; only the same bytes stand in.
    const same = sources.filter(
      ({ build }) => build.manifest.sha512 === newest.build.manifest.sha512,
    );
    yield* Ref.set(offered, same);
    yield* store.recordFleetNewest(newest.build);
    yield* Effect.annotateCurrentSpan({
      version: newest.build.manifest.version,
      sources: same.map(({ name }) => name).join(", "),
    });
    return same;
  }).pipe(Effect.withSpan("DesktopBuilds.gather"));

  const file: DesktopBuilds["Service"]["file"] = Effect.fn("DesktopBuilds.file")(function* (name) {
    const holding = (sources: ReadonlyArray<BuildSource>) =>
      sources.filter(({ build }) => desktopBuildFile(build, name) !== undefined);
    let sources = holding(yield* Ref.get(offered));
    // This server may have restarted since it made the offer.
    if (sources.length === 0) sources = holding(yield* gather);
    const [first] = sources;
    if (first === undefined) return Option.none();
    const opened = Effect.firstSuccessOf(
      sources.map((source) =>
        source.open(name).pipe(
          Effect.timeout(SOURCE_TIMEOUT),
          Effect.tap(() => Effect.logInfo("Sending a desktop build.", { from: source.name, name })),
          Effect.catchTags({
            TimeoutError: (cause) => Effect.fail(unavailable(source.name)(cause)),
          }),
        ),
      ),
    );
    return Option.some({
      size: desktopBuildFile(first.build, name)!.size,
      stream: Stream.unwrap(opened),
    });
  });

  return DesktopBuilds.of({
    newest: gather.pipe(Effect.map(([source]) => Option.fromNullishOr(source?.build))),
    file,
    storageDevices: learnDevices.pipe(
      Effect.timeoutOption(LIST_SHARING_TIMEOUT),
      Effect.andThen(devices.list),
    ),
  });
});

export const layer = Layer.effect(DesktopBuilds, make);
