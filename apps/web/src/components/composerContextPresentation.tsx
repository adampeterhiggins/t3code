import { InlineAudioPreview } from "./files/InlineAudioPreview";
import type {
  CheckoutContextRecord,
  ElementContextRecord,
  ComposerContextId,
  EnvironmentContextRecord,
  RepositoryContextRecord,
  ThreadContextRecord,
  ThreadTabContextRecord,
} from "@t3tools/contracts/composerContext";
import type { ChatAttachment } from "@t3tools/contracts/chatAttachment";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { PreviewAnnotationPayload } from "@t3tools/contracts/ipc";
import { formatAttachmentSize } from "@t3tools/client-runtime/state/attachments";
import { useFormattingLocale } from "~/i18n/I18nProvider";
import { videoMimeType } from "@t3tools/shared/video";
import { voiceMessageDuration } from "@t3tools/shared/speech";
import { MessageCircleIcon, MousePointerClickIcon } from "lucide-react";
import { createContext, type ReactElement, type ComponentProps, use } from "react";
import { msg, useGT, useMessages } from "gt-react";
import type { MessageResolver } from "../i18n/messages";
import {
  ComposerContextActionsContext,
  type ComposerContextActions,
} from "./composerContextActions";

import type { ComposerFileAttachment, ComposerImageAttachment } from "~/composerDraftStore";
import type { IssueContextRecord } from "~/issueContextStore";
import { composerFileNeedsReattach } from "~/composerDraftStore";
import { useTheme } from "~/hooks/useTheme";
import {
  type AttachmentUploadState,
  attachmentUploadFailureText,
} from "~/lib/attachmentUploadState";
import { useAttachmentUploadProgress } from "~/hooks/useAttachmentUploadProgress";
import { PullRequestGlyph } from "~/components/pullRequest/pullRequestIcons";
import { isDetachedChatWindow } from "./quickMessage/quickMessageWindow";
import {
  fileContextReference,
  imageContextReference,
  isPullRequestSummaryContext,
  previewAnnotationContextId,
  previewAnnotationContextLabel,
  previewAnnotationContextRecord,
  pullRequestContextDisplayState,
  pullRequestContextKindLabel,
  reviewCommentContextId,
  reviewCommentContextLabel,
  terminalContextReference,
  uploadedAttachmentContextRecord,
} from "~/lib/composerContextRecords";
import {
  terminalContextDisplayLabel,
  isTerminalContextExpired,
  type TerminalContextDraft,
} from "~/lib/terminalContext";
import { basenameOfPath } from "~/pierre-icons";
import type { ReviewCommentContext } from "~/reviewCommentContext";
import { FileTagChipContent } from "./chat/FileTagChip";
import { SkillChipIcon } from "./chat/SkillChipIcon";
import { TerminalChipTrigger } from "./chat/TerminalContextPreview";
import { ContextChip } from "./ContextChip";
import { isQueuedFileAttachment, isQueuedImageAttachment } from "./chat/queuedMessageEdit";
import { EnvironmentContextChip } from "./EnvironmentContextChip";
import {
  ContextChipButton,
  FileChip,
  ImageChipButton,
  PULL_REQUEST_CHIP_KINDS,
  PullRequestChipTrigger,
  UnresolvedChip,
} from "./contextChipParts";
import {
  integrationComposerContextHandlers,
  issueDraftContextRecord,
  type IntegrationDraftContextRecord,
} from "./integrationContextChips";
import { buttonContextChip, createContextPresentationRegistry } from "./contextPreviewRegistry";
import { ThreadChipTrigger } from "./ThreadContextChip";

/** A `$skill` drawn in the prompt, as its chip reads it. */
export interface ComposerSkillChipRecord {
  name: string;
  label: string;
  description: string | null;
  /** The instructions file, when the provider still offers the skill. */
  path: string | null;
}

export interface ComposerImageContextAttachment extends Omit<ComposerImageAttachment, "file"> {
  readonly file: File | null;
  readonly uploadedAttachmentId?: string | undefined;
}

