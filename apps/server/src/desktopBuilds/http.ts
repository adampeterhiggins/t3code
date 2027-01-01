import {
  PEER_LINK_STORAGE_DEVICES_ROUTE,
  PeerLinkStorageDevicesRequest,
  type PeerLinkStorageDevicesResponse,
} from "@t3tools/contracts/storageDevice";
import { isValidDesktopBootstrapToken } from "@t3tools/shared/desktopBootstrapToken";
import {
  DESKTOP_BUILD_MANIFEST,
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
import * as ServerConfig from "../config.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as DesktopBuilds from "./DesktopBuilds.ts";
import * as DesktopBuildStore from "./DesktopBuildStore.ts";
import * as StorageDevices from "./StorageDevices.ts";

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

// Resolved as the layer is built: a route's own needs would otherwise be asked of every request.
const makeRoutes = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const builds = yield* DesktopBuilds.DesktopBuilds;
  const store = yield* DesktopBuildStore.DesktopBuildStore;
  const devices = yield* StorageDevices.StorageDevices;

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
        const newest = yield* builds.newest;
        return Option.isNone(newest)
          ? refusal(404, "no_build")
          : manifestResponse(newest.value.text);
      }
      const file = yield* builds.file(name);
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

  const peerStorageDevicesRoute = HttpRouter.add(
    "POST",
    PEER_LINK_STORAGE_DEVICES_ROUTE,
    withLink(
      Effect.fnUntraced(function* (caller) {
        // Its agents already run as this machine's user, who can sign in to these devices. A lower
        // link would gain a login it does not have.
        const ceiling = (yield* ServerSettings.ServerSettingsService).managedPolicy?.limits
          ?.maxRuntimeMode;
        if (
          caller.access !== "full-access" ||
          (ceiling !== undefined && ceiling !== "full-access")
        ) {
          return refusal(403, "not_a_full_access_link");
        }
        const body = yield* HttpServerRequest.schemaBodyJson(PeerLinkStorageDevicesRequest).pipe(
          Effect.option,
        );
        if (Option.isNone(body)) return refusal(400, "invalid_request");
        const shared: PeerLinkStorageDevicesResponse = {
          devices: yield* devices.shareWith(body.value.publicKey),
        };
        return HttpServerResponse.jsonUnsafe(shared, { headers: HEADERS });
      }),
    ),
  );

  return Layer.mergeAll(feedRoute, peerBuildRoute, peerStorageDevicesRoute);
});

export const layer = Layer.unwrap(makeRoutes);
