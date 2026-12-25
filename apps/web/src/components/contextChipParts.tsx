import { PierreEntryIcon } from "./chat/PierreEntryIcon";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { PullRequestContextMetadata } from "@t3tools/contracts/composerContext";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT } from "gt-react";
import { CircleDashedIcon, FilmIcon, ImageIcon } from "lucide-react";
import {
  useRef,
  useEffect,
  useState,
  type ComponentProps,
  type CSSProperties,
  type MouseEvent,
  type ReactElement,
  type ReactNode,
} from "react";
import { useAssetUrlState } from "~/assets/assetUrls";
import { localFileUrl } from "~/components/files/archiveImageUrl";

import { PULL_REQUEST_STATE_PRESENTATION } from "~/components/pullRequest/pullRequestIcons";
import type { PullRequestContextDisplayState } from "~/lib/composerContextRecords";
import { middleTruncateAttachmentName } from "./composerInlineChip";
import { PullRequestContextDetails } from "./PullRequestContextDetails";
import { ContextChip, ContextChipLabel, type ContextChipKind } from "./ContextChip";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "./ui/popover";
import { Truncatable } from "./ui/truncatable";
import { PullRequestLinkPreview } from "./pullRequest/PullRequestLinkPreview";
import { usePullRequestPreviewTarget } from "~/lib/openPullRequestLink";
import { preloadPullRequestDetailPanel } from "./chat/rightPanelSurfacePreload";
import { SharedTooltipTrigger } from "./ui/shared-tooltip";

export const PULL_REQUEST_CHIP_KINDS = {
  open: "pr-open",
  draft: "pr-draft",
  merged: "pr-merged",
  closed: "pr-closed",
  unknown: "pull-request",
} as const satisfies Record<PullRequestContextDisplayState | "unknown", ContextChipKind>;

export function ContextChipShell({
  icon,
  label,
  tooltip,
  ...props
}: Omit<ComponentProps<typeof ContextChip>, "className" | "render"> & {
  icon: ReactNode;
  label: string;
  tooltip?: ReactNode;
}) {
  const chip = (
    <ContextChip
      data-context-unresolved={props.state === "unresolved" ? "true" : undefined}
      tabIndex={tooltip ? 0 : undefined}
      {...props}
    >
      {icon}
      <ContextChipLabel>{label}</ContextChipLabel>
    </ContextChip>
  );
  if (!tooltip) return chip;
  return <SharedTooltipTrigger render={chip} label={tooltip} className="whitespace-pre-wrap" />;
}

/** A chip drawn as a button, the trigger most context previews open from. */
export function ContextChipButton({
  icon,
  label,
  copyMarkdown,
  ...props
}: Omit<ComponentProps<typeof ContextChip>, "className" | "render" | "children"> & {
  icon: ReactNode;
  label: string;
  copyMarkdown?: string | undefined;
}) {
  return (
    <ContextChip render={<button type="button" />} data-markdown-copy={copyMarkdown} {...props}>
      {icon}
      <ContextChipLabel>
        <Truncatable>{label}</Truncatable>
      </ContextChipLabel>
    </ContextChip>
  );
}

/**
 * A chip that previews its details on hover, matching pull request link previews; a click
 * pins the popover open for keyboard and touch users.
 */
export function ContextChipPopover(props: {
  kind: ContextChipKind;
  state?: "unresolved" | "invalid";
  icon: ReactNode;
  label: string;
  copyMarkdown?: string | undefined;
  accessibleLabel: string;
  accent?: string | undefined;
  onIntent?: () => void;
  stayOpenAfterPress?: boolean;
  onPreload?: (() => void) | undefined;
  children: ReactNode;
}) {
  const gt = useGT();
  return (
    <HoverPopover
      trigger={
        <ContextChipButton
          kind={props.kind}
          style={
            props.accent ? ({ "--context-chip-accent": props.accent } as CSSProperties) : undefined
          }
          {...(props.state ? { state: props.state } : {})}
          icon={props.icon}
          label={props.label}
          aria-label={gt`${{ label: props.accessibleLabel }}. Show details`}
          copyMarkdown={props.copyMarkdown}
        />
      }
      accessibleLabel={props.accessibleLabel}
      onIntent={props.onIntent ?? props.onPreload}
      {...(props.stayOpenAfterPress ? { stayOpenAfterPress: true } : {})}
    >
      {props.children}
    </HoverPopover>
  );
}

