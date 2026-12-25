import type {
  ComposerContextId,
  DevinReviewContextRecord,
  DiscordThreadContextRecord,
  GitHubIssueContextRecord,
  GitHubRefContextRecord,
  GranolaNoteContextRecord,
  LinearIssueContextRecord,
  LinearObjectContextRecord,
  ModelContextOption,
  ModelContextRecord,
  NotionPageContextRecord,
  GoogleFileContextRecord,
  PromptLinkContextRecord,
  RepositoryContextRecord,
  SlackResourceContextRecord,
  SlackThreadContextRecord,
  UnreadLinkContextRecord,
  WebPageContextRecord,
} from "@t3tools/contracts/composerContext";
import type { DevinReviewContext } from "@t3tools/contracts/devinReview";
import type { DiscordThreadContext } from "@t3tools/contracts/discord";
import type { GitHubIssueContext } from "@t3tools/contracts/githubIssues";
import type { GitHubRefContext } from "@t3tools/contracts/githubRefs";
import type { GranolaNoteContext } from "@t3tools/contracts/granola";
import type { LinearIssueContext, LinearObjectContext } from "@t3tools/contracts/linear";
import type { NotionPageContext } from "@t3tools/contracts/notion";
import type { GoogleFileContext } from "@t3tools/contracts/google";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { SlackResourceContext, SlackThreadContext } from "@t3tools/contracts/slack";
import type { WebPageContext } from "@t3tools/contracts/webPage";

import {
  sanitizeComposerContextLabel,
  toKindScopedComposerContextId,
} from "@t3tools/shared/composerContextReferences";
import { type ComposerObjectLink, composerObjectLinkChipLabel } from "./composerObjectLinks.ts";

/**
 * Chip records for integration objects, from the snapshot the server read. Shared so the
 * composer and agents attaching over MCP make the same record, with the same stable ids: the
 * same object attached twice in one message points both chips at one payload.
 */

export function linearIssueContextRecord(issue: LinearIssueContext): LinearIssueContextRecord {
  return {
    version: 1,
    kind: "linear-issue",
    // Linear issue ids are UUIDs, which already fit the context id pattern.
    contextId: `linear-issue_${issue.id}` as ComposerContextId,
    label: sanitizeComposerContextLabel(issue.identifier, "linear-issue"),
    issueId: issue.id,
    identifier: issue.identifier,
    title: issue.title.slice(0, 2_048),
    url: issue.url,
    stateName: issue.stateName,
    markdown: issue.markdown,
  };
}

export function linearObjectContextRecord(object: LinearObjectContext): LinearObjectContextRecord {
  return {
    version: 1,
    kind: "linear-object",
    // Linear ids are UUIDs, which already fit the context id pattern.
    contextId: `linear-object_${object.id}` as ComposerContextId,
    label: sanitizeComposerContextLabel(object.title, "linear-object"),
    objectType: object.objectType,
    objectId: object.id,
    title: object.title.slice(0, 2_048),
    url: object.url.slice(0, 2_048),
    status: object.status?.slice(0, 2_048) ?? null,
    markdown: object.markdown,
  };
}

/** `#123`, the label an issue's chip and list rows show. */
export function gitHubIssueLabel(issue: { readonly number: number }): string {
  return `#${issue.number}`;
}

export function gitHubIssueContextRecord(issue: GitHubIssueContext): GitHubIssueContextRecord {
  const repository = issue.repository.toLowerCase().replace(/[^a-z0-9_-]+/g, "-");
  return {
    version: 1,
    kind: "github-issue",
    contextId: `github-issue_${repository}_${issue.number}`.slice(0, 128) as ComposerContextId,
    label: sanitizeComposerContextLabel(gitHubIssueLabel(issue), "github-issue"),
    repository: issue.repository,
    number: issue.number,
    title: issue.title.slice(0, 2_048),
    url: issue.url,
    state: issue.state,
    markdown: issue.markdown,
  };
}

/**
 * `repo@v1.2.0`, `repo@main`, or `repo@abc1234`: the label a ref's chip shows. An Actions run or
 * job has no ref name worth reading, so it shows its workflow: `repo: ci / test`. A file shows its
 * name and linked lines: `repo: retry.ts:6-9`.
 */
function gitHubRefLabel(ref: GitHubRefContext): string {
  const name = ref.repository.split("/").at(-1) ?? ref.repository;
  if (ref.refType === "workflow-run" || ref.refType === "workflow-job") {
    return `${name}: ${ref.title}`;
  }
  if (ref.refType === "file") return `${name}: ${ref.title.split("/").at(-1) ?? ref.title}`;
  return `${name}@${ref.refType === "commit" ? ref.ref.slice(0, 7) : ref.ref}`;
}

