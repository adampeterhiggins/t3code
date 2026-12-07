import { probeClaudeCapabilities } from "./ClaudeProvider.ts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { ClaudeSettings, type ServerProvider } from "@t3tools/contracts";
import { vi } from "vite-plus/test";
import * as ClaudeSdk from "@anthropic-ai/claude-agent-sdk";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";
import * as Path from "effect/Path";

import {
  buildClaudeCapabilitiesProbeQueryOptions,
  probeClaudeWorkspaceSnapshot,
} from "./ClaudeProvider.ts";

vi.mock("@anthropic-ai/claude-agent-sdk", { spy: true });

const hostPath = process.env.PATH;

const decodeClaudeSettings = Schema.decodeEffect(ClaudeSettings);

it("drops strict MCP mode, and only that, next to an administrator's managed-mcp.json", () => {
  const options = buildClaudeCapabilitiesProbeQueryOptions({
    executablePath: "/usr/bin/claude",
    abortController: new AbortController(),
    environment: { HOME: "/home/user" },
    cwd: undefined,
    managedMcpConfig: true,
    spawnVia: undefined,
  });

  // Claude exits before initializing when handed --strict-mcp-config here.
  assert.equal(options.strictMcpConfig, undefined);
  assert.deepEqual(options.mcpServers, {});
  assert.equal(options.env?.ENABLE_CLAUDEAI_MCP_SERVERS, "false");
});

it.live("falls back to the stored .claude.json account email when init omits it", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-claude-probe-email-" });
    const executablePath = path.join(tempDir, "fake-claude.mjs");
    const claudeHome = yield* fs.makeTempDirectory({ prefix: "t3-claude-home-" });
    yield* fs.writeFileString(
      path.join(claudeHome, ".claude.json"),
      '{"oauthAccount":{"emailAddress":"stored@example.com"}}',
    );

    yield* fs.writeFileString(
      executablePath,
      [
        "#!/usr/bin/env node",
        'import { createInterface } from "node:readline";',
        "const lines = createInterface({ input: process.stdin });",
        'lines.on("line", (line) => {',
        "  const message = JSON.parse(line);",
        '  if (message.type !== "control_request") return;',
        '  if (message.request?.subtype === "initialize") {',
        "    process.stdout.write(JSON.stringify({",
        '      type: "control_response",',
        '      response: { subtype: "success", request_id: message.request_id, response: {',
        "        commands: [],",
        "        agents: [],",
        '        output_style: "default",',
        "        available_output_styles: [],",
        "        models: [],",
        '        account: { tokenSource: "CLAUDE_CODE_OAUTH_TOKEN", apiProvider: "firstParty" },',
        "      } },",
        '    }) + "\\n");',
        "  }",
        '  if (message.request?.subtype === "get_usage") {',
        "    process.stdout.write(JSON.stringify({",
        '      type: "control_response",',
        '      response: { subtype: "success", request_id: message.request_id, response: {',
        "        session: {},",
        "        rate_limits_available: false,",
        "        rate_limits: {},",
        "        behaviors: null,",
        "      } },",
        '    }) + "\\n");',
        "  }",
        "});",
        "setInterval(() => {}, 1_000);",
        "",
      ].join("\n"),
    );
    yield* fs.chmod(executablePath, 0o755);

    const capabilities = yield* probeClaudeCapabilities(
      yield* decodeClaudeSettings({ binaryPath: executablePath, homePath: claudeHome }),
    );

    assert.equal(capabilities?.tokenSource, "CLAUDE_CODE_OAUTH_TOKEN");
    assert.equal(capabilities?.email, "stored@example.com");
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("keeps the machine's slash commands while a workspace probe fails", () =>
  Effect.gen(function* () {
    const query = vi.spyOn(ClaudeSdk, "query").mockImplementation(
      () =>
        ({
          initializationResult: () => Promise.reject(new Error("probe timed out")),
        }) as unknown as ReturnType<typeof ClaudeSdk.query>,
    );
    yield* Effect.addFinalizer(() => Effect.sync(() => query.mockRestore()));
    const fileSystem = yield* FileSystem.FileSystem;
    const workspace = yield* fileSystem.makeTempDirectoryScoped();
    const snapshot = yield* probeClaudeWorkspaceSnapshot(
      yield* decodeClaudeSettings({ binaryPath: "claude" }),
      {
        skills: [],
        slashCommands: [{ name: "compact" }, { name: "code-review" }],
      } as unknown as ServerProvider,
      workspace,
      { PATH: hostPath, HOME: workspace },
    );
    assert.deepEqual(
      snapshot.slashCommands.map((command) => command.name),
      ["compact", "code-review"],
    );
    assert.strictEqual(snapshot.slashCommandsPending, true);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("keeps slash commands whose argument hint Claude Code sends as an array", () =>
  Effect.gen(function* () {
    // Claude Code 2.1.80 sends a plugin's unquoted `argument-hint: [setup|restore|status]` this way.
    const query = vi.spyOn(ClaudeSdk, "query").mockImplementation(
      () =>
        ({
          initializationResult: () =>
            Promise.resolve({
              commands: [
                { name: "review", description: "Review code", argumentHint: "" },
                {
                  name: "mem:backup-setup",
                  description: "Backup",
                  argumentHint: ["setup|restore|status"],
                },
              ],
            }),
          close: () => undefined,
        }) as unknown as ReturnType<typeof ClaudeSdk.query>,
    );
    yield* Effect.addFinalizer(() => Effect.sync(() => query.mockRestore()));
    const fileSystem = yield* FileSystem.FileSystem;
    const workspace = yield* fileSystem.makeTempDirectoryScoped();
    const snapshot = yield* probeClaudeWorkspaceSnapshot(
      yield* decodeClaudeSettings({ binaryPath: "claude" }),
      { skills: [], slashCommands: [] } as unknown as ServerProvider,
      workspace,
      { PATH: hostPath, HOME: workspace },
    );
    assert.deepEqual(
      snapshot.slashCommands.map((command) => command.name),
      ["compact", "review", "mem:backup-setup"],
    );
    assert.strictEqual(snapshot.slashCommandsPending, false);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
