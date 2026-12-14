import * as Schema from "effect/Schema";

import { SnapShotSource } from "./chatAttachment.ts";

import { AssistantCitation } from "./assistantCitations.ts";
import {
  EnvironmentId,
  ForwardCompatibleArray,
  GuestMessageId,
  GuestShareId,
  NonNegativeInt,
  PositiveInt,
  ThreadId,
  TrimmedNonEmptyString,
  TurnItemId,
} from "./baseSchemas.ts";
import { ChatThreadMessages } from "./chatThread.ts";
import { CheckoutAccess } from "./checkouts.ts";
import { ContextRepositoryDirectoryName, ContextRepositoryOutcome } from "./contextRepositories.ts";
import { GITHUB_ISSUE_MARKDOWN_MAX_CHARS } from "./githubIssues.ts";
import { GITHUB_REF_MARKDOWN_MAX_CHARS, GitHubRefType } from "./githubRefs.ts";
import { LINEAR_ISSUE_MARKDOWN_MAX_CHARS, LinearObjectType } from "./linear.ts";
import { ProviderInstanceId } from "./providerInstance.ts";
import { GRANOLA_NOTE_MARKDOWN_MAX_CHARS } from "./granola.ts";
import { DEVIN_REVIEW_MARKDOWN_MAX_CHARS, DevinReviewStatus } from "./devinReview.ts";
import {
  NOTION_PAGE_MARKDOWN_MAX_CHARS,
  NotionLinkedBlock,
  NotionLinkedDiscussion,
} from "./notion.ts";
import { GOOGLE_FILE_MARKDOWN_MAX_CHARS } from "./google.ts";
import {
  SLACK_RESOURCE_MARKDOWN_MAX_CHARS,
  SLACK_THREAD_MARKDOWN_MAX_CHARS,
  SlackResourceType,
  SlackSnapshotScope,
} from "./slack.ts";
import { DISCORD_THREAD_MARKDOWN_MAX_CHARS } from "./discord.ts";
import { INTEGRATION_CONTEXT_KINDS } from "./composerContextIntegrations.ts";
import { GUEST_MESSAGE_MAX_LENGTH, GUEST_NAME_MAX_LENGTH } from "./guestShare.ts";

/** Image and file records reference `ChatAttachment` ids, never bytes. */

export const COMPOSER_CONTEXT_KINDS = [
  "image",
  "file",
  "terminal",
  "element",
  "preview-annotation",
  "review-comment",
  "mention",
  "skill",
  "thread",
  ...INTEGRATION_CONTEXT_KINDS,
  "environment",
  "response",
] as const;
export type KnownComposerContextKind = (typeof COMPOSER_CONTEXT_KINDS)[number];

const CONTEXT_ID_MAX_CHARS = 128;
const CONTEXT_ID_PATTERN = /^[a-z0-9_-]+$/i;
const CONTEXT_KIND_PATTERN = /^[a-z][a-z0-9-]{0,39}$/;
const KNOWN_KIND_PATTERN = new RegExp(`^(?!(?:${COMPOSER_CONTEXT_KINDS.join("|")})$)`);

export const COMPOSER_CONTEXT_LABEL_MAX_CHARS = 200;
export const COMPOSER_CONTEXT_TERMINAL_TEXT_MAX_CHARS = 64_000;
/** Escape sequences make the styled copy longer than the text; producers drop it past this. */
export const COMPOSER_CONTEXT_TERMINAL_STYLED_TEXT_MAX_CHARS = 128_000;
const COMPOSER_CONTEXT_ELEMENT_HTML_MAX_CHARS = 8_000;
export const COMPOSER_CONTEXT_ELEMENT_STYLES_MAX_CHARS = 8_000;
export const COMPOSER_CONTEXT_REVIEW_TEXT_MAX_CHARS = 16_000;
export const COMPOSER_CONTEXT_REVIEW_DIFF_MAX_CHARS = 32_000;
export const COMPOSER_CONTEXT_PREVIEW_COMMENT_MAX_CHARS = 8_000;
export const COMPOSER_CONTEXT_PAGE_URL_MAX_CHARS = 2_048;
export const COMPOSER_CONTEXT_PAGE_TITLE_MAX_CHARS = 2_048;
export const COMPOSER_CONTEXT_SHORT_STRING_MAX_CHARS = 2_048;
export const COMPOSER_CONTEXT_TAG_NAME_MAX_CHARS = 255;
export const COMPOSER_CONTEXT_PREVIEW_ELEMENTS_MAX = 50;
export const COMPOSER_CONTEXT_PREVIEW_STYLE_CHANGES_MAX = 200;