export function gitHubRefContextRecord(ref: GitHubRefContext): GitHubRefContextRecord {
  // A file's ref is the commit or branch it was read at; its title tells the files apart.
  const name = ref.refType === "file" ? `${ref.ref}_${ref.title}` : ref.ref;
  const id = `${ref.repository}_${ref.refType}_${name}`.toLowerCase();
  return {
    version: 1,
    kind: "github-ref",
    contextId: toKindScopedComposerContextId("github-ref", id),
    label: sanitizeComposerContextLabel(gitHubRefLabel(ref), "github-ref"),
    repository: ref.repository,
    refType: ref.refType,
    ref: ref.ref.slice(0, 255),
    title: ref.title.slice(0, 2_048),
    url: ref.url.slice(0, 2_048),
    sha: ref.sha,
    markdown: ref.markdown,
  };
}

export function slackThreadContextRecord(thread: SlackThreadContext): SlackThreadContextRecord {
  const id = `${thread.teamId}_${thread.channelId}_${thread.ts.replace(".", "-")}`;
  return {
    version: 1,
    kind: "slack-thread",
    contextId: `slack-${thread.scope}_${id}`.slice(0, 128) as ComposerContextId,
    label: sanitizeComposerContextLabel(
      thread.scope === "channel"
        ? thread.channelLabel
        : `${thread.channelLabel} · ${thread.authorName}`,
      "slack-thread",
    ),
    teamId: thread.teamId,
    channelId: thread.channelId,
    channelLabel: thread.channelLabel.slice(0, 2_048),
    ts: thread.ts,
    threadTs: thread.threadTs,
    url: thread.url,
    authorName: thread.authorName.slice(0, 2_048),
    title: thread.title.slice(0, 2_048),
    replyCount: thread.replyCount,
    scope: thread.scope,
    markdown: thread.markdown,
    messages: thread.messages,
  };
}

export function discordThreadContextRecord(
  thread: DiscordThreadContext,
): DiscordThreadContextRecord {
  return {
    version: 1,
    kind: "discord-thread",
    contextId:
      `discord-${thread.scope}_${thread.guildId}_${thread.channelId}_${thread.messageId}`.slice(
        0,
        128,
      ) as ComposerContextId,
    label: sanitizeComposerContextLabel(
      `${thread.channelLabel} · ${thread.authorName}`,
      "discord-thread",
    ),
    guildId: thread.guildId,
    channelId: thread.channelId,
    channelLabel: thread.channelLabel.slice(0, 2_048),
    messageId: thread.messageId,
    threadId: thread.threadId,
    url: thread.url,
    authorName: thread.authorName.slice(0, 2_048),
    title: thread.title.slice(0, 2_048),
    replyCount: thread.replyCount,
    scope: thread.scope,
    markdown: thread.markdown,
    messages: thread.messages,
  };
}

export function notionPageContextRecord(page: NotionPageContext): NotionPageContextRecord {
  return {
    version: 1,
    kind: "notion-page",
    contextId:
      `notion-page_${page.id}${page.block ? `_${page.block.id}` : ""}${page.discussion ? `_${page.discussion.id}` : ""}` as ComposerContextId,
    label: sanitizeComposerContextLabel(page.title, "notion-page"),
    pageId: page.id,
    title: page.title.slice(0, 2048),
    url: page.url.slice(0, 2048),
    markdown: page.markdown,
    ...(page.block ? { block: page.block } : {}),
    ...(page.discussion ? { discussion: page.discussion } : {}),
  };
}

export function googleFileContextRecord(page: GoogleFileContext): GoogleFileContextRecord {
  return {
    version: 1,
    kind: "google-file",
    contextId: `google-file_${page.id.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 80)}_${Array.from(
      page.url,
    )
      .reduce((hash, char) => Math.imul(hash ^ char.charCodeAt(0), 16777619) >>> 0, 2166136261)
      .toString(16)}` as ComposerContextId,
    label: sanitizeComposerContextLabel(
      `${page.title}${page.location ? ` · ${page.location}` : ""}`,
      "google-file",
    ),
    fileType: page.fileType,
    ...(page.location ? { location: page.location } : {}),
    ...(page.grid ? { grid: page.grid } : {}),
    fileId: page.id,
    title: page.title.slice(0, 2048),
    url: page.url.slice(0, 2048),
    markdown: page.markdown,
  };
}

export function granolaNoteContextRecord(note: GranolaNoteContext): GranolaNoteContextRecord {
  return {
    version: 1,
    kind: "granola-note",
    // Meeting UUIDs and `not_` ids both fit the context id pattern.
    contextId: `granola-note_${note.id}` as ComposerContextId,
    label: sanitizeComposerContextLabel(note.title, "granola-note"),
    noteId: note.id,
    title: note.title.slice(0, 2048),
    url: note.url.slice(0, 2048),
    meetingAt: note.meetingAt?.slice(0, 2048) ?? null,
    participants: note.participants.join(", ").slice(0, 2048),
    markdown: note.markdown,
  };
}

export function devinReviewContextRecord(review: DevinReviewContext): DevinReviewContextRecord {
  const repository = review.repository.toLowerCase().replace(/[^a-z0-9_-]+/g, "-");
  return {
    version: 1,
    kind: "devin-review",
    contextId: `devin-review_${repository}_${review.number}`.slice(0, 128) as ComposerContextId,
    label: sanitizeComposerContextLabel(
      `Devin Review · ${review.repository}#${review.number}`,
      "devin-review",
    ),
    repository: review.repository,
    number: review.number,
    title: review.title.slice(0, 2_048),
    url: review.reviewUrl.slice(0, 2_048),
    pullRequestUrl: review.pullRequestUrl.slice(0, 2_048),
    status: review.status,
    openFindingCount: review.openFindingCount,
    markdown: review.markdown,
  };
}

