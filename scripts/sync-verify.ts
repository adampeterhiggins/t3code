import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import { compactStepOutput, git, gitLines } from "./check-changed.ts";
import { syncHotspots } from "./sync-features.ts";
import { vitePlusCommand } from "./check-changed-command.ts";
import {
  currentRange,
  encodeRecord,
  requireClean,
  requireMerge,
  revision,
  syncDirectory,
} from "./sync-plan.ts";

const run = Effect.fn("sync.run")(function* (args: string[], cwd: string, log: string) {
  const fs = yield* FileSystem.FileSystem;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const [command, argv] = vitePlusCommand(args);
  const [output, exit] = yield* Effect.scoped(
    Effect.gen(function* () {
      const handle = yield* spawner.spawn(
        ChildProcess.make(command, argv, { cwd, forceKillAfter: "5 seconds" }),
      );
      return yield* Effect.all([Stream.mkString(Stream.decodeText(handle.all)), handle.exitCode], {
        concurrency: 2,
      });
    }),
  );
  yield* fs.writeFileString(log, output);
  return { ok: exit === 0, output: output.replaceAll(/\u001b\[[0-9;]*m/g, "") };
});

export function failures(output: string) {
  const lines = [
    ...new Set(
      output
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) =>
          /^(?:FAIL\b|TIMEOUT\b|× |❯ |AssertionError:|Error:|TypeError:|[x×] .*?(?:TS\d+|error)|.*error TS\d+)/.test(
            line,
          ),
        ),
    ),
  ];
  const tests = new Set<string>();
  for (const line of lines) {
    if (!/^(?:FAIL|❯) /.test(line)) continue;
    // Vitest prints workspace projects' files relative to the project, e.g. src/....
    const file = line.match(/(?:^|\s)((?:[\w.-]+\/)*[\w.-]+\.test\.tsx?)(?:\s|$)/)?.[1];
    if (file && !file.includes("..")) tests.add(file);
  }
  return { lines, tests: [...tests] };
}

export const verifySync = Effect.fn("sync.verify")(function* (baseline?: string) {
  const range = yield* currentRange(true);
  if (!range) return yield* Effect.fail("Use the pinned sync branch created by --prepare.");
  const merge = yield* requireMerge(range);
  yield* requireClean();
  const head = yield* revision("HEAD");
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const dir = path.join(yield* syncDirectory(), head);
  yield* fs.makeDirectory(dir, { recursive: true });
  const checkpoint = Effect.fn("sync.checkpoint")(function* (status: string, details: object = {}) {
    const file = path.join(dir, "verification.json");
    yield* fs.writeFileString(
      `${file}.tmp`,
      yield* encodeRecord({ ...range, head, status, ...details }),
    );
    yield* fs.rename(`${file}.tmp`, file);
  });
  yield* Console.log(`Verification records: ${dir}`);
  if (baseline) {
    const sha = (yield* git(baseline, ["rev-parse", "HEAD"])).toString().trim();
    if (sha !== range.base || (yield* gitLines(baseline, ["status", "--porcelain"])).length) {
      return yield* Effect.fail(
        "Baseline must be a separate clean checkout at the pinned fork base.",
      );
    }
  }
  yield* checkpoint("running");
  yield* git(".", ["diff", "--check", range.base, head]).pipe(
    Effect.tapError(() => checkpoint("failed", { step: "git diff --check" })),
  );
  const result = yield* run(
    ["run", "check:changed", range.base, "--upstream", range.target],
    ".",
    path.join(dir, "checks.log"),
  );
  const summary = result.output
    .slice(result.output.lastIndexOf("check:changed summary"))
    .split("\n")
    .filter((line) => /^\s*(?:pass |FAIL |TIMEOUT |--upstream |cache:)/.test(line));
  if (!result.ok) {
    const { lines, tests } = failures(result.output);
    const retries = [];
    yield* checkpoint("failed", { summary, lines, tests });
    const failedSteps = result.output
      .split(/^> vp /m)
      .slice(1)
      .filter((step) => /  (?:FAIL|TIMEOUT)  /.test(step.split("\n")[0] ?? ""))
      .map((step) => compactStepOutput([...new Set(step.split("\n"))].join("\n"), 12));
    yield* Console.log(
      compactStepOutput(
        failedSteps.length
          ? failedSteps.join("\n")
          : lines.length
            ? lines.join("\n")
            : result.output,
      ),
    );
    const tracked = yield* gitLines(".", ["ls-files", "--", "*.test.ts", "*.test.tsx"]);
    const resolved = new Set(
      tests.flatMap((test) => {
        if (tracked.includes(test)) return [test];
        const matches = tracked.filter((file) => file.endsWith(`/${test}`));
        return matches.length === 1 ? matches : [];
      }),
    );
    for (const file of resolved) {
      const args = ["test", "run", file];
      const prefix = path.join(dir, `retry-${retries.length}`);
      const retry = yield* run(args, ".", `${prefix}.log`);
      let comparison = "fails alone; not compared";
      if (!retry.ok && baseline && (yield* fs.exists(path.join(baseline, file)))) {
        const base = yield* run(args, baseline, `${prefix}-base.log`);
        comparison = base.ok ? "passes on base" : "also fails on base; compare errors";
      }
      const outcome = retry.ok ? "passes alone" : comparison;
      retries.push({ file, outcome });
      yield* Console.log(`${file}: ${outcome}`);
      yield* checkpoint("failed", { summary, lines, tests, retries });
    }
    return yield* Effect.fail(`Verification failed. See ${dir}/checks.log`);
  }
  yield* checkpoint("smoke", { summary });
  const smokeRun = yield* run(["run", "fork:smoke"], ".", path.join(dir, "smoke.log"));
  const smoke = smokeRun.output
    .split("\n")
    .filter((line) => /^fork:smoke|^\s+(?:FAIL|×|trace|[A-Z_]+:)/.test(line))
    .slice(0, 40);
  if (!smokeRun.ok) {
    yield* checkpoint("failed", { summary, smoke });
    yield* Console.log(smoke.join("\n"));
    return yield* Effect.fail(
      `Real-app smoke failed. See ${dir}/smoke.log and scripts/.e2e/results/ for traces and screenshots.`,
    );
  }
  const footprint = (yield* git(".", [
    "diff",
    "--shortstat",
    "--diff-filter=MDR",
    range.target,
    head,
    "--",
    ".",
    ":!**/i18n/translations/**",
  ]))
    .toString()
    .trim();
  const resolutions = (yield* git(".", [
    "show",
    "--remerge-diff",
    "--format=",
    "--stat",
    "--no-color",
    merge,
    "--",
    ...syncHotspots,
  ]))
    .toString()
    .trimEnd();
  const review = [
    `Fork changes to upstream files (excluding translations): ${footprint || "none"}.`,
    `Hotspot resolutions: \`git show --remerge-diff ${merge}\` (merge only, excludes follow-up commits).`,
    ...(resolutions ? ["```text", resolutions, "```"] : ["No hotspot resolutions."]),
  ];
  yield* fs.writeFileString(path.join(dir, "review.md"), review.join("\n") + "\n");
  yield* requireClean();
  if (
    (yield* revision("HEAD")) !== head ||
    result.output.includes("pass not cached:") ||
    !result.output.includes("check:changed summary")
  ) {
    yield* checkpoint("invalid", { summary });
    return yield* Effect.fail("Inputs changed during verification. Rerun before pushing.");
  }
  yield* checkpoint("passed", { summary, smoke, merge, footprint, resolutions });
  yield* Console.log([...summary, ...smoke].join("\n"));
});