export const ComposerContextId = TrimmedNonEmptyString.check(
  Schema.isMaxLength(CONTEXT_ID_MAX_CHARS),
  Schema.isPattern(CONTEXT_ID_PATTERN),
).pipe(Schema.brand("ComposerContextId"));
export type ComposerContextId = typeof ComposerContextId.Type;

export const ComposerContextReferenceId = TrimmedNonEmptyString.check(
  Schema.isMaxLength(CONTEXT_ID_MAX_CHARS),
  Schema.isPattern(CONTEXT_ID_PATTERN),
).pipe(Schema.brand("ComposerContextReferenceId"));
export type ComposerContextReferenceId = typeof ComposerContextReferenceId.Type;

export const ComposerContextKind = TrimmedNonEmptyString.check(
  Schema.isPattern(CONTEXT_KIND_PATTERN),
);
export type ComposerContextKind = typeof ComposerContextKind.Type;

// Duplicates the private ChatAttachmentId rules to avoid an orchestration.ts import cycle.
const ContextAttachmentId = TrimmedNonEmptyString.check(
  Schema.isMaxLength(CONTEXT_ID_MAX_CHARS),
  Schema.isPattern(CONTEXT_ID_PATTERN),
);
const ContextLabel = Schema.String.check(Schema.isMaxLength(COMPOSER_CONTEXT_LABEL_MAX_CHARS));
const BoundedString = (max: number) => Schema.String.check(Schema.isMaxLength(max));
const ShortString = BoundedString(COMPOSER_CONTEXT_SHORT_STRING_MAX_CHARS);
const NullableShortString = Schema.NullOr(ShortString);
const PageUrl = BoundedString(COMPOSER_CONTEXT_PAGE_URL_MAX_CHARS);
const PageTitle = Schema.NullOr(BoundedString(COMPOSER_CONTEXT_PAGE_TITLE_MAX_CHARS));

export const PullRequestContextMetadata = Schema.Struct({
  number: PositiveInt,
  title: ShortString,
  url: ShortString,
  headBranch: ShortString,
  baseBranch: ShortString,
  state: Schema.Literals(["open", "closed", "merged"]),
  isDraft: Schema.Boolean,
});
export type PullRequestContextMetadata = typeof PullRequestContextMetadata.Type;

const recordBase = {
  version: Schema.Literal(1),
  contextId: ComposerContextId,
  label: ContextLabel,
} as const;

const attachmentBinding = {
  attachmentId: ContextAttachmentId,
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(255)),
  mimeType: TrimmedNonEmptyString.check(Schema.isMaxLength(100)),
  sizeBytes: NonNegativeInt,
} as const;

export const ImageContextRecord = Schema.Struct({
  ...recordBase,
  kind: Schema.Literal("image"),
  ...attachmentBinding,
  source: Schema.optional(SnapShotSource),
});
export type ImageContextRecord = typeof ImageContextRecord.Type;

export const FileContextRecord = Schema.Struct({
  ...recordBase,
  kind: Schema.Literal("file"),
  ...attachmentBinding,
});
export type FileContextRecord = typeof FileContextRecord.Type;

export const TerminalContextRecord = Schema.Struct({
  ...recordBase,
  kind: Schema.Literal("terminal"),
  terminalId: TrimmedNonEmptyString.check(Schema.isMaxLength(255)),
  terminalLabel: TrimmedNonEmptyString.check(Schema.isMaxLength(255)),
  lineStart: NonNegativeInt,
  lineEnd: NonNegativeInt,
  text: BoundedString(COMPOSER_CONTEXT_TERMINAL_TEXT_MAX_CHARS),
  /** The same lines with their SGR colors and styles, for display only; agents get `text`. */
  styledText: Schema.optionalKey(BoundedString(COMPOSER_CONTEXT_TERMINAL_STYLED_TEXT_MAX_CHARS)),
}).check(Schema.makeFilter((record) => record.lineEnd >= record.lineStart));
export type TerminalContextRecord = typeof TerminalContextRecord.Type;

export const ElementContextSource = Schema.Struct({
  functionName: NullableShortString,
  fileName: NullableShortString,
  lineNumber: Schema.NullOr(NonNegativeInt),
  columnNumber: Schema.NullOr(NonNegativeInt),
});
export type ElementContextSource = typeof ElementContextSource.Type;

