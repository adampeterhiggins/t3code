import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { type NotionPageContext } from "@t3tools/contracts/notion";
import { type SlackThreadContext } from "@t3tools/contracts/slack";
import { parseComposerObjectLink } from "@t3tools/source-control-definitions/composerObjectLinks";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

const mocks = vi.hoisted(() => ({
  slackEnabled: true,
  slackReads: [] as unknown[],
  notionReads: [] as unknown[],
}));

const url = "https://acme.slack.com/archives/C04ABCD12/p1727779620000100";
const thread: SlackThreadContext = {
  teamId: "T1",
  channelId: "C04ABCD12",
  channelLabel: "#general",
  ts: "1727779620.000100",
  threadTs: null,
  url,
  authorName: "Alice",
  title: "Deploy is blocked",
  replyCount: 2,
  scope: "thread",
  markdown: "Alice: Deploy is blocked on the migration",
  messages: [
    {
      index: 0,
      authorName: "Alice",
      avatarUrl: null,
      postedAt: "2024-10-01T10:47:00.000Z",
      text: "Deploy is blocked on the migration",
      files: [],
      linked: false,
    },
  ],
};

const notionUrl =
  "https://app.notion.com/p/Design-914a8531daa84753aacdf01274df8ec5?d=42999cd1efb7806e9e19001c981d0639&c=42999cd1efb780219b5b001d8159697b#2e0043798baf4ca5931fba9b654e6fa1";
const notionPage: NotionPageContext = {
  id: "914a8531-daa8-4753-aacd-f01274df8ec5",
  url: notionUrl,
  updatedAt: "2026-12-01T00:00:00.000Z",
  title: "Design",
  markdown: "# Design",
  block: { id: "2e004379-8baf-4ca5-931f-ba9b654e6fa1", text: "Store questionnaires as JSONB" },
  discussion: {
    id: "42999cd1-efb7-806e-9e19-001c981d0639",
    comments: [{ author: "Ada", text: "Should this be a table instead?" }],
  },
};

vi.mock("~/hooks/useSettings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/hooks/useSettings")>()),
  useEnvironmentSettings: (
    _environmentId: unknown,
    select: (settings: Record<string, boolean>) => boolean,
  ) =>
    select({
      enableSlackIntegration: mocks.slackEnabled,
      enableDiscordIntegration: true,
      enableNotionIntegration: true,
      enableGranolaIntegration: true,
    }),
}));
vi.mock("~/state/slack", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/state/slack")>()),
  slackEnvironment: {
    thread: (args: unknown) => {
      mocks.slackReads.push(args);
      return "slack-thread";
    },
  },
}));
vi.mock("~/state/notion", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/state/notion")>()),
  notionEnvironment: {
    page: (args: unknown) => {
      mocks.notionReads.push(args);
      return "notion-page";
    },
  },
}));
vi.mock("~/state/query", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/state/query")>()),
  useEnvironmentQuery: (atom: unknown) => ({
    data: atom === "slack-thread" ? thread : atom === "notion-page" ? notionPage : null,
    error: null,
  }),
}));
vi.mock("~/browser/useOpenLink", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/browser/useOpenLink")>()),
  useLinkClickHandler: () => () => {},
}));

import { render } from "../../../test/render";
import { LinkedObjectLinkPreview, isPreviewableObjectLink } from "./LinkedObjectLinkPreview";

function renderLink(href = url, label = "the deploy thread") {
  const objectLink = parseComposerObjectLink(href);
  if (!isPreviewableObjectLink(objectLink)) throw new Error("expected a previewable link");
  mocks.slackReads = [];
  mocks.notionReads = [];
  return render(
    <div style={{ padding: 200 }}>
      <LinkedObjectLinkPreview
        link={<a href={href}>{label}</a>}
        objectLink={objectLink}
        environmentId={EnvironmentId.make("test-environment")}
        threadRef={null}
      />
    </div>,
  );
}

describe("LinkedObjectLinkPreview", () => {
  it("reads the Slack thread on hover and shows the card its chip would show", async () => {
    mocks.slackEnabled = true;
    await using _screen = await renderLink();
    expect(mocks.slackReads).toEqual([]);

    await userEvent.hover(page.getByRole("link", { name: "the deploy thread" }));

    await expect.element(page.getByText("Deploy is blocked on the migration")).toBeInTheDocument();
    await expect.element(page.getByRole("link", { name: "Open in Slack" })).toBeInTheDocument();
    expect(mocks.slackReads).toContainEqual(
      expect.objectContaining({
        input: expect.objectContaining({ channelId: "C04ABCD12", ts: "1727779620.000100" }),
      }),
    );
  });

  it("shows the link's URL without reading Slack when the integration is off", async () => {
    mocks.slackEnabled = false;
    await using _screen = await renderLink();

    await userEvent.hover(page.getByRole("link", { name: "the deploy thread" }));

    await expect.element(page.getByText(url, { exact: true })).toBeInTheDocument();
    expect(mocks.slackReads).toEqual([]);
  });

  it("shows the block and comment thread a Notion comment link points at", async () => {
    await using _screen = await renderLink(notionUrl, "the comment");

    await userEvent.hover(page.getByRole("link", { name: "the comment" }));

    await expect.element(page.getByText("Store questionnaires as JSONB")).toBeInTheDocument();
    await expect.element(page.getByText("Should this be a table instead?")).toBeInTheDocument();
    expect(mocks.notionReads).toContainEqual(expect.objectContaining({ input: { id: notionUrl } }));
  });
});
