import type { Msg } from "gt-react-native";
import {
  msg,
  T,
  useGT,
  useMessages,
  Var,
  select,
  part as gtPart,
  plural as gtPlural,
} from "gt-react-native";

import { Button } from "./ui/Button";
import * as Dialog from "./ui/Dialog";
import { useOpenPullRequest } from "../native/useOpenPullRequest";
import { SourceFileSurface } from "../features/files/SourceFileSurface";
import { filePreviewKind } from "@t3tools/shared/filePreview";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type {
  ComposerContextRecord,
  ElementContextSource,
} from "@t3tools/contracts/composerContext";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { formatAttachmentSize } from "@t3tools/client-runtime/state/attachments";
import { useFormattingLocale } from "../i18n/formattingLocale";
import { sourceControlClients } from "@t3tools/client-runtime/source-control-clients";
import { changeRequestTermKind } from "../lib/changeRequestTerm";
import { videoMimeType } from "@t3tools/shared/video";
import { useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ReviewCommentCard, useReviewCommentColors } from "../features/review/ReviewCommentCard";
import { reviewCommentRangeText } from "../features/review/reviewCommentSelection";
import {
  composerAttachmentInlineUri,
  isFileBackedComposerAttachment,
  type DraftComposerAttachment,
} from "../lib/composerImages";
import { contextImageGallery } from "../lib/contextImageGallery";
import { composerObjectLinkNoun } from "@t3tools/source-control-definitions/composerObjectLinks";
import { tryOpenExternalUrl } from "../lib/openExternalUrl";
import {
  contextRepositoryOutcomeLabel,
  describeContextRepositoryGitStatus,
} from "@t3tools/client-runtime/context-repositories";
import {
  parseThreadTabSummary,
  threadTabSummaryTools,
  type ThreadTabSummaryRole,
} from "@t3tools/client-runtime/thread-tab-summary";
import { FilePreviewModal, type FilePreviewSource } from "./ui/FilePreviewModal";
import { VideoPreviewModal } from "./ui/VideoPreviewModal";
import { granolaNoteDetail } from "./GranolaNotePickerSheet";
import { ComposerContextAttachment } from "./ComposerContextAttachment";
import { AppText as Text } from "./ui/AppText";
import { Sheet } from "./ui/Sheet";
import { useAppearancePreferences } from "../features/settings/appearance/AppearancePreferencesProvider";
import { getMobileTerminalTheme } from "../features/terminal/terminalTheme";

const LINEAR_OBJECT_TYPE_LABELS = {
  project: msg({ context: "Linear object type" })`Project`,
  document: msg({ context: "Linear object type" })`Document`,
  initiative: msg({ context: "Linear object type" })`Initiative`,
} as const;

const GITHUB_REF_TYPE_LABELS = {
  release: msg({ context: "GitHub ref type" })`Release`,
  tag: msg({ context: "GitHub ref type" })`Tag`,
  branch: msg({ context: "GitHub ref type" })`Branch`,
  commit: msg({ context: "GitHub ref type" })`Commit`,
  file: msg({ context: "GitHub ref type" })`File`,
  "workflow-run": msg("Workflow run"),
  "workflow-job": msg("Workflow job"),
} as const;

const THREAD_TAB_SUMMARY_ROLE_LABELS = {
  user: msg({ context: "message author role" })`User`,
  assistant: msg({ context: "message author role" })`Agent`,
  reasoning: msg({ context: "message author role" })`Thinking`,
  tools: msg({ context: "message author role" })`Tools`,
  error: msg({ context: "message author role" })`Error`,
} as const satisfies Record<ThreadTabSummaryRole, string | Msg>;

