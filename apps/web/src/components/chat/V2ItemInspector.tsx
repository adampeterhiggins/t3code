import { ToolPathText } from "./ToolPathText";
import { T, Var, useGT, useMessages } from "gt-react";
import { systemNoticeLabel } from "@t3tools/client-runtime/contract-labels";
import { providerErrorPresentation } from "@t3tools/client-runtime/work-log/presentation";
import type { ToolCallDiffTarget } from "../../diffPanelStore";
import type { EnvironmentId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2ProjectedTurnItem,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import { formatPathsForWorkspace } from "@t3tools/client-runtime/work-log/command-display";

import {
  fileChangeDiffWithheld,
  fileChangePreviewText,
  fileReadExcerpt,
  fileSearchFailureText,
  isJsonToolText,
  toolArgumentLanguage,
  toolCallLines,
  turnItemDetailRevision,
  turnItemNeedsDetailFetch,
  turnItemOutputImages,
  turnItemOutputText,
  turnItemReadFile,
} from "@t3tools/client-runtime/work-log/item-detail";
import { resolveToolPreview } from "@t3tools/client-runtime/work-log/tool-preview";
import { useFormattingLocale } from "~/i18n/I18nProvider";
import { ExternalLinkIcon } from "lucide-react";
import { memo, type ReactNode, Suspense, use } from "react";
import { useRenderedAppearance } from "../../hooks/useTheme";
import { useDiffThemeName } from "../../lib/diffRendering";
import { getSyntaxHighlighterPromise } from "../../lib/syntaxHighlighting";
import { RenderErrorBoundary } from "../RenderErrorBoundary";

import { cn } from "../../lib/utils";
import { useTurnItemDetail } from "../../state/queries";
import { useV2ItemSupport } from "../../state/v2ItemSupport";
import { Button } from "../ui/button";
import ChatMarkdown from "../ChatMarkdown";
import { ChatMarkdownAssetImage } from "./ChatMarkdownMedia";
import { PreviewCornerAction } from "./PreviewCornerAction";
import { ToolCallBody as ToolPreviewBody } from "../ToolCallBody";
import { FileReadResult } from "./FileReadResult";
import { FileSearchResults } from "./FileSearchResults";
import {
  CommandOutputNotice,
  CommandOutputPanel,
  useCommandOutputStreaming,
} from "./CommandOutputPanel";
import type { ExpandedImagePreview } from "./ExpandedImagePreview";
import { ReadFileView } from "./ReadFileView";
import { ShellCommandBlock } from "./ShellCommandBlock";
import { parseJsonDocument, ToolJsonTree } from "./ToolJsonTree";
import { ToolPreviewCard } from "./ToolPreviewCard";
import { WebToolDetail } from "./WebToolDetail";
import type { TurnItemSource } from "./timelineRowContext";
import {
  fileChangeInspectorPaths,
  fileReadNotFoundText,
  fileSearchInspectorShowsPattern,
  labelNamesFile,
} from "./V2ItemInspector.logic";

interface V2ItemInspectorProps {
  readonly projectedItem: OrchestrationV2ProjectedTurnItem;
  readonly environmentId: EnvironmentId;
  readonly cwd?: string | undefined;
  readonly workspaceRoot?: string | undefined;
  /** Omit a command's text when the surrounding surface already shows it, as the hover preview does. */
  readonly hideCommand?: boolean | undefined;
  /** The command preview's output disclosure already shows its exit code. */
  readonly hideExitCode?: boolean | undefined;
  /** Hover previews and expanded command rows opt in; other expanded rows stay plain. */
  readonly highlightSyntax?: boolean | undefined;
  readonly onOpenThread: (threadId: ThreadId) => void;
  readonly onOpenTurnDiff?: ((runId: RunId, filePath?: string) => void) | undefined;
  readonly onRollbackCheckpoint?:
    | ((input: { readonly checkpointId: string; readonly scopeId: string }) => void)
    | undefined;
  readonly onOpenToolDiff?: ((target: ToolCallDiffTarget) => void) | undefined;
  readonly onImageExpand?: ((preview: ExpandedImagePreview) => void) | undefined;
  /**
   * The hover card already shows Open diff, Open fork, or Open subagent thread
   * in its header corner.
   */
  readonly hidePreviewActions?: boolean | undefined;
  /** The hover card header already shows Open thread. */
  readonly hideOpenThread?: boolean | undefined;
  readonly previewFooter?: ReactNode;
  readonly source?: TurnItemSource | undefined;
  readonly rowLabel?: string | undefined;
}

function jsonWithWrapPoints(text: string): ReactNode {
  if (!/[,:]/u.test(text)) return text;
  const parts: ReactNode[] = [];
  let start = 0;
  for (const { index } of text.matchAll(/[,:](?!\s)/gu)) {
    const end = index + 1;
    parts.push(text.slice(start, end), <wbr key={end} />);
    start = end;
  }
  parts.push(text.slice(start));
  return parts;
}

function SyntaxTokens({
  text,
  language,
}: {
  readonly text: string;
  readonly language: "json" | "typescript" | "html";
}) {
  const diffThemeName = useDiffThemeName(useRenderedAppearance());
  const highlighter = use(getSyntaxHighlighterPromise(language));
  const { tokens } = highlighter.codeToTokens(text, {
    lang: language,
    theme: diffThemeName,
  });
  return tokens.flatMap((line, lineIndex) => [
    lineIndex > 0 ? "\n" : "",
    ...line.map((token) => (
      <span key={token.offset} style={{ color: token.color }}>
        {language === "json" ? jsonWithWrapPoints(token.content) : token.content}
      </span>
    )),
  ]);
}

const monoClassName =
  "font-mono text-(length:--font-size-code,var(--text-2xs)) leading-relaxed whitespace-pre-wrap break-words select-text";

function StructuredValue({
  value,
  highlightJson = false,
  language,
  inline = false,
}: {
  readonly value: unknown;
  readonly highlightJson?: boolean;
  readonly language?: "typescript" | "html" | "json";
  readonly inline?: boolean;
}) {
  const text = typeof value === "string" ? value : JSON.stringify(value, null, 2);
  if (!text) return null;
  const syntax = language ?? (highlightJson && isJsonToolText(text) ? "json" : undefined);
  const fallback = syntax === "json" ? jsonWithWrapPoints(text) : text;
  const Tag = inline ? "span" : "pre";
  return (
    <Tag
      aria-keyshortcuts={inline ? undefined : "Space Shift+Space"}
      className={
        inline ? undefined : cn("max-h-80 overflow-auto text-muted-foreground", monoClassName)
      }
    >
      {syntax ? (
        <RenderErrorBoundary fallback={fallback}>
          <Suspense fallback={fallback}>
            <SyntaxTokens text={text} language={syntax} />
          </Suspense>
        </RenderErrorBoundary>
      ) : (
        fallback
      )}
    </Tag>
  );
}

function useFetchedTurnItem(
  projectedItem: OrchestrationV2ProjectedTurnItem,
  environmentId: EnvironmentId,
  source: TurnItemSource | undefined,
  skip = false,
) {
  const wireItem = projectedItem.item;
  const fetches = !skip && (turnItemNeedsDetailFetch(wireItem) || fileChangeDiffWithheld(wireItem));
  const detail = useTurnItemDetail(
    fetches
      ? {
          environmentId,
          threadId: projectedItem.sourceThreadId,
          itemId: projectedItem.sourceItemId,
          revision: turnItemDetailRevision(wireItem),
        }
      : null,
    source?.detail,
  );
  const fetchedItem = detail.data?.item;
  const item = fetchedItem?.type === wireItem.type ? fetchedItem : wireItem;
  return {
    item,
    output: {
      output: turnItemOutputText(item),
      readFile: turnItemReadFile(item),
      images: turnItemOutputImages(item),
      environmentId,
      pending: item === wireItem && detail.isPending,
      unavailable: item === wireItem && detail.data?.item === null,
      error: item === wireItem ? detail.error : null,
      empty: fetches && item !== wireItem,
    },
  };
}

interface ToolOutputState {
  readonly output: string | null;
  /** Fork: a file read's contents, shown as source instead of `output`. */
  readonly readFile?: ReturnType<typeof turnItemReadFile> | undefined;
  readonly images: ReturnType<typeof turnItemOutputImages>;
  readonly environmentId: EnvironmentId;
  readonly pending: boolean;
  readonly unavailable: boolean;
  readonly error: string | null;
  readonly empty: boolean;
  readonly onImageExpand?: ((preview: ExpandedImagePreview) => void) | undefined;
  /** Anchors links in markdown output. */
  readonly cwd?: string | undefined;
}

function ToolOutputImages(
  props: Pick<ToolOutputState, "images" | "environmentId" | "onImageExpand">,
) {
  const gt = useGT();
  return props.images.map((resource) => (
    <ChatMarkdownAssetImage
      key={resource.index}
      environmentId={props.environmentId}
      resource={resource}
      alt={gt`Tool output image`}
      maxHeightRem={16}
      onImageExpand={props.onImageExpand}
    />
  ));
}

// Markdown results (search results, fetched pages) open with a heading.
const MARKDOWN_HEADING = /^#{1,6} \S/;

/**
 * Tool output text. A structured tool's JSON shows as a tree and its markdown rendered;
 * a command's output stays the text the terminal printed.
 */
function ToolOutputText(props: {
  readonly text: string;
  readonly cwd: string | undefined;
  readonly structured: boolean;
}) {
  const { text, cwd, structured } = props;
  const json = (() => (structured ? parseJsonDocument(text) : null))();
  if (json) return <ToolJsonTree value={json} />;
  if (structured && MARKDOWN_HEADING.test(text.trimStart())) {
    return (
      <div className="max-h-80 overflow-auto font-sans whitespace-normal text-foreground/85">
        <ChatMarkdown text={text} cwd={cwd} />
      </div>
    );
  }
  return <div className="max-h-80 overflow-auto text-muted-foreground">{text}</div>;
}

export function TurnItemDetailStatus(props: {
  readonly pending: boolean;
  readonly error: string | null;
  readonly unavailable?: boolean;
}) {
  const gt = useGT();
  if (props.pending) {
    return (
      <div className="text-muted-foreground text-xs italic">
        <T>Loading output…</T>
      </div>
    );
  }
  if (props.unavailable) {
    return (
      <div className="text-muted-foreground text-xs italic">
        {gt`Output is no longer available.`}
      </div>
    );
  }
  if (props.error) {
    return (
      <div className="text-destructive text-xs">
        <T>
          Couldn&apos;t load output: <Var>{props.error}</Var>
        </T>
      </div>
    );
  }
  return null;
}

function ToolOutput(props: ToolOutputState & { readonly structured?: boolean }) {
  const gt = useGT();
  const images = <ToolOutputImages {...props} />;
  const text = props.readFile ? (
    <ReadFileView file={props.readFile} className="max-h-80" />
  ) : props.output ? (
    <ToolOutputText text={props.output} cwd={props.cwd} structured={props.structured ?? false} />
  ) : props.pending ? (
    <div className="text-muted-foreground italic">
      <T>Loading output…</T>
    </div>
  ) : props.unavailable ? (
    <div className="text-muted-foreground italic">{gt`Output is no longer available.`}</div>
  ) : props.error ? (
    <div className="text-destructive">
      <T>
        Couldn&apos;t load output: <Var>{props.error}</Var>
      </T>
    </div>
  ) : props.empty && props.images.length === 0 ? (
    <div className="text-muted-foreground italic">
      <T>No output.</T>
    </div>
  ) : null;
  return (
    <>
      {images}
      {text}
    </>
  );
}

export function FetchedToolOutput(props: {
  readonly projectedItem: OrchestrationV2ProjectedTurnItem;
  readonly environmentId: EnvironmentId;
  readonly fileRead: boolean;
  readonly cwd: string | undefined;
  readonly workspaceRoot: string | undefined;
  readonly fallbackBody: ReactNode;
  readonly onImageExpand?: ((preview: ExpandedImagePreview) => void) | undefined;
  readonly source?: TurnItemSource | undefined;
  readonly showsViewedImage?: boolean;
}) {
  const { item, output } = useFetchedTurnItem(
    props.projectedItem,
    props.environmentId,
    props.source,
  );
  const excerpt =
    props.fileRead && !props.showsViewedImage && output.images.length === 0
      ? fileReadExcerpt(item)
      : null;
  if (excerpt) return <FileReadResult excerpt={excerpt} workspaceRoot={props.workspaceRoot} />;

  const missingFile = props.fileRead ? fileReadNotFoundText(item, output.output, props.cwd) : null;
  if (missingFile && output.images.length === 0) {
    return <p className={cn(monoClassName, "wrap-anywhere text-destructive")}>{missingFile}</p>;
  }

  const showFallback = !(props.fileRead && item.status === "failed" && output.pending);
  return (
    <>
      {showFallback ? props.fallbackBody : null}
      <div className={cn("mt-1.5 space-y-1.5", monoClassName)}>
        <ToolOutput
          {...output}
          empty={output.empty && !props.showsViewedImage}
          onImageExpand={props.onImageExpand}
        />
      </div>
    </>
  );
}

function ToolCallBody(
  props: ToolOutputState & {
    readonly tool: Extract<OrchestrationV2TurnItem, { type: "dynamic_tool" }>;
    readonly highlightSyntax?: boolean | undefined;
  },
) {
  const call = toolCallLines({ args: props.tool.input });
  return (
    <div className={cn("space-y-1.5", monoClassName)}>
      {call.args ? (
        <div className="text-foreground/85">
          {call.args.map((argument) => {
            const { key, text, inlineJson } = argument;
            const language = toolArgumentLanguage(argument, props.tool);
            return (
              <div key={key}>
                <span className="text-muted-foreground">{key} </span>
                {language ? (
                  <StructuredValue value={text} language={language} inline={inlineJson} />
                ) : (
                  text
                )}
              </div>
            );
          })}
        </div>
      ) : null}
      {call.argsText ? (
        <StructuredValue value={call.argsText} highlightJson={props.highlightSyntax ?? false} />
      ) : null}
      <ToolOutput {...props} structured />
    </div>
  );
}

/** Fork: an edit's bounded unified diff, once the stored item has been fetched. */
function FileChangePreview(props: {
  readonly preview: string | null;
  readonly pending: boolean;
  readonly workspaceRoot: string | undefined;
}) {
  if (props.preview === null) {
    return props.pending ? (
      <div className="text-muted-foreground italic">
        <T>Loading diff…</T>
      </div>
    ) : null;
  }
  // Line counts already sit beside the file name; the preview adds the diff.
  const diff = props.preview
    .split("\n\n")
    .filter((block) => !/^\+\d+, −\d+ lines$/.test(block))
    .join("\n\n");
  return diff ? (
    <ToolPreviewBody
      className="max-h-80 text-muted-foreground"
      text={formatPathsForWorkspace(diff, props.workspaceRoot)}
    />
  ) : null;
}

export const V2ItemInspector = memo(function V2ItemInspector(props: V2ItemInspectorProps) {
  const messages = useMessages();
  const gt = useGT();
  const m = useMessages();
  const locale = useFormattingLocale();
  const formatDiffCount = new Intl.NumberFormat(locale).format;
  // Command rows stream their output, including the final output, from the server.
  const environmentStreamsOutput = useCommandOutputStreaming(props.environmentId);
  const streamsOutput =
    (props.source === undefined
      ? environmentStreamsOutput
      : props.source.commandOutput !== undefined) &&
    props.projectedItem.item.type === "command_execution";
  const fetched = useFetchedTurnItem(
    props.projectedItem,
    props.environmentId,
    props.source,
    streamsOutput,
  );
  const item = fetched.item;
  const filePaths =
    item.type === "file_change" ? fileChangeInspectorPaths(item, props.workspaceRoot) : null;
  const showFileChangeCounts =
    item.type === "file_change" && (item.additions !== undefined || item.deletions !== undefined);
  const rowNamesFile =
    filePaths?.filePath != null && labelNamesFile(props.rowLabel ?? "", filePaths.filePath);
  const fileSearchFailure = item.type === "file_search" ? fileSearchFailureText(item) : null;
  const outputState = fetched.output;
  const preview = (() => resolveToolPreview(item, messages))();
  const support = useV2ItemSupport({
    environmentId: props.environmentId,
    sourceThreadId: props.projectedItem.sourceThreadId,
    sourceItemId: props.projectedItem.sourceItemId,
  });
  const showsOutputStatus =
    outputState.pending || outputState.unavailable || outputState.error !== null;
  return (
    <div
      className={cn("space-y-2 text-xs", item.type === "command_execution" && "pt-1")}
      data-v2-item-inspector={item.type}
    >
      {item.type === "reasoning" && (item.text || showsOutputStatus) ? (
        <div className="space-y-1.5">
          {item.text ? (
            <div className="rounded-md border border-border/45 bg-muted/15 p-2 italic text-muted-foreground">
              <ChatMarkdown
                text={item.text}
                cwd={props.cwd}
                threadRef={{
                  environmentId: props.environmentId,
                  threadId: props.projectedItem.sourceThreadId,
                }}
                lineBreaks
              />
            </div>
          ) : null}
          {showsOutputStatus ? <ToolOutput {...outputState} output={null} empty={false} /> : null}
        </div>
      ) : null}

      {item.type === "command_execution" ? (
        <ShellCommandBlock
          command={props.hideCommand ? undefined : item.input}
          status={
            !props.hideExitCode && item.exitCode !== undefined && item.exitCode !== 0 ? (
              <span className="shrink-0 font-mono text-destructive">
                <T>
                  exit <Var>{item.exitCode}</Var>
                </T>
              </span>
            ) : null
          }
        >
          {streamsOutput ? (
            <CommandOutputPanel
              environmentId={props.environmentId}
              threadId={props.projectedItem.sourceThreadId}
              itemId={props.projectedItem.sourceItemId}
              source={props.source?.commandOutput}
              resizable="full"
            />
          ) : (
            <>
              <ToolOutput {...outputState} onImageExpand={props.onImageExpand} />
              {item.savedOutputPath !== undefined ? (
                <CommandOutputNotice path={item.savedOutputPath} />
              ) : null}
            </>
          )}
        </ShellCommandBlock>
      ) : null}

      {item.type === "file_change" && filePaths ? (
        <div className="space-y-2">
          <div className="flex items-baseline justify-between gap-3">
            <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1">
              {filePaths.filePath !== null &&
              !(rowNamesFile && (showFileChangeCounts || props.onOpenToolDiff)) ? (
                <span className="font-mono text-muted-foreground">
                  <ToolPathText
                    text={filePaths.filePath}
                    environmentId={props.environmentId}
                    workspaceRoot={props.workspaceRoot}
                    pathOnly
                  />
                </span>
              ) : null}
              {showFileChangeCounts ? (
                <span
                  role="group"
                  aria-label={gt`${{ additions: item.additions ?? 0 }} additions, ${{ deletions: item.deletions ?? 0 }} deletions`}
                >
                  <span aria-hidden="true" className="text-diff-addition">
                    +{formatDiffCount(item.additions ?? 0)}
                  </span>{" "}
                  <span aria-hidden="true" className="text-diff-deletion">
                    -{formatDiffCount(item.deletions ?? 0)}
                  </span>
                </span>
              ) : null}
            </div>
            {props.onOpenToolDiff && !props.hidePreviewActions ? (
              <Button
                size="xs"
                variant="outline"
                onClick={() =>
                  props.onOpenToolDiff?.({
                    threadId: props.projectedItem.sourceThreadId,
                    itemId: props.projectedItem.sourceItemId,
                    revision: turnItemDetailRevision(item),
                  })
                }
              >
                <ExternalLinkIcon />
                <T>Open tool diff</T>
              </Button>
            ) : null}
            {!props.hidePreviewActions &&
            item.runId !== null &&
            props.onOpenTurnDiff !== undefined ? (
              <PreviewCornerAction
                onClick={() => props.onOpenTurnDiff?.(item.runId!, item.fileName)}
              >
                <T>Open diff</T>
              </PreviewCornerAction>
            ) : null}
          </div>
          {item.status === "failed" && item.diffStr?.trim() ? (
            <StructuredValue value={item.diffStr} />
          ) : null}
          <FileChangePreview
            preview={fileChangePreviewText(item)}
            pending={outputState.pending}
            workspaceRoot={props.workspaceRoot}
          />
          {filePaths.lines.length > 0 && item.changes !== undefined ? (
            <ul className="space-y-1 font-mono text-muted-foreground">
              {item.changes.map((change) => (
                <li key={JSON.stringify([change.operation, change.oldPath, change.path])}>
                  {change.operation}{" "}
                  {change.oldPath ? (
                    <>
                      <ToolPathText
                        text={change.oldPath}
                        environmentId={props.environmentId}
                        workspaceRoot={props.workspaceRoot}
                        pathOnly
                      />
                      {" → "}
                    </>
                  ) : null}
                  <ToolPathText
                    text={change.path}
                    environmentId={props.environmentId}
                    workspaceRoot={props.workspaceRoot}
                    pathOnly
                  />
                  {change.fileType || change.mimeType
                    ? ` (${[change.fileType, change.mimeType].filter(Boolean).join(", ")})`
                    : ""}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}

      {item.type === "file_search" && fileSearchInspectorShowsPattern(item) ? (
        <div className={cn("text-foreground/85", monoClassName)}>{item.pattern}</div>
      ) : null}

      {item.type === "web_search" && item.patterns?.length ? (
        <div className={cn("text-foreground/85", monoClassName)}>{item.patterns.join("\n")}</div>
      ) : null}

      {fileSearchFailure ? (
        <pre
          aria-keyshortcuts="Space Shift+Space"
          className={cn("max-h-80 overflow-auto text-destructive", monoClassName)}
        >
          {fileSearchFailure}
        </pre>
      ) : item.type === "file_search" && item.results?.length ? (
        <FileSearchResults
          environmentId={props.environmentId}
          pattern={item.pattern}
          results={item.results}
          workspaceRoot={props.workspaceRoot}
        />
      ) : null}

      {item.type === "web_search" ? (
        <WebToolDetail
          item={item}
          cwd={props.cwd}
          threadRef={{ environmentId: props.environmentId, threadId: item.threadId }}
        />
      ) : null}

      {item.type === "dynamic_tool" ? (
        preview ? (
          <ToolPreviewCard
            preview={preview}
            onImageExpand={props.onImageExpand}
            environmentId={props.environmentId}
            threadId={props.projectedItem.sourceThreadId}
            cwd={props.cwd}
            onOpenThread={props.onOpenThread}
            hideOpenThread={props.hideOpenThread}
            footer={props.previewFooter}
            images={<ToolOutputImages {...outputState} onImageExpand={props.onImageExpand} />}
            raw={
              <ToolCallBody
                tool={item}
                highlightSyntax={props.highlightSyntax}
                {...outputState}
                images={[]}
              />
            }
          />
        ) : (
          <ToolCallBody
            tool={item}
            highlightSyntax={props.highlightSyntax}
            {...outputState}
            onImageExpand={props.onImageExpand}
          />
        )
      ) : null}

      {item.type === "approval_request" ? <StructuredValue value={item.prompt} /> : null}
      {item.type === "user_input_request" ? (
        <StructuredValue
          value={item.questions
            .map((question) =>
              [question.question, ...question.options.map((option) => `• ${option.label}`)].join(
                "\n",
              ),
            )
            .join("\n\n")}
        />
      ) : null}
      {item.type === "notification" ? (
        <ToolOutput
          {...outputState}
          output={outputState.output ?? (outputState.empty ? item.summary : null)}
        />
      ) : null}
      {item.type === "system_notice" ? (
        <StructuredValue value={systemNoticeLabel(item.message, m)} />
      ) : null}
      {item.type === "error" ? (
        <StructuredValue value={providerErrorPresentation(item, m, locale).detail} />
      ) : null}
      {item.type === "todo_list" ? (
        <StructuredValue
          value={item.steps
            .map(
              (step) =>
                `${step.status === "completed" ? "✓" : step.status === "running" ? "◉" : "○"} ${step.text}`,
            )
            .join("\n")}
        />
      ) : null}

      {item.type === "checkpoint" ? (
        <div className="flex items-baseline justify-between gap-3">
          <span className="text-muted-foreground">
            {support.checkpoint?.status ?? item.status} · {item.files.length} files
          </span>
          {props.onRollbackCheckpoint && support.checkpoint?.status === "ready" ? (
            <PreviewCornerAction
              onClick={() =>
                props.onRollbackCheckpoint?.({
                  checkpointId: item.checkpointId,
                  scopeId: item.scopeId,
                })
              }
            >
              <T>Roll back</T>
            </PreviewCornerAction>
          ) : null}
        </div>
      ) : null}

      {item.type === "fork" && !props.hidePreviewActions ? (
        <div className="flex justify-end">
          <PreviewCornerAction onClick={() => props.onOpenThread(item.targetThreadId)}>
            <T>Open fork</T>
          </PreviewCornerAction>
        </div>
      ) : null}

      {item.type === "subagent" && item.childThreadId !== null && !props.hidePreviewActions ? (
        <div className="flex justify-end">
          <PreviewCornerAction onClick={() => props.onOpenThread(item.childThreadId!)}>
            <T>Open subagent thread</T>
          </PreviewCornerAction>
        </div>
      ) : null}

      {item.type === "handoff" ? (
        <div className="space-y-1 text-muted-foreground">
          <p>
            {item.fromProviderInstanceIds.join(", ")} → {item.toProviderInstanceId}
          </p>
          <p>
            {item.strategy.replaceAll("_", " ")} · {support.contextHandoff?.status ?? item.status}
          </p>
          {support.contextTransfer ? (
            <p>
              <T>
                Transfer <Var>{support.contextTransfer.type.replaceAll("_", " ")}</Var> ·{" "}
                <Var>{support.contextTransfer.status}</Var>
              </T>
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
});
