import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  PEER_LINK_SIGNING_CERTIFICATE_ROUTE,
  PeerLinkSigningCertificateResponse,
  type PeerLinkSigningCertificateRequest,
} from "@t3tools/contracts/desktopUpdateSetup";
import type { ExecutionEnvironmentCapabilities } from "@t3tools/contracts/environment";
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
import { compareSemverVersions } from "@t3tools/shared/semver";
import * as Clock from "effect/Clock";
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

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import * as DesktopTelemetryReceiver from "../resourceTelemetry/DesktopTelemetryReceiver.ts";
import * as DesktopBuildStore from "./DesktopBuildStore.ts";
import * as MacSigning from "./MacSigning.ts";
import * as SigningCertificate from "./SigningCertificate.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as StorageDevices from "../storageDevices/StorageDevices.ts";
import { addRecoveryCodes } from "../threadBackups/recoveryCodes.ts";

/** An update check waits this long on a machine that is asleep, then goes on without it. */
const SOURCE_TIMEOUT = Duration.seconds(12);
/** Letting a new machine in to a slow device takes longer than answering an update check. */
const SHARING_TIMEOUT = Duration.seconds(30);
/** How long opening the devices list waits for linked machines to say what they share. */
const LIST_SHARING_TIMEOUT = Duration.seconds(5);

const decodeSharedCertificate = Schema.decodeUnknownEffect(PeerLinkSigningCertificateResponse);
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

/** This machine's app downloading a build through this server. */
export interface DesktopBuildDownload {
  readonly version: string;
  readonly from: string;
  readonly size: number;
  readonly receivedBytes: number;
  /** When bytes last arrived. */
  readonly movedAt: number;
}

/** What the last check found. Each list holds one build, from every place that has it. */
interface Found {
  /** The newest this Mac's app can update to. */
  readonly offered: ReadonlyArray<BuildSource>;
  /** The newest there is, which needs the app replaced when it is signed by someone else. */
  readonly newest: ReadonlyArray<BuildSource>;
}

const unavailable = (source: string) => (cause: unknown) =>
  new DesktopBuildUnavailable({ source, cause });

/**
 * Whether macOS lets `build` replace an app signed by `signer`. A build from before its signature
 * was noted, or an app whose own cannot be read, is left for macOS to judge.
 */
export const canUpdateTo = (
  build: DesktopBuild,
  signer: MacSigning.AppSigner | undefined,
): boolean =>
  signer === undefined ||
  build.manifest.signingRequirement === undefined ||
  build.manifest.signingRequirement === signer.requirement;

/**
 * The newest desktop build across the user's machines: this one's, those its linked environments
 * hold, and those on storage devices. The desktop app's update feed is served from here.
 */
export class DesktopBuilds extends Context.Service<
  DesktopBuilds,
  {
    /** Asks every source now. `offered` is what this Mac's app can update to. */
    readonly check: Effect.Effect<{
      readonly offered: DesktopBuild | undefined;
      readonly newest: DesktopBuild | undefined;
    }>;
    /** A file of one of those two, from the first source that gives it. None for any other name. */
    readonly file: (
      of: keyof Found,
      name: string,
    ) => Effect.Effect<
      Option.Option<{
        readonly size: number;
        readonly stream: Stream.Stream<Uint8Array, DesktopBuildUnavailable>;
      }>
    >;
    /** The download this machine's app runs, or the last one it finished. */
    readonly download: Effect.Effect<DesktopBuildDownload | undefined>;
    /** Storage devices, after asking linked environments what they share. */
    readonly storageDevices: Effect.Effect<ReadonlyArray<StorageDeviceSummary>>;
    /**
     * Asks linked Macs and storage devices for signing certificates, and whether to share them.
     * Answers with the names of those that could not be asked.
     */
    readonly learnCertificate: Effect.Effect<ReadonlyArray<string>>;
    /** Has this machine's desktop app, if it has one, look for an update now. */
    readonly lookNow: Effect.Effect<void>;
  }