/* oxlint-disable react/no-array-index-key -- Captured summaries are immutable text snapshots without entry IDs. */
function ThreadTabSummaryFields(props: { summary: string }) {
  const gt = useGT();
  const m = useMessages();
  const { monoFontFamily } = useAppearancePreferences();
  const chats = (() => parseThreadTabSummary(props.summary))();
  if (chats === null) return <ContextField label={gt`Summary`} value={props.summary} />;
  return chats.map((chat, chatIndex) => {
    const fileCount = chat.files.length + chat.moreFiles;
    const facts = [
      chats.length > 1 ? chat.title : null,
      chat.latestTurn ? gt`Latest turn ${{ turn: chat.latestTurn }}` : null,
      fileCount > 0
        ? gt`${gtPlural({ count: fileCount }, { one: gtPart`${{ count: fileCount }} file changed`, other: gtPart`${{ count: fileCount }} files changed` })}`
        : null,
    ].filter((fact) => fact !== null);
    return (
      <View key={chatIndex} className="gap-3">
        {facts.length > 0 ? (
          <Text className="text-sm text-foreground-muted">{facts.join(" · ")}</Text>
        ) : null}
        <ContextField
          label={gt`Files changed`}
          code
          value={
            chat.files.length > 0
              ? [
                  ...chat.files,
                  ...(chat.moreFiles > 0 ? [gt`…and ${{ count: chat.moreFiles }} more`] : []),
                ].join("\n")
              : null
          }
        />
        <ContextField label={gt`Latest plan`} value={chat.plan} />
        {chat.blocks.length === 0 ? (
          <Text className="text-sm text-foreground-muted">{gt`No messages yet.`}</Text>
        ) : null}
        {chat.blocks.map((block, index) =>
          block.kind === "omitted" ? (
            <Text key={index} className="text-center text-sm text-foreground-muted">
              {gt`${gtPlural({ count: block.turns }, { one: gtPart`${{ count: block.turns }} earlier turn not included`, other: gtPart`${{ count: block.turns }} earlier turns not included` })}`}
            </Text>
          ) : (
            <View
              key={index}
              className={
                block.role === "user" && index > 0 ? "gap-1 border-t border-border pt-3" : "gap-1"
              }
            >
              <Text className="text-xs text-foreground-muted">
                {m(THREAD_TAB_SUMMARY_ROLE_LABELS[block.role])}
              </Text>
              {block.role === "tools" ? (
                threadTabSummaryTools(block.text).map((tool, toolIndex) => (
                  <Text
                    key={toolIndex}
                    selectable
                    numberOfLines={2}
                    className={
                      tool.failed
                        ? "text-sm text-danger-foreground"
                        : "text-sm text-foreground-muted"
                    }
                    style={{ fontFamily: monoFontFamily }}
                  >
                    {tool.failed ? gt`${{ label: tool.label }} (failed)` : tool.label}
                  </Text>
                ))
              ) : (
                <Text
                  selectable
                  className={
                    block.role === "error"
                      ? "text-base text-danger-foreground"
                      : block.role === "reasoning"
                        ? "text-base italic text-foreground-muted"
                        : "text-base text-foreground"
                  }
                >
                  {block.text}
                </Text>
              )}
            </View>
          ),
        )}
      </View>
    );
  });
}

/* oxlint-enable react/no-array-index-key */

function ContextField(props: {
  label: string;
  value: string | null | undefined;
  code?: boolean;
  language?: "html" | "css";
}) {
  if (!props.value) return null;
  return (
    <View className="gap-1">
      <Text className="text-xs text-foreground-muted">{props.label}</Text>
      {props.code && props.language ? (
        <View
          className="overflow-hidden rounded-xl border border-border"
          style={{ height: Math.min(260, Math.max(100, props.value.split("\n").length * 22 + 36)) }}
        >
          <SourceFileSurface
            embedded
            contents={props.value}
            path={props.language === "html" ? "element.html" : "styles.css"}
          />
        </View>
      ) : (
        <Text
          selectable
          className={props.code ? "font-mono text-sm text-foreground" : "text-base text-foreground"}
        >
          {props.value}
        </Text>
      )}
    </View>
  );
}

// FilePreviewSession reads a new source for the same file after its viewer closed as a re-tap and
// presents it again, so a source rebuilt on each render must stay the one the preview opened with.
function OpenedFilePreview(props: {
  readonly source: FilePreviewSource;
  readonly onRequestClose: () => void;
}) {
  const [source] = useState(props.source);
  return <FilePreviewModal source={source} onRequestClose={props.onRequestClose} />;
}

function ContextSource(props: { source: ElementContextSource | null }) {
  const gt = useGT();
  const source = props.source;
  if (!source) return null;
  const location = source.fileName
    ? `${source.fileName}${source.lineNumber !== null ? `:${source.lineNumber}${source.columnNumber !== null ? `:${source.columnNumber}` : ""}` : ""}`
    : null;
  return (
    <ContextField
      label={gt({ context: "where an element is defined in source code" })`Source`}
      value={[source.functionName, location].filter(Boolean).join("\n")}
      code
    />
  );
}

