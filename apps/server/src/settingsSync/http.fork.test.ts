import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import { assert, describe, it } from "@effect/vitest";
import type { AuthMcpClientAccess } from "@t3tools/contracts/auth";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  PEER_LINK_SETTINGS_SYNC_ROUTE,
  type PeerLinkSettingsSyncRequest,
} from "@t3tools/contracts/settingsSync";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

import * as PeerLinks from "../peer/PeerLinks.ts";
import {
  descriptorOf,
  layerLinkingEnvironment,
  linkTo,
  servePeer,
} from "../peer/PeerLinks.testkit.ts";
import * as SettingsSyncHttp from "./http.ts";
import * as SettingsSync from "./SettingsSync.ts";
import * as SettingsSyncPeers from "./SettingsSyncPeers.ts";

const AIR = EnvironmentId.make("environment-air");
const request: PeerLinkSettingsSyncRequest = {
  type: "snapshot",
  from: EnvironmentId.make("environment-pro"),
  label: "pro",
};

const layerPro = Layer.mergeAll(
  NodeHttpServer.layerTest,
  SettingsSyncPeers.layer.pipe(
    Layer.provideMerge(layerLinkingEnvironment(descriptorOf("environment-pro", "pro"))),
    // After the server's own client, which puts its address before every URL.
    Layer.provideMerge(FetchHttpClient.layer),
  ),
);

const serveAir = (capabilities: { readonly settingsSync?: boolean } = { settingsSync: true }) => {
  const asked: Array<string> = [];
  return servePeer(
    descriptorOf(AIR, "air", capabilities),
    Layer.empty,
    SettingsSyncHttp.layer.pipe(
      Layer.provide(
        Layer.succeed(SettingsSync.SettingsSync, {
          answer: ({ type }: PeerLinkSettingsSyncRequest) =>
            Effect.sync(() => {
              asked.push(type);
              return { status: "apart" as const };
            }),
        } as never),
      ),
    ),
  ).pipe(Effect.map((peer) => ({ ...peer, asked })));
};

describe("settings sync between machines", () => {
  it.live("answers a full-access link, and does not keep that link alive by asking", () =>
    Effect.gen(function* () {
      const air = yield* serveAir();
      const links = yield* PeerLinks.PeerLinks;
      const peers = yield* SettingsSyncPeers.SettingsSyncPeers;
      yield* linkTo(links, air, "full-access");
      const ends = (yield* air.linkedSessions)[0]!.expiresAt;
      assert.deepEqual(yield* peers.send(AIR, request), { status: "apart" });
      assert.deepEqual(air.asked, ["snapshot"]);
      assert.isTrue(DateTime.Equivalence((yield* air.linkedSessions)[0]!.expiresAt, ends));
      yield* links.unlink(AIR);
      assert.deepEqual(yield* peers.send(AIR, request), { status: "problem", problem: "no_link" });
    }).pipe(Effect.scoped, Effect.provide(layerPro)),
  );

  it.live.each(["read-only", "approval-required", "auto"] satisfies Array<AuthMcpClientAccess>)(
    "refuses a %s link there, whatever this side says about it",
    (access) =>
      Effect.gen(function* () {
        const air = yield* serveAir();
        const links = yield* PeerLinks.PeerLinks;
        const peers = yield* SettingsSyncPeers.SettingsSyncPeers;
        yield* linkTo(links, air, access);
        assert.deepEqual(yield* peers.send(AIR, request), {
          status: "problem",
          problem: "limited",
        });
        const { token } = yield* links.resolve(AIR);
        const response = yield* HttpClient.execute(
          HttpClientRequest.post(`${air.url}${PEER_LINK_SETTINGS_SYNC_ROUTE}`).pipe(
            HttpClientRequest.bearerToken(token),
            HttpClientRequest.bodyJsonUnsafe(request),
          ),
        );
        assert.equal(response.status, 403);
        assert.deepEqual(air.asked, []);
        yield* links.unlink(AIR);
      }).pipe(Effect.scoped, Effect.provide(layerPro)),
  );

  it.live("refuses a page in a browser, a stranger, and a body it cannot read", () =>
    Effect.gen(function* () {
      const air = yield* serveAir();
      const links = yield* PeerLinks.PeerLinks;
      yield* linkTo(links, air, "full-access");
      const { token } = yield* links.resolve(AIR);
      const post = (body: unknown, headers: Record<string, string>) =>
        HttpClient.execute(
          HttpClientRequest.post(`${air.url}${PEER_LINK_SETTINGS_SYNC_ROUTE}`).pipe(
            HttpClientRequest.setHeaders(headers),
            HttpClientRequest.bodyJsonUnsafe(body),
          ),
        ).pipe(Effect.map(({ status }) => status));
      const authorization = `Bearer ${token}`;
      assert.equal(yield* post(request, { authorization, origin: "https://evil.example" }), 403);
      assert.equal(yield* post(request, {}), 401);
      assert.equal(yield* post(request, { authorization: "Bearer nope" }), 401);
      assert.equal(yield* post({ type: "everything" }, { authorization }), 400);
      assert.deepEqual(air.asked, []);
      assert.equal(yield* post(request, { authorization }), 200);
      yield* links.unlink(AIR);
    }).pipe(Effect.scoped, Effect.provide(layerPro)),
  );

  it.live("tells a machine from before settings sync from one that is off", () =>
    Effect.gen(function* () {
      const links = yield* PeerLinks.PeerLinks;
      const peers = yield* SettingsSyncPeers.SettingsSyncPeers;
      const air = yield* serveAir({});
      yield* linkTo(links, air, "full-access");
      assert.deepEqual(yield* peers.send(AIR, request), { status: "problem", problem: "old" });
      assert.deepEqual(air.asked, []);
      yield* links.unlink(AIR);
    }).pipe(Effect.scoped, Effect.provide(layerPro)),
  );
});
