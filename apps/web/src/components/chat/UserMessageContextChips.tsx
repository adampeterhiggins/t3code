import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { terminalContextDisplayLabel } from "../../lib/terminalContext";
import { msg, useMessages } from "gt-react";
import type { MessageResolver } from "~/i18n/messages";
import { useNativeFileDrag } from "../../useNativeFileDrag";
import { resolveLiteralFilePath } from "@t3tools/shared/fileLinks";
import { EnvironmentContextChip } from "../EnvironmentContextChip";

import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";
import { useRightPanelStore } from "~/rightPanelStore";
import {
  COMPOSER_CONTEXT_KINDS,
  type ComposerContextId,
  type KnownComposerContextKind,
  type KnownComposerContextRecord,
} from "@t3tools/contracts/composerContext";
import { INTEGRATION_CONTEXT_KINDS } from "@t3tools/contracts/composerContextIntegrations";
import { formatAttachmentSize } from "@t3tools/client-runtime/state/attachments";
import {
  use,
  type ComponentProps,
  type MouseEvent as ReactMouseEvent,
  type ReactElement,
  type ReactNode,
} from "react";

import { useFormattingLocale } from "~/i18n/I18nProvider";
import {
  type ChatFileAttachment,
  type ChatImageAttachment,
  isImageAttachment,
  isVideoAttachment,
} from "../../types";
import { ThreadChipTrigger } from "../ThreadContextChip";
import { MessageCircleIcon, MousePointerClickIcon } from "lucide-react";

import { ResponseReplyCard } from "./AssistantCitationChip";

import { buildExpandedImagePreview } from "./ExpandedImagePreview";
import { WorkspaceEntryIcon } from "./WorkspaceEntryIcon";
import { TerminalChipTrigger } from "./TerminalContextPreview";
import { useLinkClickHandler } from "~/browser/useOpenLink";
import {
  ContextChipButton,
  FileChip,
  ImageChipButton,
  PULL_REQUEST_CHIP_KINDS,
  PullRequestChipTrigger,
  UnresolvedChip,
} from "../contextChipParts";
import { integrationUserMessageChips, useCheckoutContextActions } from "../integrationContextChips";
import {
  isPullRequestSummaryContext,
  pullRequestContextDisplayState,
  pullRequestContextKindLabel,
  reviewCommentContextLabel,
} from "~/lib/composerContextRecords";
import { formatComposerContextReference } from "@t3tools/shared/composerContextReferences";
import { ContextChip, ContextChipLabel } from "../ContextChip";
import { createContextPresentationRegistry } from "../contextPresentationRegistry";
import { buttonContextChip, ContextPreviewHover } from "../contextPreviewRegistry";
import { type ChatMarkdownContextReference } from "../ChatMarkdown";
import { userMessageFileLabel } from "./TimelineUserMessageRow.logic";
import { messageSkillByName, messageSkillChip } from "./SkillInlineText";
import { type ReviewCommentContext } from "../../reviewCommentContext";
import { TimelineRowCtx, type TimelineRowSharedState } from "./timelineRowContext";

export interface UserMessageContextRenderContext {
  threadRef: ScopedThreadRef | null;
  environmentId: import("@t3tools/contracts/baseSchemas").EnvironmentId;
  reference: ChatMarkdownContextReference;
  annotationImage: ChatImageAttachment | null;
  attachment: ChatImageAttachment | ChatFileAttachment | null;
  copyMarkdown: string;
  row: TimelineRowSharedState;
  onExpandImage: (image: ChatImageAttachment) => void;
  onExpandVideo: (file: ChatFileAttachment) => void;
  onOpenFile: (file: ChatFileAttachment) => void;
  onOpenLink: (event: ReactMouseEvent<HTMLElement>, url: string) => void;
  checkoutActions?: { onOpen?: () => void; onLink?: () => void };
  m: MessageResolver;
  locale: string | undefined;
}

function UnavailableUserMessageContextChip(props: UserMessageContextRenderContext) {
  return (
    <UnresolvedChip
      label={props.reference.label}
      copyMarkdown={props.copyMarkdown}
      tooltip={props.m(msg("This context is no longer available."))}
    />
  );
}