export function ComposerContextSheet(props: {
  readonly label: string;
  readonly record: ComposerContextRecord | undefined;
  readonly onClose: () => void;
  readonly onRemove?: () => void;
  readonly onOpenAttachment?: () => void;
  readonly onOpenPullRequest?: () => void;
  readonly skillDescription?: string;
  readonly onOpenSkill?: () => void;
  readonly onOpenThread?: (thread: ScopedThreadRef) => void;
  readonly environmentId?: EnvironmentId;
  readonly projectId?: ProjectId;
  readonly records?: ReadonlyArray<ComposerContextRecord>;
  readonly attachments?: ReadonlyArray<DraftComposerAttachment>;
}) {
  const openPullRequest = useOpenPullRequest({
    context:
      props.environmentId && props.projectId
        ? { environmentId: props.environmentId, projectId: props.projectId }
        : undefined,
  });
  const gt = useGT();
  const m = useMessages();
  const locale = useFormattingLocale();
  const reviewColors = useReviewCommentColors();
  const insets = useSafeAreaInsets();
  const { themeId, customThemes, themeAppearance } = useAppearancePreferences();
  const terminalTheme = getMobileTerminalTheme(themeId, themeAppearance, customThemes);
  const record = props.record;
  const localAttachment =
    record && "attachmentId" in record
      ? props.attachments?.find((entry) => entry.id === record.attachmentId)
      : undefined;
  const localFile =
    localAttachment && isFileBackedComposerAttachment(localAttachment)
      ? localAttachment
      : undefined;
  if (record && !("payload" in record) && (record.kind === "image" || record.kind === "file")) {
    const mimeType = videoMimeType(record) ?? record.mimeType;
    const previewKind = filePreviewKind(record, { richDocuments: false });
    const resource = {
      _tag: "attachment" as const,
      attachmentId: record.attachmentId,
      fileName: record.name,
      mimeType,
    };
    const remoteSource = props.environmentId
      ? { environmentId: props.environmentId, resource }
      : null;
    if (videoMimeType(record)) {
      if (localFile?.type === "file") {
        return (
          <VideoPreviewModal
            source={{ type: "local", attachment: localFile }}
            onRequestClose={props.onClose}
          />
        );
      }
      if (remoteSource && !localFile) {
        return (
          <VideoPreviewModal
            source={{
              type: "media",
              name: record.name,
              mimeType,
              ...remoteSource,
              actionsSource: { name: record.name, mimeType, ...remoteSource },
            }}
            onRequestClose={props.onClose}
          />
        );
      }
    } else if (record.kind === "image" || previewKind === "image" || previewKind === "pdf") {
      const inlineUri = composerAttachmentInlineUri(localAttachment);
      const source = localFile
        ? { attachment: localFile }
        : inlineUri
          ? { uri: inlineUri }
          : remoteSource;
      if (source) {
        return (
          <OpenedFilePreview
            key={record.contextId}
            source={{
              kind: record.kind === "image" || previewKind === "image" ? "image" : "pdf",
              name: record.name,
              ...source,
              gallery: contextImageGallery(
                props.records ?? [],
                props.attachments ?? [],
                props.environmentId,
              ),
              actionsSource: { name: record.name, mimeType, ...source },
            }}
            onRequestClose={props.onClose}
          />
        );
      }
    }
  }
  const attachmentRecord =
    record && "attachmentId" in record
      ? record
      : record?.kind === "preview-annotation" && "screenshotContextId" in record
        ? props.records?.find(
            (entry) => entry.contextId === record.screenshotContextId && "attachmentId" in entry,
          )
        : undefined;
  const pullRequestUrl =
    record?.kind === "review-comment" && "pullRequest" in record
      ? record.pullRequest?.url
      : undefined;
  const term = changeRequestTermKind(
    (
      (pullRequestUrl ? sourceControlClients.findByChangeRequestUrl(pullRequestUrl) : undefined) ??
      sourceControlClients.get(undefined)
    ).changeRequest,
  );
  const terminal = record?.kind === "terminal" && !("payload" in record) ? record : null;
  return (
    <Sheet title={terminal?.terminalLabel ?? props.label} onClose={props.onClose}>
      <ScrollView
        nestedScrollEnabled
        className="flex-1"
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={{
          paddingHorizontal: 20,
          paddingTop: 12,
          gap: 16,
          paddingBottom: Math.max(20, insets.bottom),
        }}
      >
        {terminal ? (
          <Text className="text-sm text-foreground-muted">
            <T>
              Lines <Var>{terminal.lineStart}</Var>–<Var>{terminal.lineEnd}</Var>
            </T>
          </Text>
        ) : null}
        {!record ? (
          <Text className="text-foreground">
            <T>
              Context unavailable. The reference was copied without its payload. Copy it again from
              the original message or remove it.
            </T>
          </Text>
        ) : "payload" in record ? (
          <Text className="text-foreground">
            <T>
              This context type is not supported by this version of the app. Its payload will be
              preserved when sent.
            </T>
          </Text>
        ) : (
          <>
            {record.kind === "terminal" ? (
              <View
                className="overflow-hidden rounded-xl"
                style={{ backgroundColor: terminalTheme.background }}
              >
                <ScrollView
                  horizontal
                  showsHorizontalScrollIndicator
                  contentContainerStyle={{ padding: 12 }}
                >
                  <Text
                    selectable
                    className="font-mono text-sm text-foreground"
                    style={{
                      fontSize: 13,
                      lineHeight: 20,
                      color: terminalTheme.foreground,
                    }}
                  >
                    {record.text}
                  </Text>
                </ScrollView>
              </View>
            ) : null}
            {record.kind === "review-comment" ? (
              <>
                {record.pullRequest ? (
                  <ContextField
                    label={`#${record.pullRequest.number} · ${
                      record.pullRequest.isDraft
                        ? gt({ context: "pull request state" })`draft`
                        : record.pullRequest.state === "open"
                          ? gt({ context: "pull request state" })`open`
                          : record.pullRequest.state === "closed"
                            ? gt({ context: "pull request state" })`closed`
                            : gt({ context: "pull request state" })`merged`
                    }`}
                    value={`${record.pullRequest.title}\n${record.pullRequest.headBranch} → ${record.pullRequest.baseBranch}`}
                  />
                ) : null}
                {!record.sectionId.startsWith("pull-request:") ? (
                  <>
                    <ReviewCommentCard
                      comment={{
                        ...record,
                        id: record.contextId,
                        rangeLabel: reviewCommentRangeText(record.rangeLabel, m),
                      }}
                      colors={reviewColors}
                    />
                  </>
                ) : null}
              </>
            ) : null}
            {record.kind === "preview-annotation" ? (
              <>
                <ContextField
                  label={gt({ context: "web page" })`Page`}
                  value={record.pageTitle ?? record.pageUrl}
                />
                <ContextField label={gt`URL`} value={record.pageUrl} />
                <ContextField label={gt({ context: "noun" })`Comment`} value={record.comment} />
                <ContextField
                  label={gt({ context: "selected part of a web page" })`Selection`}
                  value={record.targetSummary}
                />
                <ContextField
                  label={gt`Requested changes`}
                  value={record.styleChanges.join("\n")}
                />
                {record.elements?.map(
                  (element, index) => (
                    /* oxlint-disable react/no-array-index-key -- Captured DOM elements are a fixed snapshot without persistent element IDs. */ <View
                      key={`${element.selector ?? element.tagName}:${index}`}
                      className="gap-3"
                    >
                      <ContextField
                        label={gt({ context: "HTML element on a web page" })`Element`}
                        value={element.componentName ?? element.tagName}
                      />
                      <ContextField
                        label={gt({ context: "CSS selector" })`Selector`}
                        value={element.selector}
                        code
                      />
                      <ContextSource source={element.source} />
                      <ContextField
                        label={gt`HTML`}
                        value={element.htmlPreview}
                        code
                        language="html"
                      />
                      <ContextField
                        label={gt({ context: "CSS styles" })`Styles`}
                        value={element.styles}
                        code
                        language="css"
                      />
                    </View>
                  ) /* oxlint-enable react/no-array-index-key */,
                )}
              </>
            ) : null}
            {record.kind === "element" ? (
              <>
                <ContextField label={gt({ context: "web page" })`Page`} value={record.pageUrl} />
                <ContextField
                  label={gt({ context: "HTML element on a web page" })`Element`}
                  value={record.componentName ?? record.tagName}
                />
                <ContextField
                  label={gt({ context: "CSS selector" })`Selector`}
                  value={record.selector}
                  code
                />
                <ContextSource source={record.source} />
                <ContextField label={gt`HTML`} value={record.htmlPreview} code language="html" />
                <ContextField
                  label={gt({ context: "CSS styles" })`Styles`}
                  value={record.styles}
                  code
                  language="css"
                />
              </>
            ) : null}
            {record.kind === "linear-issue" ? (
              <View className="gap-3">
                <View className="gap-1">
                  <Text selectable className="text-lg font-t3-semibold text-foreground">
                    {record.title}
                  </Text>
                  <Text className="text-sm text-foreground-muted">
                    {record.identifier} · {record.stateName}
                  </Text>
                </View>
                {/^https?:\/\//i.test(record.url) ? (
                  <Pressable
                    accessibilityRole="link"
                    onPress={() => {
                      void tryOpenExternalUrl(record.url, "linear").then((opened) => {
                        if (!opened)
                          Dialog.alert(
                            gt`Could not open ${{ product: "Linear" }}`,
                            gt`Try again later.`,
                          );
                      });
                    }}
                    className="rounded-xl bg-subtle p-4"
                  >
                    <Text className="text-foreground">{gt`Open in ${{ product: "Linear" }}`}</Text>
                  </Pressable>
                ) : null}
                {/* Plain text like the other captured context here: exactly what the agent received. */}
                <Text selectable className="text-sm text-foreground">
                  {record.markdown}
                </Text>
              </View>
            ) : null}
            {record.kind === "linear-object" ? (
              <View className="gap-3">
                <View className="gap-1">
                  <Text selectable className="text-lg font-t3-semibold text-foreground">
                    {record.title}
                  </Text>
                  <Text className="text-sm text-foreground-muted">
                    {m(LINEAR_OBJECT_TYPE_LABELS[record.objectType])}
                    {record.status === null ? "" : ` · ${record.status}`}
                  </Text>
                </View>
                {/^https?:\/\//i.test(record.url) ? (
                  <Pressable
                    accessibilityRole="link"
                    onPress={() => {
                      void tryOpenExternalUrl(record.url, "linear").then((opened) => {
                        if (!opened)
                          Dialog.alert(
                            gt`Could not open ${{ product: "Linear" }}`,
                            gt`Try again later.`,
                          );
                      });
                    }}
                    className="rounded-xl bg-subtle p-4"
                  >
                    <Text className="text-foreground">{gt`Open in ${{ product: "Linear" }}`}</Text>
                  </Pressable>
                ) : null}
                {/* Plain text like the other captured context here: exactly what the agent received. */}
                <Text selectable className="text-sm text-foreground">
                  {record.markdown}
                </Text>
              </View>
            ) : null}
            {record.kind === "github-issue" ? (
              <View className="gap-3">
                <View className="gap-1">
                  <Text selectable className="text-lg font-t3-semibold text-foreground">
                    {record.title}
                  </Text>
                  <Text className="text-sm text-foreground-muted">
                    {record.repository}#{record.number} ·{" "}
                    {record.state === "open"
                      ? gt({ context: "issue state" })`Open`
                      : gt({ context: "issue state" })`Closed`}
                  </Text>
                </View>
                {/^https?:\/\//i.test(record.url) ? (
                  <Pressable
                    accessibilityRole="link"
                    onPress={() => {
                      void tryOpenExternalUrl(record.url, "github-issue").then((opened) => {
                        if (!opened)
                          Dialog.alert(
                            gt`Could not open ${{ product: "GitHub" }}`,
                            gt`Try again later.`,
                          );
                      });
                    }}
                    className="rounded-xl bg-subtle p-4"
                  >
                    <Text className="text-foreground">{gt`Open on ${{ product: "GitHub" }}`}</Text>
                  </Pressable>
                ) : null}
                {/* Plain text like the other captured context here: exactly what the agent received. */}
                <Text selectable className="text-sm text-foreground">
                  {record.markdown}
                </Text>
              </View>
            ) : null}
            {record.kind === "github-ref" ? (
              <View className="gap-3">
                <View className="gap-1">
                  <Text selectable className="text-lg font-t3-semibold text-foreground">
                    {record.title}
                  </Text>
                  <Text className="text-sm text-foreground-muted">
                    {record.refType === "workflow-run" || record.refType === "workflow-job"
                      ? record.repository
                      : `${record.repository}@${record.refType === "commit" || /^[0-9a-f]{40}$/i.test(record.ref) ? record.ref.slice(0, 7) : record.ref}`}{" "}
                    · {m(GITHUB_REF_TYPE_LABELS[record.refType])}
                  </Text>
                </View>
                {/^https?:\/\//i.test(record.url) ? (
                  <Pressable
                    accessibilityRole="link"
                    onPress={() => {
                      void tryOpenExternalUrl(record.url, "markdown-link").then((opened) => {
                        if (!opened)
                          Dialog.alert(
                            gt`Could not open ${{ product: "GitHub" }}`,
                            gt`Try again later.`,
                          );
                      });
                    }}
                    className="rounded-xl bg-subtle p-4"
                  >
                    <Text className="text-foreground">{gt`Open on ${{ product: "GitHub" }}`}</Text>
                  </Pressable>
                ) : null}
                {/* Plain text like the other captured context here: exactly what the agent received. */}
                <Text selectable className="text-sm text-foreground">
                  {record.markdown}
                </Text>
              </View>
            ) : null}
            {record.kind === "notion-page" ? (
              <View className="gap-3">
                <View className="gap-1">
                  <Text selectable className="text-lg font-t3-semibold text-foreground">
                    {record.title}
                  </Text>
                </View>
                {/^https?:\/\//i.test(record.url) ? (
                  <Pressable
                    accessibilityRole="link"
                    onPress={() => {
                      void tryOpenExternalUrl(record.url, "markdown-link").then((opened) => {
                        if (!opened)
                          Dialog.alert(
                            gt`Could not open ${{ product: "Notion" }}`,
                            gt`Try again later.`,
                          );
                      });
                    }}
                    className="rounded-xl bg-subtle p-4"
                  >
                    <Text className="text-foreground">{gt`Open in ${{ product: "Notion" }}`}</Text>
                  </Pressable>
                ) : null}
                {record.block?.text ? (
                  <Text
                    selectable
                    className="border-l-2 border-border pl-3 text-sm text-foreground-muted"
                  >
                    {record.block.text}
                  </Text>
                ) : null}
                {record.discussion?.comments.map((comment, index) => (
                  // oxlint-disable-next-line react/no-array-index-key -- comments carry no id of their own
                  <Text key={index} selectable className="text-sm text-foreground">
                    <Text className="font-t3-semibold">{comment.author}</Text> {comment.text}
                  </Text>
                ))}
                {/* Plain text like the other captured context here: exactly what the agent received. */}
                <Text selectable className="text-sm text-foreground">
                  {record.markdown}
                </Text>
              </View>
            ) : null}
            {record.kind === "google-file" ? (
              <View className="gap-3">
                <View className="gap-1">
                  <Text selectable className="text-lg font-t3-semibold text-foreground">
                    {record.title}
                  </Text>
                </View>
                {/^https?:\/\//i.test(record.url) ? (
                  <Pressable
                    accessibilityRole="link"
                    onPress={() => {
                      void tryOpenExternalUrl(record.url, "markdown-link").then((opened) => {
                        if (!opened)
                          Dialog.alert(
                            gt`Could not open ${{ product: "Google" }}`,
                            gt`Try again later.`,
                          );
                      });
                    }}
                    className="rounded-xl bg-subtle p-4"
                  >
                    <Text className="text-foreground">{gt`Open in ${{ product: "Google" }}`}</Text>
                  </Pressable>
                ) : null}
                {/* Plain text like the other captured context here: exactly what the agent received. */}
                <Text selectable className="text-sm text-foreground">
                  {record.markdown}
                </Text>
              </View>
            ) : null}
            {record.kind === "granola-note" ? (
              <View className="gap-3">
                <View className="gap-1">
                  <Text selectable className="text-lg font-t3-semibold text-foreground">
                    {record.title}
                  </Text>
                  {record.meetingAt || record.participants ? (
                    <Text className="text-sm text-foreground-muted">
                      {granolaNoteDetail(record)}
                    </Text>
                  ) : null}
                </View>
                {/^https?:\/\//i.test(record.url) ? (
                  <Pressable
                    accessibilityRole="link"
                    onPress={() => {
                      void tryOpenExternalUrl(record.url, "markdown-link").then((opened) => {
                        if (!opened)
                          Dialog.alert(
                            gt`Could not open ${{ product: "Granola" }}`,
                            gt`Try again later.`,
                          );
                      });
                    }}
                    className="rounded-xl bg-subtle p-4"
                  >
                    <Text className="text-foreground">{gt`Open in ${{ product: "Granola" }}`}</Text>
                  </Pressable>
                ) : null}
                {/* Plain text like the other captured context here: exactly what the agent received. */}
                <Text selectable className="text-sm text-foreground">
                  {record.markdown}
                </Text>
              </View>
            ) : null}
            {record.kind === "devin-review" ? (
              <View className="gap-3">
                <View className="gap-1">
                  <Text selectable className="text-lg font-t3-semibold text-foreground">
                    {record.title}
                  </Text>
                  <Text className="text-sm text-foreground-muted">
                    {`${record.repository}#${record.number} · ${record.openFindingCount} open ${record.openFindingCount === 1 ? "finding" : "findings"}`}
                  </Text>
                </View>
                {/^https?:\/\//i.test(record.url) ? (
                  <Pressable
                    accessibilityRole="link"
                    onPress={() => {
                      void tryOpenExternalUrl(record.url, "markdown-link").then((opened) => {
                        if (!opened)
                          Dialog.alert(
                            gt`Could not open ${{ product: "Devin" }}`,
                            gt`Try again later.`,
                          );
                      });
                    }}
                    className="rounded-xl bg-subtle p-4"
                  >
                    <Text className="text-foreground">{gt`Open in ${{ product: "Devin" }}`}</Text>
                  </Pressable>
                ) : null}
                {/* Plain text like the other captured context here: exactly what the agent received. */}
                <Text selectable className="text-sm text-foreground">
                  {record.markdown}
                </Text>
              </View>
            ) : null}
            {record.kind === "prompt-link" ? (
              <View className="gap-3">
                <View className="gap-1">
                  <Text selectable className="text-lg font-t3-semibold text-foreground">
                    {gt`${{ product: "T3 Code" }} prompt link`}
                  </Text>
                  {record.target ? (
                    <Text className="text-sm text-foreground-muted">{record.target}</Text>
                  ) : null}
                </View>
                {/* Plain text like the other captured context here: exactly what the agent received. */}
                {record.prompt !== null ? (
                  <Text selectable className="text-sm text-foreground">
                    {record.prompt}
                  </Text>
                ) : null}
              </View>
            ) : null}
            {record.kind === "web-page" ? (
              <View className="gap-3">
                <View className="gap-1">
                  <Text selectable className="text-lg font-t3-semibold text-foreground">
                    {record.title}
                  </Text>
                  {record.siteName === null ? null : (
                    <Text className="text-sm text-foreground-muted">{record.siteName}</Text>
                  )}
                </View>
                {/^https?:\/\//i.test(record.url) ? (
                  <Pressable
                    accessibilityRole="link"
                    onPress={() => {
                      void tryOpenExternalUrl(record.url, "markdown-link").then((opened) => {
                        if (!opened)
                          Dialog.alert(gt`Could not open the link`, gt`Try again later.`);
                      });
                    }}
                    className="rounded-xl bg-subtle p-4"
                  >
                    <Text className="text-foreground">{gt`Open link`}</Text>
                  </Pressable>
                ) : null}
                {record.description === null ? null : (
                  <Text selectable className="text-sm text-foreground">
                    {record.description}
                  </Text>
                )}
              </View>
            ) : null}
            {record.kind === "unread-link" ? (
              <View className="gap-3">
                <View className="gap-1">
                  <Text selectable className="text-lg font-t3-semibold text-foreground">
                    {record.reason === "timed-out"
                      ? gt`Loading this ${{ noun: composerObjectLinkNoun(record.linkKind) }} timed out`
                      : gt`Could not read this ${{ noun: composerObjectLinkNoun(record.linkKind) }}`}
                  </Text>
                  <Text className="text-sm text-foreground-muted">
                    <T>The agent receives the link, not its contents.</T>
                  </Text>
                </View>
                {/^https?:\/\//i.test(record.url) ? (
                  <Pressable
                    accessibilityRole="link"
                    onPress={() => {
                      void tryOpenExternalUrl(record.url, "markdown-link").then((opened) => {
                        if (!opened)
                          Dialog.alert(gt`Could not open the link`, gt`Try again later.`);
                      });
                    }}
                    className="rounded-xl bg-subtle p-4"
                  >
                    <Text className="text-foreground">{gt`Open link`}</Text>
                  </Pressable>
                ) : null}
                <Text selectable className="text-sm text-foreground">
                  {record.url}
                </Text>
              </View>
            ) : null}
            {record.kind === "slack-thread" ? (
              <View className="gap-3">
                <View className="gap-1">
                  <Text selectable className="text-lg font-t3-semibold text-foreground">
                    {record.title}
                  </Text>
                  <Text className="text-sm text-foreground-muted">
                    {record.scope === "channel"
                      ? record.channelLabel
                      : `${record.channelLabel} · ${record.authorName}`}
                    {record.replyCount > 0
                      ? ` · ${record.replyCount} ${record.replyCount === 1 ? "reply" : "replies"}`
                      : ""}
                  </Text>
                </View>
                {/^https?:\/\//i.test(record.url) ? (
                  <Pressable
                    accessibilityRole="link"
                    onPress={() => {
                      void tryOpenExternalUrl(record.url, "slack").then((opened) => {
                        if (!opened)
                          Dialog.alert(
                            gt`Could not open ${{ product: "Slack" }}`,
                            gt`Try again later.`,
                          );
                      });
                    }}
                    className="rounded-xl bg-subtle p-4"
                  >
                    <Text className="text-foreground">{gt`Open in ${{ product: "Slack" }}`}</Text>
                  </Pressable>
                ) : null}
                {/* Plain text like the other captured context here: exactly what the agent received. */}
                <Text selectable className="text-sm text-foreground">
                  {record.markdown}
                </Text>
              </View>
            ) : null}
            {record.kind === "slack-resource" ? (
              <View className="gap-3">
                <Text selectable className="text-lg font-t3-semibold text-foreground">
                  {record.title}
                </Text>
                {/^https?:\/\//i.test(record.url) ? (
                  <Pressable
                    accessibilityRole="link"
                    onPress={() => {
                      void tryOpenExternalUrl(record.url, "slack").then((opened) => {
                        if (!opened)
                          Dialog.alert(
                            gt`Could not open ${{ product: "Slack" }}`,
                            gt`Try again later.`,
                          );
                      });
                    }}
                    className="rounded-xl bg-subtle p-4"
                  >
                    <Text className="text-foreground">{gt`Open in ${{ product: "Slack" }}`}</Text>
                  </Pressable>
                ) : null}
                {/* Plain text like the other captured context here: exactly what the agent received. */}
                <Text selectable className="text-sm text-foreground">
                  {record.markdown}
                </Text>
              </View>
            ) : null}
            {record.kind === "discord-thread" ? (
              <View className="gap-3">
                <View className="gap-1">
                  <Text selectable className="text-lg font-t3-semibold text-foreground">
                    {record.title}
                  </Text>
                  <Text className="text-sm text-foreground-muted">
                    {record.channelLabel} · {record.authorName}
                    {record.replyCount > 0
                      ? ` · ${record.replyCount} ${record.replyCount === 1 ? "reply" : "replies"}`
                      : ""}
                  </Text>
                </View>
                {/^https?:\/\//i.test(record.url) ? (
                  <Pressable
                    accessibilityRole="link"
                    onPress={() => {
                      void tryOpenExternalUrl(record.url, "discord").then((opened) => {
                        if (!opened)
                          Dialog.alert(
                            gt`Could not open ${{ product: "Discord" }}`,
                            gt`Try again later.`,
                          );
                      });
                    }}
                    className="rounded-xl bg-subtle p-4"
                  >
                    <Text className="text-foreground">{gt`Open in ${{ product: "Discord" }}`}</Text>
                  </Pressable>
                ) : null}
                {/* Plain text like the other captured context here: exactly what the agent received. */}
                <Text selectable className="text-sm text-foreground">
                  {record.markdown}
                </Text>
              </View>
            ) : null}
            {record.kind === "thread-tab" ? (
              <View className="gap-3">
                <ContextField label={gt({ context: "noun" })`Chat`} value={record.title} />
                {/* What the agent receives in place of the other chat, laid out by turn. */}
                <ThreadTabSummaryFields summary={record.summary} />
              </View>
            ) : null}
            {record.kind === "repository" ? (
              <View className="gap-3">
                <ContextField
                  label={gt({ context: "noun" })`Repository`}
                  value={record.nameWithOwner}
                />
                <ContextField
                  label={gt({ context: "git remote URL" })`Remote`}
                  value={record.remoteUrl}
                />
                <ContextField
                  label={gt({ context: "noun, cloning a repository" })`Clone`}
                  value={
                    record.outcome
                      ? contextRepositoryOutcomeLabel(record.outcome, m)
                      : gt`Cloned into the workspace's context folder as ${{ directory: record.directoryName }} when sent, unless it is already there.`
                  }
                />
                <ContextField label={gt`Detail`} value={record.outcome?.detail} />
                <ContextField
                  // oxlint-disable-next-line t3code/no-untranslated-copy -- product name
                  label="Git"
                  value={
                    record.outcome?.git
                      ? describeContextRepositoryGitStatus(record.outcome.git, m)
                      : null
                  }
                />
              </View>
            ) : null}
            {record.kind === "image" ? (
              <ContextField
                label={gt({ context: "noun" })`File`}
                value={`${record.mimeType} · ${formatAttachmentSize(record.sizeBytes, m, locale)}`}
              />
            ) : null}
            {record.kind === "mention" ? (
              <ContextField label={gt({ context: "file path" })`Path`} value={record.path} code />
            ) : null}
            {record.kind === "thread" ? (
              <View className="gap-3">
                <ContextField label={gt({ context: "noun" })`Thread`} value={record.title} />
                {props.onOpenThread ? (
                  <Button
                    label={gt`Open thread`}
                    tone="secondary"
                    onPress={() =>
                      props.onOpenThread?.({
                        environmentId: record.environmentId,
                        threadId: record.threadId,
                      })
                    }
                    fullWidth
                  />
                ) : null}
              </View>
            ) : null}
            {record.kind === "subagent" ? (
              <View className="gap-3">
                <ContextField
                  label={gt({ context: "noun" })`Agent`}
                  value={`@${record.handle}`}
                  code
                />
                <ContextField label={gt({ context: "noun" })`Title`} value={record.title} />
                <ContextField label={gt`Status when referenced`} value={record.status} />
                {/* Exactly what the agent receives about the referenced agent. */}
                <ContextField label={gt({ context: "noun" })`Task`} value={record.prompt} />
                <ContextField label={gt({ context: "noun" })`Result`} value={record.result} />
                {props.onOpenThread && record.childThreadId !== null ? (
                  <Pressable
                    accessibilityRole="button"
                    onPress={() =>
                      record.childThreadId !== null &&
                      props.onOpenThread?.({
                        environmentId: record.environmentId,
                        threadId: record.childThreadId,
                      })
                    }
                    className="rounded-xl bg-subtle p-4"
                  >
                    <Text className="text-foreground">{gt`Open agent`}</Text>
                  </Pressable>
                ) : null}
              </View>
            ) : null}
            {record.kind === "model" ? (
              <View className="gap-3">
                <ContextField
                  label={gt({ context: "AI model" })`Model`}
                  value={`${record.modelName} (${record.model})`}
                />
                <ContextField
                  label={gt({ context: "AI provider" })`Provider`}
                  value={`${record.instanceName} · ${record.providerInstanceId}`}
                />
                <ContextField
                  label={gt({ context: "model options" })`Traits`}
                  value={
                    record.options.length > 0
                      ? record.options
                          .map((option) => `${option.label}: ${option.valueLabel}`)
                          .join("\n")
                      : gt`None set; uses the model's defaults.`
                  }
                />
                <ContextField
                  label={gt({ context: "time a note was written" })`Written`}
                  value={new Date(record.writtenAt).toLocaleString()}
                />
              </View>
            ) : null}
            {record.kind === "environment" ? (
              <ContextField label={gt({ context: "computer" })`Machine`} value={record.label} />
            ) : null}
            {record.kind === "skill" ? (
              <View className="gap-3">
                <ContextField label={gt({ context: "agent skill" })`Skill`} value={record.name} />
                <ContextField
                  label={gt`Description`}
                  value={props.skillDescription ?? gt`No description is available for this skill.`}
                />
                {props.onOpenSkill ? (
                  <Button
                    label={gt`View instructions`}
                    tone="secondary"
                    onPress={props.onOpenSkill}
                    fullWidth
                  />
                ) : null}
              </View>
            ) : null}
          </>
        )}
        {attachmentRecord && "attachmentId" in attachmentRecord ? (
          <ComposerContextAttachment
            key={JSON.stringify([
              props.environmentId,
              attachmentRecord.attachmentId,
              props.attachments?.find((entry) => entry.id === attachmentRecord.attachmentId)
                ?.fileUri,
            ])}
            record={attachmentRecord}
            environmentId={props.environmentId}
            attachment={props.attachments?.find(
              (entry) => entry.id === attachmentRecord.attachmentId,
            )}
          />
        ) : null}
        {pullRequestUrl && /^https?:\/\//i.test(pullRequestUrl) ? (
          <Pressable
            accessibilityRole="link"
            onPress={() => {
              props.onClose();
              void openPullRequest(pullRequestUrl).catch(() =>
                Dialog.alert(
                  gt`Could not open ${select(
                    { term },
                    {
                      mr: "merge request",
                      cr: "change request",
                      other: "pull request",
                    },
                  )}`,
                  gt`Try again when connected.`,
                ),
              );
            }}
            className="rounded-xl bg-subtle p-4"
          >
            <Text className="text-foreground">
              {gt`Open ${select(
                { term },
                {
                  mr: "merge request",
                  cr: "change request",
                  other: "pull request",
                },
              )}`}
            </Text>
          </Pressable>
        ) : null}
        {props.onOpenAttachment ? (
          <Button
            label={gt`Open attachment`}
            tone="secondary"
            onPress={props.onOpenAttachment}
            fullWidth
          />
        ) : null}
        {props.onOpenPullRequest && !pullRequestUrl ? (
          <Button
            label={gt`Open ${select(
              { term },
              {
                mr: "merge request",
                cr: "change request",
                other: "pull request",
              },
            )}`}
            tone="secondary"
            onPress={props.onOpenPullRequest}
            fullWidth
          />
        ) : null}
        {props.onRemove ? (
          <Button
            label={gt`Remove from draft`}
            tone="secondary"
            onPress={props.onRemove}
            fullWidth
          />
        ) : null}
      </ScrollView>
    </Sheet>
  );
}
