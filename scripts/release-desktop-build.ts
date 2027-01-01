// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console, effecttsgo/global-fetch -- Standalone macOS release script uses Node subprocesses and terminal output.
/**
 * Publishes the last `make update-next` build as a GitHub release, without building again.
 *
 * It signs the copy that was set aside before signing (see sign-macos-local.ts) with the public
 * certificate all your Macs agreed on and points its updates at GitHub. `--dry-run` stops before
 * uploading.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import {
  type DesktopBuild,
  parseDesktopBuild,
  releasedManifestUrl,
  releaseUpdatesFrom,
} from "@t3tools/shared/desktopBuilds";
import * as Option from "effect/Option";

import signMacOS from "./sign-macos.ts";
import { UNSIGNED_DIRECTORY, UNSIGNED_ENTITLEMENTS } from "./sign-macos-local.ts";

const root = NodeURL.fileURLToPath(new URL("../", import.meta.url));
const output = NodePath.join(root, "release-mock/public");
/** Set only by someone who picks one for this release, by name or fingerprint. */
const pickedIdentity = process.env.PUBLIC_IDENTITY?.trim() ?? "";
const DEFAULT_IDENTITY = "T3 Code Local Signing";

function read(command: string, args: ReadonlyArray<string>): string {
  return NodeChildProcess.execFileSync(command, args, {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function succeeds(command: string, args: ReadonlyArray<string>): boolean {
  return NodeChildProcess.spawnSync(command, args, { cwd: root, stdio: "ignore" }).status === 0;
}

/** The commit the build came from, which must be public already because the release points at it. */
function releasedCommit(): string {
  const stamp = NodePath.join(UNSIGNED_DIRECTORY, ".source-fingerprint");
  if (!NodeFS.existsSync(stamp)) {
    throw new Error("No finished build to release on this Mac. Run 'make update-next' first.");
  }
  const [fingerprint, commit = ""] = NodeFS.readFileSync(stamp, "utf8").trim().split("\n");
  // The Makefile hashes HEAD, then any uncommitted changes, so a clean build hashes HEAD alone.
  if (fingerprint !== NodeCrypto.createHash("sha1").update(`${commit}\n`).digest("hex")) {
    throw new Error("This build contains uncommitted changes. Commit them, then build again.");
  }
  read("git", ["fetch", "--quiet", "origin", "main"]);
  if (!succeeds("git", ["merge-base", "--is-ancestor", commit, "origin/main"])) {
    throw new Error(`This build came from ${commit}, which is not on origin's main branch.`);
  }
  return commit;
}

function originRepository(): { readonly owner: string; readonly repo: string } {
  const match = /github\.com[:/]([^/]+)\/(.+?)(?:\.git)?$/.exec(
    read("git", ["remote", "get-url", "origin"]),
  );
  if (!match) throw new Error("The origin remote is not a GitHub repository.");
  return { owner: match[1]!, repo: match[2]! };
}

/** Email addresses that belong to whoever is building and must not reach a public download. */
function privateAddresses(identities: string): ReadonlyArray<string> {
  const gitEmail = NodeChildProcess.spawnSync("git", ["config", "user.email"], {
    cwd: root,
    encoding: "utf8",
  }).stdout;
  return [...new Set(`${identities}\n${gitEmail}`.match(/[\w.%+-]+@[\w-]+(?:\.[\w-]+)+/g) ?? [])];
}

function desktopBuilds(...args: ReadonlyArray<string>): string {
  return read("node", ["apps/server/src/bin.ts", "desktop-builds", ...args]);
}

/** The certificate to sign with, and whether someone picked it over the one in use before. */
function publicCertificate(): { readonly fingerprint: string; readonly picked: boolean } {
  const [listed = "", chosen] =
    pickedIdentity === "" ? desktopBuilds("certificate", "releases").split(" ") : [];
  if (listed === "undecided") {
    throw new Error(
      "Your Macs have different certificates for public releases. Choose one in T3 Code first, under Settings > Environments > Updates on your Macs.",
    );
  }
  const wanted = listed || pickedIdentity || DEFAULT_IDENTITY;
  const fingerprint = read("security", ["find-identity", "-v", "-p", "codesigning"])
    .split("\n")
    .find((line) => line.includes(` ${wanted} `) || line.includes(`"${wanted}"`))
    ?.match(/[0-9A-F]{40}/)?.[0];
  if (fingerprint === undefined) {
    throw new Error(
      listed === ""
        ? `No certificate "${wanted}" on this Mac. Run 'make update-cert'.`
        : "The certificate your Macs use for public releases is not on this one. Run 'make update-cert' to add it.",
    );
  }
  return { fingerprint, picked: pickedIdentity !== "" || chosen === "chosen" };
}

/** The latest release's manifest, or null when nothing was released. */
async function latestRelease(url: string): Promise<DesktopBuild | null> {
  const response = await fetch(url);
  if (response.status === 404) return null;
  const release = Option.getOrNull(parseDesktopBuild(await response.text()));
  if (!response.ok || release === null) {
    throw new Error("Could not read the latest release to check what it was signed with.");
  }
  return release;
}

async function main() {
  const dryRun = process.argv.includes("--dry-run");
  const commit = releasedCommit();
  const { owner, repo } = originRepository();
  const appName = NodeFS.readdirSync(UNSIGNED_DIRECTORY).find((name) => name.endsWith(".app"));
  if (!appName) throw new Error("The unsigned build is missing. Run 'make update-next' again.");

  const identities = read("security", ["find-identity", "-v", "-p", "codesigning"]);
  const { fingerprint: identity, picked } = publicCertificate();
  const latest = await latestRelease(releasedManifestUrl(`https://github.com/${owner}/${repo}`)!);
  const updates = releaseUpdatesFrom(latest, identity, picked);
  if (updates === "refused") {
    throw new Error(
      "The latest release was signed with another certificate, so nobody who has it could update to this one. If you mean to change it, choose the new one in T3 Code first, under Settings > Environments > Updates on your Macs.",
    );
  }

  NodeFS.rmSync(output, { recursive: true, force: true });
  NodeFS.mkdirSync(output, { recursive: true });
  const app = NodePath.join(output, appName);
  read("/usr/bin/ditto", ["--clone", NodePath.join(UNSIGNED_DIRECTORY, appName), app]);

  const plist = NodePath.join(app, "Contents/Info.plist");
  const version = read("/usr/libexec/PlistBuddy", [
    "-c",
    "Print CFBundleShortVersionString",
    plist,
  ]);
  const tag = `v${version}`;
  if (!dryRun && succeeds("gh", ["release", "view", tag, "-R", `${owner}/${repo}`])) {
    throw new Error(`${tag} is already released.`);
  }

  const feed = NodePath.join(app, "Contents/Resources/app-update.yml");
  const cacheDirectory = /^updaterCacheDirName: .+$/m.exec(NodeFS.readFileSync(feed, "utf8"))?.[0];
  if (!cacheDirectory) throw new Error("The build has no update feed to replace.");
  NodeFS.writeFileSync(
    feed,
    `provider: github\nowner: ${owner}\nrepo: ${repo}\nreleaseType: release\nchannel: latest\n${cacheDirectory}\n`,
  );

  console.log(`--> Signing ${version} with the public certificate ${identity.slice(0, 8)}`);
  await signMacOS({
    app,
    identity,
    identityValidation: false,
    platform: "darwin",
    optionsForFile: () => ({ entitlements: UNSIGNED_ENTITLEMENTS, hardenedRuntime: true }),
  });
  read("codesign", ["--verify", "--deep", "--strict", app]);

  for (const address of privateAddresses(identities)) {
    const search = NodeChildProcess.spawnSync("/usr/bin/grep", ["-rlaF", "--", address, app], {
      encoding: "utf8",
    });
    // grep exits 1 only when it read everything and found nothing.
    if (search.status !== 1) {
      throw new Error(
        `Not released: an email address of yours is in this build.\n${search.stdout}`,
      );
    }
  }

  console.log("--> Compressing");
  const arch = read("lipo", [
    "-archs",
    NodePath.join(app, "Contents/MacOS", NodePath.basename(appName, ".app")),
  ]).replace("x86_64", "x64");
  const zipName = `T3-Code-${version}-${arch}.zip`;
  const zip = NodePath.join(output, zipName);
  read("/usr/bin/ditto", ["-c", "-k", "--sequesterRsrc", "--keepParent", app, zip]);
  NodeFS.rmSync(app, { recursive: true });
  const sha512 = NodeCrypto.createHash("sha512").update(NodeFS.readFileSync(zip)).digest("base64");
  const manifest = NodePath.join(output, "latest-mac.yml");
  NodeFS.writeFileSync(
    manifest,
    `version: ${version}
files:
  - url: ${zipName}
    sha512: ${sha512}
    size: ${NodeFS.statSync(zip).size}
path: ${zipName}
sha512: ${sha512}
releaseDate: '${NodeFS.statSync(zip).mtime.toISOString()}'
publicCertificate: ${identity}
`,
  );

  // Installed copies refuse it, and cannot say why.
  const byHand =
    updates === "by_hand"
      ? "**Download this version by hand.** It is signed with a new certificate, so T3 Code cannot update to it from an earlier version. Replace the app in your Applications folder once; later updates work as before.\n\n"
      : "";
  if (dryRun) {
    if (byHand !== "") console.log(`The release notes will start with:\n${byHand.trim()}`);
    console.log(`Ready in ${output}. Nothing was uploaded.`);
    return;
  }
  console.log(`--> Uploading ${tag} to ${owner}/${repo}`);
  const url = read("gh", [
    "release",
    "create",
    tag,
    "-R",
    `${owner}/${repo}`,
    "--target",
    commit,
    "--title",
    tag,
    "--latest",
    "--notes",
    `${byHand}Built from ${commit}.\n\nThis macOS app is not notarized by Apple. The first time you open it, macOS blocks it: go to **System Settings → Privacy & Security** and choose **Open Anyway**.`,
    zip,
    manifest,
  ]);
  console.log(`Released: ${url}`);
  try {
    desktopBuilds("released", identity);
  } catch {
    console.warn("Could not note this on your Macs. They find out from the release itself.");
  }
}

try {
  await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