>()("t3/desktopBuilds/DesktopBuilds") {}

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const store = yield* DesktopBuildStore.DesktopBuildStore;
  const devices = yield* StorageDevices.StorageDevices;
  const links = yield* PeerLinks.PeerLinks;
  const signing = yield* MacSigning.MacSigning;
  const certificate = yield* SigningCertificate.SigningCertificate;
  const environment = yield* ServerEnvironment.ServerEnvironment;
  const receiver = yield* DesktopTelemetryReceiver.DesktopTelemetryReceiver;
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const httpClient = yield* HttpClient.HttpClient;
  const layerScope = yield* Scope.Scope;
  /** Kept for the download that follows a check. */
  const found = yield* Ref.make<Found>({ offered: [], newest: [] });

  const download = yield* Ref.make<DesktopBuildDownload | undefined>(undefined);

  /** Notes how far `stream` is. One that is cut off is forgotten, as the app starts over. */
  const followed = (
    stream: Stream.Stream<Uint8Array, DesktopBuildUnavailable>,
    of: Pick<DesktopBuildDownload, "version" | "from" | "size">,
  ) =>
    Stream.unwrap(
      Effect.gen(function* () {
        let current: DesktopBuildDownload = {
          ...of,
          receivedBytes: 0,
          movedAt: yield* Clock.currentTimeMillis,
        };
        yield* Ref.set(download, current);
        return stream.pipe(
          Stream.tap((chunk) =>
            Effect.flatMap(Clock.currentTimeMillis, (movedAt) => {
              current = {
                ...current,
                receivedBytes: current.receivedBytes + chunk.byteLength,
                movedAt,
              };
              return Ref.set(download, current);
            }),
          ),
          Stream.ensuring(
            Ref.update(download, (latest) =>
              latest === current && current.receivedBytes < current.size ? undefined : latest,
            ),
          ),
        );
      }),
    );

  const linkedEnvironments =
    links.disabled === undefined
      ? links.names.pipe(Effect.orElseSucceed(() => []))
      : Effect.succeed([]);

  /** Sends a request over a link, and records what using the link did to it. */
  const request = Effect.fn("DesktopBuilds.request")(function* (
    environmentId: EnvironmentId,
    build: (url: string) => HttpClientRequest.HttpClientRequest,
    needs: keyof ExecutionEnvironmentCapabilities = "desktopBuilds",
  ) {
    const peer = yield* links.resolve(environmentId);
    // One from before the route existed would answer with the web app.
    if (peer.capabilities[needs] !== true) return undefined;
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
                    devices
                      .keepShared({ environmentId, label, shared })
                      .pipe(Effect.andThen(addRecoveryCodes(shared.backupCodes ?? {}))),
                  ),
                  Effect.provideService(ServerSecretStore.ServerSecretStore, secrets),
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

  /** Only a Mac's desktop app takes part: a phone has no use for a key, and a server no keychain. */
  const learnCertificate = Effect.gen(function* () {
    if ((yield* signing.app) === undefined) return [];
    const { environmentId: here, label } = yield* environment.getDescriptor;
    const body: PeerLinkSigningCertificateRequest = {
      environmentId: here,
      label,
      ...(yield* certificate.held),
    };
    const askLinks = Effect.forEach(
      yield* linkedEnvironments,
      ({ environmentId, label: name }) =>
        request(
          environmentId,
          (url) =>
            HttpClientRequest.post(`${url}${PEER_LINK_SIGNING_CERTIFICATE_ROUTE}`).pipe(
              HttpClientRequest.bodyJsonUnsafe(body),
            ),
          "desktopUpdateSetup",
        ).pipe(
          Effect.flatMap((response) =>
            response === undefined
              ? Effect.undefined
              : response.json.pipe(Effect.flatMap(decodeSharedCertificate)),
          ),
          Effect.scoped,
          Effect.timeout(SHARING_TIMEOUT),
          Effect.flatMap((answer) =>
            answer === undefined ? Effect.void : certificate.receive(environmentId, answer),
          ),
          Effect.as([]),
          Effect.orElseSucceed(() => [name]),
        ),
      { concurrency: 8 },
    );
    const unreachable = yield* Effect.all([askLinks, certificate.syncDevices], { concurrency: 2 });
    return [...new Set(unreachable.flat(2))];
  }).pipe(Effect.withSpan("DesktopBuilds.learnCertificate"));

  const gather = Effect.gen(function* () {
    // Not awaited: a device learned now is asked at the next check.
    yield* Effect.all([learnDevices, learnCertificate], { concurrency: 2 }).pipe(
      Effect.forkIn(layerScope),
    );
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
    // Two machines can hold different builds under one version; only the same bytes stand in.
    const newestOf = (from: ReadonlyArray<BuildSource>) => {
      const newest = newestDesktopBuild(from);
      return from.filter(({ build }) => build.manifest.sha512 === newest?.build.manifest.sha512);
    };
    const app = yield* signing.app;
    const isUpdate = ({ build }: BuildSource) =>
      app === undefined || compareSemverVersions(build.manifest.version, app.version) > 0;
    const installable = newestOf(sources.filter(({ build }) => canUpdateTo(build, app?.signer)));
    const newest = newestOf(sources);
    const result: Found = {
      // The build this Mac already runs would say it is up to date while a newer one waits.
      offered: newest.some(isUpdate) && !installable.some(isUpdate) ? [] : installable,
      newest,
    };
    yield* Ref.set(found, result);
    // A release numbers past every build, including one this app cannot install.
    if (result.newest[0] !== undefined) yield* store.recordFleetNewest(result.newest[0].build);
    yield* Effect.annotateCurrentSpan({
      offered: result.offered[0]?.build.manifest.version,
      newest: result.newest[0]?.build.manifest.version,
      sources: result.offered.map(({ name }) => name).join(", "),
    });
    return result;
  }).pipe(Effect.withSpan("DesktopBuilds.gather"));

  const file: DesktopBuilds["Service"]["file"] = Effect.fn("DesktopBuilds.file")(
    function* (of, name) {
      const holding = (result: Found) =>
        result[of].filter(({ build }) => desktopBuildFile(build, name) !== undefined);
      let sources = holding(yield* Ref.get(found));
      // This server may have restarted since it made the offer.
      if (sources.length === 0) sources = holding(yield* gather);
      const [first] = sources;
      if (first === undefined) return Option.none();
      const size = desktopBuildFile(first.build, name)!.size;
      const opened = Effect.firstSuccessOf(
        sources.map((source) =>
          source.open(name).pipe(
            Effect.timeout(SOURCE_TIMEOUT),
            Effect.tap(() =>
              Effect.logInfo("Sending a desktop build.", { from: source.name, name }),
            ),
            Effect.catchTags({
              TimeoutError: (cause) => Effect.fail(unavailable(source.name)(cause)),
            }),
            // "newest" is sent to a Mac being set up, which is not this machine's update.
            Effect.map((stream) =>
              of === "offered"
                ? followed(stream, {
                    version: source.build.manifest.version,
                    from: source.name,
                    size,
                  })
                : stream,
            ),
          ),
        ),
      );
      return Option.some({
        size,
        stream: Stream.unwrap(opened),
      });
    },
  );

  const lookNow = receiver.checkDesktopUpdate.pipe(Effect.ignore({ log: true }));

  /** One that is asleep looks by itself when it wakes, and an older one at its next check. */
  const announce = Effect.gen(function* () {
    yield* lookNow;
    yield* Effect.forEach(
      yield* linkedEnvironments,
      ({ environmentId }) =>
        request(environmentId, (url) =>
          HttpClientRequest.post(`${url}${PEER_LINK_DESKTOP_BUILD_ROUTE}`),
        ).pipe(Effect.scoped, Effect.timeout(SOURCE_TIMEOUT), Effect.ignore),
      { concurrency: 8, discard: true },
    );
  }).pipe(Effect.withSpan("DesktopBuilds.announce"));
  yield* (yield* store.announcements).pipe(
    Stream.runForEach(() => announce),
    Effect.forkScoped,
  );

  return DesktopBuilds.of({
    check: gather.pipe(
      Effect.map(({ offered, newest }) => ({
        offered: offered[0]?.build,
        newest: newest[0]?.build,
      })),
    ),
    file,
    download: Ref.get(download),
    learnCertificate,
    lookNow,
    storageDevices: learnDevices.pipe(
      Effect.timeoutOption(LIST_SHARING_TIMEOUT),
      Effect.andThen(devices.list),
    ),
  });
});

export const layer = Layer.effect(DesktopBuilds, make);