export const ElementContextDetails = Schema.Struct({
  pageUrl: PageUrl,
  pageTitle: PageTitle,
  tagName: TrimmedNonEmptyString.check(Schema.isMaxLength(COMPOSER_CONTEXT_TAG_NAME_MAX_CHARS)),
  selector: NullableShortString,
  htmlPreview: BoundedString(COMPOSER_CONTEXT_ELEMENT_HTML_MAX_CHARS),
  componentName: NullableShortString,
  source: Schema.NullOr(ElementContextSource),
  styles: BoundedString(COMPOSER_CONTEXT_ELEMENT_STYLES_MAX_CHARS),
});
export type ElementContextDetails = typeof ElementContextDetails.Type;

export const ElementContextRecord = Schema.Struct({
  ...recordBase,
  kind: Schema.Literal("element"),
  ...ElementContextDetails.fields,
});
export type ElementContextRecord = typeof ElementContextRecord.Type;

// `optionalKey` rejects explicit undefined within one record, so only that record is dropped.
export const PreviewAnnotationContextRecord = Schema.Struct({
  ...recordBase,
  kind: Schema.Literal("preview-annotation"),
  annotationId: ShortString,
  pageUrl: PageUrl,
  pageTitle: PageTitle,
  comment: BoundedString(COMPOSER_CONTEXT_PREVIEW_COMMENT_MAX_CHARS),
  targetSummary: ShortString,
  styleChanges: Schema.Array(ShortString).check(
    Schema.isMaxLength(COMPOSER_CONTEXT_PREVIEW_STYLE_CHANGES_MAX),
  ),
  elements: Schema.optionalKey(
    Schema.Array(ElementContextDetails).check(
      Schema.isMaxLength(COMPOSER_CONTEXT_PREVIEW_ELEMENTS_MAX),
    ),
  ),
  elementIds: Schema.optionalKey(
    Schema.Array(ShortString).check(Schema.isMaxLength(COMPOSER_CONTEXT_PREVIEW_ELEMENTS_MAX)),
  ),
  regionCount: Schema.optionalKey(NonNegativeInt),
  strokeCount: Schema.optionalKey(NonNegativeInt),
  styleChangeDetails: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        targetId: ShortString,
        selector: NullableShortString,
        property: ShortString,
        previousValue: BoundedString(COMPOSER_CONTEXT_ELEMENT_STYLES_MAX_CHARS),
        value: BoundedString(COMPOSER_CONTEXT_ELEMENT_STYLES_MAX_CHARS),
      }),
    ).check(Schema.isMaxLength(COMPOSER_CONTEXT_PREVIEW_STYLE_CHANGES_MAX)),
  ),
  screenshotContextId: Schema.optionalKey(ComposerContextId),
});
export type PreviewAnnotationContextRecord = typeof PreviewAnnotationContextRecord.Type;

/**
 * The conversation a review chip quotes, kept apart from its agent-facing `text` so the chip can
 * show each remark under its author the way the host does.
 */
export const ReviewCommentThreadContext = Schema.Struct({
  /** Where the thread lives on the host. */
  url: Schema.optionalKey(ShortString),
  comments: Schema.Array(
    Schema.Struct({
      author: ShortString,
      avatarUrl: Schema.optionalKey(ShortString),
      body: BoundedString(COMPOSER_CONTEXT_REVIEW_TEXT_MAX_CHARS),
    }),
  ).check(Schema.isMaxLength(50)),
});
export type ReviewCommentThreadContext = typeof ReviewCommentThreadContext.Type;

/** A review chip as a draft holds it, before it is sent as a `ReviewCommentContextRecord`. */
export const ReviewCommentDraft = Schema.Struct({
  id: Schema.String,
  sectionId: Schema.String,
  sectionTitle: Schema.String,
  filePath: Schema.String,
  startIndex: Schema.Number,
  endIndex: Schema.Number,
  rangeLabel: Schema.String,
  text: Schema.String,
  instructions: Schema.optional(Schema.String),
  diff: Schema.String,
  fenceLanguage: Schema.optional(Schema.String),
  selection: Schema.optional(
    Schema.Struct({
      start: Schema.Number,
      side: Schema.Literals(["additions", "deletions"]),
      end: Schema.Number,
      endSide: Schema.Literals(["additions", "deletions"]),
    }),
  ),
  pullRequest: Schema.optional(PullRequestContextMetadata),
  thread: Schema.optional(ReviewCommentThreadContext),
});
export type ReviewCommentDraft = typeof ReviewCommentDraft.Type;