function reviewCommentFromRecord(
  record: Extract<KnownComposerContextRecord, { kind: "review-comment" }>,
): ReviewCommentContext {
  return {
    id: record.contextId,
    sectionId: record.sectionId,
    sectionTitle: record.sectionTitle,
    filePath: record.filePath,
    startIndex: record.startIndex,
    endIndex: record.endIndex,
    rangeLabel: record.rangeLabel,
    text: record.text,
    diff: record.diff,
    ...(record.fenceLanguage !== undefined ? { fenceLanguage: record.fenceLanguage } : {}),
    ...(record.pullRequest !== undefined ? { pullRequest: record.pullRequest } : {}),
    ...(record.thread !== undefined ? { thread: record.thread } : {}),
  };
}

function previewChip<K extends KnownComposerContextKind>(
  kind: K,
  chip: (
    record: KnownComposerContextRecord,
    context: UserMessageContextRenderContext,
  ) => {
    trigger: ReactElement;
    accessibleLabel: string;
    preview: unknown;
  } | null,
) {
  return {
    kind,
    canRender: (record: KnownComposerContextRecord) => record.kind === kind,
    render: (record: KnownComposerContextRecord, context: UserMessageContextRenderContext) => {
      const spec = chip(record, context);
      if (spec === null) return <UnavailableUserMessageContextChip {...context} />;
      return (
        <ContextPreviewHover
          kind={kind}
          trigger={spec.trigger as ReactElement<ComponentProps<"button">>}
          accessibleLabel={spec.accessibleLabel}
          preview={spec.preview as never}
        />
      );
    },
  };
}

const userMessageContextPresentationRegistry = createContextPresentationRegistry<
  KnownComposerContextRecord,
  UserMessageContextRenderContext,
  ReactNode
