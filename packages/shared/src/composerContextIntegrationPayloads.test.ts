import { describe, expect, it } from "vite-plus/test";
import type { ComposerContextId } from "@t3tools/contracts/composerContext";
import { formatIntegrationContextPayload } from "./composerContextIntegrationPayloads.ts";

describe("formatIntegrationContextPayload", () => {
  it("gives a Notion comment link's thread to the provider", () => {
    expect(
      formatIntegrationContextPayload({
        version: 1,
        kind: "notion-page",
        contextId: "notion-page_x" as ComposerContextId,
        label: "Design",
        pageId: "x",
        title: "Design",
        url: "https://notion.so/x",
        markdown: "# Design",
        block: { id: "b", text: "Storage" },
        discussion: {
          id: "d",
          comments: [
            { author: "Ada", text: "Should this be JSONB?" },
            { author: "Grace", text: "Yes" },
          ],
        },
      }),
    ).toBe(
      [
        "notion page: Design",
        "url: https://notion.so/x",
        "linked block: Storage",
        "linked comment thread:",
        "  Ada: Should this be JSONB?",
        "  Grace: Yes",
        "# Design",
      ].join("\n"),
    );
  });
});
