import { useAtomValue } from "@effect/atom-react";
import { resolveToolPath, toolPathTextParts } from "@t3tools/client-runtime/work-log/tool-paths";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { msg, useGT, useMessages } from "gt-react";
import { CheckIcon, CopyIcon } from "lucide-react";
import { useState } from "react";

import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { m } from "~/i18n/messages";
import { toolPathRootsAtom } from "~/state/toolPaths";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";

const pathRootClassName =
  "underline decoration-muted-foreground/60 decoration-dotted underline-offset-2";

/**
 * Activity rows are one line. The filename stays outside the truncating span so a long
 * directory collapses in the middle (`repo/src/…/File.ts`) instead of wrapping after the verb.
 */
function ToolPathBreadcrumb({
  path,
  singleLine = false,
  omitRoot = false,
}: {
  path: NonNullable<ReturnType<typeof resolveToolPath>>;
  singleLine?: boolean;
  /** Drop the checkout name when this file is already in the thread's workspace. */
  omitRoot?: boolean;
}) {
  const gt = useGT();
  const [error, setError] = useState<string | null>(null);
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    target: {
      target: "full file path",
      unavailableMessage: msg("Clipboard API is unavailable while copying full file path."),
      failureMessage: msg("Failed to copy full file path to the clipboard."),
    },
    onCopy: () => setError(null),
    onError: () => setError(m(msg("Could not copy path. Select it to copy manually."))),
  });
  const hideRoot = omitRoot && path.inWorkspace && path.segments.length > 0;
  const filename = path.segments.at(-1);
  const directories = filename === undefined ? [] : path.segments.slice(0, -1);
  const root = <span className={pathRootClassName}>{path.rootLabel}</span>;
  const relativePath = path.segments.join("/");
  return (
    <Popover>
      <PopoverTrigger
        openOnHover
        delay={300}
        closeDelay={150}
        aria-label={gt`Full path: ${{ path: path.absolutePath }}`}
        onClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => event.stopPropagation()}
        render={
          <button
            type="button"
            className={
              singleLine
                ? "inline-flex min-w-0 max-w-full cursor-pointer items-baseline overflow-hidden whitespace-nowrap rounded-sm text-left font-mono text-2xs leading-relaxed focus-visible:outline-2 focus-visible:outline-ring"
                : "inline max-w-full cursor-pointer rounded-sm text-left font-mono text-2xs leading-relaxed wrap-anywhere focus-visible:outline-2 focus-visible:outline-ring"
            }
          />
        }
      >
        {singleLine ? (
          filename === undefined ? (
            <span className="min-w-0 truncate">{root}</span>
          ) : hideRoot ? (
            <>
              {directories.length > 0 ? (
                <span className="min-w-0 truncate">{directories.join("/")}</span>
              ) : null}
              <span className="shrink-0">{directories.length > 0 ? `/${filename}` : filename}</span>
            </>
          ) : (
            <>
              <span className="min-w-0 truncate">
                {root}
                {directories.length > 0 ? `/${directories.join("/")}` : null}
              </span>
              <span className="shrink-0">/{filename}</span>
            </>
          )
        ) : hideRoot ? (
          relativePath
        ) : (
          <>
            {root}
            {path.segments.map((segment) => `/${segment}`).join("")}
          </>
        )}
      </PopoverTrigger>
      <PopoverPopup width="lg" padding="compact" tooltipStyle align="start">
        <div
          className="flex flex-col gap-1"
          onClick={(event) => event.stopPropagation()}
          onKeyDown={(event) => event.stopPropagation()}
        >
          {path.project ? <span className="text-muted-foreground">{path.project}</span> : null}
          <code className="wrap-anywhere font-mono text-xs select-text">{path.absolutePath}</code>
          <div className="self-start">
            <Button
              size="micro"
              variant="ghost-muted"
              onClick={() => copyToClipboard(path.absolutePath, undefined)}
            >
              {isCopied ? <CheckIcon aria-hidden /> : <CopyIcon aria-hidden />}
              <span aria-live="polite">{isCopied ? gt`Copied` : gt`Copy full path`}</span>
            </Button>
          </div>
          {error ? (
            <span role="alert" className="text-destructive-foreground">
              {error}
            </span>
          ) : null}
        </div>
      </PopoverPopup>
    </Popover>
  );
}

/** Shared provider-neutral path tokens, used only for tool headings and file targets. */
export function ToolPathText(props: {
  text: string;
  environmentId: EnvironmentId;
  workspaceRoot: string | null | undefined;
  pathOnly?: boolean;
  /**
   * Search hits already belong to this checkout. Skip its name on each row;
   * the full path stays on the tooltip. Files in another checkout keep their label.
   */
  omitWorkspaceRoot?: boolean;
  targets?: ReadonlyArray<string>;
  /** One line, keeping each file name. Detail and preview views leave this off and wrap. */
  singleLine?: boolean;
}) {
  const roots = useAtomValue(toolPathRootsAtom(props.environmentId));
  const messages = useMessages();
  const path = props.pathOnly
    ? resolveToolPath(props.text, props.workspaceRoot, roots, messages)
    : null;
  if (path) {
    const breadcrumb = (
      <ToolPathBreadcrumb
        path={path}
        singleLine={props.singleLine ?? false}
        omitRoot={props.omitWorkspaceRoot ?? false}
      />
    );
    if (!props.singleLine) return breadcrumb;
    return <span className="flex w-full min-w-0 items-baseline">{breadcrumb}</span>;
  }
  const occurrences = new Map<string, number>();
  const nodes = toolPathTextParts(
    props.text,
    props.workspaceRoot,
    roots,
    props.targets,
    messages,
  ).map((part, index) => {
    if ("text" in part) {
      if (!props.singleLine) return part.text;
      // Activity rows force nowrap on every descendant, which drops the space
      // between the verb and the path unless this declaration wins.
      return (
        // oxlint-disable-next-line react/no-array-index-key -- text parts have no identity; their order is fixed for a given text
        <span key={`text:${index}`} className="shrink-0 whitespace-pre!">
          {part.text}
        </span>
      );
    }
    const occurrence = (occurrences.get(part.path.absolutePath) ?? 0) + 1;
    occurrences.set(part.path.absolutePath, occurrence);
    return (
      <ToolPathBreadcrumb
        key={`${part.path.absolutePath}:${occurrence}`}
        path={part.path}
        singleLine={props.singleLine ?? false}
      />
    );
  });
  if (!props.singleLine) return nodes;
  return <span className="flex w-full min-w-0 items-baseline">{nodes}</span>;
}
