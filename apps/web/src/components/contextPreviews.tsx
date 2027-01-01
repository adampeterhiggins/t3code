import { textDirection } from "~/textDirection";
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { formatAttachmentSize } from "@t3tools/client-runtime/state/attachments";
import {
  agentFleetEntryFromRuntime,
  deriveThreadAgentFleet,
} from "@t3tools/client-runtime/state/agent-fleet";
import type { RuntimeSubagent } from "@t3tools/client-runtime/state/subagentRuntime";
import type {
  ElementContextRecord,
  PreviewAnnotationContextRecord,
  SubagentContextRecord,
} from "@t3tools/contracts/composerContext";
import type { EnvironmentId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2RemoteTaskChild } from "@t3tools/contracts/orchestrationV2";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ServerProviderSkill } from "@t3tools/contracts/server";
import { filePreviewKind } from "@t3tools/shared/filePreview";
import { T, useGT, useMessages, Var } from "gt-react";
import { PaintbrushIcon } from "lucide-react";
import { lazy, Suspense } from "react";

import { useFormattingLocale } from "~/i18n/I18nProvider";
import { preloadChunk, trackRequiredChunkLoad } from "~/lib/chunkReloadGuard";
import { previewAnnotationTargetText } from "~/lib/composerContextRecords";
import type { ReviewCommentContext } from "~/reviewCommentContext";
import { useProject, useThreadProjection } from "~/state/entities";
import ChatMarkdown from "./ChatMarkdown";
import { showAgentInPanel } from "./chat/agentContextMenu";
import {
  AgentPreviewContent,
  useEnvironmentShells,
  useProviderEntries,
} from "./chat/AgentFleetRow";
import { PreviewCornerAction } from "./chat/PreviewCornerAction";
import { WorkspaceEntryTooltip } from "./chat/WorkspaceEntryIcon";
import { ImageAttachmentPreview } from "./contextChipParts";
import { AttachmentQuickLookPreview } from "./files/AttachmentQuickLook";
import { ReadOnlySourcePreview } from "./files/AttachmentFilePreview";
import { PopoverClose } from "./ui/popover";

/*
 * Hover bodies for context kinds that have no better home. Every surface reaches these through
 * the context presentation registry, never directly, so a kind reads the same everywhere.
 */

export interface ImagePreviewProps {
  name: string;
  sizeBytes: number;
  previewUrl: string | undefined;
  /** Why the upload failed, when it did. */
  failure?: string | undefined;
}

export function ImagePreview(props: ImagePreviewProps) {
  return (
    <div className="w-96 max-w-full">
      {props.previewUrl ? <ImageAttachmentPreview url={props.previewUrl} /> : null}
      <AttachmentFacts name={props.name} sizeBytes={props.sizeBytes} failure={props.failure} />
    </div>
  );
}

/** File kinds whose hover card can show their opening contents. */
const QUICK_LOOK_KINDS = new Set(["text", "markdown", "html"]);

export interface FilePreviewProps {
  name: string;
  sizeBytes: number;
  mimeType: string;
  /** The bytes, when this client already holds them; hovering never fetches an upload. */
  file?: Blob | undefined;
  failure?: string | undefined;
  /** A draft file whose bytes were not saved with the draft. */
  needsReattach?: boolean | undefined;
}

export function FilePreview(props: FilePreviewProps) {
  if (props.needsReattach) {
    return (
      <p className="w-96 max-w-full px-3 py-2 text-xs">
        <T>
          <Var>{props.name}</Var> was not saved with this draft. Attach it again to send it.
        </T>
      </p>
    );
  }
  const quickLook = props.file && QUICK_LOOK_KINDS.has(filePreviewKind(props)) ? props.file : null;
  return (
    <div className="w-96 max-w-full">
      {quickLook ? (
        <AttachmentQuickLookPreview file={quickLook} name={props.name} mimeType={props.mimeType} />
      ) : null}
      <AttachmentFacts name={props.name} sizeBytes={props.sizeBytes} failure={props.failure} />
    </div>
  );
}

