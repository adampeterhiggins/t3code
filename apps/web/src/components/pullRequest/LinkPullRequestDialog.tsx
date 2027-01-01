import { usePullRequestPreviewTarget } from "~/lib/openPullRequestLink";
import { linkedPullRequestDetailAtom } from "~/state/pullRequests";
import { useEnvironmentQuery } from "~/state/query";
import { textDirection } from "~/textDirection";
import { MiddleTruncate } from "../ui/middle-truncate";
import { resolvePullRequestState } from "./pullRequestPresentation";
import { sourceControlClients } from "@t3tools/client-runtime/source-control-clients";
import {
  type LinkCandidate,
  planLinkSelection,
  pullRequestLinkProject,
  resolveLinkPullRequestInput,
} from "@t3tools/client-runtime/pull-request-link-input";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  threadPullRequestKeyOf,
  visibleThreadPullRequests,
} from "@t3tools/client-runtime/thread-pull-requests";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { useAtomValue } from "@effect/atom-react";
import { msg, T, Var, useGT, useMessages } from "gt-react";
import { type ReactNode, useRef, useState } from "react";

import { m, type MessageResolver } from "~/i18n/messages";
import { cn, isMacPlatform } from "~/lib/utils";

import { useProjects, useServerConfigs, useQuietThreadShell } from "~/state/entities";
import { usePullRequestLinking } from "~/hooks/usePullRequestLinking";
import { usePullRequestList } from "~/state/pullRequests";
import { useDebouncedValue } from "~/state/queries";
import { useOwnerWindow } from "~/lib/ownerWindow";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { threadPopoutWindow } from "~/threadPopoutStore";
import { registerChatOverlay } from "../chat/threadOverlayRetention";
import { CommandPaletteContent } from "../CommandPaletteContent";
import * as Atom from "effect/reactivity/Atom";
import {
  DEFAULT_PULL_REQUEST_PICKER_VIEW,
  narrowPickerPullRequests,
  PullRequestPickerFilterBar,
} from "../chat/StartFromPullRequestFilters";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import {
  CommandCollection,
  CommandDialog,
  CommandDialogPopup,
  CommandGroup,
  CommandGroupLabel,
  CommandItem,
  CommandList,
} from "../ui/command";
import { Kbd, KbdGroup } from "../ui/kbd";
import { PULL_REQUEST_STATE_PRESENTATION, PullRequestGlyph } from "./pullRequestIcons";
import type { EnvironmentPullRequestEntry } from "./pullRequestList.logic";

// Host in chat to survive command palette dismissal.
const linkPullRequestDialogThreadAtom = Atom.make<ScopedThreadRef | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("pull-requests:link-dialog-thread"),
);

registerChatOverlay((shown) => {
  const current = appAtomRegistry.get(linkPullRequestDialogThreadAtom);
  if (current !== null && !shown(scopedThreadKey(current))) {
    appAtomRegistry.set(linkPullRequestDialogThreadAtom, null);
  }
});

export function openLinkPullRequestDialog(threadRef: ScopedThreadRef): void {
  const current = appAtomRegistry.get(linkPullRequestDialogThreadAtom);
  if (current !== null && scopedThreadKey(current) === scopedThreadKey(threadRef)) return;
  appAtomRegistry.set(linkPullRequestDialogThreadAtom, { ...threadRef });
}

/** Mounted once per chat view; shows the picker for whichever thread asked for it. */
export function LinkPullRequestDialogHost() {
  const threadRef = useAtomValue(linkPullRequestDialogThreadAtom);
  const linking = usePullRequestLinking(threadRef?.environmentId);
  const view = useOwnerWindow();
  if (threadRef === null || linking.mode === "unsupported") return null;
  // Every chat view hosts this dialog; only the window that shows the thread opens it.
  if ((threadPopoutWindow(threadRef) ?? window) !== view) return null;
  return (
    <LinkPullRequestPicker
      threadRef={threadRef}
      onClose={() => {
        // A submit that settles after its thread was left must not close a reopened dialog.
        if (appAtomRegistry.get(linkPullRequestDialogThreadAtom) === threadRef) {
          appAtomRegistry.set(linkPullRequestDialogThreadAtom, null);
        }
      }}
    />
  );
}

