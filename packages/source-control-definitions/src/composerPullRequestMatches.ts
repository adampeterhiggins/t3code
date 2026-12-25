import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { PullRequestRef } from "@t3tools/contracts/pullRequest";
import type {
  ThreadPullRequestKey,
  ThreadPullRequestLink,
} from "@t3tools/contracts/threadPullRequest";
import { builtInSourceControlDefinitions } from "./registry.ts";

const parseChangeRequestUrl = (url: string) =>
  builtInSourceControlDefinitions.parseChangeRequestUrl(url)?.link ?? null;
import { normalizeGitRemoteUrl } from "@t3tools/shared/git";
import { visibleThreadPullRequests } from "@t3tools/shared/threadPullRequests";
import { foldPullRequestCompletionSearch } from "@t3tools/shared/pullRequestComposerTrigger";

export interface ComposerPullRequestMatch extends Pick<
  ThreadPullRequestKey,
  "repository" | "number"
> {
  readonly projectId: string;
  readonly updatedAt: string;
  readonly host?: string;
  readonly url?: string;
}

export function composerPullRequestsFromLinks(
  links: ReadonlyArray<ThreadPullRequestLink>,
  projectId: ProjectId,
) {
  return visibleThreadPullRequests(links).flatMap((link) =>
    link.snapshot === null
      ? []
      : [
          {
            projectId,
            host: link.host,
            repository: link.repository,
            number: link.number,
            url: link.url,
            title: link.snapshot.title,
            headBranch: link.snapshot.headBranch,
            baseBranch: link.snapshot.baseBranch,
            state: link.snapshot.state,
            isDraft: link.snapshot.isDraft,
            updatedAt: link.snapshot.updatedAt ?? link.linkedAt,
          },
        ],
  );
}

export function filterComposerPullRequestMatches<
  Entry extends ComposerPullRequestMatch,
  Linked extends ComposerPullRequestMatch = never,
>(input: {
  readonly entries: ReadonlyArray<Entry>;
  readonly linked?: ReadonlyArray<Linked>;
  readonly projectId: string;
  readonly repository: string;
  readonly repositories?: ReadonlyArray<Pick<PullRequestRef, "projectId" | "repository" | "host">>;
  readonly query: string;
  readonly limit: number;
  readonly keyOf?: (entry: NoInfer<Entry | Linked>) => string;
}): ReadonlyArray<Entry | Linked> {
  const repository = input.repository.trim().toLowerCase();
  const hostOf = (entry: ComposerPullRequestMatch) => {
    if (entry.host !== undefined) return entry.host.toLowerCase();
    const link = parseChangeRequestUrl(entry.url ?? "");
    return link?.authority ?? link?.host;
  };
  const keyOf =
    input.keyOf ??
    ((entry: ComposerPullRequestMatch) =>
      `${hostOf(entry) ?? ""}:${entry.repository.trim().toLowerCase()}#${entry.number}`);
  // Compare numerically so a zero-padded query like "0042" still finds #42.
  const queryNumber = /^\d+$/u.test(input.query) ? Number(input.query) : Number.NaN;
  const isExactMatch = (entry: ComposerPullRequestMatch) => entry.number === queryNumber;
  const matchesQuery = (entry: ComposerPullRequestMatch) =>
    isExactMatch(entry) || String(entry.number).includes(input.query);
  const linked = (input.linked ?? []).filter(matchesQuery);
  const linkedKeys = new Set(linked.map(keyOf));
  const matchingEntries = input.entries.filter(
    (entry) =>
      ((entry.projectId === input.projectId &&
        entry.repository.trim().toLowerCase() === repository) ||
        // Hosted reads can be routed through another project's checkout for credentials.
        input.repositories?.some(
          (scope) =>
            (scope.host !== undefined || entry.projectId === scope.projectId) &&
            entry.repository.trim().toLowerCase() === scope.repository.trim().toLowerCase() &&
            (scope.host === undefined || hostOf(entry) === scope.host.toLowerCase()),
        )) &&
      matchesQuery(entry),
  );
  const uniqueEntries = new Map<string, Entry | Linked>();
  for (const entry of [...matchingEntries, ...linked]) {
    if (!uniqueEntries.has(keyOf(entry))) {
      uniqueEntries.set(keyOf(entry), entry);
    }
  }
  const isLinked = (entry: Entry | Linked) => linkedKeys.has(keyOf(entry));
  const updatedAtMs = (entry: ComposerPullRequestMatch) => Date.parse(entry.updatedAt) || 0;
  // Hermes has no ES2023 array methods, so sort a fresh array.
  return [...uniqueEntries.values()]
    .sort(
      (left, right) =>
        Number(isExactMatch(right)) - Number(isExactMatch(left)) ||
        Number(isLinked(right)) - Number(isLinked(left)) ||
        updatedAtMs(right) - updatedAtMs(left),
    )
    .slice(0, input.limit);
}

