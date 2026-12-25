import {
  parseComposerObjectLink,
  parsePastedComposerObjectLink,
} from "@t3tools/source-control-definitions/composerObjectLinks";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { type GranolaNoteContext } from "@t3tools/contracts/granola";
import { type NotionPageContext } from "@t3tools/contracts/notion";
import { type SlackThreadContext } from "@t3tools/contracts/slack";
import { WebPageError } from "@t3tools/contracts/webPage";
import * as Cause from "effect/Cause";
import { useLayoutEffect } from "react";
import { render } from "../../../test/render";
import { describe, expect, it, vi } from "vite-plus/test";

const mocks = vi.hoisted(() => ({
  slackEnabled: true,
  notionEnabled: true,
  granolaEnabled: true,
  getSlackThread: vi.fn(),
  getSlackFileImage: vi.fn(),
  getSlackResource: vi.fn(),
  addImages: vi.fn(),
  getNotionPage: vi.fn(),
  getGranolaNote: vi.fn(),
  getWebPage: vi.fn(),
  getPullRequest: vi.fn(),
  getPullRequestActivity: vi.fn(),
  getFreshPullRequestActivity: vi.fn(),
  pullRequestTarget: null as unknown,
  upsert: vi.fn(),
  toast: vi.fn(),
}));

vi.mock("~/hooks/useSettings", () => ({
  useEnvironmentSettings: (
    _environmentId: unknown,
    select: (settings: {
      enableSlackIntegration: boolean;
      enableNotionIntegration: boolean;
      enableGranolaIntegration: boolean;
    }) => boolean,
  ) =>
    select({
      enableSlackIntegration: mocks.slackEnabled,
      enableNotionIntegration: mocks.notionEnabled,
      enableGranolaIntegration: mocks.granolaEnabled,
    }),
}));
vi.mock("@effect/atom-react", () => ({ useAtomValue: () => null }));
vi.mock("~/state/entities", () => ({ useProjects: () => [] }));
vi.mock("~/state/server", () => ({ serverEnvironment: { configValueAtom: () => null } }));
vi.mock("~/state/slack", () => ({
  slackEnvironment: {
    getThread: "slack",
    getFileImage: "slack-file-image",
    getResource: "slack-resource",
  },
}));
vi.mock("~/state/discord", () => ({ discordEnvironment: { getThread: "discord" } }));
vi.mock("~/state/linear", () => ({ linearEnvironment: { getIssue: "linear" } }));
vi.mock("~/state/githubIssues", () => ({ githubIssueEnvironment: { getIssue: "github" } }));
vi.mock("~/state/google", () => ({ googleEnvironment: { getFile: "google" } }));
vi.mock("~/state/notion", () => ({ notionEnvironment: { getPage: "notion" } }));
vi.mock("~/state/granola", () => ({ granolaEnvironment: { getNote: "granola" } }));
vi.mock("~/state/devinReview", () => ({ devinReviewEnvironment: { getReview: "devinReview" } }));
vi.mock("~/state/webPage", () => ({ webPageEnvironment: { getPage: "webPage" } }));
vi.mock("~/state/pullRequests", () => ({
  pullRequestEnvironment: { detail: "detail", activity: "activity" },
}));
vi.mock("~/state/use-atom-command", () => ({
  useAtomCommand: (command: string) =>
    command === "slack"
      ? mocks.getSlackThread
      : command === "slack-file-image"
        ? mocks.getSlackFileImage
        : command === "slack-resource"
          ? mocks.getSlackResource
          : command === "notion"
            ? mocks.getNotionPage
            : command === "granola"
              ? mocks.getGranolaNote
              : command === "webPage"
                ? mocks.getWebPage
                : vi.fn(),
}));
vi.mock("~/state/use-atom-query-runner", () => ({
  useAtomQueryRunner: (family: string, options?: { readonly refresh?: boolean }) =>
    family === "detail"
      ? mocks.getPullRequest
      : family !== "activity"
        ? vi.fn()
        : options?.refresh === true
          ? mocks.getFreshPullRequestActivity
          : mocks.getPullRequestActivity,
}));
vi.mock("~/issueContextStore", () => ({
  useIssueContextStore: { getState: () => ({ upsert: mocks.upsert }) },
}));
vi.mock("~/repositoryContextStore", () => ({
  useRepositoryContextStore: { getState: () => ({ upsert: mocks.upsert }) },
}));
vi.mock("~/composerDraftStore", () => ({
  useComposerDraftStore: { getState: () => ({ addImages: mocks.addImages }) },
}));
vi.mock("~/lib/utils", () => ({ randomUUID: () => "id" }));
vi.mock("~/lib/openPullRequestLink", () => ({
  resolvePullRequestPreviewTarget: () => mocks.pullRequestTarget,
}));
vi.mock("../ui/toast", () => ({ toastManager: { add: mocks.toast } }));