function applyLabel(
  plan: ReturnType<typeof planLinkSelection>,
  resolve: MessageResolver = m,
): string {
  const linkCount = plan.link.length;
  const unlinkCount = plan.unlink.length;
  if (linkCount > 0 && unlinkCount > 0) {
    return resolve(msg`Link ${{ linkCount }} · Unlink ${{ unlinkCount }}`);
  }
  if (linkCount > 0) return resolve(msg`Link ${{ count: linkCount }}`);
  if (unlinkCount > 0) return resolve(msg`Unlink ${{ count: unlinkCount }}`);
  return resolve(msg("No changes"));
}

const SEARCH_DEBOUNCE_MS = 300;
const PULL_REQUEST_LIMIT = 50;
const EMPTY_PULL_REQUESTS: ReadonlyArray<EnvironmentPullRequestEntry> = [];

function entryCandidate(entry: EnvironmentPullRequestEntry): LinkCandidate {
  return {
    key: threadPullRequestKeyOf(entry),
    url: entry.url,
    repository: entry.repository,
    number: entry.number,
    title: entry.title,
  };
}

/**
 * Checks pull requests on and off the thread, then applies every change at once. Checked rows
 * start as the thread's links, so unchecking one is how it is unlinked. An environment that holds
 * a single link keeps at most one row checked.
 */
interface ResolvedLink {
  readonly host: string;
  readonly repository: string;
  readonly number: number;
  readonly url: string;
}

/**
 * The pull request an input resolves to: its title, author and state once the host answers,
 * and the bare host/repo #N line while it loads or when this environment can't read it.
 */
function LinkPullRequestPreview({
  environmentId,
  projectId,
  link,
}: {
  environmentId: EnvironmentId;
  projectId: ProjectId | undefined;
  link: ResolvedLink;
}) {
  const messages = useMessages();
  // Typing a URL resolves a new number per keystroke; only ask the host once it settles.
  const settledUrl = useDebouncedValue(link.url, 300);
  const target = usePullRequestPreviewTarget(environmentId, settledUrl, projectId);
  const preview = useEnvironmentQuery(
    target !== null && settledUrl === link.url ? linkedPullRequestDetailAtom(target) : null,
  ).data;
  const identity = (
    <p className="flex min-w-0 items-baseline gap-1 text-muted-foreground text-xs">
      <MiddleTruncate value={`${link.host}/${link.repository}`} />
      <span className="shrink-0 tabular-nums">#{link.number}</span>
    </p>
  );
  if (preview === null) return identity;
  const state = resolvePullRequestState(
    { state: preview.state, isDraft: preview.isDraft ?? false },
    messages,
  );
  const author = preview.author?.login ?? "ghost";
  return (
    <div className="flex min-w-0 items-center gap-2.5 rounded-lg border px-3 py-2.5">
      <state.Icon aria-hidden className={cn("size-4 shrink-0", state.toneClassName)} />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <p className="truncate text-foreground text-sm" dir={textDirection(preview.title)}>
          {preview.title}
        </p>
        {identity}
        <p className="truncate text-muted-foreground text-xs">
          <T>
            <Var>{author}</Var> wants to merge into <Var>{preview.baseBranch}</Var>
          </T>
        </p>
      </div>
      <span className="shrink-0 text-muted-foreground text-xs">{state.label}</span>
    </div>
  );
}