>({
  requiredKinds: COMPOSER_CONTEXT_KINDS,
  handlers: [
    previewChip("mention", (record, context) => {
      if (record.kind !== "mention") return null;
      const { row } = context;
      return {
        trigger: (
          <ContextChip
            kind="mention"
            render={<button type="button" />}
            aria-label={context.m(msg`Preview ${{ name: record.path }}`)}
            data-markdown-copy={context.copyMarkdown}
            onClick={() => {
              if (row.threadRef) useRightPanelStore.getState().openFile(row.threadRef, record.path);
            }}
          >
            <WorkspaceEntryIcon
              path={record.path}
              environmentId={row.activeThreadEnvironmentId}
              cwd={row.workspaceRoot}
              theme={row.resolvedTheme}
            />
            <ContextChipLabel>{record.label}</ContextChipLabel>
          </ContextChip>
        ),
        accessibleLabel: record.path,
        preview: {
          path: record.path,
          environmentId: row.activeThreadEnvironmentId,
          cwd: row.workspaceRoot,
        },
      };
    }),
    previewChip("skill", (record, context) =>
      record.kind === "skill"
        ? messageSkillChip(
            {
              name: record.name,
              label: record.label,
              skill: messageSkillByName(context.row.skills, record.name),
              copyMarkdown: context.copyMarkdown,
              threadRef: context.row.threadRef,
            },
            context.m,
          )
        : null,
    ),
    previewChip("thread", (record, context) =>
      record.kind === "thread"
        ? {
            trigger: <ThreadChipTrigger record={record} copyMarkdown={context.copyMarkdown} />,
            accessibleLabel: context.m(msg`Thread, ${{ title: record.title }}`),
            preview: { record },
          }
        : null,
    ),
    {
      kind: "response",
      canRender: (record) => record.kind === "response",
      render: (record, context) =>
        record.kind === "response" ? (
          <ResponseReplyCard
            record={record}
            threadRef={context.threadRef}
            copyMarkdown={context.copyMarkdown}
            leading={context.reference.leading ?? false}
            trailing={context.reference.trailing ?? false}
          />
        ) : (
          <UnavailableUserMessageContextChip {...context} />
        ),
    },
    {
      kind: "environment",
      canRender: (record) => record.kind === "environment",
      render: (record, context) =>
        record.kind === "environment" ? (
          <EnvironmentContextChip record={record} copyMarkdown={context.copyMarkdown} />
        ) : (
          <UnavailableUserMessageContextChip {...context} />
        ),
    },
    previewChip("image", (record, context) => {
      const attachment = context.attachment;
      if (record.kind !== "image" || attachment === null || !isImageAttachment(attachment)) {
        return null;
      }
      return {
        trigger: (
          <ImageChipButton
            name={record.name}
            size={formatAttachmentSize(record.sizeBytes, context.m, context.locale)}
            showSize={false}
            data-markdown-copy={context.copyMarkdown}
            onClick={() => context.onExpandImage(attachment)}
          />
        ),
        accessibleLabel: context.m(msg`Image attachment, ${{ name: record.name }}`),
        preview: {
          name: record.name,
          sizeBytes: record.sizeBytes,
          previewUrl: attachment.previewUrl,
        },
      };
    }),
    previewChip("file", (record, context) => {
      const attachment = context.attachment;
      if (record.kind !== "file" || attachment === null || attachment.type !== "file") return null;
      const isVideo = isVideoAttachment(attachment);
      const size =
        attachment.downloadable === false
          ? context.m(msg("Sending…"))
          : formatAttachmentSize(record.sizeBytes, context.m, context.locale);
      const label = userMessageFileLabel(attachment, context.m);
      return {
        trigger: (
          <FileChip
            name={label}
            isVideo={isVideo}
            theme={context.row.resolvedTheme}
            disabled={
              attachment.downloadable === false && (!isVideo || attachment.previewUrl === undefined)
            }
            accessibleLabel={
              isVideo
                ? context.m(msg`Video attachment, ${{ label: record.name }}, ${{ size }}`)
                : context.m(msg`File attachment, ${{ label: record.name }}, ${{ size }}`)
            }
            copyMarkdown={context.copyMarkdown}
            onOpen={() =>
              isVideo ? context.onExpandVideo(attachment) : context.onOpenFile(attachment)
            }
            tooltip={`${label}\n${size}`}
          />
        ),
        accessibleLabel: context.m(msg`File attachment, ${{ name: record.name }}`),
        preview: { name: record.name, sizeBytes: record.sizeBytes, mimeType: record.mimeType },
      };
    }),
    {
      kind: "terminal",
      canRender: (record) => record.kind === "terminal",
      render: (record, context) => {
        if (record.kind !== "terminal") return <UnavailableUserMessageContextChip {...context} />;
        const label = terminalContextDisplayLabel(record, context.m);
        return (
          <span data-markdown-copy={context.copyMarkdown}>
            <ContextPreviewHover
              kind="terminal"
              accessibleLabel={context.m(msg`Terminal excerpt, ${{ label }}`)}
              preview={{
                label,
                terminalLabel: record.terminalLabel,
                lineStart: record.lineStart,
                lineEnd: record.lineEnd,
                text: record.text,
                styledText: record.styledText,
                expired: false,
              }}
              trigger={
                <TerminalChipTrigger
                  label={label}
                  expired={false}
                  copyMarkdown={context.copyMarkdown}
                />
              }
            />
          </span>
        );
      },
    },
    previewChip("element", (record, context) =>
      record.kind === "element"
        ? buttonContextChip(
            {
              kind: "element",
              icon: <MousePointerClickIcon />,
              label: record.label,
              kindLabel: context.m(msg("Browser element")),
              copyMarkdown: context.copyMarkdown,
              preview: { record },
            },
            context.m,
          )
        : null,
    ),
    previewChip("preview-annotation", (record, context) => {
      if (record.kind !== "preview-annotation") return null;
      const image = context.annotationImage;
      const screenshotUrl = image?.previewUrl ?? null;
      return buttonContextChip(
        {
          kind: "preview-annotation",
          icon: <MousePointerClickIcon />,
          label: record.label,
          kindLabel: context.m(msg("Preview annotation")),
          copyMarkdown: context.copyMarkdown,
          preview: {
            record,
            screenshotUrl,
            onExpandScreenshot:
              image && screenshotUrl
                ? () => {
                    const preview = buildExpandedImagePreview([image], image.id);
                    if (preview) context.row.onImageExpand(preview);
                  }
                : undefined,
          },
        },
        context.m,
      );
    }),
    previewChip("review-comment", (record, context) => {
      if (record.kind !== "review-comment") return null;
      const { row } = context;
      const isPullRequest = isPullRequestSummaryContext(record);
      const label = reviewCommentContextLabel(record, context.m);
      const kindLabel = isPullRequest
        ? pullRequestContextKindLabel(record, context.m)
        : context.m(msg("Review comment"));
      const kind = isPullRequest
        ? PULL_REQUEST_CHIP_KINDS[pullRequestContextDisplayState(record) ?? "unknown"]
        : "review-comment";
      const preview = {
        comment: reviewCommentFromRecord(record),
        environmentId: row.activeThreadEnvironmentId,
        workspaceRoot: row.workspaceRoot,
        markdownCwd: row.markdownCwd,
        threadRef: row.threadRef ?? undefined,
        skills: row.skills,
      };
      const accessibleLabel = record.pullRequest
        ? context.m(
            msg`${{ kind: kindLabel }}, ${{ label }}, ${{ title: record.pullRequest.title }}`,
          )
        : context.m(msg`${{ kind: kindLabel }}, ${{ label }}`);
      if (isPullRequest && record.pullRequest !== undefined) {
        return {
          trigger: (
            <PullRequestChipTrigger
              metadata={record.pullRequest}
              label={label}
              kindLabel={kindLabel}
              kind={kind}
              copyMarkdown={context.copyMarkdown}
              onOpen={row.openPullRequest}
            />
          ),
          accessibleLabel,
          preview,
        };
      }
      return {
        trigger: (
          <ContextChipButton
            kind={kind}
            icon={isPullRequest ? <PullRequestGlyph.pullRequest /> : <MessageCircleIcon />}
            label={label}
            aria-label={context.m(msg`${{ label: accessibleLabel }}. Show details`)}
            copyMarkdown={context.copyMarkdown}
          />
        ),
        accessibleLabel,
        preview,
      };
    }),
    ...INTEGRATION_CONTEXT_KINDS.map((kind) =>
      previewChip(kind, integrationUserMessageChips[kind]),
    ),
  ],
  fallback: (_kind, _record, context) => <UnavailableUserMessageContextChip {...context} />,
});

