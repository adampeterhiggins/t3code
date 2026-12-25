import { useAtomValue } from "@effect/atom-react";
import { selectProjectGroupingSettings } from "@t3tools/client-runtime/state/project-grouping";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { ThreadContextRecord } from "@t3tools/contracts/composerContext";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import { Link } from "@tanstack/react-router";
import { MessagesSquareIcon } from "lucide-react";
import type { ComponentProps } from "react";
import { useGT } from "gt-react";

import { useSideChatThreadLinkClick } from "~/lib/sideChatPane";
import { useClientSettings } from "~/hooks/useSettings";
import { useProjectIconFallbacks } from "~/state/projects";
import { textDirection } from "~/textDirection";
import { useProject } from "~/state/entities";
import { orchestrationEnvironment } from "~/state/orchestration";
import { useEnvironmentQuery } from "~/state/query";
import { environmentThreadShells } from "~/state/threads";
import { ContextChip, ContextChipLabel } from "./ContextChip";
import { ProjectFavicon } from "./ProjectFavicon";

const selectShellTitle = (shell: EnvironmentThreadShell | null) =>
  shell === null ? null : shell.title.trim();
const selectShellProjectId = (shell: EnvironmentThreadShell | null) =>
  shell === null ? null : shell.projectId;

/** A referenced thread's chip, titled as the thread is now. The thread preview is its hover. */
export function ThreadChipTrigger({
  record,
  copyMarkdown,
  unreadable,
  projectId: linkedProjectId,
  ...props
}: Omit<ComponentProps<typeof ContextChip>, "kind" | "render" | "children"> & {
  record: Pick<ThreadContextRecord, "environmentId" | "threadId" | "title">;
  projectId?: ProjectId | null;
  copyMarkdown?: string | undefined;
  unreadable?: boolean | undefined;
}) {
  const gt = useGT();
  const { environmentId, threadId } = record;
  const threadRef = { environmentId, threadId };
  const shellAtom = environmentThreadShells.quietThreadShellAtom(threadRef);
  const shellTitle = useAtomValue(shellAtom, selectShellTitle);
  const shellProjectId = useAtomValue(shellAtom, selectShellProjectId);
  const lookup = useEnvironmentQuery(
    shellTitle === null && linkedProjectId === undefined
      ? orchestrationEnvironment.threadLinkMetadata({
          environmentId,
          input: { threadIds: [threadId] },
        })
      : null,
  );
  const metadata = lookup.data?.[threadId];
  const projectId = shellProjectId ?? linkedProjectId ?? metadata?.projectId;
  const project = useProject(projectId ? scopeProjectRef(environmentId, projectId) : null);
  const groupingSettings = useClientSettings(selectProjectGroupingSettings);
  const iconFallbacks = useProjectIconFallbacks(project, groupingSettings);
  const onLinkClick = useSideChatThreadLinkClick(threadRef);
  const title = shellTitle || metadata?.title.trim() || record.title;
  return (
    <ContextChip
      kind="thread"
      {...(unreadable ? { state: "invalid" as const } : {})}
      render={
        <Link
          to="/$environmentId/$threadId"
          params={{ environmentId, threadId }}
          onClick={onLinkClick}
          draggable={false}
        />
      }
      aria-label={gt`Thread, ${{ title }}`}
      data-markdown-copy={copyMarkdown}
      className="no-underline"
      {...props}
    >
      {project ? (
        <ProjectFavicon
          fallbackProjects={iconFallbacks}
          project={project}
          className="size-[1.17em] self-center"
        />
      ) : (
        <MessagesSquareIcon />
      )}
      <ContextChipLabel dir={textDirection(title)}>{title}</ContextChipLabel>
    </ContextChip>
  );
}
