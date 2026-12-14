// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console -- a plain script that drives the scenario runner and a built Electron app with child processes
// Real-app smoke check for fork syncs: a fixed set of web scenarios plus every fork scenario,
// then a hidden desktop boot against a throwaway HOME. Uses the free Replay agent only.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

const repoRoot = NodePath.resolve(NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)), "..");
const vp = NodePath.join(repoRoot, "node_modules/.bin/vp");

// Upstream scenarios that cover core flows and pass on the fork. Keep the run near five minutes.
const scenarios = [
  "replay-turn-streams",
  "thread-opens-by-link",
  "first-send-keeps-sidebar-scroll",
  "sent-message-keeps-leading-spaces",
  "navigation-shortcuts-work-from-composer",
  "panel-conditioned-enter-still-sends",
  "queued-edit-uses-selected-model",
  "add-project-takes-the-draft",
  "archive-lists-thread-archived-elsewhere",
  "closed-settings-stays-closed-on-forward",
  "composer-recalls-paginated-prompts",
  "composer-paste-to-code-block",
  "sidebar-drag-escape-announces-cancellation",
  "thread-search-finds-accented-message",
  "rendered-markdown-keeps-reading-position",
  "changes-restores-the-end-of-the-diff",
  "terminal-large-paste-reaches-program",
  "side-chat-lost-send-confirmation",
  "reload-before-side-chat-retry",
  "usage-provider-share-follows-app-language",
  "reconnect-survives-config-stream-failing-while-interrupted",
  "finished-disconnect-keeps-current-thread",
  "steered-compact-waits-for-turn",
  "issues-shortcut-toggles-right-panel",
  "branch-picker-drops-deleted-branch",
];

function run(
  command: string,
  args: ReadonlyArray<string>,
  options: NodeChildProcess.SpawnSyncOptions,
) {
  const result = NodeChildProcess.spawnSync(command, args, { stdio: "inherit", ...options });
  return result.status === 0;
}

function webScenarios() {
  const scenarioDir = NodePath.join(repoRoot, "scripts/scenarios");
  const fork = NodeFS.readdirSync(scenarioDir).filter((file) => file.endsWith(".fork.e2e.ts"));
  const files = [...scenarios.map((name) => `${name}.e2e.ts`), ...fork].map(
    (file) => `scenarios/${file}`,
  );
  console.log(`fork:smoke web: ${files.length} scenarios (${fork.length} fork)`);
  const cwd = NodePath.join(repoRoot, "scripts");
  if (run(vp, ["run", "scenarios", ...files], { cwd, timeout: 20 * 60_000 })) return true;
  // Replay turns are fast, so a busy machine can race a scenario's timing. A file that passes
  // alone is reported as flaky rather than failing the sync.
  const summary = NodeFS.readFileSync(NodePath.join(cwd, ".e2e/summary.md"), "utf8");
  const failed = [...summary.matchAll(/^\| 🔴 \| \*\*(scenarios\/[\w.-]+\.e2e\.ts)\*\*/gm)].map(
    (match) => match[1]!,
  );
  if (failed.length === 0) return false;
  const stillFailing = failed.filter(
    (file) => !run(vp, ["run", "scenarios", file], { cwd, stdio: "ignore", timeout: 10 * 60_000 }),
  );
  for (const file of failed) {
    console.log(
      `fork:smoke web: ${file} ${stillFailing.includes(file) ? "fails alone" : "flaky (passes alone)"}`,
    );
  }
  return stillFailing.length === 0;
}

function desktopBoot() {
  const desktopDir = NodePath.join(repoRoot, "apps/desktop");
  if (
    !run(vp, ["run", "build:desktop"], { cwd: repoRoot, stdio: "ignore", timeout: 10 * 60_000 })
  ) {
    console.log("fork:smoke desktop: build failed (rerun `vp run build:desktop` to see why)");
    return false;
  }
  // The stock Electron bundle, not the renamed launcher: it never claims T3 Code's bundle ID or
  // link scheme, so the installed app keeps its registration.
  const electron = String(
    NodeModule.createRequire(NodePath.join(desktopDir, "package.json"))("electron"),
  );
  const home = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-desktop-smoke-"));
  const resultPath = NodePath.join(home, "result.json");
  try {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      HOME: home,
      NODE_OPTIONS: `--require ${NodePath.join(repoRoot, "scripts/desktop-smoke-hook.cjs")}`,
      T3_DESKTOP_SMOKE_RESULT: resultPath,
      T3CODE_DISABLE_AUTO_UPDATE: "1",
      T3CODE_TELEMETRY_ENABLED: "false",
      DO_NOT_TRACK: "1",
    };
    for (const name of [
      "ELECTRON_RUN_AS_NODE",
      "T3CODE_HOME",
      "VITE_DEV_SERVER_URL",
      "VITE_HTTP_URL",
      "VITE_WS_URL",
    ]) {
      delete env[name];
    }
    // A throwaway HOME has no login keychain; without this macOS asks for one on screen.
    run(electron, ["--use-mock-keychain", "dist-electron/main.cjs"], {
      cwd: desktopDir,
      env,
      stdio: "ignore",
      timeout: 3 * 60_000,
    });
    if (!NodeFS.existsSync(resultPath)) {
      console.log("fork:smoke desktop: the app exited before reporting");
      return false;
    }
    const result: { ok: boolean; detail: unknown; errors: Array<string> } = JSON.parse(
      NodeFS.readFileSync(resultPath, "utf8"),
    );
    console.log(`fork:smoke desktop: ${result.ok ? "booted" : "failed"}`);
    console.log(JSON.stringify(result.detail).slice(0, 400));
    if (!result.ok) console.log(JSON.stringify(result, null, 2).slice(0, 4000));
    return result.ok;
  } finally {
    NodeFS.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
  }
}

const only = process.argv[2];
const web = only === "--desktop" ? true : webScenarios();
const desktop = only === "--web" ? true : desktopBoot();
console.log(`fork:smoke: web ${web ? "pass" : "FAIL"}, desktop ${desktop ? "pass" : "FAIL"}`);
process.exit(web && desktop ? 0 : 1);
