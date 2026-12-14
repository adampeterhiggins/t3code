// oxlint-disable effecttsgo/node-builtin-import -- runs the script with spawnSync against temp git repositories built synchronously
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterAll, assert, describe, it } from "@effect/vitest";
import { failures } from "./sync-verify.ts";

const root = NodeFS.realpathSync(NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-sync-")));
afterAll(() => NodeFS.rmSync(root, { recursive: true, force: true }));
const emptyConfig = NodePath.join(root, "empty.gitconfig");
NodeFS.writeFileSync(emptyConfig, "");
const fixtureConfig = {
  "core.excludesFile": emptyConfig,
  "core.hooksPath": "",
  "commit.gpgsign": "false",
  "init.defaultBranch": "main",
  "user.name": "Fixture",
  "user.email": "fixture@example.invalid",
};
const env = {
  ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_"))),
  GIT_CONFIG_GLOBAL: emptyConfig,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_COUNT: String(Object.keys(fixtureConfig).length),
  ...Object.fromEntries(
    Object.entries(fixtureConfig).flatMap(([key, value], index) => [
      [`GIT_CONFIG_KEY_${index}`, key],
      [`GIT_CONFIG_VALUE_${index}`, value],
    ]),
  ),
};
const git = (cwd: string, ...args: Array<string>) =>
  NodeChildProcess.execFileSync("git", args, { cwd, env, encoding: "utf8" }).trim();
const commit = (cwd: string, file: string) => {
  NodeFS.writeFileSync(NodePath.join(cwd, file), `${file}\n`);
  git(cwd, "add", file);
  git(cwd, "commit", "-m", file);
  return git(cwd, "rev-parse", "HEAD");
};
const sync = (cwd: string, ...args: Array<string>) =>
  NodeChildProcess.spawnSync(
    process.execPath,
    [NodePath.join(import.meta.dirname, "sync-upstream.ts"), "--prepare", ...args],
    { cwd, env, encoding: "utf8" },
  );

describe("fork:sync --prepare", () => {
  it("stacks a new sync on an open sync branch with --base", () => {
    const upstream = NodePath.join(root, "upstream");
    const fork = NodePath.join(root, "fork");
    git(root, "init", upstream);
    commit(upstream, "shared.txt");
    git(root, "clone", "-q", "--bare", upstream, NodePath.join(root, "origin.git"));
    git(root, "clone", "-q", NodePath.join(root, "origin.git"), fork);
    git(fork, "remote", "add", "upstream", upstream);
    const base = commit(fork, "fork.txt");
    git(fork, "push", "-q", "origin", "main");

    const first = commit(upstream, "first.txt");
    git(fork, "fetch", "-q", "upstream");
    const parentBranch = `t3code/sync-upstream-2026-01-01-${base.slice(0, 12)}-${first.slice(0, 12)}`;
    const parent = NodePath.join(root, "parent");
    git(fork, "worktree", "add", "-q", "-b", parentBranch, parent, base);
    git(parent, "merge", "-q", "--no-ff", first, "-m", "merge upstream/main into fork");
    git(parent, "push", "-q", "origin", parentBranch);
    const parentHead = git(parent, "rev-parse", "HEAD");
    const second = commit(upstream, "second.txt");

    const next = NodePath.join(root, "next");
    git(fork, "worktree", "add", "-q", "--detach", next, "origin/main");
    const blocked = sync(next);
    assert.include(blocked.stderr + blocked.stdout, "Check unfinished syncs");

    const stacked = sync(next, "--base", `origin/${parentBranch}`);
    assert.strictEqual(stacked.status, 0, stacked.stderr);
    assert.match(
      git(next, "branch", "--show-current"),
      new RegExp(`-${parentHead.slice(0, 12)}-${second.slice(0, 12)}$`),
    );
    assert.strictEqual(git(next, "rev-parse", "HEAD^1", "HEAD^2"), `${parentHead}\n${second}`);
  });

  it("adopts an interrupted sync branch named before pinned ranges", () => {
    const upstream = NodePath.join(root, "legacy-upstream");
    const fork = NodePath.join(root, "legacy-fork");
    git(root, "init", upstream);
    commit(upstream, "shared.txt");
    git(root, "clone", "-q", "--bare", upstream, NodePath.join(root, "legacy-origin.git"));
    git(root, "clone", "-q", NodePath.join(root, "legacy-origin.git"), fork);
    git(fork, "remote", "add", "upstream", upstream);
    const base = commit(fork, "fork.txt");
    git(fork, "push", "-q", "origin", "main");
    const target = commit(upstream, "upstream.txt");
    git(fork, "fetch", "-q", "upstream");

    git(fork, "switch", "-q", "-c", "t3code/sync-upstream-2026-01-02-abc1234", base);
    git(fork, "merge", "-q", "--no-ff", target, "-m", "merge upstream/main into fork");
    git(fork, "switch", "-q", "main");
    commit(fork, "later-fork.txt");
    git(fork, "push", "-q", "origin", "main");
    git(fork, "switch", "-q", "t3code/sync-upstream-2026-01-02-abc1234");
    git(fork, "merge", "-q", "--no-ff", "origin/main", "-m", "catch up with main");

    const resumed = sync(fork);
    assert.strictEqual(resumed.status, 0, resumed.stderr);
    assert.include(resumed.stdout, "Merge already committed");
    assert.strictEqual(
      git(fork, "branch", "--show-current"),
      `t3code/sync-upstream-2026-01-02-${base.slice(0, 12)}-${target.slice(0, 12)}`,
    );
  });
});

describe("fork:sync --verify failures", () => {
  it("finds failing files that Vitest prints relative to their project", () => {
    const output = [
      " ❯ |@t3tools/web (browser) (chromium)| src/components/chat/MessagesTimeline.browser.test.tsx (73 tests | 1 failed) 11135ms",
      " ❯ |t3| src/project/AgentSessionScanner.test.ts (40 tests | 1 failed) 956ms",
      " FAIL  scripts/sync-upstream.test.ts > fork:sync",
    ].join("\n");
    assert.deepStrictEqual(failures(output).tests, [
      "src/components/chat/MessagesTimeline.browser.test.tsx",
      "src/project/AgentSessionScanner.test.ts",
      "scripts/sync-upstream.test.ts",
    ]);
  });
});