export const ReviewCommentContextRecord = Schema.Struct({
  ...recordBase,
  kind: Schema.Literal("review-comment"),
  sectionId: Schema.NonEmptyString.check(Schema.isMaxLength(4_096)),
  sectionTitle: ShortString,
  filePath: Schema.NonEmptyString.check(Schema.isMaxLength(2_048)),
  startIndex: NonNegativeInt,
  endIndex: NonNegativeInt,
  rangeLabel: ShortString,
  text: BoundedString(COMPOSER_CONTEXT_REVIEW_TEXT_MAX_CHARS),
  /** Read by the agent only: framing the chip needs that the reader should not see as their note. */
  instructions: Schema.optionalKey(BoundedString(COMPOSER_CONTEXT_REVIEW_TEXT_MAX_CHARS)),
  diff: BoundedString(COMPOSER_CONTEXT_REVIEW_DIFF_MAX_CHARS),
  fenceLanguage: Schema.optionalKey(BoundedString(64)),
  pullRequest: Schema.optionalKey(PullRequestContextMetadata),
  thread: Schema.optionalKey(ReviewCommentThreadContext),
}).check(Schema.makeFilter((record) => record.endIndex >= record.startIndex));
export type ReviewCommentContextRecord = typeof ReviewCommentContextRecord.Type;

export const MentionContextRecord = Schema.Struct({
  ...recordBase,
  kind: Schema.Literal("mention"),
  path: Schema.NonEmptyString.check(Schema.isMaxLength(2_048)),
});
export type MentionContextRecord = typeof MentionContextRecord.Type;

export const SkillContextRecord = Schema.Struct({
  ...recordBase,
  kind: Schema.Literal("skill"),
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(255)),
});
export type SkillContextRecord = typeof SkillContextRecord.Type;

export const COMPOSER_CONTEXT_THREAD_TAB_SUMMARY_MAX_CHARS = 32_000;

/** A sibling chat tab's transcript summary, captured when the chip was inserted. */
export const ThreadTabContextRecord = Schema.Struct({
  ...recordBase,
  kind: Schema.Literal("thread-tab"),
  threadId: TrimmedNonEmptyString.check(Schema.isMaxLength(CONTEXT_ID_MAX_CHARS)),
  title: ShortString,
  summary: BoundedString(COMPOSER_CONTEXT_THREAD_TAB_SUMMARY_MAX_CHARS),
});
export type ThreadTabContextRecord = typeof ThreadTabContextRecord.Type;

/** A Linear issue rendered as markdown when the chip was inserted, so the message keeps what the agent saw. */
export const LinearIssueContextRecord = Schema.Struct({
  ...recordBase,
  kind: Schema.Literal("linear-issue"),
  issueId: TrimmedNonEmptyString.check(Schema.isMaxLength(CONTEXT_ID_MAX_CHARS)),
  identifier: TrimmedNonEmptyString.check(Schema.isMaxLength(64)),
  title: ShortString,
  url: ShortString,
  stateName: ShortString,
  markdown: BoundedString(LINEAR_ISSUE_MARKDOWN_MAX_CHARS),
});
export type LinearIssueContextRecord = typeof LinearIssueContextRecord.Type;

/** Fork: a Linear project, document, or initiative rendered as markdown when the chip was inserted. */
export const LinearObjectContextRecord = Schema.Struct({
  ...recordBase,
  kind: Schema.Literal("linear-object"),
  objectType: LinearObjectType,
  objectId: TrimmedNonEmptyString.check(Schema.isMaxLength(CONTEXT_ID_MAX_CHARS)),
  title: ShortString,
  url: ShortString,
  status: NullableShortString,
  markdown: BoundedString(LINEAR_ISSUE_MARKDOWN_MAX_CHARS),
});
export type LinearObjectContextRecord = typeof LinearObjectContextRecord.Type;

/** A GitHub issue with its description and comments, rendered when the chip was inserted. */
export const GitHubIssueContextRecord = Schema.Struct({
  ...recordBase,
  kind: Schema.Literal("github-issue"),
  /** `owner/repo`. */
  repository: TrimmedNonEmptyString.check(Schema.isMaxLength(255)),
  number: PositiveInt,
  title: ShortString,
  url: ShortString,
  state: Schema.Literals(["open", "closed"]),
  markdown: BoundedString(GITHUB_ISSUE_MARKDOWN_MAX_CHARS),
});
export type GitHubIssueContextRecord = typeof GitHubIssueContextRecord.Type;

/**
 * A Slack thread, one message from it, or a channel's newest messages, rendered as markdown when
 * the chip was inserted. `ts` is the linked (or newest) message; `threadTs` the thread it belongs
 * to, when it is a reply.
 */
