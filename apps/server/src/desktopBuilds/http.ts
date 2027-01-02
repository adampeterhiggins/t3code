import {
  PEER_LINK_SIGNING_CERTIFICATE_ROUTE,
  PeerLinkSigningCertificateRequest,
  type PeerLinkSigningCertificateResponse,
} from "@t3tools/contracts/desktopUpdateSetup";
import {
  PEER_LINK_STORAGE_DEVICES_ROUTE,
  PeerLinkStorageDevicesRequest,
  type PeerLinkStorageDevicesResponse,
} from "@t3tools/contracts/storageDevice";
import { isValidDesktopBootstrapToken } from "@t3tools/shared/desktopBootstrapToken";
import {
  DESKTOP_BUILD_MANIFEST,
  DESKTOP_INSTALL_ROUTE,
  DESKTOP_INSTALL_SCRIPT,
  DESKTOP_UPDATE_FEED_ROUTE,
  DESKTOP_UPDATE_FEED_TOKEN_HEADER,
  desktopBuildFile,
  PEER_LINK_DESKTOP_BUILD_ROUTE,
} from "@t3tools/shared/desktopBuilds";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type * as Stream from "effect/Stream";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as DesktopBuilds from "./DesktopBuilds.ts";
import * as DesktopBuildStore from "./DesktopBuildStore.ts";
import * as DesktopUpdateSetup from "./DesktopUpdateSetup.ts";
import * as SigningCertificate from "./SigningCertificate.ts";
import * as StorageDevices from "../storageDevices/StorageDevices.ts";
import { readRecoveryCodes } from "../threadBackups/recoveryCodes.ts";

// no-transform keeps the compression middleware off a file that is already a zip.
const HEADERS = { "cache-control": "no-store, no-transform" };

const refusal = (status: number, error: string) =>
  HttpServerResponse.jsonUnsafe({ error }, { status, headers: HEADERS });

const manifestResponse = (text: string) =>
  HttpServerResponse.text(text, { contentType: "text/yaml", headers: HEADERS });

const fileResponse = (size: number, stream: Stream.Stream<Uint8Array, unknown>) =>
  HttpServerResponse.stream(stream, {
    contentType: "application/zip",
    contentLength: size,
    headers: HEADERS,
  });

/** Admits a peer link's session, as `/mcp` does, and says when its link now ends. */
const withLink = Effect.fn("desktopBuilds.withLink")(function* <E, R>(
  answer: (
    caller: EnvironmentAuth.McpClientSession,
    request: HttpServerRequest.HttpServerRequest,
  ) => Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
) {
  const request = yield* HttpServerRequest.HttpServerRequest;
  // A browser never holds a link's token.
  if (request.headers.origin !== undefined) return refusal(403, "origin_not_allowed");
  const auth = yield* EnvironmentAuth.EnvironmentAuth;
  const settings = yield* ServerSettings.ServerSettingsService;
  const caller = yield* auth.authenticateMcpClient(request).pipe(Effect.option);
  if (Option.isNone(caller)) return refusal(401, "unauthorized");
  if (!caller.value.peerLink) return refusal(403, "not_a_link_session");
  if (settings.managedPolicy?.limits?.linkedEnvironments === false) {
    return refusal(403, "linked_environments_off");
  }
  const response = yield* answer(caller.value, request);
  return caller.value.linkExpiresAt === undefined
    ? response
    : HttpServerResponse.setHeader(
        response,
        McpInvocationContext.LINK_EXPIRES_AT_HEADER,
        DateTime.formatIso(caller.value.linkExpiresAt),
      );
});

/** As `withLink`, for what would hand a lower link a login or a key its agents do not have. */
const withFullAccessLink = <E, R>(answer: Parameters<typeof withLink<E, R>>[0]) =>
  withLink<E, R | ServerSettings.ServerSettingsService>((caller, request) =>
    Effect.gen(function* () {
      const ceiling = (yield* ServerSettings.ServerSettingsService).managedPolicy?.limits
        ?.maxRuntimeMode;
      if (caller.access !== "full-access" || (ceiling !== undefined && ceiling !== "full-access")) {
        return refusal(403, "not_a_full_access_link");
      }
      return yield* answer(caller, request);
    }),
  );

