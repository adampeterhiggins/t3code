import type { SourceControlProviderKind } from "@t3tools/contracts/sourceControl";
import { canonicalRepositoryPath } from "@t3tools/shared/git";
import type { PromptLinkRepository, PromptLinkSourceControl } from "@t3tools/shared/promptLinks";
import * as AzureDevOps from "@t3tools/source-control-azure-devops/shared/definition";
import * as Bitbucket from "@t3tools/source-control-bitbucket/shared/definition";
import * as BitbucketDataCenter from "@t3tools/source-control-bitbucket-data-center/shared/definition";
import { makeSourceControlDefinitionRegistry } from "@t3tools/source-control-core/shared/definition";
import * as CursorOrigin from "@t3tools/source-control-cursor-origin/shared/definition";
import * as Forgejo from "@t3tools/source-control-forgejo/shared/definition";
import * as GitCafe from "@t3tools/source-control-gitcafe/shared/definition";
import * as GitHub from "@t3tools/source-control-github/shared/definition";
import * as GitLab from "@t3tools/source-control-gitlab/shared/definition";
import * as TanStackSource from "@t3tools/source-control-tanstack-source/shared/definition";

export { canonicalizePullRequestUrl as canonicalizeGitCafePullRequestUrl } from "@t3tools/source-control-gitcafe/shared/definition";

/**
 * GitHub comes first as the client default for unknown hosts. GitCafe, TanStack Source and Origin
 * claim URLs first: GitHub and Forgejo accept the same routes on any hostname. GitLab's `/-/` routes
 * claim before GitHub's, which a nested project path can also match. TanStack Source is a
 * private beta: every reader knows its URLs, and only a server with its flag on offers the forge.
 */
export const builtInSourceControlDefinitions = makeSourceControlDefinitionRegistry(
  [
    GitHub.definition,
    CursorOrigin.definition,
    GitLab.definition,
    GitCafe.definition,
    TanStackSource.definition,
    Forgejo.definition,
    Bitbucket.definition,
    BitbucketDataCenter.definition,
    AzureDevOps.definition,
  ],
  {
    claimChangeRequestUrlsFirst: [
      GitCafe.definition.kind,
      TanStackSource.definition.kind,
      CursorOrigin.definition.kind,
      AzureDevOps.definition.kind,
      GitLab.definition.kind,
    ],
    recognizeRemotesIn: [
      GitCafe.definition.kind,
      TanStackSource.definition.kind,
      CursorOrigin.definition.kind,
      Forgejo.definition.kind,
      GitHub.definition.kind,
      GitLab.definition.kind,
      AzureDevOps.definition.kind,
      // Bitbucket Cloud also claims self-hosted names, for a server too old to tell them apart.
      BitbucketDataCenter.definition.kind,
      Bitbucket.definition.kind,
    ],
  },
);

function gitHostUrlOf(repositoryUrl: string): string {
  const gitHostUrl = builtInSourceControlDefinitions.repositoryUrlFromPage(repositoryUrl);
  return gitHostUrl !== null && new URL(gitHostUrl).host !== new URL(repositoryUrl).host
    ? gitHostUrl
    : repositoryUrl;
}

/** The repository URL a change request, commit or page URL is in; else the value itself. */
function repositoryUrlOf(value: string, kind?: SourceControlProviderKind): string {
  const changeRequest = builtInSourceControlDefinitions.parseChangeRequestUrl(value);
  if (changeRequest !== null) return gitHostUrlOf(changeRequest.link.repositoryUrl);
  const commit = builtInSourceControlDefinitions.parseCommitUrl(value);
  if (commit !== null) {
    const url = new URL(value);
    const depth = commit.link.repository.split("/").length;
    return gitHostUrlOf(
      `${url.origin}/${url.pathname.split("/").filter(Boolean).slice(0, depth).join("/")}`,
    );
  }
  return builtInSourceControlDefinitions.repositoryUrlFromPage(value, kind) ?? value;
}