export function slackResourceContextRecord(
  resource: SlackResourceContext,
): SlackResourceContextRecord {
  return {
    version: 1,
    kind: "slack-resource",
    contextId: `slack-${resource.resourceType}_${resource.teamId}_${resource.id}`.slice(
      0,
      128,
    ) as ComposerContextId,
    label: sanitizeComposerContextLabel(resource.title, "slack-resource"),
    teamId: resource.teamId,
    resourceType: resource.resourceType,
    resourceId: resource.id,
    title: resource.title.slice(0, 2048),
    url: resource.url.slice(0, 2048),
    markdown: resource.markdown,
  };
}

/** The chip record for one repository to clone into the workspace's context folder. */
export function repositoryContextRecord(input: {
  readonly nameWithOwner: string;
  readonly remoteUrl: string;
}): RepositoryContextRecord {
  const nameWithOwner = input.nameWithOwner.trim().slice(0, 255);
  const slug = nameWithOwner
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 100);
  const repositoryName = nameWithOwner.split("/").at(-1) ?? nameWithOwner;
  const directoryName = repositoryName.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^\.+$/, "repo");
  return {
    version: 1,
    kind: "repository",
    contextId: `repository_${slug || "repo"}` as ComposerContextId,
    label: nameWithOwner.slice(0, 200),
    nameWithOwner,
    remoteUrl: input.remoteUrl,
    directoryName: directoryName || "repo",
  };
}

// FNV-1a, so the same link pasted twice in one message shares one payload.
function urlDigest(url: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < url.length; index++) {
    hash ^= url.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

/** The chip record for a T3 Code prompt link, labelled with the start of its prompt. */
export function promptLinkContextRecord(link: {
  readonly url: string;
  readonly prompt: string | null;
  readonly target: string | null;
}): PromptLinkContextRecord {
  const firstLine = link.prompt
    ?.split("\n")
    .find((line) => line.trim().length > 0)
    ?.trim();
  const label =
    firstLine === undefined
      ? `T3 Code prompt${link.target === null ? "" : ` for ${link.target}`}`
      : firstLine.length > 60
        ? `${firstLine.slice(0, 59).trimEnd()}…`
        : firstLine;
  return {
    version: 1,
    kind: "prompt-link",
    contextId: `prompt-link_${urlDigest(link.url)}` as ComposerContextId,
    label: sanitizeComposerContextLabel(label, "prompt-link"),
    url: link.url,
    prompt: link.prompt,
    target: link.target?.slice(0, 2048) ?? null,
  };
}

/** A link the composer tried to attach and could not read: its chip says so, and keeps the link. */
/** Fork: a pasted web page. Keyed by its URL, so pasting it twice keeps one record. */
export function webPageContextRecord(page: WebPageContext): WebPageContextRecord {
  return {
    version: 1,
    kind: "web-page",
    contextId: toKindScopedComposerContextId("web-page", page.url),
    label: sanitizeComposerContextLabel(page.title, "web-page"),
    url: page.url.slice(0, 2_048),
    title: page.title.slice(0, 2_048),
    description: page.description?.slice(0, 2_048) ?? null,
    siteName: page.siteName?.slice(0, 2_048) ?? null,
  };
}

export function unreadLinkContextRecord(
  link: Pick<ComposerObjectLink, "kind" | "url">,
  reason: UnreadLinkContextRecord["reason"],
): UnreadLinkContextRecord {
  return {
    version: 1,
    kind: "unread-link",
    contextId: toKindScopedComposerContextId("unread-link", link.url),
    label: sanitizeComposerContextLabel(composerObjectLinkChipLabel(link), "unread-link"),
    url: link.url.slice(0, 2_048),
    linkKind: link.kind,
    reason,
  };
}

/** Fork: a model chip. `chipId` keeps each chip's record apart so one can be edited alone. */
export function modelContextRecord(input: {
  readonly chipId: string;
  readonly providerInstanceId: ProviderInstanceId;
  readonly driver: string;
  readonly instanceName: string;
  readonly model: string;
  readonly modelName: string;
  readonly options: ReadonlyArray<ModelContextOption>;
  readonly writtenAt: string;
}): ModelContextRecord {
  return {
    version: 1,
    kind: "model",
    contextId: toKindScopedComposerContextId("model", input.chipId),
    label: sanitizeComposerContextLabel(input.modelName, "model"),
    providerInstanceId: input.providerInstanceId,
    driver: input.driver.slice(0, 64),
    instanceName: input.instanceName.slice(0, 2_048),
    model: input.model.slice(0, 255),
    modelName: input.modelName.slice(0, 2_048),
    options: input.options.slice(0, 32),
    writtenAt: input.writtenAt,
  };
}
