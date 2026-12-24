import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import * as WebPages from "./WebPages.ts";

const PAGE = `<!doctype html><html><head>
<title>Fallback title</title>
<meta property="og:title" content="Effect &amp; friends">
<meta content="Build &quot;production-ready&quot; apps." name="description">
<meta property="og:site_name" content='Effect'>
</head><body><meta property="og:title" content="Not this one"></body></html>`;

const serve = HttpRouter.serve(
  Layer.mergeAll(
    HttpRouter.add("GET", "/old", HttpServerResponse.redirect("/page")),
    HttpRouter.add("GET", "/page", HttpServerResponse.html(PAGE)),
    HttpRouter.add(
      "GET",
      "/report.pdf",
      HttpServerResponse.text("%PDF", { contentType: "application/pdf" }),
    ),
    HttpRouter.add("GET", "/gone", HttpServerResponse.empty({ status: 404 })),
  ),
  { disableListenLog: true, disableLogger: true },
).pipe(Layer.build);

const pageUrl = Effect.gen(function* () {
  yield* serve;
  const address = HttpServer.formatAddress((yield* HttpServer.HttpServer).address);
  return (path: string) => `${address.replace("localhost", "127.0.0.1")}${path}`;
});

it.effect(
  "reads a page's title and description, following redirects, keeping the pasted link",
  () =>
    Effect.gen(function* () {
      const at = yield* pageUrl;
      const pages = yield* WebPages.WebPages;
      expect(yield* pages.get({ url: at("/old") })).toEqual({
        url: at("/old"),
        title: "Effect & friends",
        description: 'Build "production-ready" apps.',
        siteName: "Effect",
      });
      expect((yield* pages.get({ url: at("/report.pdf") })).title).toBe("127.0.0.1: report.pdf");
      expect((yield* Effect.flip(pages.get({ url: at("/gone") }))).reason).toBe("unreadable");
    }).pipe(
      Effect.scoped,
      Effect.provide(Layer.merge(WebPages.layerAllowing(["127.0.0.1"]), NodeHttpServer.layerTest)),
    ),
);

it.effect("refuses private and local addresses", () =>
  Effect.gen(function* () {
    const pages = yield* WebPages.WebPages;
    for (const url of [
      "http://127.0.0.1/",
      "http://localhost:3000/",
      "http://[::1]/",
      "http://10.0.0.1/",
    ]) {
      expect((yield* Effect.flip(pages.get({ url }))).reason).toBe("not-public");
    }
    expect((yield* Effect.flip(pages.get({ url: "ftp://example.com/" }))).reason).toBe(
      "unreadable",
    );
  }).pipe(Effect.provide(WebPages.layer)),
);
