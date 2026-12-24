import {
  type WebPageContext,
  WebPageError,
  type WebPageGetInput,
} from "@t3tools/contracts/webPage";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

import * as McpWebhookTransport from "../mcp/McpWebhookTransport.ts";
import { fallbackWebPageTitle, parseWebPageHead } from "./webPageHead.ts";

const MAX_REDIRECTS = 5;
// Enough for any `<head>`; a page's body is never needed.
const MAX_HTML_BYTES = 512 * 1024;
const TIMEOUT = "8 seconds";
const USER_AGENT = "Mozilla/5.0 (compatible; T3CodeLinkPreview/1.0)";

export class WebPages extends Context.Service<
  WebPages,
  {
    /** A public page's title and description. Private and local addresses are refused. */
    readonly get: (input: WebPageGetInput) => Effect.Effect<WebPageContext, WebPageError>;
  }
>()("t3/webPage/WebPages") {}

const unreadable = (detail: string) => new WebPageError({ reason: "unreadable", detail });

function decodeHtml(bytes: Uint8Array, contentType: string): string {
  const charset = /charset=["']?([\w-]+)/iu.exec(contentType)?.[1] ?? "utf-8";
  try {
    return new TextDecoder(charset).decode(bytes);
  } catch {
    return new TextDecoder().decode(bytes);
  }
}

type Transport = ReturnType<typeof McpWebhookTransport.make>;

/** @public Canonical Effect service construction. */
export const make = Effect.fn("WebPages.make")(function* (transport: Transport) {
  const client = yield* HttpClient.HttpClient;

  const fetchOnce = (url: URL) =>
    Effect.scoped(
      Effect.gen(function* () {
        yield* transport.check(url).pipe(
          Effect.tapError((error) =>
            Effect.logDebug("Web page request failed", {
              errorType: error instanceof Error ? error.name : typeof error,
            }),
          ),
          Effect.mapError(
            () => new WebPageError({ reason: "not-public", detail: `${url.hostname} is private` }),
          ),
        );
        const response = yield* client
          .execute(
            HttpClientRequest.get(url).pipe(
              HttpClientRequest.setHeaders({ "user-agent": USER_AGENT, accept: "text/html" }),
            ),
          )
          .pipe(Effect.mapError(() => unreadable(`Could not reach ${url.hostname}.`)));
        const location = response.headers["location"];
        if (response.status >= 300 && response.status < 400 && location !== undefined) {
          return { _tag: "Redirect", to: new URL(location, url) } as const;
        }
        if (response.status < 200 || response.status >= 300) {
          return yield* unreadable(`${url.hostname} answered ${response.status}.`);
        }
        const contentType = response.headers["content-type"] ?? "";
        if (!/\b(?:text\/html|application\/xhtml\+xml)\b/iu.test(contentType)) {
          return { _tag: "Page", html: null } as const;
        }
        let bytes = 0;
        const chunks = yield* response.stream.pipe(
          Stream.takeWhile((chunk) => {
            const before = bytes;
            bytes += chunk.byteLength;
            return before < MAX_HTML_BYTES;
          }),
          Stream.runCollect,
          Effect.mapError(() => unreadable(`Could not read ${url.hostname}.`)),
        );
        const body = new Uint8Array(Math.min(bytes, MAX_HTML_BYTES + 65_536));
        let offset = 0;
        for (const chunk of chunks) {
          const take = chunk.subarray(0, body.length - offset);
          body.set(take, offset);
          offset += take.length;
        }
        return { _tag: "Page", html: decodeHtml(body.subarray(0, offset), contentType) } as const;
      }),
    );

  const get = Effect.fn("WebPages.get")(
    function* (input: WebPageGetInput) {
      if (!URL.canParse(input.url)) return yield* unreadable("Not a link.");
      let url = new URL(input.url);
      for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
        if ((url.protocol !== "https:" && url.protocol !== "http:") || url.username !== "") {
          return yield* unreadable("Only plain http and https links can be read.");
        }
        const result = yield* fetchOnce(url);
        if (result._tag === "Redirect") {
          url = result.to;
          continue;
        }
        const page =
          result.html === null
            ? { title: fallbackWebPageTitle(url), description: null, siteName: null }
            : parseWebPageHead(result.html, url);
        // The chip keeps the link the user pasted, not where it redirected.
        return { ...page, url: input.url };
      }
      return yield* unreadable("Too many redirects.");
    },
    (effect) =>
      effect.pipe(
        Effect.timeoutOrElse({
          duration: TIMEOUT,
          orElse: () => Effect.fail(unreadable("The page took too long to answer.")),
        }),
      ),
  );

  return WebPages.of({ get });
});

/**
 * The same guard webhooks use: public addresses only, checked again as each socket connects.
 * `allowedHosts` lets tests reach a local server.
 */
export const layerAllowing = (allowedHosts: ReadonlyArray<string>) => {
  const transport = McpWebhookTransport.make(allowedHosts);
  return Layer.effect(WebPages, make(transport)).pipe(Layer.provide(transport.layerClient));
};

export const layer = layerAllowing([]);