export const SlackThreadContextRecord = Schema.Struct({
  ...recordBase,
  kind: Schema.Literal("slack-thread"),
  teamId: TrimmedNonEmptyString.check(Schema.isMaxLength(64)),
  channelId: TrimmedNonEmptyString.check(Schema.isMaxLength(64)),
  channelLabel: ShortString,
  ts: TrimmedNonEmptyString.check(Schema.isMaxLength(32)),
  threadTs: Schema.NullOr(TrimmedNonEmptyString.check(Schema.isMaxLength(32))),
  url: ShortString,
  authorName: ShortString,
  title: ShortString,
  replyCount: NonNegativeInt,
  scope: SlackSnapshotScope,
  markdown: BoundedString(SLACK_THREAD_MARKDOWN_MAX_CHARS),
  /** Absent on records captured before clients drew threads as messages. */
  messages: Schema.optional(ChatThreadMessages),
});
export type SlackThreadContextRecord = typeof SlackThreadContextRecord.Type;

/** A Slack canvas, list, file, or person, rendered as markdown when the chip was inserted. */
export const SlackResourceContextRecord = Schema.Struct({
  ...recordBase,
  kind: Schema.Literal("slack-resource"),
  teamId: TrimmedNonEmptyString.check(Schema.isMaxLength(64)),
  resourceType: SlackResourceType,
  resourceId: TrimmedNonEmptyString.check(Schema.isMaxLength(64)),
  title: ShortString,
  url: ShortString,
  markdown: BoundedString(SLACK_RESOURCE_MARKDOWN_MAX_CHARS),
});
export type SlackResourceContextRecord = typeof SlackResourceContextRecord.Type;

/**
 * A Discord thread, or one message from it, rendered as markdown when the chip was inserted.
 * `channelId` is where the message was posted; `threadId` the Discord thread it is in or starts.
 */
export const DiscordThreadContextRecord = Schema.Struct({
  ...recordBase,
  kind: Schema.Literal("discord-thread"),
  guildId: TrimmedNonEmptyString.check(Schema.isMaxLength(32)),
  channelId: TrimmedNonEmptyString.check(Schema.isMaxLength(32)),
  channelLabel: ShortString,
  messageId: TrimmedNonEmptyString.check(Schema.isMaxLength(32)),
  threadId: Schema.NullOr(TrimmedNonEmptyString.check(Schema.isMaxLength(32))),
  url: ShortString,
  authorName: ShortString,
  title: ShortString,
  replyCount: NonNegativeInt,
  scope: Schema.Literals(["thread", "message"]),
  markdown: BoundedString(DISCORD_THREAD_MARKDOWN_MAX_CHARS),
  /** Absent on records captured before clients drew threads as messages. */
  messages: Schema.optional(ChatThreadMessages),
});
export type DiscordThreadContextRecord = typeof DiscordThreadContextRecord.Type;

/**
 * A repository to clone into the workspace's context directory. The server fills `outcome`
 * before the turn starts; a draft never carries one.
 */
export const RepositoryContextRecord = Schema.Struct({
  ...recordBase,
  kind: Schema.Literal("repository"),
  nameWithOwner: TrimmedNonEmptyString.check(Schema.isMaxLength(255)),
  /** Credential-free clone URL. */
  remoteUrl: TrimmedNonEmptyString.check(Schema.isMaxLength(2_048)),
  directoryName: ContextRepositoryDirectoryName,
  outcome: Schema.optional(ContextRepositoryOutcome),
});
export type RepositoryContextRecord = typeof RepositoryContextRecord.Type;

/**
 * A local checkout referenced in a message. The path, branch, and HEAD are the
 * snapshot from when it was inserted. `access` records whether that turn's
 * provider was given the folder or only the path.
 */
export const CheckoutContextRecord = Schema.Struct({
  ...recordBase,
  kind: Schema.Literal("checkout"),
  environmentId: EnvironmentId,
  path: TrimmedNonEmptyString.check(Schema.isMaxLength(4_096)),
  branch: Schema.NullOr(ShortString),
  headSha: Schema.NullOr(ShortString),
  changedFiles: NonNegativeInt,
  ahead: NonNegativeInt,
  access: CheckoutAccess,
});
export type CheckoutContextRecord = typeof CheckoutContextRecord.Type;

/**
 * Another thread on the same server, attached so the agent can read its history through
 * `t3_thread_read`. Only identity travels; the title is a display snapshot.
 */
export const ThreadContextRecord = Schema.Struct({
  ...recordBase,
  kind: Schema.Literal("thread"),
  environmentId: EnvironmentId,
  threadId: ThreadId,
  title: ContextLabel,
});
export type ThreadContextRecord = typeof ThreadContextRecord.Type;

