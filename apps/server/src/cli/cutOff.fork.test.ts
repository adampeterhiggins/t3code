// oxlint-disable-next-line effecttsgo/node-builtin-import -- a module cycle only shows in a process of its own.
import * as NodeChildProcess from "node:child_process";
import * as NodeURL from "node:url";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NetService from "@t3tools/shared/Net";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as TestConsole from "effect/testing/TestConsole";

import { MCP_CLIENT_SUBJECT } from "../auth/EnvironmentAuth.ts";
import { runCliWith } from "../binCli.ts";
import * as BootService from "../cloud/bootService.ts";
import { atTerminal } from "./atTerminal.testkit.ts";

const layer = Layer.mergeAll(
  NodeServices.layer,
  NodeCrypto.layer,
  NetService.layer,
  FetchHttpClient.layer,
  TestConsole.layer,
);

const run = (...args: ReadonlyArray<string>) =>
  runCliWith(args, { version: "0.0.0" }).pipe(
    Effect.andThen(TestConsole.logLines),
    Effect.map((lines) => String(lines.at(-1) ?? "")),
  );
const asAgent = Effect.provideService(HostProcess.Environment, { CLAUDECODE: "1" });

it.effect("an agent cannot cut a linked machine off, and the user is asked", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-cut-off-" });
    const at = ["--base-dir", baseDir];
    const session = ["auth", "session"];
    const issue = (label: string, subject: string) =>
      run(...session, "issue", ...at, "--label", label, "--subject", subject, "--json").pipe(
        Effect.map((text) => (JSON.parse(text) as { readonly sessionId: string }).sessionId),
      );
    const sessions = run(...session, "list", ...at, "--json").pipe(
      Effect.map((text) =>
        (JSON.parse(text) as ReadonlyArray<{ readonly sessionId: string }>).map(
          ({ sessionId }) => sessionId,
        ),
      ),
    );
    const air = yield* issue("air", MCP_CLIENT_SUBJECT);
    const browser = yield* issue("browser", "browser");

    const refused = yield* run(...session, "revoke", ...at, air).pipe(asAgent, Effect.flip);
    assert.include(String(refused), "End the access air has to this machine?");
    const update = yield* run("update", ...at, "--yes").pipe(asAgent, Effect.flip);
    assert.include(String(update), "Until it is back, air cannot reach it.");
    yield* run(...session, "revoke", ...at, air).pipe(atTerminal("n"), Effect.flip);
    assert.sameMembers([...(yield* sessions)], [air, browser]);

    yield* run(...session, "revoke", ...at, browser).pipe(asAgent);
    yield* run(...session, "revoke", ...at, air).pipe(atTerminal("y"));
    assert.deepEqual(yield* sessions, []);
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect.each([
  { args: ["up", "--no-lan", "--yes"], asks: "Turn off access over your network" },
  { args: ["service", "install"], current: false, asks: "Restart T3 Code on this machine?" },
])("an agent cannot run t3 $args where that cuts a machine off", ({ args, current, asks }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-cut-off-" });
    const at = ["--base-dir", baseDir];
    const env = `${baseDir}/service.env`;
    yield* fs.writeFileString(env, "T3CODE_LAN=true\n");
    yield* run(
      "auth",
      "session",
      "issue",
      ...at,
      "--label",
      "air",
      "--subject",
      MCP_CLIENT_SUBJECT,
    );
    const changes: Array<string> = [];
    const service = BootService.BootService.of({
      status: Effect.succeed({
        supported: true,
        installed: true,
        current: current ?? true,
        unitPath: "unit",
        logPath: "log",
      }),
      withStopped: (operation) => operation,
      restart: Effect.sync(() => {
        changes.push("restart");
        return "restarted" as const;
      }),
      install: () =>
        Effect.sync(() => {
          changes.push("install");
          return { program: ["t3"], baseDir, unitPath: "unit", logPath: "log" };
        }),
      uninstall: Effect.succeed(false),
    });
    const refused = yield* run(...args, ...at).pipe(
      Effect.provideService(BootService.BootService, service),
      asAgent,
      Effect.flip,
    );
    assert.include(String(refused), asks);
    assert.include(String(refused), "air");
    assert.deepEqual(changes, []);
    assert.equal(yield* fs.readFileString(env), "T3CODE_LAN=true\n");
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

// In a process of its own: the tests load the modules in another order, where a cycle does no harm.
it("leaves `t3 environment` able to start", () => {
  const bin = NodeURL.fileURLToPath(new URL("../bin.ts", import.meta.url));
  const help = NodeChildProcess.spawnSync(process.execPath, [bin, "environment", "--help"], {
    encoding: "utf8",
  });
  assert.equal(help.status, 0, help.stderr);
});