/** Repository scopes already linked to this thread; no workspace-wide searches. */
export function composerPullRequestRepositories(input: {
  readonly projectId: ProjectId;
  readonly repository: string;
  readonly remoteUrls: ReadonlyArray<string>;
  readonly pullRequests: ReadonlyArray<{
    readonly host: string;
    readonly repository: string;
    readonly source?: string;
  }>;
}): ReadonlyArray<Pick<PullRequestRef, "projectId" | "repository" | "host">> {
  const scopes: Array<Pick<PullRequestRef, "projectId" | "repository" | "host">> = [
    { projectId: input.projectId, repository: input.repository },
  ];
  for (const remote of input.remoteUrls) {
    const key = normalizeGitRemoteUrl(remote);
    const slash = key.indexOf("/");
    if (slash > 0)
      scopes.push({
        projectId: input.projectId,
        host: key.slice(0, slash),
        repository: key.slice(slash + 1),
      });
  }
  for (const link of input.pullRequests) {
    if (link.source !== "stack-dismissed")
      scopes.push({ projectId: input.projectId, host: link.host, repository: link.repository });
  }
  const seen = new Set<string>();
  return scopes.filter((scope) => {
    const key = `${scope.host ?? ""}/${scope.repository}`.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Puts the thread's linked pull requests that match a text query ahead of the searched ones. */
export function withLinkedComposerPullRequestsFirst<
  Entry extends ComposerPullRequestMatch,
  Linked extends ComposerPullRequestMatch & {
    readonly title: string;
    readonly headBranch: string;
    readonly baseBranch: string;
  },
>(input: {
  readonly matches: ReadonlyArray<Entry>;
  readonly linked: ReadonlyArray<Linked>;
  readonly query: string;
  readonly limit: number;
  readonly keyOf?: (entry: NoInfer<Entry | Linked>) => string;
}): ReadonlyArray<Entry | Linked> {
  const keyOf =
    input.keyOf ??
    ((entry: ComposerPullRequestMatch) =>
      `${entry.host?.toLowerCase() ?? parseChangeRequestUrl(entry.url ?? "")?.authority ?? parseChangeRequestUrl(entry.url ?? "")?.host ?? ""}:${entry.repository.trim().toLowerCase()}#${entry.number}`);
  const matchesByKey = new Map(input.matches.map((entry) => [keyOf(entry), entry]));
  const words = foldPullRequestCompletionSearch(input.query).split(/\s+/u).filter(Boolean);
  const linked = input.linked.flatMap((entry): Array<Entry | Linked> => {
    const match = matchesByKey.get(keyOf(entry));
    if (match !== undefined) return [match];
    const text = foldPullRequestCompletionSearch(
      `#${entry.number} ${entry.title} ${entry.repository} ${entry.headBranch} ${entry.baseBranch}`,
    );
    return words.every((word) => text.includes(word)) ? [entry] : [];
  });
  const linkedKeys = new Set(linked.map(keyOf));
  return [...linked, ...input.matches.filter((entry) => !linkedKeys.has(keyOf(entry)))].slice(
    0,
    input.limit,
  );
}