export const COMPOSER_CONTEXT_SUBAGENT_TEXT_MAX_CHARS = 16_000;

/** Task ids and provider-native ids address different agents; unloaded child records have neither id nor a snapshot. */
export const SubagentContextRecord = Schema.Struct({
  ...recordBase,
  kind: Schema.Literal("subagent"),
  environmentId: EnvironmentId,
  /** The thread that started the agent. */
  ownerThreadId: ThreadId,
  subagentId: Schema.NullOr(
    TrimmedNonEmptyString.check(Schema.isMaxLength(CONTEXT_ID_MAX_CHARS * 2)),
  ),
  childThreadId: Schema.NullOr(ThreadId),
  handle: TrimmedNonEmptyString.check(Schema.isMaxLength(64)),
  title: ContextLabel,
  origin: Schema.Literals(["provider_native", "app_owned"]),
  driver: TrimmedNonEmptyString.check(Schema.isMaxLength(64)),
  nativeAgentId: NullableShortString,
  status: TrimmedNonEmptyString.check(Schema.isMaxLength(32)),
  prompt: BoundedString(COMPOSER_CONTEXT_SUBAGENT_TEXT_MAX_CHARS),
  result: Schema.NullOr(BoundedString(COMPOSER_CONTEXT_SUBAGENT_TEXT_MAX_CHARS)),
});
export type SubagentContextRecord = typeof SubagentContextRecord.Type;
/**
 * One of the user's machines (a T3 Code environment), mentioned so the agent
 * links it or works there. Only identity travels: the agent links it by id,
 * and the user's client supplies its addresses.
 */
export const EnvironmentContextRecord = Schema.Struct({
  ...recordBase,
  kind: Schema.Literal("environment"),
  environmentId: EnvironmentId,
});
export type EnvironmentContextRecord = typeof EnvironmentContextRecord.Type;

/**
 * An earlier assistant response the user is replying to. Only its identity and opening travel:
 * the agent rereads the rest by item id, so a reply costs the same however long the response is.
 */
export const ResponseContextRecord = Schema.Struct({
  ...recordBase,
  kind: Schema.Literal("response"),
  /** Where the response is and how it starts, as the reader saw it. */
  citation: AssistantCitation,
  itemId: TurnItemId,
  /** The subagents whose results that response reported on. */
  subagents: Schema.optional(
    Schema.Array(
      Schema.Struct({
        threadId: ThreadId,
        title: ContextLabel,
        /** Set when the subagent's thread lives on a linked environment. */
        environmentId: Schema.optional(EnvironmentId),
      }),
    ).check(Schema.isMaxLength(20)),
  ),
});
export type ResponseContextRecord = typeof ResponseContextRecord.Type;

const isJson = Schema.is(Schema.Json);

/** Excludes known discriminators so malformed known records fail their own schema. */
export const UnknownContextRecord = Schema.Struct({
  ...recordBase,
  kind: ComposerContextKind.check(Schema.isPattern(KNOWN_KIND_PATTERN)),
  payload: Schema.Unknown.check(
    Schema.makeFilter((payload) => {
      let encoded: string | undefined;
      try {
        encoded = JSON.stringify(payload);
      } catch {
        return false;
      }
      return encoded !== undefined && encoded.length <= 64_000 && isJson(payload);
    }),
  ),
});
export type UnknownContextRecord = typeof UnknownContextRecord.Type;

export const NotionPageContextRecord = Schema.Struct({
  ...recordBase,
  kind: Schema.Literal("notion-page"),
  pageId: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
  title: ShortString,
  url: ShortString,
  markdown: BoundedString(NOTION_PAGE_MARKDOWN_MAX_CHARS),
  block: Schema.optional(NotionLinkedBlock),
  discussion: Schema.optional(NotionLinkedDiscussion),
});
export type NotionPageContextRecord = typeof NotionPageContextRecord.Type;
export const GoogleFileContextRecord = Schema.Struct({
  ...recordBase,
  kind: Schema.Literal("google-file"),
  fileType: Schema.Literals(["doc", "sheet", "drive", "folder", "slides", "event", "email"]),
  location: Schema.optional(Schema.String),
  grid: Schema.optional(Schema.Array(Schema.Array(Schema.String))),
  fileId: TrimmedNonEmptyString.check(Schema.isMaxLength(2048)),
  title: ShortString,
  url: ShortString,
  markdown: BoundedString(GOOGLE_FILE_MARKDOWN_MAX_CHARS),
});
export type GoogleFileContextRecord = typeof GoogleFileContextRecord.Type;