function AttachmentFacts(props: { name: string; sizeBytes: number; failure?: string | undefined }) {
  const messages = useMessages();
  const locale = useFormattingLocale();
  return (
    <p className="whitespace-pre-wrap wrap-break-word px-3 py-2 text-xs">
      {props.name}
      {"\n"}
      {formatAttachmentSize(props.sizeBytes, messages, locale)}
      {props.failure ? `\n\n${props.failure}` : null}
    </p>
  );
}

export interface MentionPreviewProps {
  path: string;
  /** What to show for the path, such as a link's target with its line. Defaults to the path. */
  label?: string | undefined;
  environmentId: EnvironmentId | null;
  cwd?: string | undefined;
}

export function MentionPreview(props: MentionPreviewProps) {
  return (
    <span className="min-w-0 wrap-anywhere select-text">
      <WorkspaceEntryTooltip
        path={props.path}
        {...(props.label === undefined ? {} : { label: props.label })}
        environmentId={props.environmentId}
        cwd={props.cwd}
      />
    </span>
  );
}

export interface SkillPreviewProps {
  label: string;
  description: string | null;
  /** Opens the skill's instructions file; absent where the file can't be opened. */
  onOpenInstructions?: (() => void) | undefined;
}

/** Long form first: the preview has room for the full description. */
export function skillPreviewDescription(
  skill: Pick<ServerProviderSkill, "description" | "shortDescription">,
): string | null {
  return skill.description?.trim() || skill.shortDescription?.trim() || null;
}

export function SkillPreview(props: SkillPreviewProps) {
  return (
    <div className="space-y-3 p-2 text-sm">
      <div className="flex items-baseline justify-between gap-3">
        <p className="min-w-0 truncate font-medium">{props.label}</p>
        {props.onOpenInstructions ? (
          <PopoverClose render={<PreviewCornerAction />} onClick={props.onOpenInstructions}>
            <T>View instructions</T>
          </PopoverClose>
        ) : null}
      </div>
      {props.description ? (
        <ChatMarkdown text={props.description} cwd={undefined} />
      ) : (
        <T>
          <p>No description is available for this skill.</p>
        </T>
      )}
    </div>
  );
}

export interface ElementPreviewProps {
  record: Pick<
    ElementContextRecord,
    "pageTitle" | "pageUrl" | "selector" | "tagName" | "source" | "htmlPreview" | "styles"
  >;
}

export function ElementPreview({ record }: ElementPreviewProps) {
  const pageLabel = record.pageTitle?.trim() || record.pageUrl;
  const sourceLabel = record.source?.fileName
    ? `${record.source.fileName}${record.source.lineNumber === null ? "" : `:${record.source.lineNumber}`}`
    : null;
  return (
    <div className="max-w-full overflow-hidden rounded-lg border border-border/70 bg-background/70">
      <div className="border-b border-border/70 px-3 py-2.5">
        <div
          className="truncate text-message-foreground text-xs font-medium"
          dir={textDirection(pageLabel)}
        >
          {pageLabel}
        </div>
        <div className="mt-0.5 truncate text-secondary-label text-3xs">{record.pageUrl}</div>
      </div>
      <div className="space-y-2 px-3 py-2.5">
        <div className="flex min-w-0 items-center gap-2 text-xs">
          <code className="truncate text-message-foreground">
            {record.selector || `<${record.tagName}>`}
          </code>
          {sourceLabel ? (
            <span className="ml-auto shrink-0 text-secondary-label">{sourceLabel}</span>
          ) : null}
        </div>
        {record.htmlPreview?.trim() ? (
          <div className="flex h-40 flex-col overflow-hidden rounded border border-border">
            <ReadOnlySourcePreview name="element.html" text={record.htmlPreview} />
          </div>
        ) : null}
        {record.styles?.trim() ? (
          <div className="flex h-32 flex-col overflow-hidden rounded border border-border">
            <ReadOnlySourcePreview name="styles.css" text={record.styles} />
          </div>
        ) : null}
      </div>
    </div>
  );
}