// Resolved as the layer is built: a route's own needs would otherwise be asked of every request.
const makeRoutes = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const builds = yield* DesktopBuilds.DesktopBuilds;
  const store = yield* DesktopBuildStore.DesktopBuildStore;
  const devices = yield* StorageDevices.StorageDevices;
  const setup = yield* DesktopUpdateSetup.DesktopUpdateSetup;
  const certificate = yield* SigningCertificate.SigningCertificate;
  const secrets = yield* ServerSecretStore.ServerSecretStore;

  /**
   * The desktop app's update feed. Only the app that started this server holds the token, so a
   * tunnel, which arrives from loopback too, cannot make this machine copy builds around.
   */
  const feedRoute = HttpRouter.add(
    "GET",
    `${DESKTOP_UPDATE_FEED_ROUTE}/:name`,
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const token = request.headers[DESKTOP_UPDATE_FEED_TOKEN_HEADER];
      if (
        config.desktopBootstrapSecret === undefined ||
        token === undefined ||
        !(yield* isValidDesktopBootstrapToken(
          config.desktopBootstrapSecret,
          token,
          yield* Clock.currentTimeMillis,
        ))
      ) {
        return refusal(401, "unauthorized");
      }
      const { name = "" } = yield* HttpRouter.params;
      if (name === DESKTOP_BUILD_MANIFEST) {
        const { offered, newest } = yield* builds.check;
        if (offered !== undefined) return manifestResponse(offered.text);
        // The app tells its user what to do about this one.
        return newest === undefined
          ? refusal(404, "no_build")
          : refusal(409, "different_certificate");
      }
      const file = yield* builds.file("offered", name);
      return Option.isNone(file)
        ? refusal(404, "no_such_file")
        : fileResponse(file.value.size, file.value.stream);
    }),
  );

  /** This machine's own build. What it found elsewhere is not passed on, so no check goes in circles. */
  const peerBuildRoute = HttpRouter.add(
    "GET",
    PEER_LINK_DESKTOP_BUILD_ROUTE,
    withLink(
      Effect.fnUntraced(function* (_caller, request) {
        const build = yield* store.newest;
        if (Option.isNone(build)) return refusal(404, "no_build");
        const name = new URLSearchParams(request.url.split("?", 2)[1] ?? "").get("file");
        if (name === null) return manifestResponse(build.value.text);
        const file = desktopBuildFile(build.value, name);
        if (file === undefined) return refusal(404, "no_such_file");
        return fileResponse(file.size, fs.stream(store.filePath(name)));
      }),
    ),
  );

  /** A linked machine says it has a new build. Installs nothing. */
  const peerAnnouncementRoute = HttpRouter.add(
    "POST",
    PEER_LINK_DESKTOP_BUILD_ROUTE,
    withLink(() =>
      builds.lookNow.pipe(Effect.as(HttpServerResponse.empty({ status: 204, headers: HEADERS }))),
    ),
  );

  const peerStorageDevicesRoute = HttpRouter.add(
    "POST",
    PEER_LINK_STORAGE_DEVICES_ROUTE,
    withFullAccessLink(
      Effect.fnUntraced(function* () {
        // Its agents already run as this machine's user, who can sign in to these devices.
        const body = yield* HttpServerRequest.schemaBodyJson(PeerLinkStorageDevicesRequest).pipe(
          Effect.option,
        );
        if (Option.isNone(body)) return refusal(400, "invalid_request");
        const shared: PeerLinkStorageDevicesResponse = {
          ...(yield* devices.shareWith(body.value.publicKey)),
          backupCodes: yield* readRecoveryCodes().pipe(
            Effect.provideService(ServerSecretStore.ServerSecretStore, secrets),
            Effect.orElseSucceed(() => ({})),
          ),
        };
        return HttpServerResponse.jsonUnsafe(shared, { headers: HEADERS });
      }),
    ),
  );

  const peerCertificateRoute = HttpRouter.add(
    "POST",
    PEER_LINK_SIGNING_CERTIFICATE_ROUTE,
    withFullAccessLink(
      Effect.fnUntraced(function* () {
        const body = yield* HttpServerRequest.schemaBodyJson(
          PeerLinkSigningCertificateRequest,
        ).pipe(Effect.option);
        if (Option.isNone(body)) return refusal(400, "invalid_request");
        const given: PeerLinkSigningCertificateResponse = yield* certificate.giveTo(body.value);
        return HttpServerResponse.jsonUnsafe(given, { headers: HEADERS });
      }),
    ),
  );

  /** For a Mac that is not linked yet, so the token in the address is all it has to show. */
  const installRoute = HttpRouter.add(
    "GET",
    `${DESKTOP_INSTALL_ROUTE}/:token/:name`,
    Effect.gen(function* () {
      const { token = "", name = "" } = yield* HttpRouter.params;
      const script = yield* setup.installer(token);
      if (script === undefined) return refusal(404, "expired");
      if (name === DESKTOP_INSTALL_SCRIPT) {
        return HttpServerResponse.text(script, { headers: HEADERS });
      }
      const file = yield* builds.file("newest", name);
      return Option.isNone(file)
        ? refusal(404, "no_such_file")
        : fileResponse(file.value.size, file.value.stream);
    }),
  );

  return Layer.mergeAll(
    feedRoute,
    peerBuildRoute,
    peerAnnouncementRoute,
    peerStorageDevicesRoute,
    peerCertificateRoute,
    installRoute,
  );
});

export const layer = Layer.unwrap(makeRoutes);