/** Opens on hover over `trigger`, which should be a button so a click can pin it open. */
export function HoverPopover(props: {
  trigger: ReactElement;
  accessibleLabel: string;
  /** Hover or focus on the trigger, ahead of the open delay: time to start loading the details. */
  onIntent?: (() => void) | undefined;
  /**
   * Once pressed inside, hovering away no longer closes it, so a selection made inside it,
   * which can end with the pointer outside, survives long enough to copy. Closing then hands
   * focus back to wherever it was before the press, such as the composer.
   */
  stayOpenAfterPress?: boolean | undefined;
  side?: "top" | "right" | "bottom" | "left" | undefined;
  align?: "start" | "center" | "end" | undefined;
  sideOffset?: number | undefined;
  disabled?: boolean | undefined;
  children: ReactNode;
}) {
  const pressedInsideRef = useRef(false);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const popupRef = useRef<HTMLDivElement>(null);
  return (
    <Popover
      {...(props.disabled ? { open: false } : {})}
      onOpenChange={(open, details) => {
        if (open) return;
        if (pressedInsideRef.current && details.reason === "trigger-hover") {
          details.cancel();
          return;
        }
        pressedInsideRef.current = false;
        if (!popupRef.current?.contains(document.activeElement)) returnFocusRef.current = null;
      }}
      onOpenChangeComplete={(open) => {
        if (open) return;
        // Base UI leaves focus alone when a hover-opened popover closes, so focus that was
        // inside it falls to the body as the popup unmounts. Focus elsewhere was the user's.
        const returnFocus = returnFocusRef.current;
        returnFocusRef.current = null;
        const active = document.activeElement;
        const stranded = active === document.body || popupRef.current?.contains(active);
        if (returnFocus?.isConnected && stranded) {
          returnFocus.focus({ preventScroll: true });
        }
      }}
    >
      <PopoverTrigger
        openOnHover
        delay={350}
        closeDelay={120}
        onPointerEnter={props.onIntent}
        onFocus={props.onIntent}
        render={props.trigger}
      />
      <PopoverPopup
        ref={popupRef}
        side={props.side ?? "top"}
        {...(props.align ? { align: props.align } : {})}
        {...(props.sideOffset !== undefined ? { sideOffset: props.sideOffset } : {})}
        width="lg"
        padding="compact"
        onPointerDownCapture={
          props.stayOpenAfterPress
            ? (event) => {
                pressedInsideRef.current = true;
                const active = document.activeElement;
                if (active instanceof HTMLElement && !event.currentTarget.contains(active)) {
                  returnFocusRef.current = active;
                }
              }
            : undefined
        }
      >
        <PopoverTitle className="sr-only">{props.accessibleLabel}</PopoverTitle>
        {props.children}
      </PopoverPopup>
    </Popover>
  );
}

/** A pull request summary's chip; the review-comment preview supplies its hover. */
export function PullRequestChipTrigger({
  metadata,
  label,
  kindLabel,
  kind,
  copyMarkdown,
  onOpen,
  ...props
}: Omit<ComponentProps<typeof ContextChip>, "kind" | "render" | "children" | "onClick"> & {
  metadata: PullRequestContextMetadata;
  label: string;
  kindLabel: string;
  kind: ContextChipKind;
  copyMarkdown?: string | undefined;
  onOpen: (event: MouseEvent<HTMLElement>, url: string) => void;
}) {
  const gt = useGT();
  const displayState = metadata.state === "open" && metadata.isDraft ? "draft" : metadata.state;
  const StateIcon = PULL_REQUEST_STATE_PRESENTATION[displayState].Icon;
  return (
    <ContextChip
      kind={kind}
      render={<button type="button" />}
      aria-label={gt`Open ${{ kind: kindLabel }} ${{ label }}: ${{ title: metadata.title }}`}
      data-markdown-copy={copyMarkdown}
      onClick={(event) => onOpen(event, metadata.url)}
      onAuxClick={(event) => onOpen(event, metadata.url)}
      {...props}
      onPointerEnter={props.onPointerEnter ?? preloadPullRequestDetailPanel}
      onFocus={props.onFocus ?? preloadPullRequestDetailPanel}
    >
      <StateIcon />
      <ContextChipLabel>{label}</ContextChipLabel>
    </ContextChip>
  );
}