export interface PreviewAnnotationPreviewProps {
  record: Pick<
    PreviewAnnotationContextRecord,
    | "pageTitle"
    | "pageUrl"
    | "comment"
    | "targetSummary"
    | "styleChanges"
    | "elements"
    | "elementIds"
    | "regionCount"
    | "strokeCount"
  >;
  screenshotUrl: string | null;
  onExpandScreenshot?: (() => void) | undefined;
}

export function PreviewAnnotationPreview(props: PreviewAnnotationPreviewProps) {
  const { record } = props;
  const gt = useGT();
  const messages = useMessages();
  const pageLabel = record.pageTitle?.trim() || record.pageUrl || gt`Preview annotation`;
  const elements = record.elements ?? [];
  const screenshot = props.screenshotUrl ? (
    <img
      src={props.screenshotUrl}
      alt={gt`Annotated preview crop`}
      className="max-h-64 w-full object-contain"
    />
  ) : null;
  return (
    <div className="max-w-full overflow-hidden rounded-lg border border-border/70 bg-background/70">
      {screenshot === null ? (
        <div className="border-b border-border/70 bg-muted/40 px-3 py-2 text-secondary-label text-xs">
          <T>Screenshot unavailable</T>
        </div>
      ) : props.onExpandScreenshot ? (
        <button
          type="button"
          className="block max-h-64 w-full cursor-zoom-in overflow-hidden border-b border-border/70 bg-muted"
          aria-label={gt`Expand annotated screenshot`}
          onClick={props.onExpandScreenshot}
        >
          {screenshot}
        </button>
      ) : (
        <div className="max-h-64 overflow-hidden border-b border-border/70 bg-muted">
          {screenshot}
        </div>
      )}
      <div className="min-w-0 px-3 py-2.5">
        <div className="text-message-foreground text-xs font-medium" dir={textDirection(pageLabel)}>
          {pageLabel}
        </div>
        {record.comment ? (
          <div
            className="mt-1 whitespace-pre-wrap wrap-break-word text-sm"
            dir={textDirection(record.comment)}
          >
            {record.comment}
          </div>
        ) : null}
        <div className="mt-1 flex items-center gap-2 text-secondary-label text-3xs">
          {record.targetSummary ? (
            <span dir="auto" className="truncate">
              {previewAnnotationTargetText(record, messages)}
            </span>
          ) : null}
          {record.styleChanges.length > 0 ? (
            <span className="inline-flex shrink-0 items-center gap-1">
              <PaintbrushIcon className="size-3" />
              {record.styleChanges.length}
            </span>
          ) : null}
        </div>
        {elements.length > 0 ? (
          <div className="mt-2 space-y-2 border-t border-border/60 pt-2">
            {elements.map((element) => {
              const source = element.source;
              const sourceLabel = source?.fileName
                ? `${source.fileName}${source.lineNumber === null ? "" : `:${source.lineNumber}`}`
                : null;
              return (
                <div
                  key={`${element.selector}\u0000${element.tagName}\u0000${sourceLabel ?? ""}\u0000${element.htmlPreview}`}
                  className="min-w-0"
                >
                  <div className="flex min-w-0 items-center gap-2 text-xs">
                    <code className="truncate text-message-foreground">
                      {element.selector || `<${element.tagName}>`}
                    </code>
                    {sourceLabel ? (
                      <span className="ml-auto shrink-0 text-secondary-label">{sourceLabel}</span>
                    ) : null}
                  </div>
                  {element.htmlPreview?.trim() ? (
                    <pre className="mt-1 max-h-24 overflow-auto whitespace-pre-wrap rounded bg-muted/60 px-2 py-1.5 text-3xs leading-relaxed">
                      {element.htmlPreview.trim()}
                    </pre>
                  ) : null}
                </div>
              );
            })}
          </div>
        ) : null}
      </div>
    </div>
  );
}