export const GranolaNoteContextRecord = Schema.Struct({
  ...recordBase,
  kind: Schema.Literal("granola-note"),
  noteId: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
  title: ShortString,
  url: ShortString,
  meetingAt: Schema.NullOr(ShortString),
  participants: ShortString,
  markdown: BoundedString(GRANOLA_NOTE_MARKDOWN_MAX_CHARS),
});
export type GranolaNoteContextRecord = typeof GranolaNoteContextRecord.Type;

/**
 * Fork: a pull request's Devin Review, with its findings (Devin's inline comments on GitHub) as
 * read when the chip was inserted.
 */
export const DevinReviewContextRecord = Schema.Struct({
  ...recordBase,
  kind: Schema.Literal("devin-review"),
  /** `owner/repo`. */
  repository: TrimmedNonEmptyString.check(Schema.isMaxLength(255)),
  number: PositiveInt,
  title: ShortString,
  /** Devin's review page. */
  url: ShortString,
  pullRequestUrl: ShortString,
  status: DevinReviewStatus,
  openFindingCount: Schema.Int,
  markdown: BoundedString(DEVIN_REVIEW_MARKDOWN_MAX_CHARS),
});
export type DevinReviewContextRecord = typeof DevinReviewContextRecord.Type;

/**
 * Fork: an ordinary web page pasted into a message, with what its `<head>` said when the chip
 * was inserted. The agent receives the link and that description, not the page.
 */
export const WebPageContextRecord = Schema.Struct({
  ...recordBase,
  kind: Schema.Literal("web-page"),
  url: ShortString,
  title: ShortString,
  description: NullableShortString,
  siteName: NullableShortString,
});
export type WebPageContextRecord = typeof WebPageContextRecord.Type;

/** Must match `PROMPT_LINK_MAX_PROMPT_LENGTH` in `@t3tools/shared/promptLinks`. */
const PROMPT_LINK_PROMPT_MAX_CHARS = 8_000;

/**
 * Fork: a T3 Code prompt link (`https://app.t3.codes/new?prompt=…`) pasted into a message. The
 * chip shows the prompt the link would open, decoded and stripped of hidden characters, instead
 * of the encoded URL. A link that names a pull request may carry no prompt.
 */
export const PromptLinkContextRecord = Schema.Struct({
  ...recordBase,
  kind: Schema.Literal("prompt-link"),
  url: BoundedString(4 * PROMPT_LINK_PROMPT_MAX_CHARS),
  prompt: Schema.NullOr(BoundedString(PROMPT_LINK_PROMPT_MAX_CHARS)),
  /** `owner/name`, or `owner/name#123` for a pull request link. */
  target: Schema.NullOr(ShortString),
});
export type PromptLinkContextRecord = typeof PromptLinkContextRecord.Type;

/**
 * Fork: a GitHub release, tag, branch, commit, or Actions run or job, with its release notes,
 * commit message, or run summary as read when the chip was inserted.
 */
export const GitHubRefContextRecord = Schema.Struct({
  ...recordBase,
  kind: Schema.Literal("github-ref"),
  /** `owner/repo`. */
  repository: TrimmedNonEmptyString.check(Schema.isMaxLength(255)),
  refType: GitHubRefType,
  ref: TrimmedNonEmptyString.check(Schema.isMaxLength(255)),
  title: ShortString,
  url: ShortString,
  sha: NullableShortString,
  markdown: BoundedString(GITHUB_REF_MARKDOWN_MAX_CHARS),
});
export type GitHubRefContextRecord = typeof GitHubRefContextRecord.Type;

/**
 * Fork: a link the composer recognised as attachable (an issue, pull request, message, page…)
 * but could not read, kept as a chip so the user can tell a failed attempt from a link nobody
 * tried. The agent receives the link itself.
 */
export const UnreadLinkContextRecord = Schema.Struct({
  ...recordBase,
  kind: Schema.Literal("unread-link"),
  url: ShortString,
  /** What the link points at, such as `linear-issue` or `pull-request`. */
  linkKind: ShortString,
  reason: Schema.Literals(["timed-out", "unreadable"]),
});
export type UnreadLinkContextRecord = typeof UnreadLinkContextRecord.Type;

/** One trait the user chose for a model chip, with the labels it had when chosen. */
export const ModelContextOption = Schema.Struct({
  id: TrimmedNonEmptyString.check(Schema.isMaxLength(64)),
  value: Schema.Union([TrimmedNonEmptyString.check(Schema.isMaxLength(64)), Schema.Boolean]),
  label: ShortString,
  valueLabel: ShortString,
});
export type ModelContextOption = typeof ModelContextOption.Type;

