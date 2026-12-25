import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { Link } from "@tanstack/react-router";
import { RefreshIcon } from "~/components/ui/refresh-icon";
import { T, useGT } from "gt-react";
import { ExternalLinkIcon } from "lucide-react";
import type { ReactNode } from "react";

import { Button } from "../ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "../ui/empty";
import { PullRequestGlyph } from "./pullRequestIcons";
import { usePullRequestLinkClick } from "./PullRequestMarkdownContext";

export function PullRequestsUnavailableState({
  icon,
  title,
  error,
  onRetry,
  refreshing = false,
  host,
  threadRef,
  settingsEnvironmentId,
}: {
  icon?: ReactNode;
  title?: string;
  error: string;
  onRetry?: () => void;
  refreshing?: boolean;
  settingsEnvironmentId?: EnvironmentId;
  host?: {
    readonly url: string;
    readonly openLabel: string;
    readonly threadRef?: ScopedThreadRef | null;
  };
  /** Thread the host link can open beside; the surrounding detail's by default. */
  threadRef?: ScopedThreadRef | null;
}) {
  const gt = useGT();
  const onLinkClick = usePullRequestLinkClick(host?.threadRef ?? threadRef);
  return (
    <Empty className="scrollbar-gutter-both min-h-0 justify-center-safe overflow-y-auto [&>*]:shrink-0">
      <EmptyMedia variant="icon">{icon ?? <PullRequestGlyph.pullRequest />}</EmptyMedia>
      <EmptyHeader>
        <EmptyTitle>{title ?? gt`Could not load pull requests`}</EmptyTitle>
        <EmptyDescription>{error}</EmptyDescription>
      </EmptyHeader>
      {onRetry || host || settingsEnvironmentId ? (
        <div className="flex flex-wrap justify-center gap-2">
          {settingsEnvironmentId ? (
            <Button
              size="sm"
              variant="outline"
              render={
                <Link to="/settings/source-control" search={{ machine: settingsEnvironmentId }} />
              }
            >
              {gt`Open settings`}
            </Button>
          ) : null}
          {onRetry ? (
            <Button
              size="sm"
              variant="outline"
              onClick={onRetry}
              disabled={refreshing}
              aria-busy={refreshing}
            >
              <RefreshIcon size="sm" refreshing={refreshing} />
              <T>Retry</T>
            </Button>
          ) : null}
          {host ? (
            <Button
              size="sm"
              variant="outline"
              render={
                <a
                  href={host.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={(event) => onLinkClick(event, host.url)}
                />
              }
            >
              <ExternalLinkIcon aria-hidden className="size-3.5" />
              {host.openLabel}
            </Button>
          ) : null}
        </div>
      ) : null}
    </Empty>
  );
}