export interface ReviewCommentPreviewProps {
  comment: ReviewCommentContext;
  /** Where the comment's remarks resolve relative links, and its path is shown from. */
  workspaceRoot?: string | undefined;
  markdownCwd?: string | undefined;
  threadRef?: ScopedThreadRef | undefined;
  skills?: ReadonlyArray<ServerProviderSkill> | undefined;
  /** The live environment, for a pull request summary's preview. */
  environmentId: EnvironmentId | null;
}

const loadReviewCommentCard = () => import("./chat/UserMessageReviewCommentCard");

const LazyReviewCommentCard = lazy(() => trackRequiredChunkLoad(loadReviewCommentCard));

export function preloadReviewCommentPreview(): void {
  preloadChunk(loadReviewCommentCard);
}

export function ReviewCommentPreview(props: ReviewCommentPreviewProps) {
  return (
    <Suspense fallback={null}>
      <LazyReviewCommentCard {...props} />
    </Suspense>
  );
}

export type SubagentChipRecord = Pick<
  SubagentContextRecord,
  "environmentId" | "ownerThreadId" | "childThreadId" | "subagentId" | "handle" | "title" | "status"
>;

export interface SubagentPreviewProps {
  record: SubagentChipRecord;
  remote?: OrchestrationV2RemoteTaskChild | undefined;
  /**
   * What the surface already shows of the agent, for one its owner doesn't list as its own,
   * such as a workflow member whose thread doesn't exist yet.
   */
  fallback?: { agent: RuntimeSubagent; providerInstanceId: ProviderInstanceId } | undefined;
  /** Leaves out the status and timer when they may be out of date. */
  hideActivity?: boolean | undefined;
  /** Opens the agent, on a tool call when one is given; the owner's Subagents panel by default. */
  onOpen?: ((toolCallId?: TurnItemId) => void) | undefined;
}

/** The agent's Subagents panel preview, found among its owner's agents. Mounted while open. */
export function SubagentPreview(props: SubagentPreviewProps) {
  const { record } = props;
  const gt = useGT();
  const ownerRef = scopeThreadRef(record.environmentId, record.ownerThreadId);
  const owner = useThreadProjection(ownerRef)?.projection ?? null;
  const shells = useEnvironmentShells(record.environmentId);
  const providers = useProviderEntries(record.environmentId);
  const project = useProject(
    owner?.thread ? scopeProjectRef(record.environmentId, owner.thread.projectId) : null,
  );
  const key = record.childThreadId ?? `subagent:${record.subagentId}`;
  const entry =
    deriveThreadAgentFleet({
      threadId: record.ownerThreadId,
      subagents: owner?.subagents ?? [],
      shells,
    }).find((candidate) => candidate.key === key) ??
    (props.fallback
      ? agentFleetEntryFromRuntime({
          ...props.fallback,
          ownerThreadId: record.ownerThreadId,
        })
      : null);
  if (entry === null) {
    return (
      <p className="w-100 max-w-full px-3 py-2.5 text-xs text-muted-foreground">
        {owner === null
          ? gt`Loading agent…`
          : gt`@${{ handle: record.handle }} is no longer recorded.`}
      </p>
    );
  }
  return (
    <div className="w-100 max-w-full">
      <AgentPreviewContent
        parentRef={ownerRef}
        entry={props.remote ? { ...entry, title: record.title } : entry}
        remote={props.remote}
        hideActivity={props.hideActivity}
        provider={providers.get(entry.providerInstanceId)}
        workspaceRoot={owner?.thread.worktreePath ?? project?.workspaceRoot ?? null}
        onOpen={props.onOpen ?? (() => showAgentInPanel(ownerRef, entry.key))}
      />
    </div>
  );
}