export type ComposerDraftContextRecord =
  | { kind: "terminal"; record: TerminalContextDraft }
  | { kind: "review-comment"; record: ReviewCommentContext }
  | {
      kind: "preview-annotation";
      record: PreviewAnnotationPayload;
      screenshot?: ComposerImageAttachment | undefined;
    }
  | {
      kind: "image";
      record: ComposerImageContextAttachment;
      upload?: AttachmentUploadState | undefined;
      contextId?: ComposerContextId | undefined;
    }
  | {
      kind: "file";
      record: ComposerFileAttachment;
      upload?: AttachmentUploadState | undefined;
      contextId?: ComposerContextId | undefined;
    }
  | { kind: "thread"; record: ThreadContextRecord }
  | { kind: "environment"; record: EnvironmentContextRecord }
  | IntegrationDraftContextRecord;

/**
 * What a composer chip can draw: a record the draft holds, or a prompt token the editor draws as
 * a chip. The draft never holds element records; a pasted reference to one still gets its chip.
 */
export type ComposerContextChipEntry =
  | ComposerDraftContextRecord
  | { kind: "mention"; record: { path: string } }
  | { kind: "skill"; record: ComposerSkillChipRecord }
  | { kind: "element"; record: ElementContextRecord };

export {
  ComposerContextActionsContext,
  type ComposerContextActions,
} from "./composerContextActions";

export type ComposerDraftContextRecords = ReadonlyMap<string, ComposerDraftContextRecord>;

export const EMPTY_COMPOSER_CONTEXT_RECORDS: ComposerDraftContextRecords = new Map();

export function uploadedContextRecordFromDraft(entry: ComposerDraftContextRecord) {
  if (entry.kind !== "image" && entry.kind !== "file") return null;
  return uploadedAttachmentContextRecord(entry.record, entry.upload, entry.contextId);
}

export const ComposerContextRecordsContext = createContext<ComposerDraftContextRecords>(
  EMPTY_COMPOSER_CONTEXT_RECORDS,
);

export function composerContextRecordsFromDraft(input: {
  terminalContexts: ReadonlyArray<TerminalContextDraft>;
  reviewComments?: ReadonlyArray<ReviewCommentContext>;
  previewAnnotations?: ReadonlyArray<PreviewAnnotationPayload>;
  threadTabs?: ReadonlyArray<ThreadTabContextRecord>;
  issues?: ReadonlyArray<IssueContextRecord>;
  repositories?: ReadonlyArray<RepositoryContextRecord>;
  checkouts?: ReadonlyArray<CheckoutContextRecord>;
  threadContexts?: ReadonlyArray<ThreadContextRecord>;
  environmentContexts?: ReadonlyArray<EnvironmentContextRecord>;
  images?: ReadonlyArray<ComposerImageAttachment>;
  files?: ReadonlyArray<ComposerFileAttachment>;
  existingAttachments?:
    | ReadonlyArray<{
        readonly attachment: ChatAttachment;
        readonly url: string | null;
        readonly contextIds?: ReadonlyArray<ComposerContextId> | undefined;
      }>
    | undefined;
  environmentId?: EnvironmentId | undefined;
  uploadsByImageId?: Readonly<Record<string, AttachmentUploadState>>;
}): ComposerDraftContextRecords {
  const records = new Map<string, ComposerDraftContextRecord>();
  for (const entry of input.existingAttachments ?? []) {
    for (const contextId of entry.contextIds ?? []) {
      if (isQueuedImageAttachment(entry.attachment)) {
        records.set(contextId, {
          kind: "image",
          contextId,
          record: {
            ...entry.attachment,
            previewUrl: entry.url ?? "",
            file: null,
            uploadedAttachmentId: entry.attachment.id,
          },
        });
      } else if (isQueuedFileAttachment(entry.attachment)) {
        records.set(contextId, {
          kind: "file",
          contextId,
          record: {
            ...entry.attachment,
            file: null,
            uploadedAttachmentId: entry.attachment.id,
            ...(input.environmentId ? { uploadEnvironmentId: input.environmentId } : {}),
          },
        });
      }
    }
  }
  for (const record of input.images ?? []) {
    records.set(imageContextReference(record).contextId, {
      kind: "image",
      record,
      upload: input.uploadsByImageId?.[record.id],
    });
  }
  for (const record of input.files ?? []) {
    records.set(fileContextReference(record).contextId, {
      kind: "file",
      record,
      upload: input.uploadsByImageId?.[record.id],
    });
  }
  for (const record of input.terminalContexts) {
    records.set(terminalContextReference(record).contextId, { kind: "terminal", record });
  }
  for (const record of input.reviewComments ?? []) {
    records.set(reviewCommentContextId(record.id), { kind: "review-comment", record });
  }
  const imagesById = new Map((input.images ?? []).map((image) => [image.id, image]));
  for (const record of input.previewAnnotations ?? []) {
    records.set(previewAnnotationContextId(record.id), {
      kind: "preview-annotation",
      record,
      screenshot: imagesById.get(record.id),
    });
  }
  for (const record of input.threadTabs ?? []) {
    records.set(record.contextId, { kind: "thread-tab", record });
  }
  for (const record of input.issues ?? []) {
    records.set(record.contextId, issueDraftContextRecord(record));
  }
  for (const record of input.repositories ?? []) {
    records.set(record.contextId, { kind: "repository", record });
  }
  for (const record of input.checkouts ?? []) {
    records.set(record.contextId, { kind: "checkout", record });
  }
  for (const record of input.threadContexts ?? []) {
    records.set(record.contextId, { kind: "thread", record });
  }
  for (const record of input.environmentContexts ?? []) {
    records.set(record.contextId, { kind: "environment", record });
  }
  return records;
}

