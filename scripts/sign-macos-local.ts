// oxlint-disable effecttsgo/node-builtin-import -- electron-builder sign hook: a plain async function with no Effect runtime.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import type { SignOptions } from "@electron/osx-sign";

import signMacOS from "./sign-macos.ts";

// Every `make update-*` build sets the app aside here before signing it, and
// release-desktop-build.ts signs that copy for the public. A signature leaves bytes in the
// binaries even after another replaces it, so a copy signed with an Apple Development
// certificate would still carry its owner's email address.
export const UNSIGNED_DIRECTORY = NodeURL.fileURLToPath(
  new URL("../release-mock/unsigned/", import.meta.url),
);
export const UNSIGNED_ENTITLEMENTS = NodePath.join(UNSIGNED_DIRECTORY, "entitlements.plist");

export default async function sign(options: SignOptions): Promise<void> {
  if (process.env.T3CODE_DESKTOP_KEEP_UNSIGNED === "1") {
    const entitlements = options.optionsForFile?.(options.app, {
      platform: "darwin",
    })?.entitlements;
    if (typeof entitlements !== "string") throw new Error("The app has no entitlements file.");
    NodeFS.rmSync(UNSIGNED_DIRECTORY, { recursive: true, force: true });
    NodeFS.mkdirSync(UNSIGNED_DIRECTORY, { recursive: true });
    NodeChildProcess.execFileSync("/usr/bin/ditto", [
      "--clone",
      options.app,
      NodePath.join(UNSIGNED_DIRECTORY, NodePath.basename(options.app)),
    ]);
    NodeFS.copyFileSync(entitlements, UNSIGNED_ENTITLEMENTS);
  }
  await signMacOS(options);
}
