import * as Schema from "effect/Schema";
import { assert, it } from "@effect/vitest";
import { NOTION_PAGE_MARKDOWN_MAX_CHARS } from "@t3tools/contracts/notion";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as NotionApi from "./NotionApi.ts";
import { NotionAuth } from "./NotionAuth.ts";
const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const decodeSortBody = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      sorts: Schema.Array(Schema.Struct({ timestamp: Schema.String, direction: Schema.String })),
    }),
  ),
);
const decodeSearchBody = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({ filter: Schema.Struct({ property: Schema.String, value: Schema.String }) }),
  ),
);
const id = "914a8531-daa8-4753-aacd-f01274df8ec5";
const blockId = "2e004379-8baf-4ca5-931f-ba9b654e6fa1";
const discussionId = "42999cd1-efb7-806e-9e19-001c981d0639";
const page = {
  id,
  url: `https://notion.so/${id}`,
  last_edited_time: "2026-10-02T00:00:00.000Z",
  properties: {
    Name: { type: "title", title: [{ plain_text: "Design" }] },
    Status: { type: "status" },
  },
};
const databaseId = "b86b869f-6c83-40a8-9860-6fa4a21406b2";
const database = {
  object: "database",
  id: databaseId,
  url: `https://app.notion.com/p/${databaseId.replaceAll("-", "")}`,
  last_edited_time: "2026-08-20T13:56:48.573+00:00",
  title: [{ plain_text: "Runbook" }],
  description: [],
  data_sources: [{ id: "f2c64efa-0fc0-4c4a-9e9d-f85cc495fffa", name: "Runbook" }],
};
const row = {
  ...page,
  properties: {
    Process: { type: "title", title: [{ plain_text: "Rollback" }] },
    Status: { type: "status", status: { name: "Done" } },
    Owner: { type: "select", select: null },
    Tags: { type: "multi_select", multi_select: [{ name: "argo-cd" }, { name: "deployment" }] },
  },
};
function harness(
  options: {
    markdown?: string;
    truncated?: boolean;
    status?: number;
    rejectOldToken?: boolean;
  } = {},
) {
  const requests: Array<{ url: string; authorization: string | undefined; body: string | null }> =
    [];
  let refreshes = 0;
  const client = HttpClient.make((request) =>
    Effect.sync(() => {
      requests.push({
        url: request.url,
        authorization: request.headers.authorization,
        body:
          request.body._tag === "Uint8Array" ? new TextDecoder().decode(request.body.body) : null,
      });
      const status =
        options.rejectOldToken && request.headers.authorization === "Bearer old"
          ? 401
          : request.url.endsWith(`/pages/${databaseId}`)
            ? 400
            : (options.status ?? 200);
      const body = request.url.includes("/comments?")
        ? {
            results: [
              {
                discussion_id: discussionId,
                rich_text: [{ plain_text: "Should this be " }, { plain_text: "JSONB?" }],
                display_name: { type: "user", resolved_name: "Ada" },
              },
              {
                discussion_id: "00000000-0000-4000-8000-000000000000",
                rich_text: [{ plain_text: "Another thread" }],
                display_name: { type: "user", resolved_name: "Grace" },
              },
              {
                discussion_id: discussionId,
                rich_text: [{ plain_text: "Yes" }],
                display_name: { type: "integration", resolved_name: null },
              },
            ],
          }
        : request.url.includes("/databases/")
          ? database
          : request.url.endsWith("/query")
            ? { results: [row], has_more: true }
            : request.url.includes("/blocks/")
              ? {
                  object: "block",
                  id: blockId,
                  type: "heading_2",
                  heading_2: { rich_text: [{ plain_text: "Canary " }, { plain_text: "rollout" }] },
                }
              : request.url.endsWith("/search")
                ? { results: [page], has_more: true }
                : request.url.endsWith("/markdown")
                  ? {
                      markdown: options.markdown ?? "# Design\n\nNested content",
                      truncated: options.truncated ?? false,
                    }
                  : page;
      return HttpClientResponse.fromWeb(
        request,
        new Response(encodeJson(body), {
          status,
          headers: { "content-type": "application/json" },
        }),
      );
    }),
  );
  const layer = NotionApi.layer.pipe(
    Layer.provide(Layer.succeed(HttpClient.HttpClient, client)),
    Layer.provide(
      Layer.mock(NotionAuth)({
        accessToken: Effect.succeed("old"),
        refreshAccessToken: () =>
          Effect.sync(() => {
            refreshes++;
            return "new";
          }),
        markRevoked: Effect.void,
      }),
    ),
  );
  return { layer, requests, refreshes: () => refreshes };
}
it.effect("searches accessible pages by title and looks up pasted page links directly", () => {
  const h = harness();
  return Effect.gen(function* () {
    const api = yield* NotionApi.NotionApi;
    const found = yield* api.searchPages({ query: "Design" });
    assert.strictEqual(found.pages[0]?.title, "Design");
    assert.strictEqual(found.hasMore, true);
    assert.deepStrictEqual(decodeSearchBody(h.requests[0]?.body ?? "{}").filter, {
      property: "object",
      value: "page",
    });
    yield* api.searchPages({ query: page.url });
    assert.strictEqual(h.requests[1]?.url, `https://api.notion.com/v1/pages/${id}`);
  }).pipe(Effect.provide(h.layer));
});
it.effect("snapshots markdown, refreshes a rejected token and bounds incomplete pages", () => {
  const h = harness({
    markdown: "x".repeat(NOTION_PAGE_MARKDOWN_MAX_CHARS + 1),
    rejectOldToken: true,
  });
  return Effect.gen(function* () {
    const api = yield* NotionApi.NotionApi;
    const result = yield* api.getPage({ id });
    assert.strictEqual(result.markdown.length, NOTION_PAGE_MARKDOWN_MAX_CHARS);
    assert.include(result.markdown, "incomplete or truncated");
    assert.strictEqual(h.refreshes(), 2);
    assert.strictEqual(h.requests[1]?.authorization, "Bearer new");
  }).pipe(Effect.provide(h.layer));
});
it.effect("keeps the block a pasted link points at", () => {
  const h = harness();
  return Effect.gen(function* () {
    const api = yield* NotionApi.NotionApi;
    const result = yield* api.getPage({
      id: `https://app.notion.com/p/acme/Design-${id.replaceAll("-", "")}?source=copy_link#${blockId.replaceAll("-", "")}`,
    });
    assert.strictEqual(h.requests[2]?.url, `https://api.notion.com/v1/blocks/${blockId}`);
    assert.strictEqual(result.url, `${page.url}#${blockId.replaceAll("-", "")}`);
    assert.deepStrictEqual(result.block, { id: blockId, text: "Canary rollout" });
    assert.include(result.markdown, "Nested content");
  }).pipe(Effect.provide(h.layer));
});
it.effect("keeps the comment thread a pasted comment link points at", () => {
  const h = harness();
  return Effect.gen(function* () {
    const result = yield* (yield* NotionApi.NotionApi).getPage({
      id: `https://app.notion.com/p/Design-${id.replaceAll("-", "")}?d=${discussionId.replaceAll("-", "")}&c=42999cd1efb780219b5b001d8159697b&source=copy_link#${blockId.replaceAll("-", "")}`,
    });
    assert.strictEqual(
      h.requests[3]?.url,
      `https://api.notion.com/v1/comments?block_id=${blockId}&page_size=100`,
    );
    assert.deepStrictEqual(result.discussion, {
      id: discussionId,
      comments: [
        { author: "Ada", text: "Should this be JSONB?" },
        { author: "Someone", text: "Yes" },
      ],
    });
  }).pipe(Effect.provide(h.layer));
});
it.effect("marks incomplete Notion responses even below the snapshot size cap", () => {
  const h = harness({ truncated: true });
  return Effect.gen(function* () {
    const result = yield* (yield* NotionApi.NotionApi).getPage({ id });
    assert.include(result.markdown, "Nested content");
    assert.include(result.markdown, "incomplete or truncated");
  }).pipe(Effect.provide(h.layer));
});
it.effect.each([
  [404, "not-found"],
  [403, "not-found"],
  [429, "rate-limited"],
] as const)("reports HTTP %s without attaching empty content", ([status, reason]) => {
  const h = harness({ status });
  return Effect.gen(function* () {
    const failure = yield* (yield* NotionApi.NotionApi).getPage({ id }).pipe(Effect.flip);
    assert.strictEqual(failure.reason, reason);
  }).pipe(Effect.provide(h.layer));
});
it.effect("reads a pasted database link as its most recently edited rows", () => {
  const h = harness();
  return Effect.gen(function* () {
    const api = yield* NotionApi.NotionApi;
    const link = `https://app.notion.com/p/focaldata/${databaseId.replaceAll("-", "")}?v=20021920cab4415b94ddd20b288b006e&source=copy_link`;
    const result = yield* api.getPage({ id: link });
    assert.strictEqual(result.title, "Runbook");
    assert.strictEqual(result.url, database.url);
    assert.include(result.markdown, "The 1 most recently edited rows:");
    assert.include(
      result.markdown,
      `- [Rollback](${page.url}) · Status: Done · Tags: argo-cd, deployment`,
    );
    assert.deepStrictEqual(decodeSortBody(h.requests[2]?.body ?? "{}").sorts, [
      { timestamp: "last_edited_time", direction: "descending" },
    ]);
    assert.strictEqual((yield* api.getPageSummary({ id: link })).title, "Runbook");
    assert.strictEqual((yield* api.searchPages({ query: link })).pages[0]?.title, "Runbook");
  }).pipe(Effect.provide(h.layer));
});