function useUploadStatusSuffix(
  key: string,
  upload: AttachmentUploadState | undefined,
): string | null {
  const gt = useGT();
  const progress = useAttachmentUploadProgress(key, upload);
  if (upload?.status === "failed") return gt`upload failed`;
  return progress;
}

function UploadImageChip({
  upload,
  uploadKey,
  ...props
}: ComponentProps<typeof ImageChipButton> & {
  upload: AttachmentUploadState | undefined;
  uploadKey: string;
}) {
  const suffix = useUploadStatusSuffix(uploadKey, upload);
  return <ImageChipButton {...props} suffix={suffix} />;
}
function UploadFileChip({
  upload,
  uploadKey,
  ...props
}: ComponentProps<typeof FileChip> & {
  upload: AttachmentUploadState | undefined;
  uploadKey: string;
}) {
  const gt = useGT();
  const messages = useMessages();
  const progress = useUploadStatusSuffix(uploadKey, upload);
  const suffix = props.unresolved
    ? gt`attach again`
    : upload?.status === "failed"
      ? attachmentUploadFailureText(upload, messages)
      : progress;
  return <FileChip {...props} suffix={suffix} />;
}

function UnresolvedContextChip(props: { label: string }) {
  const gt = useGT();
  return (
    <UnresolvedChip
      label={props.label}
      tooltip={gt`This context is no longer available. Remove it or attach it again.`}
    />
  );
}

export interface ComposerContextRenderContext {
  onRemove?: (() => void) | undefined;
  label: string;
  actions: ComposerContextActions;
  resolvedTheme: "light" | "dark";
  resolve: MessageResolver;
  locale: string | undefined;
}

const composerContextPresentationRegistry = createContextPresentationRegistry<
  ComposerContextChipEntry,
  ComposerContextRenderContext
