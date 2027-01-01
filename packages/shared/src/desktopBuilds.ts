import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { fromYaml } from "./schemaYaml.ts";
import { compareSemverVersions } from "./semver.ts";

/**
 * The feed baked into a build that updates from the user's own machines. It never resolves: the
 * app swaps in its own server's address, which changes between launches. A copy that failed to
 * swap it finds no update instead of asking some other host.
 */
export const LINKED_UPDATES_FEED_URL = "http://linked-environments.invalid";

/** Where the app's server serves the newest build it can find, as a generic update feed. */
export const DESKTOP_UPDATE_FEED_ROUTE = "/api/desktop-updates";
/** Carries the desktop bootstrap token, so a tunnel that arrives as loopback is refused. */
export const DESKTOP_UPDATE_FEED_TOKEN_HEADER = "x-t3-desktop-token";

/** Where an environment serves its own build to one linked to it, under the link's session. */
export const PEER_LINK_DESKTOP_BUILD_ROUTE = "/api/links/desktop-build";

/** Where a server serves the installer and the build it installs, under a short-lived token. */
export const DESKTOP_INSTALL_ROUTE = "/api/desktop-install";
export const DESKTOP_INSTALL_SCRIPT = "install.sh";

export const DESKTOP_BUILD_MANIFEST = "latest-mac.yml";

/** A file name only: it is joined to folders here and on storage devices. */
const BuildFileName = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._-]{0,199}\.zip$/),
);

/** What electron-builder writes for a Mac build, plus the source it came from. */
export const DesktopBuildManifest = Schema.Struct({
  version: Schema.String.check(Schema.isPattern(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/)),
  path: BuildFileName,
  sha512: Schema.String,
  files: Schema.NonEmptyArray(
    Schema.Struct({
      url: BuildFileName,
      sha512: Schema.String,
      size: Schema.Int.check(Schema.isGreaterThan(0)),
    }),
  ),
  releaseDate: Schema.optionalKey(Schema.String),
  /** The commit it was built from, so a later build can tell whether it would drop commits. */
  sourceCommit: Schema.optionalKey(Schema.String),
  /** Commit and local edits together, so the same source is not released twice. */
  sourceFingerprint: Schema.optionalKey(Schema.String),
  /** Hash of the rule macOS holds the next update to. A Mac whose app has another cannot install it. */
  signingRequirement: Schema.optionalKey(Schema.String),
  signingTeam: Schema.optionalKey(Schema.String),
  /** When the certificate it was signed with expires. */
  signingExpires: Schema.optionalKey(Schema.String),
});
export type DesktopBuildManifest = typeof DesktopBuildManifest.Type;

/** A manifest as published, with what it says. The text is passed on as it was written. */
export interface DesktopBuild {
  readonly manifest: DesktopBuildManifest;
  readonly text: string;
}

const decodeManifest = Schema.decodeUnknownOption(fromYaml(DesktopBuildManifest));

/** None when it is not a manifest this version can serve, including an empty or cut-off one. */
export const parseDesktopBuild = (text: string): Option.Option<DesktopBuild> =>
  Option.map(decodeManifest(text), (manifest) => ({ manifest, text }));

/** The manifest's entry for `name`, or undefined when that build has no such file. */
export const desktopBuildFile = (build: DesktopBuild, name: string) =>
  build.manifest.files.find((file) => file.url === name);

export const isNewerDesktopBuild = (build: DesktopBuild, than: DesktopBuild | undefined) =>
  than === undefined || compareSemverVersions(build.manifest.version, than.manifest.version) > 0;

/** The newest build; the earliest source wins a tie, so list the quickest to copy from first. */
export const newestDesktopBuild = <A extends { readonly build: DesktopBuild }>(
  sources: ReadonlyArray<A>,
): A | undefined => {
  let newest: A | undefined;
  for (const source of sources) {
    if (isNewerDesktopBuild(source.build, newest?.build)) newest = source;
  }
  return newest;
};