/**
 * Fork: a model the user named for the agent to use, such as for subagents it starts. A record of
 * what was asked for when the chip was written, so it is never updated afterwards. Options the
 * user did not set are absent and inherit.
 */
export const ModelContextRecord = Schema.Struct({
  ...recordBase,
  kind: Schema.Literal("model"),
  providerInstanceId: ProviderInstanceId,
  driver: TrimmedNonEmptyString.check(Schema.isMaxLength(64)),
  instanceName: ShortString,
  model: TrimmedNonEmptyString.check(Schema.isMaxLength(255)),
  modelName: ShortString,
  options: Schema.Array(ModelContextOption).check(Schema.isMaxLength(32)),
  /** When the chip was written, as an ISO timestamp. */
  writtenAt: ShortString,
});
export type ModelContextRecord = typeof ModelContextRecord.Type;

// Schema.Union inference falls over once this list passes about twenty members, and the
// failure shows up far away as `unknown` layer requirements. Two smaller unions keep it precise.
const KnownComposerContextRecordGroupA = Schema.Union([
  ImageContextRecord,
  FileContextRecord,
  TerminalContextRecord,
  ElementContextRecord,
  PreviewAnnotationContextRecord,
  ReviewCommentContextRecord,
  MentionContextRecord,
  SkillContextRecord,
  ThreadTabContextRecord,
  LinearIssueContextRecord,
  GitHubIssueContextRecord,
  RepositoryContextRecord,
]);
const KnownComposerContextRecordGroupB = Schema.Union([
  CheckoutContextRecord,
  SlackThreadContextRecord,
  SlackResourceContextRecord,
  DiscordThreadContextRecord,
  NotionPageContextRecord,
  GoogleFileContextRecord,
  GranolaNoteContextRecord,
  ThreadContextRecord,
  EnvironmentContextRecord,
  ResponseContextRecord,
  SubagentContextRecord,
  PromptLinkContextRecord,
  GitHubRefContextRecord,
  UnreadLinkContextRecord,
  ModelContextRecord,
  LinearObjectContextRecord,
  DevinReviewContextRecord,
  WebPageContextRecord,
]);
export const KnownComposerContextRecord = Schema.Union([
  KnownComposerContextRecordGroupA,
  KnownComposerContextRecordGroupB,
]);
export type KnownComposerContextRecord = typeof KnownComposerContextRecord.Type;

export const ComposerContextRecord = Schema.Union([
  ...KnownComposerContextRecordGroupA.members,
  ...KnownComposerContextRecordGroupB.members,
  UnknownContextRecord,
]);
export type ComposerContextRecord = typeof ComposerContextRecord.Type;

export const COMPOSER_CONTEXT_MAX_RECORDS = 200;
const COMPOSER_CONTEXT_MAX_SERIALIZED_CHARS = 16_000_000;

/**
 * Marks a user message as a guest's, sent by the owner. The message `text` keeps the attributed
 * form the agent reads; clients show `text` here with `name` beside it. Only the server sets it.
 */
export const GuestMessageAttribution = Schema.Struct({
  guestMessageId: GuestMessageId,
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(GUEST_NAME_MAX_LENGTH)),
  text: Schema.String.check(Schema.isMaxLength(GUEST_MESSAGE_MAX_LENGTH)),
  /** The link the guest used. Only that link's guest may load the message's files. */
  shareId: Schema.optional(GuestShareId),
});
export type GuestMessageAttribution = typeof GuestMessageAttribution.Type;

/** Structured context riding on a user message. Undecodable records are dropped, not fatal. */
export const OrchestrationMessageContext = Schema.Struct({
  version: Schema.Literal(1),
  guest: Schema.optional(GuestMessageAttribution),
  records: Schema.Array(Schema.Unknown)
    .check(
      Schema.isMaxLength(COMPOSER_CONTEXT_MAX_RECORDS),
      Schema.makeFilter((records) => {
        try {
          return JSON.stringify(records).length <= COMPOSER_CONTEXT_MAX_SERIALIZED_CHARS;
        } catch {
          return false;
        }
      }),
    )
    .pipe(Schema.decodeTo(ForwardCompatibleArray(ComposerContextRecord)))
    .check(
      Schema.makeFilter(
        (records) => new Set(records.map((record) => record.contextId)).size === records.length,
      ),
    ),
});
export type OrchestrationMessageContext = typeof OrchestrationMessageContext.Type;