/**
 * The hover for a pull request summary: the live pull request preview where the environment can
 * read it, else the metadata captured with the chip.
 */
export function PullRequestSummaryHover(props: {
  trigger: ReactElement<ComponentProps<"button">>;
  metadata: PullRequestContextMetadata;
  environmentId: EnvironmentId | null;
  projectId?: ProjectId | undefined;
  threadRef?: ScopedThreadRef | undefined;
}) {
  const previewTarget = usePullRequestPreviewTarget(
    props.environmentId,
    props.metadata.url,
    props.projectId,
  );
  if (previewTarget !== null) {
    return (
      <PullRequestLinkPreview
        link={props.trigger}
        originalUrl={props.metadata.url}
        target={previewTarget}
        confirmBeforeOpen={false}
        threadRef={props.threadRef}
        fallback={<PullRequestContextDetails metadata={props.metadata} />}
      />
    );
  }
  return (
    <SharedTooltipTrigger
      render={props.trigger}
      label={<PullRequestContextDetails metadata={props.metadata} />}
    />
  );
}

export function ImageChipButton({
  name,
  previewUrl,
  size,
  showSize = true,
  suffix,
  disabled,
  onPreviewError,
  ...props
}: Omit<ComponentProps<typeof ContextChip>, "kind" | "render"> & {
  name: string;
  previewUrl?: string | undefined;
  size: string;
  showSize?: boolean;
  suffix?: string | null | undefined;
  disabled?: boolean | undefined;
  onPreviewError?: (() => void) | undefined;
}) {
  const gt = useGT();
  return (
    <ContextChip
      render={<button type="button" disabled={disabled} />}
      aria-label={
        suffix
          ? gt`Image attachment, ${{ name }}, ${{ size }}, ${{ status: suffix }}`
          : gt`Image attachment, ${{ name }}, ${{ size }}`
      }
      {...props}
    >
      {previewUrl ? (
        <img
          key={previewUrl}
          src={previewUrl}
          alt=""
          className="size-[1em] shrink-0 self-center rounded-sm object-cover"
          onError={onPreviewError}
        />
      ) : (
        <ImageIcon />
      )}
      <ContextChipLabel className="flex items-baseline gap-[0.33em]">
        <span className="min-w-0 max-w-72 overflow-x-clip text-ellipsis whitespace-nowrap">
          {middleTruncateAttachmentName(name)}
        </span>
        {showSize ? <span className="shrink-0 text-3xs text-current">{size}</span> : null}
        {suffix ? <span className="text-3xs text-current">{suffix}</span> : null}
      </ContextChipLabel>
    </ContextChip>
  );
}

export function FileChip({
  name,
  size,
  isVideo,
  theme,
  accessibleLabel,
  suffix,
  copyMarkdown,
  disabled,
  error,
  unresolved,
  onOpen,
  svgPreview,
  tooltip,
  ...rest
}: Omit<ComponentProps<typeof ContextChip>, "kind" | "render" | "children" | "onClick"> & {
  name: string;
  size?: string | undefined;
  isVideo: boolean;
  theme: "light" | "dark";
  accessibleLabel: string;
  suffix?: string | null | undefined;
  copyMarkdown?: string | undefined;
  disabled?: boolean | undefined;
  error?: boolean | undefined;
  unresolved?: boolean | undefined;
  onOpen?: (() => void) | undefined;
  tooltip?: ReactNode;
  svgPreview?:
    | {
        file?: Blob | null | undefined;
        environmentId?: EnvironmentId | undefined;
        attachmentId?: string | undefined;
      }
    | undefined;
}) {
  if (svgPreview && !unresolved)
    return (
      <SvgFileChip
        {...{
          name,
          size,
          isVideo,
          theme,
          accessibleLabel,
          suffix,
          copyMarkdown,
          disabled,
          error,
          unresolved,
          onOpen,
          svgPreview,
          tooltip,
          ...rest,
        }}
      />
    );
  const content = <FileChipContent {...{ name, size, isVideo, theme, suffix }} />;
  const accent = undefined;
  const state = unresolved ? ("unresolved" as const) : error ? ("invalid" as const) : null;
  const attributes = {
    kind: isVideo ? "video" : "file",
    style: accent ? ({ "--context-chip-accent": accent } as CSSProperties) : undefined,
    ...(state ? { state } : {}),
    "aria-label": [accessibleLabel, suffix].filter(Boolean).join(", "),
    "data-markdown-copy": copyMarkdown,
    "data-context-unresolved": unresolved ? "true" : undefined,
    ...rest,
  } as const;
  return onOpen ? (
    <ContextChip
      render={<button type="button" disabled={disabled} />}
      onClick={onOpen}
      {...attributes}
    >
      {content}
    </ContextChip>
  ) : (
    <ContextChip tabIndex={0} {...attributes}>
      {content}
    </ContextChip>
  );
}