import { useResolveComposerObjectLink } from "./useResolveComposerObjectLink";

const threadRef = {
  environmentId: EnvironmentId.make("test-environment"),
  threadId: ThreadId.make("test-thread"),
};
const url = "https://acme.slack.com/archives/C04ABCD12/p1727779620000100";
const link = parseComposerObjectLink(url)!;
const thread: SlackThreadContext = {
  teamId: "T1",
  channelId: "C04ABCD12",
  channelLabel: "#general",
  ts: "1727779620.000100",
  threadTs: null,
  url,
  authorName: "Alice",
  title: "A message",
  replyCount: 0,
  scope: "thread",
  markdown: "Alice: A message",
  messages: [],
};

const notionUrl =
  "https://app.notion.com/p/acme/Methodology-28599cd1efb78275839b01b59665ef86?source=copy_link";
const notionLink = parseComposerObjectLink(notionUrl)!;
const notionPage: NotionPageContext = {
  id: "28599cd1-efb7-8275-839b-01b59665ef86",
  title: "Methodology",
  url: notionUrl,
  updatedAt: "2026-10-06T00:00:00.000Z",
  markdown: "# Methodology",
};

const granolaUrl = "https://notes.granola.ai/d/abd3f11c-e46a-4467-bfff-9a06519ef066";
const granolaLink = parseComposerObjectLink(granolaUrl)!;
const granolaNote: GranolaNoteContext = {
  id: "abd3f11c-e46a-4467-bfff-9a06519ef066",
  title: "Weekly sync",
  url: granolaUrl,
  meetingAt: "2026-10-12T09:30:00.000+01:00",
  participants: ["Ada", "Grace"],
  creator: "Ada",
  markdown: "# Weekly sync",
};

type Resolver = ReturnType<typeof useResolveComposerObjectLink>;
const resolvedChip = (result: Awaited<ReturnType<Resolver>>) =>
  typeof result === "string" ? null : result;

function setup() {
  vi.clearAllMocks();
  mocks.slackEnabled = true;
  mocks.notionEnabled = true;
  mocks.granolaEnabled = true;
  mocks.pullRequestTarget = null;
  mocks.getGranolaNote.mockResolvedValue({ _tag: "Success", value: granolaNote });
  mocks.getNotionPage.mockResolvedValue({ _tag: "Success", value: notionPage });
  mocks.getSlackThread.mockResolvedValue({ _tag: "Success", value: thread });
  let current: Resolver;
  function Probe() {
    const resolve = useResolveComposerObjectLink({ threadRef, draftTarget: threadRef });
    useLayoutEffect(() => {
      current = resolve;
    });
    return null;
  }
  return { Probe, resolveLink: (...args: Parameters<Resolver>) => current(...args) };
}

describe("Web page attachments", () => {
  const pageUrl = "https://effect.website/docs";
  const pageLink = parsePastedComposerObjectLink(pageUrl)!;

  it("attaches a public page's title and description", async () => {
    const { Probe, resolveLink } = setup();
    await using _screen = await render(<Probe />);
    mocks.getWebPage.mockResolvedValue({
      _tag: "Success",
      value: { url: pageUrl, title: "Effect docs", description: "Learn Effect.", siteName: null },
    });

    const attached = resolvedChip(await resolveLink(pageLink));
    expect(attached?.reference).toMatchObject({ kind: "web-page", label: "Effect docs" });
    attached!.commit();
    expect(mocks.upsert).toHaveBeenCalledWith(
      threadRef.threadId,
      expect.objectContaining({ kind: "web-page", url: pageUrl, description: "Learn Effect." }),
    );
  });

  it("keeps a page the server will not fetch as text, and one it could not read as a broken chip", async () => {
    const { Probe, resolveLink } = setup();
    await using _screen = await render(<Probe />);
    mocks.getWebPage.mockResolvedValue({
      _tag: "Failure",
      cause: Cause.fail(new WebPageError({ reason: "not-public", detail: "private" })),
    });
    expect(await resolveLink(pageLink)).toBe("skipped");

    mocks.getWebPage.mockResolvedValue({
      _tag: "Failure",
      cause: Cause.fail(new WebPageError({ reason: "unreadable", detail: "404" })),
    });
    expect(await resolveLink(pageLink)).toBe("unreadable");
    expect(mocks.upsert).not.toHaveBeenCalled();
    expect(mocks.toast).not.toHaveBeenCalled();
  });
});

