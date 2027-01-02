import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as HttpServer from "effect/http/HttpServer";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import * as PeerLinks from "./PeerLinks.ts";
import { descriptorOf, layerLinkingEnvironment } from "./PeerLinks.testkit.ts";

const serve = (answer: HttpServerResponse.HttpServerResponse) =>
  Layer.build(Layer.fresh(NodeHttpServer.layerTest)).pipe(
    Effect.flatMap((server) =>
      Effect.gen(function* () {
        yield* HttpServer.serve(Effect.succeed(answer)).pipe(Layer.build);
        const { address } = yield* HttpServer.HttpServer;
        if (address._tag === "UnixPathAddress") return yield* Effect.die("expected a TCP address");
        return `http://127.0.0.1:${address.port}`;
      }).pipe(Effect.provideContext(server)),
    ),
  );

it.live("says what is known of why a linked machine does not answer, and no more", () =>
  Effect.gen(function* () {
    const behindTunnel = yield* serve(HttpServerResponse.text("bad gateway", { status: 502 }));
    const other = yield* serve(
      HttpServerResponse.jsonUnsafe(descriptorOf("environment-other", "Other")),
    );
    const stopped = yield* serve(HttpServerResponse.empty()).pipe(Effect.scoped);
    const sql = yield* SqlClient.SqlClient;
    const links = yield* PeerLinks.PeerLinks;
    const cases = [
      // Nothing listens there, so the machine itself refuses.
      { urls: [stopped], says: /T3 Code there is stopped, restarting or updating/ },
      { urls: [behindTunnel], says: /tunnel or proxy.*Which one is not known from here/ },
      { urls: [other], says: /Something else answered at its address/ },
      // One address that says something outweighs one that does not.
      { urls: [behindTunnel, stopped], says: /T3 Code there is stopped/ },
      { urls: [], says: /asleep, switched off, offline.*Which one is not known from here/ },
    ];
    for (const [index, { urls }] of cases.entries()) {
      yield* sql`
        INSERT INTO peer_environment_links (
          environment_id, secret_name, label, urls_json, access, linked_at, expires_at, fenced
        ) VALUES (
          ${`environment-${index}`}, 'none', ${`Machine ${index}`}, ${JSON.stringify(urls)}, 'auto',
          '2026-01-01T00:00:00.000Z', '2999-01-01T00:00:00.000Z', 1
        )
      `;
    }
    const listed = yield* links.list;
    for (const [index, { says }] of cases.entries()) {
      const link = listed.find(
        ({ environmentId }) => environmentId === EnvironmentId.make(`environment-${index}`),
      );
      expect(link).toMatchObject({
        status: "unreachable",
        unreachableBecause: expect.stringMatching(says),
      });
    }
  }).pipe(
    Effect.scoped,
    Effect.provide(layerLinkingEnvironment(descriptorOf("environment-here", "Here"))),
  ),
);