/** An image attachment at a size that fits a hover card. */
export function ImageAttachmentPreview(props: { url: string }) {
  return (
    <div className="overflow-hidden rounded-t-lg border-b border-border/70 bg-muted/40">
      <img src={props.url} alt="" className="mx-auto block max-h-64 max-w-full object-contain" />
    </div>
  );
}

function SvgFileChip(props: ComponentProps<typeof FileChip>) {
  const preview = props.svgPreview;
  const [local, setLocal] = useState<{ file: Blob; url: string | null }>();
  const [failedPreviewUrl, setFailedPreviewUrl] = useState<string>();
  const asset = useAssetUrlState(
    preview?.file ? null : (preview?.environmentId ?? null),
    preview?.attachmentId
      ? {
          _tag: "attachment",
          attachmentId: preview.attachmentId,
          fileName: props.name,
          mimeType: "image/svg+xml",
          disposition: "inline",
        }
      : null,
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the local SVG file into a data URL and ignores the result after cleanup
  useEffect(() => {
    const file = preview?.file;
    if (!file) return;
    let disposed = false;
    void localFileUrl(new Blob([file], { type: "image/svg+xml" }), props.name).then(
      ({ url }) => {
        if (!disposed) setLocal({ file, url });
      },
      () => {
        if (!disposed) setLocal({ file, url: null });
      },
    );
    return () => {
      disposed = true;
    };
  }, [preview?.file, props.name]);
  const read = preview?.file && local?.file === preview.file ? local : undefined;
  const url = preview?.file
    ? (read?.url ?? undefined)
    : asset._tag === "Success"
      ? asset.url
      : undefined;
  if (read?.url === null || (url !== undefined && failedPreviewUrl === url)) {
    return <FileChip {...props} svgPreview={undefined} />;
  }
  return (
    <SharedTooltipTrigger
      render={
        <ImageChipButton
          name={props.name}
          size={props.size ?? ""}
          showSize={props.size !== undefined}
          previewUrl={url}
          suffix={props.suffix}
          disabled={props.disabled}
          onClick={props.onOpen}
          onPreviewError={() => setFailedPreviewUrl(url)}
          data-markdown-copy={props.copyMarkdown}
          aria-label={props.accessibleLabel}
          {...(props.error ? { state: "invalid" as const } : {})}
        />
      }
      label={props.tooltip}
      className="whitespace-pre-wrap"
    />
  );
}

function FileChipContent(props: {
  name: string;
  size?: string | undefined;
  isVideo: boolean;
  theme: "light" | "dark";
  suffix?: string | null | undefined;
  unresolved?: boolean;
}) {
  return (
    <>
      {props.unresolved ? (
        <CircleDashedIcon />
      ) : props.isVideo ? (
        <FilmIcon />
      ) : (
        <PierreEntryIcon pathValue={props.name} kind="file" theme={props.theme} />
      )}
      <ContextChipLabel className="flex items-baseline gap-[0.33em]">
        <span className="min-w-0 max-w-72 overflow-x-clip text-ellipsis whitespace-nowrap">
          {middleTruncateAttachmentName(props.name)}
        </span>
        {props.size ? <span className="shrink-0 text-3xs text-current">{props.size}</span> : null}
        {props.suffix ? <span className="text-3xs text-current">{props.suffix}</span> : null}
      </ContextChipLabel>
    </>
  );
}

export function UnresolvedChip(props: { label: string; tooltip: string; copyMarkdown?: string }) {
  const gt = useGT();
  return (
    <ContextChipShell
      icon={<CircleDashedIcon />}
      label={props.label}
      state="unresolved"
      aria-label={gt`Unavailable context, ${{ label: props.label }}`}
      data-markdown-copy={props.copyMarkdown}
      tooltip={props.tooltip}
    />
  );
}