>({
  handlers: {
    response: { chip: () => null },
    image: {
      chip: (entry, { actions, resolve, locale }) => {
        if (entry.kind !== "image") return null;
        const { record, upload } = entry;
        return {
          trigger: (
            <UploadImageChip
              upload={upload}
              uploadKey={record.id}
              name={record.name}
              previewUrl={record.previewUrl}
              size={formatAttachmentSize(record.sizeBytes, resolve, locale)}
              onClick={() => actions.expandImage(record.id)}
            />
          ),
          accessibleLabel: resolve(msg`Image attachment, ${{ name: record.name }}`),
          preview: {
            name: record.name,
            sizeBytes: record.sizeBytes,
            previewUrl: record.previewUrl,
            failure: upload?.status === "failed" ? upload.reason : undefined,
          },
        };
      },
    },
    file: {
      chip: (entry, { actions, resolvedTheme, resolve, locale, onRemove }) => {
        if (entry.kind !== "file") return null;
        const { record, upload } = entry;
        const needsReattach = composerFileNeedsReattach(record);
        const size = formatAttachmentSize(record.sizeBytes, resolve, locale);
        const duration = voiceMessageDuration(record);
        if (duration !== null && !needsReattach && upload?.status !== "failed") {
          return {
            trigger: (
              <InlineAudioPreview
                name={record.name}
                voiceDuration={duration}
                file={record.file}
                environmentId={record.uploadEnvironmentId ?? actions.environmentId ?? undefined}
                resource={
                  !record.file && record.uploadedAttachmentId
                    ? {
                        _tag: "attachment",
                        attachmentId: record.uploadedAttachmentId,
                        fileName: record.name,
                        mimeType: record.mimeType,
                        disposition: "inline",
                      }
                    : undefined
                }
                onOpen={() => actions.openFile(record.id)}
                onRemove={onRemove}
              />
            ),
            accessibleLabel: resolve(msg("Voice")),
            preview: {
              name: record.name,
              sizeBytes: record.sizeBytes,
              mimeType: record.mimeType,
              file: record.file ?? undefined,
              failure: undefined,
              needsReattach,
            },
          };
        }
        const isVideo = videoMimeType(record) !== null;
        return {
          trigger: (
            <UploadFileChip
              upload={upload}
              uploadKey={record.id}
              name={record.name}
              svgPreview={
                videoMimeType(record) === null &&
                (record.mimeType === "image/svg+xml" || /\.svg$/i.test(record.name))
                  ? {
                      file: record.file,
                      environmentId: record.uploadEnvironmentId,
                      attachmentId: record.uploadedAttachmentId,
                    }
                  : undefined
              }
              size={size}
              isVideo={isVideo}
              theme={resolvedTheme}
              error={upload?.status === "failed"}
              unresolved={needsReattach}
              accessibleLabel={
                isVideo && !needsReattach
                  ? resolve(msg`Preview video attachment, ${{ name: record.name }}, ${{ size }}`)
                  : resolve(msg`File attachment, ${{ name: record.name }}, ${{ size }}`)
              }
              onOpen={
                needsReattach
                  ? undefined
                  : () => (isVideo ? actions.expandVideo(record.id) : actions.openFile(record.id))
              }
            />
          ),
          accessibleLabel: resolve(msg`File attachment, ${{ name: record.name }}`),
          preview: {
            name: record.name,
            sizeBytes: record.sizeBytes,
            mimeType: record.mimeType,
            file: record.file ?? undefined,
            failure: upload?.status === "failed" ? upload.reason : undefined,
            needsReattach,
          },
        };
      },
    },
    terminal: {
      chip: (entry, { resolve }) => {
        if (entry.kind !== "terminal") return null;
        const label = terminalContextDisplayLabel(entry.record, resolve);
        const expired = isTerminalContextExpired(entry.record);
        return {
          trigger: <TerminalChipTrigger label={label} expired={expired} />,
          accessibleLabel: resolve(msg`Terminal excerpt, ${{ label }}`),
          preview: {
            label,
            terminalLabel: entry.record.terminalLabel,
            lineStart: entry.record.lineStart,
            lineEnd: entry.record.lineEnd,
            text: entry.record.text,
            styledText: entry.record.styledText,
            expired,
          },
        };
      },
    },
    element: {
      chip: (entry, { resolve }) =>
        entry.kind === "element"
          ? buttonContextChip(
              {
                kind: "element",
                icon: <MousePointerClickIcon />,
                label: entry.record.label,
                kindLabel: resolve(msg("Browser element")),
                preview: { record: entry.record },
              },
              resolve,
            )
          : null,
    },
    "preview-annotation": {
      chip: (entry, { resolve }) =>
        entry.kind === "preview-annotation"
          ? buttonContextChip(
              {
                kind: "preview-annotation",
                icon: <MousePointerClickIcon />,
                label: previewAnnotationContextLabel(entry.record, resolve),
                kindLabel: resolve(msg("Preview annotation")),
                preview: {
                  record: previewAnnotationContextRecord(entry.record),
                  screenshotUrl:
                    entry.record.screenshot?.dataUrl || entry.screenshot?.previewUrl || null,
                },
              },
              resolve,
            )
          : null,
    },
    "review-comment": {
      chip: (entry, { actions, resolve }) => {
        if (entry.kind !== "review-comment") return null;
        const comment = entry.record;
        const label = reviewCommentContextLabel(comment, resolve);
        const isPullRequest = isPullRequestSummaryContext(comment);
        const kindLabel = isPullRequest
          ? pullRequestContextKindLabel(comment, resolve)
          : resolve(msg("Review comment"));
        const kind = isPullRequest
          ? PULL_REQUEST_CHIP_KINDS[pullRequestContextDisplayState(comment) ?? "unknown"]
          : "review-comment";
        const preview = {
          comment,
          environmentId: actions.environmentId,
          workspaceRoot: actions.cwd,
        };
        if (isPullRequest && comment.pullRequest !== undefined) {
          return {
            trigger: (
              <PullRequestChipTrigger
                metadata={comment.pullRequest}
                label={label}
                kindLabel={kindLabel}
                kind={kind}
                onOpen={actions.openPullRequest}
              />
            ),
            accessibleLabel: `${kindLabel}, ${label}`,
            preview,
          };
        }
        return {
          trigger: (
            <ContextChipButton
              kind={kind}
              icon={isPullRequest ? <PullRequestGlyph.pullRequest /> : <MessageCircleIcon />}
              label={label}
              aria-label={resolve(msg`${{ label: `${kindLabel}, ${label}` }}. Show details`)}
            />
          ),
          accessibleLabel: `${kindLabel}, ${label}`,
          preview,
        };
      },
    },
    mention: {
      chip: (entry, { actions, resolvedTheme, resolve }) => {
        if (entry.kind !== "mention") return null;
        const { path } = entry.record;
        const fileTag = (
          <FileTagChipContent
            path={path}
            environmentId={actions.environmentId}
            cwd={actions.cwd}
            label={basenameOfPath(path)}
            theme={resolvedTheme}
          />
        );
        return {
          trigger: isDetachedChatWindow ? (
            <ContextChip
              kind="mention"
              aria-label={path}
              contentEditable={false}
              spellCheck={false}
              data-composer-mention-chip="true"
            >
              {fileTag}
            </ContextChip>
          ) : (
            <ContextChip
              kind="mention"
              render={<button type="button" />}
              onClick={() => actions.openMention(path)}
              aria-label={resolve(msg`Preview ${{ path }}`)}
              contentEditable={false}
              spellCheck={false}
              data-composer-mention-chip="true"
            >
              {fileTag}
            </ContextChip>
          ),
          accessibleLabel: path,
          preview: { path, environmentId: actions.environmentId, cwd: actions.cwd },
        };
      },
    },
    skill: {
      chip: (entry, { actions, resolve }) => {
        if (entry.kind !== "skill") return null;
        const { label, description, path } = entry.record;
        return buttonContextChip(
          {
            kind: "skill",
            icon: <SkillChipIcon />,
            label,
            kindLabel: resolve(msg("Skill")),
            preview: {
              label,
              description,
              onOpenInstructions:
                path && actions.environmentId && !isDetachedChatWindow
                  ? () => actions.openMention(path)
                  : undefined,
            },
          },
          resolve,
        );
      },
    },
    thread: {
      chip: (entry, { actions, resolve }) => {
        if (entry.kind !== "thread") return null;
        const unreadable =
          actions.environmentId !== null && entry.record.environmentId !== actions.environmentId;
        return {
          trigger: <ThreadChipTrigger record={entry.record} unreadable={unreadable} />,
          accessibleLabel: resolve(msg`Thread, ${{ title: entry.record.title }}`),
          preview: { record: entry.record, unreadable },
        };
      },
    },
    environment: {
      chip: (entry, { resolve }) =>
        entry.kind === "environment"
          ? {
              trigger: <EnvironmentContextChip record={entry.record} />,
              accessibleLabel: resolve(msg`Machine, ${{ label: entry.record.label }}`),
              preview: {},
            }
          : null,
    },
    ...integrationComposerContextHandlers,
  },
  fallback: (_kind, _entry, context) => <UnresolvedContextChip label={context.label} />,
});

/** A composer chip for a record the draft holds, such as a `$skill` or `@path` in the prompt. */
export function ComposerContextRecordChip(props: {
  entry: ComposerContextChipEntry;
  label: string;
}): ReactElement {
  const actions = use(ComposerContextActionsContext);
  const { resolvedTheme } = useTheme();
  const resolve = useMessages();
  const locale = useFormattingLocale();
  return composerContextPresentationRegistry.render(props.entry.kind, props.entry, {
    label: props.label,
    actions,
    resolvedTheme,
    resolve,
    locale,
  });
}

/** Compact chip for one reference. Unknown kinds and missing records use the registry fallback. */
export function ComposerContextReferenceChip(props: {
  onRemove?: () => void;
  kind: string;
  contextId: string;
  label: string;
}): ReactElement {
  const records = use(ComposerContextRecordsContext);
  const actions = use(ComposerContextActionsContext);
  const { resolvedTheme } = useTheme();
  const resolve = useMessages();
  const locale = useFormattingLocale();
  return composerContextPresentationRegistry.render(props.kind, records.get(props.contextId), {
    onRemove: props.onRemove,
    label: props.label,
    actions,
    resolvedTheme,
    resolve,
    locale,
  });
}