describe("Slack link attachments", () => {
  it("keeps repeated links as text without requesting Slack or showing setup prompts when disabled", async () => {
    const { Probe, resolveLink } = setup();
    await using screen = await render(<Probe />);
    mocks.slackEnabled = false;
    await screen.rerender(<Probe />);

    expect(await resolveLink(link)).toBe("skipped");
    expect(await resolveLink(link)).toBe("skipped");
    expect(mocks.getSlackThread).not.toHaveBeenCalled();
    expect(mocks.toast).not.toHaveBeenCalled();
    expect(mocks.upsert).not.toHaveBeenCalled();
  });

  it("can attach a Slack thread after re-enabling without reconnecting", async () => {
    const { Probe, resolveLink } = setup();
    await using screen = await render(<Probe />);
    mocks.slackEnabled = false;
    await screen.rerender(<Probe />);
    expect(await resolveLink(link)).toBe("skipped");

    mocks.slackEnabled = true;
    await screen.rerender(<Probe />);
    const attached = resolvedChip(await resolveLink(link));
    expect(attached?.reference.kind).toBe("slack-thread");
    expect(mocks.getSlackThread).toHaveBeenCalledWith({
      environmentId: threadRef.environmentId,
      input: { channelId: thread.channelId, ts: thread.ts, url, scope: "thread" },
    });
    attached!.commit();
    expect(mocks.upsert).toHaveBeenCalledWith(
      threadRef.threadId,
      expect.objectContaining({ kind: "slack-thread", markdown: thread.markdown }),
    );
  });

  it("reports a Slack thread it tried and could not read", async () => {
    const { Probe, resolveLink } = setup();
    await using _screen = await render(<Probe />);
    mocks.getSlackThread.mockResolvedValue({
      _tag: "Failure",
      cause: Cause.fail(new Error("nope")),
    });

    expect(await resolveLink(link)).toBe("unreadable");
    expect(mocks.upsert).not.toHaveBeenCalled();
  });

  it("attaches a Slack image file as an image, and any other file as a file chip", async () => {
    const { Probe, resolveLink } = setup();
    await using _screen = await render(<Probe />);
    const fileLink = parseComposerObjectLink(
      "https://acme.slack.com/files/U06F5V4996F/F0CH21MFYF5/image.png",
    )!;
    mocks.getSlackFileImage.mockResolvedValue({
      _tag: "Success",
      value: { name: "image.png", mimeType: "image/png", bytes: new Uint8Array([1, 2, 3]) },
    });
    const image = resolvedChip(await resolveLink(fileLink));
    expect(image?.reference).toEqual({ kind: "image", contextId: "image_id", label: "image.png" });
    image!.commit();
    expect(mocks.addImages).toHaveBeenCalledWith(threadRef, [
      expect.objectContaining({ id: "id", name: "image.png", mimeType: "image/png", sizeBytes: 3 }),
    ]);
    expect(mocks.getSlackResource).not.toHaveBeenCalled();

    mocks.getSlackFileImage.mockResolvedValue({ _tag: "Success", value: null });
    mocks.getSlackResource.mockResolvedValue({
      _tag: "Success",
      value: {
        teamId: "T1",
        resourceType: "file",
        id: "F0CH21MFYF5",
        title: "spec.pdf",
        url: fileLink.url,
        markdown: "# Slack file: spec.pdf",
      },
    });
    expect(resolvedChip(await resolveLink(fileLink))?.reference.kind).toBe("slack-resource");
  });

  it("continues resolving other links when Slack is disabled", async () => {
    const { Probe, resolveLink } = setup();
    await using screen = await render(<Probe />);
    mocks.slackEnabled = false;
    await screen.rerender(<Probe />);
    const repository = parseComposerObjectLink("https://github.com/acme/project")!;
    const attached = resolvedChip(await resolveLink(repository));
    expect(attached?.reference.kind).toBe("repository");
    expect(mocks.getSlackThread).not.toHaveBeenCalled();
  });
});

