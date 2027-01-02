/** Answers the machines linked to this one about settings sync. */
import {
  PEER_LINK_SETTINGS_SYNC_ROUTE,
  PeerLinkSettingsSyncRequest,
  PeerLinkSettingsSyncResponse,
} from "@t3tools/contracts/settingsSync";
import * as Effect from "effect/Effect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as SettingsSync from "./SettingsSync.ts";

const HEADERS = { "cache-control": "no-store" };

const refusal = (status: number, error: string) =>
  HttpServerResponse.jsonUnsafe({ error }, { status, headers: HEADERS });

const encodeResponse = Schema.encodeEffect(Schema.toCodecJson(PeerLinkSettingsSyncResponse));

const makeRoute = Effect.gen(function* () {
  const sync = yield* SettingsSync.SettingsSync;
  const auth = yield* EnvironmentAuth.EnvironmentAuth;
  const settings = yield* ServerSettings.ServerSettingsService;

  return HttpRouter.add(
    "POST",
    PEER_LINK_SETTINGS_SYNC_ROUTE,
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      // A browser never holds a link's token.
      if (request.headers.origin !== undefined) return refusal(403, "origin_not_allowed");
      // Asked every minute, it would otherwise keep a link that nobody uses alive forever.
      const caller = yield* auth
        .authenticateMcpClient(request, { keepLinkExpiry: true })
        .pipe(Effect.option);
      if (Option.isNone(caller)) return refusal(401, "unauthorized");
      if (!caller.value.peerLink) return refusal(403, "not_a_link_session");
      const limits = settings.managedPolicy?.limits;
      if (limits?.linkedEnvironments === false) return refusal(403, "linked_environments_off");
      const ceiling = limits?.maxRuntimeMode;
      if (
        caller.value.access !== "full-access" ||
        (ceiling !== undefined && ceiling !== "full-access")
      ) {
        return refusal(403, "not_a_full_access_link");
      }
      const body = yield* HttpServerRequest.schemaBodyJson(
        Schema.toCodecJson(PeerLinkSettingsSyncRequest),
      ).pipe(Effect.option);
      if (Option.isNone(body)) return refusal(400, "invalid_request");
      const answer = yield* sync.answer(body.value).pipe(Effect.flatMap(encodeResponse));
      return HttpServerResponse.jsonUnsafe(answer, { headers: HEADERS });
    }).pipe(Effect.withSpan("settingsSync.answer")),
  );
});

export const layer = Layer.unwrap(makeRoute);