// Only the host knows how deep its repository paths go, so a path is a repository when the host
// reads a change request built below it as that repository's, by path or by its repository URL.
function isRepositoryRoot(kind: string, host: string, path: string, webUrl: string): boolean {
  const changeRequestUrl = builtInSourceControlDefinitions
    .find(kind)
    ?.changeRequestUrl({ host, repository: path, number: 1, webUrl });
  const parsed = changeRequestUrl
    ? builtInSourceControlDefinitions.parseChangeRequestUrl(changeRequestUrl)
    : null;
  return (
    parsed?.definition.kind === kind &&
    (parsed.link.repository === canonicalRepositoryPath(path) ||
      parsed.link.repositoryUrl === webUrl)
  );
}

interface PromptLinkHosts {
  /** The provider on a host whose name does not tell it, for a caller that knows the projects. */
  readonly vouchedKind?: ((value: string) => SourceControlProviderKind | undefined) | undefined;
  /** Also read a host nothing vouches for, for a caller that cannot see the projects yet. */
  readonly anyHost?: boolean | undefined;
}

function readRepository(
  value: string,
  { vouchedKind, anyHost }: PromptLinkHosts,
): PromptLinkRepository | null {
  const vouched = vouchedKind?.(value);
  // An issue's page reduces to its repository on some hosts; a link naming one is a mistake.
  if (builtInSourceControlDefinitions.parseIssueUrl(value, vouched) !== null) return null;
  let url: URL;
  try {
    url = new URL(repositoryUrlOf(value, vouched));
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (url.hostname.toLowerCase() === "www.github.com") url.hostname = "github.com";
  // A link may only clone from a host T3 Code knows.
  const recognized = builtInSourceControlDefinitions.recognizeRemote(url.href)?.kind ?? "unknown";
  const kind = recognized === "unknown" ? (vouched ?? "unknown") : recognized;
  if (kind === "unknown" && !anyHost) return null;
  const written = url.pathname.replace(/\/+$/u, "").replace(/^\/+/u, "");
  // Most hosts drop a trailing `.git`; one whose repository keys keep it (Azure) names it literally.
  const keepsGitSuffix = /\.git$/iu.test(
    builtInSourceControlDefinitions.repositoryKeyFromRemote(`${url.origin}/${written}`),
  );
  const path = keepsGitSuffix ? written : written.replace(/\.git$/iu, "");
  const segments = path.split("/");
  if (segments.length < 2 || segments.some((segment) => /^(?:\.+)?$/u.test(segment))) return null;
  const host = url.hostname.toLowerCase();
  // A link may say http, but the clone it offers always goes over https.
  const webUrl = `https://${url.host}/${path}`;
  return kind === "unknown" || isRepositoryRoot(kind, host, path, webUrl)
    ? { host, path, url: webUrl }
    : null;
}

function withCloneUrl(repository: PromptLinkRepository): PromptLinkRepository {
  const cloneUrl = builtInSourceControlDefinitions.repositoryUrlFromPage(repository.url);
  return cloneUrl === null || repository.url.startsWith(`${cloneUrl}/`)
    ? repository
    : { ...repository, url: cloneUrl };
}

/** Reads a link's repository and pull request URLs with every built-in source control host. */
export const createPromptLinkSourceControl = (
  hosts: PromptLinkHosts = {},
): PromptLinkSourceControl => ({
  repository: (value) => {
    const repository = readRepository(value, hosts);
    return repository && withCloneUrl(repository);
  },
  pullRequest: (value) => {
    const parsed = builtInSourceControlDefinitions.parseChangeRequestUrl(value);
    if (parsed === null) return null;
    const { definition, link } = parsed;
    const repository = readRepository(value, hosts);
    if (repository === null) return null;
    const url = definition.changeRequestUrl({
      host: link.host,
      repository: repository.path,
      number: link.number,
      webUrl: repository.url,
    });
    return { repository: withCloneUrl(repository), number: link.number, url: url ?? value };
  },
});