describe("Notion link attachments", () => {
  it("attaches a pasted app.notion.com page link", async () => {
    const { Probe, resolveLink } = setup();
    await using _screen = await render(<Probe />);
    const attached = resolvedChip(await resolveLink(notionLink));
    expect(attached?.reference.kind).toBe("notion-page");
    expect(mocks.getNotionPage).toHaveBeenCalledWith({
      environmentId: threadRef.environmentId,
      input: { id: notionUrl },
    });
  });

  it("keeps links as text without requesting Notion or showing setup prompts when disabled", async () => {
    const { Probe, resolveLink } = setup();
    await using screen = await render(<Probe />);
    mocks.notionEnabled = false;
    await screen.rerender(<Probe />);

    expect(await resolveLink(notionLink)).toBe("skipped");
    expect(mocks.getNotionPage).not.toHaveBeenCalled();
    expect(mocks.toast).not.toHaveBeenCalled();
  });
});

describe("Granola link attachments", () => {
  it("attaches a pasted Granola note link", async () => {
    const { Probe, resolveLink } = setup();
    await using _screen = await render(<Probe />);
    const attached = resolvedChip(await resolveLink(granolaLink));
    expect(attached?.reference).toEqual({
      kind: "granola-note",
      contextId: `granola-note_${granolaNote.id}`,
      label: "Weekly sync",
    });
    expect(mocks.getGranolaNote).toHaveBeenCalledWith({
      environmentId: threadRef.environmentId,
      input: { id: granolaNote.id },
    });
    attached!.commit();
    expect(mocks.upsert).toHaveBeenCalledWith(
      threadRef.threadId,
      expect.objectContaining({ kind: "granola-note", markdown: granolaNote.markdown }),
    );
  });

  it("keeps links as text without requesting Granola when disabled", async () => {
    const { Probe, resolveLink } = setup();
    await using screen = await render(<Probe />);
    mocks.granolaEnabled = false;
    await screen.rerender(<Probe />);

    expect(await resolveLink(granolaLink)).toBe("skipped");
    expect(mocks.getGranolaNote).not.toHaveBeenCalled();
    expect(mocks.toast).not.toHaveBeenCalled();
  });
});

describe("pull request comment links", () => {
  const pullRequest = {
    number: 42,
    title: "Add the pull requests page",
    url: "https://github.com/pingdotgg/t3code/pull/42",
    headBranch: "feat/page",
    baseBranch: "main",
    state: "open",
    isDraft: false,
  };
  const commentUrl = `${pullRequest.url}/changes#r201`;
  const target = {
    environmentId: threadRef.environmentId,
    input: { projectId: "p1", repository: "pingdotgg/t3code", number: 42 },
  };
  const activity = (withComment: boolean) => ({
    _tag: "Success",
    value: {
      comments: [],
      reviewThreads: [
        {
          id: "t1",
          path: "apps/web/src/page.tsx",
          line: 12,
          side: "right",
          isResolved: false,
          isOutdated: false,
          comments: withComment
            ? [
                {
                  id: "RC_1",
                  author: { login: "theo", name: null, avatarUrl: null },
                  body: "rename the helper",
                  createdAt: "2026-07-02T00:00:00Z",
                  url: `${pullRequest.url}#discussion_r201`,
                },
              ]
            : [],
        },
      ],
    },
  });

  it("asks the host again for a comment newer than the shared read", async () => {
    const { Probe, resolveLink } = setup();
    mocks.pullRequestTarget = target;
    mocks.getPullRequest.mockResolvedValue({ _tag: "Success", value: pullRequest });
    await using _screen = await render(<Probe />);
    mocks.getPullRequestActivity.mockResolvedValue(activity(false));
    mocks.getFreshPullRequestActivity.mockResolvedValue(activity(true));

    const attached = resolvedChip(await resolveLink(parseComposerObjectLink(commentUrl)!));

    expect(mocks.getFreshPullRequestActivity).toHaveBeenCalledWith({
      ...target,
      input: { ...target.input, allowStale: false },
    });
    expect(attached?.reference.label).toBe("#42 page.tsx L12");
  });

  it("keeps a link to a comment the host does not have as text", async () => {
    const { Probe, resolveLink } = setup();
    mocks.pullRequestTarget = target;
    mocks.getPullRequest.mockResolvedValue({ _tag: "Success", value: pullRequest });
    await using _screen = await render(<Probe />);
    mocks.getPullRequestActivity.mockResolvedValue(activity(false));
    mocks.getFreshPullRequestActivity.mockResolvedValue(activity(false));

    expect(await resolveLink(parseComposerObjectLink(commentUrl)!)).toBe("unreadable");
  });
});