export function UserMessageContextReferenceChip(props: {
  /** The thread the message shows in. */
  threadRef: ScopedThreadRef | null;
  reference: ChatMarkdownContextReference;
  record: KnownComposerContextRecord | undefined;
  annotationImage: ChatImageAttachment | null;
  attachment: ChatImageAttachment | ChatFileAttachment | null;
  onExpandImage: (image: ChatImageAttachment) => void;
  onExpandVideo: (file: ChatFileAttachment) => void;
  onOpenFile: (file: ChatFileAttachment) => void;
}) {
  const m = useMessages();
  const row = use(TimelineRowCtx);
  const onOpenLink = useLinkClickHandler(row.threadRef);
  const checkoutActions = useCheckoutContextActions(props.record, row.threadRef);
  const locale = useFormattingLocale();
  const copyMarkdown = formatComposerContextReference({
    kind: props.reference.kind,
    contextId: props.reference.contextId as ComposerContextId,
    label: props.reference.label,
  });
  const mentionPath = props.record?.kind === "mention" ? props.record.path : null;
  const nativeDrag = useNativeFileDrag(
    mentionPath === null ? null : row.activeThreadEnvironmentId,
    () => resolveLiteralFilePath(mentionPath ?? "", row.workspaceRoot ?? ""),
    { mayEndInPosition: true },
  );
  const chip = userMessageContextPresentationRegistry.render(props.reference.kind, props.record, {
    environmentId: row.activeThreadEnvironmentId,
    threadRef: props.threadRef,
    reference: props.reference,
    annotationImage: props.annotationImage,
    attachment: props.attachment,
    row,
    copyMarkdown,
    onExpandImage: props.onExpandImage,
    onExpandVideo: props.onExpandVideo,
    onOpenFile: props.onOpenFile,
    onOpenLink,
    ...(checkoutActions === undefined ? {} : { checkoutActions }),
    m,
    locale,
  });
  return mentionPath === null ? (
    chip
  ) : (
    <span className="contents" {...nativeDrag}>
      {chip}
    </span>
  );
}