function LinkPullRequestPicker({
  threadRef,
  onClose,
}: {
  threadRef: ScopedThreadRef;
  onClose: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const thread = useQuietThreadShell(threadRef);
  const projectId = thread?.projectId ?? null;
  const linking = usePullRequestLinking(threadRef.environmentId);
  const multiple = linking.mode === "multiple";
  const canListPullRequests =
    useServerConfigs().get(threadRef.environmentId)?.environment.capabilities.pullRequests === true;
  const projects = useProjects();
  const ownProject = pullRequestLinkProject(
    projects.find(
      (candidate) =>
        candidate.environmentId === threadRef.environmentId && candidate.id === projectId,
    )?.repositoryIdentity,
  );

  const linked = ((): ReadonlyArray<LinkCandidate> => {
    if (thread === null) return [];
    if (multiple) {
      return visibleThreadPullRequests(thread.pullRequests).map((link) => ({
        key: threadPullRequestKeyOf(link),
        url: link.url,
        repository: link.repository,
        number: link.number,
        title: link.snapshot?.title ?? null,
      }));
    }
    const single = thread.linkedPullRequest;
    const parsed = single
      ? (sourceControlClients.parseChangeRequestUrl(single.url)?.link ?? null)
      : null;
    if (!single || parsed === null) return [];
    return [
      {
        key: threadPullRequestKeyOf(parsed),
        url: single.url,
        repository: single.repository,
        number: single.number,
        title: null,
      },
    ];
  })();

  // Seeded once from the links the thread had when the picker opened.
  const [selected, setSelected] = useState<ReadonlyMap<string, LinkCandidate>>(
    () => new Map(linked.map((candidate) => [candidate.key, candidate])),
  );
  const [query, setQuery] = useState("");
  const [pending, setPending] = useState(false);
  const submittingRef = useRef(false);
  const [applyError, setApplyError] = useState<string | null>(null);
  const trimmedQuery = query.trim();
  const debouncedQuery = useDebouncedValue(trimmedQuery, SEARCH_DEBOUNCE_MS);
  const [view, setView] = useState(DEFAULT_PULL_REQUEST_PICKER_VIEW);

  const targets = (() =>
    canListPullRequests && projectId !== null
      ? [
          {
            environmentId: threadRef.environmentId,
            input: {
              state: view.state,
              projectId,
              limit: PULL_REQUEST_LIMIT,
              ...(Object.keys(view.filters).length > 0 ? { filters: view.filters } : {}),
              ...(debouncedQuery.length > 0 ? { query: debouncedQuery } : {}),
            },
          },
        ]
      : [])();
  const pullRequests = usePullRequestList(targets);
  const loaded = pullRequests.data?.entries ?? EMPTY_PULL_REQUESTS;
  const listed = (() => {
    const narrowed = narrowPickerPullRequests(
      loaded,
      pullRequests.data?.viewers ?? {},
      view,
      debouncedQuery,
    );
    // The pull request for the thread's own branch is the one most often linked.
    const branch = thread?.branch ?? null;
    return branch === null
      ? narrowed
      : [
          ...narrowed.filter((entry) => entry.headBranch === branch),
          ...narrowed.filter((entry) => entry.headBranch !== branch),
        ];
  })();

  const pasted = resolveLinkPullRequestInput(
    {
      reference: query,
      project: ownProject,
      hasProject: (reference) => linking.canLink(reference.url),
    },
    messages,
  );

  // With no query, the thread's links and anything checked from a paste lead the list, so every
  // checked row can be unchecked without searching for it. Rows checked from the list stay put.
  const pinned = (() => {
    if (trimmedQuery.length > 0) return [];
    const listedKeys = new Set(listed.map((entry) => threadPullRequestKeyOf(entry)));
    const rows = new Map(linked.map((candidate) => [candidate.key, candidate]));
    for (const candidate of selected.values()) {
      if (!rows.has(candidate.key) && !listedKeys.has(candidate.key)) {
        rows.set(candidate.key, candidate);
      }
    }
    return [...rows.values()];
  })();
  const pinnedKeys = new Set(pinned.map((candidate) => candidate.key));
  const listedRows = listed.filter((entry) => !pinnedKeys.has(threadPullRequestKeyOf(entry)));
  const pastedCandidate: LinkCandidate | null =
    pasted !== null && "link" in pasted
      ? {
          key: threadPullRequestKeyOf(pasted.link),
          url: pasted.link.url,
          repository: pasted.link.repository,
          number: pasted.link.number,
          title: null,
        }
      : null;
  const pastedRow =
    pastedCandidate !== null &&
    !listedRows.some((entry) => threadPullRequestKeyOf(entry) === pastedCandidate.key)
      ? pastedCandidate
      : null;

  const toggle = (candidate: LinkCandidate) => {
    setApplyError(null);
    setSelected((current) => {
      if (current.has(candidate.key)) {
        const next = new Map(current);
        next.delete(candidate.key);
        return next;
      }
      const next = multiple ? new Map(current) : new Map<string, LinkCandidate>();
      next.set(candidate.key, candidate);
      return next;
    });
  };

  const plan = planLinkSelection(linked, selected);
  const hasChanges = plan.link.length + plan.unlink.length > 0;

  const apply = async () => {
    if (submittingRef.current || !hasChanges) return;
    submittingRef.current = true;
    setPending(true);
    setApplyError(null);
    try {
      for (const candidate of plan.unlink) {
        await linking.changeLink(threadRef, candidate.url, false);
      }
      for (const candidate of plan.link) {
        await linking.changeLink(threadRef, candidate.url, true);
      }
    } catch (error) {
      submittingRef.current = false;
      setPending(false);
      setApplyError(error instanceof Error ? error.message : gt`Could not update the links.`);
      return;
    }
    submittingRef.current = false;
    setPending(false);
    onClose();
  };

  const status =
    pastedRow !== null || pinned.length > 0 || listedRows.length > 0
      ? null
      : pasted !== null && "error" in pasted
        ? pasted.error
        : targets.length === 0
          ? gt`Paste a pull request URL or enter 123 / #123.`
          : pullRequests.isPending || trimmedQuery !== debouncedQuery
            ? gt`Loading pull requests…`
            : (pullRequests.error?.message ?? gt`No pull requests match these filters.`);

  const renderRow = (
    candidate: LinkCandidate,
    trailing: ReactNode,
    icon: ReactNode,
    onToggled?: () => void,
  ) => (
    <CommandItem
      key={candidate.key}
      value={candidate.key}
      disabled={pending}
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => {
        toggle(candidate);
        onToggled?.();
      }}
    >
      <span className="flex min-w-0 flex-1 items-center gap-2">
        <Checkbox checked={selected.has(candidate.key)} tabIndex={-1} aria-hidden />
        {icon}
        <span className="w-12 shrink-0 text-muted-foreground text-xs tabular-nums">
          #{candidate.number}
        </span>
        <span className="min-w-0 flex-1 truncate text-sm">
          {candidate.title ?? candidate.repository}
        </span>
        {trailing}
      </span>
    </CommandItem>
  );
  const linkIcon = <PullRequestGlyph.link className="size-4 shrink-0 text-muted-foreground" />;

  return (
    <CommandDialog
      open
      onOpenChange={(open) => {
        if (!open && !pending) onClose();
      }}
    >
      <CommandDialogPopup aria-label={gt`Link pull requests`} className="overflow-hidden">
        <CommandPaletteContent
          inputProps={{
            placeholder: gt`Search pull requests, or paste a URL or #123`,
            startAddon: <PullRequestGlyph.link />,
            readOnly: pending,
            onKeyDown: (event) => {
              if (event.key !== "Enter") return;
              if (
                pending ||
                event.repeat ||
                event.nativeEvent.isComposing ||
                event.keyCode === 229
              ) {
                event.preventDefault();
                (
                  event as typeof event & { preventBaseUIHandler?: () => void }
                ).preventBaseUIHandler?.();
                return;
              }
              if (!event.metaKey && !event.ctrlKey) return;
              event.preventDefault();
              (
                event as typeof event & { preventBaseUIHandler?: () => void }
              ).preventBaseUIHandler?.();
              void apply();
            },
          }}
          inputAccessory={
            targets.length > 0 && projectId !== null ? (
              <PullRequestPickerFilterBar
                environmentId={threadRef.environmentId}
                projectId={projectId}
                query={debouncedQuery}
                list={pullRequests}
                view={view}
                onChange={setView}
              />
            ) : null
          }
          footerActionLabel={gt({ context: "verb, toggles the highlighted row" })`Select`}
          footerTrailing={
            <span className="flex items-center gap-3">
              {applyError !== null ? (
                <span role="alert" className="max-w-60 truncate text-destructive text-xs">
                  {applyError}
                </span>
              ) : null}
              <KbdGroup>
                <Kbd>{isMacPlatform(navigator.platform) ? "⌘" : "Ctrl"}</Kbd>
                <Kbd>Enter</Kbd>
              </KbdGroup>
              <Button size="xs" disabled={pending || !hasChanges} onClick={() => void apply()}>
                {pending ? gt`Saving…` : applyLabel(plan, messages)}
              </Button>
            </span>
          }
          mode="none"
          value={query}
          onValueChange={(value) => {
            setQuery(value);
            setApplyError(null);
          }}
        >
          {pasted && "link" in pasted ? (
            <LinkPullRequestPreview
              environmentId={threadRef.environmentId}
              projectId={projectId ?? undefined}
              link={pasted.link}
            />
          ) : null}
          {status !== null ? (
            <div className="py-10 text-center text-muted-foreground text-sm">{status}</div>
          ) : (
            <CommandList>
              {pastedRow !== null ? (
                <CommandGroup items={[pastedRow]}>
                  <CommandCollection>
                    {(candidate: LinkCandidate) =>
                      renderRow(
                        candidate,
                        null,
                        linkIcon,
                        // Back to the pinned rows, where the pasted pull request now sits checked.
                        () => setQuery(""),
                      )
                    }
                  </CommandCollection>
                </CommandGroup>
              ) : null}
              {pinned.length > 0 ? (
                <CommandGroup items={pinned}>
                  <CommandGroupLabel>
                    <T>This thread</T>
                  </CommandGroupLabel>
                  <CommandCollection>
                    {(candidate: LinkCandidate) =>
                      renderRow(
                        candidate,
                        linked.some((entry) => entry.key === candidate.key) ? null : (
                          <span className="shrink-0 text-muted-foreground/70 text-xs">
                            {candidate.repository}
                          </span>
                        ),
                        linkIcon,
                      )
                    }
                  </CommandCollection>
                </CommandGroup>
              ) : null}
              {listedRows.length > 0 ? (
                <CommandGroup items={listedRows}>
                  {pinned.length > 0 ? (
                    <CommandGroupLabel>
                      <T>Pull requests</T>
                    </CommandGroupLabel>
                  ) : null}
                  <CommandCollection>
                    {(entry: EnvironmentPullRequestEntry) => {
                      const presentation =
                        PULL_REQUEST_STATE_PRESENTATION[entry.isDraft ? "draft" : entry.state];
                      return renderRow(
                        entryCandidate(entry),
                        <span className="w-24 shrink-0 truncate text-end text-muted-foreground/70 text-xs">
                          {entry.headBranch === thread?.branch
                            ? gt`this branch`
                            : (entry.author?.login ?? "")}
                        </span>,
                        <presentation.Icon
                          className={cn("size-4 shrink-0", presentation.toneClassName)}
                        />,
                      );
                    }}
                  </CommandCollection>
                </CommandGroup>
              ) : targets.length > 0 &&
                (pullRequests.isPending || trimmedQuery !== debouncedQuery) ? (
                <div className="px-2 py-3 text-muted-foreground text-xs">
                  <T>Loading pull requests…</T>
                </div>
              ) : null}
            </CommandList>
          )}
        </CommandPaletteContent>
      </CommandDialogPopup>
    </CommandDialog>
  );
}
