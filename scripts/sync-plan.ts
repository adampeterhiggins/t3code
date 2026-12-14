import * as Console from "effect/Console";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { git, gitLines } from "./check-changed.ts";
import { syncFeatures } from "./sync-features.ts";

export interface SyncRange {
  readonly base: string;
  readonly target: string;
}

export const encodeRecord = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

const pinnedBranch = /^t3code\/sync-upstream-\d{4}-\d\d-\d\d-([a-f0-9]{12})-([a-f0-9]{12})$/;

export const pendingSyncs = Effect.fn("sync.pending")(function* () {
  const refs = ["--format=%(refname:short) %(worktreepath)", "refs/heads/t3code/sync-upstream-*"];
  const pending = new Set(
    yield* gitLines(".", ["for-each-ref", "--no-merged=origin/main", ...refs]),
  );
  // A conflicted merge still points at the fork base, so --no-merged misses it.
  for (const row of yield* gitLines(".", ["for-each-ref", ...refs])) {
    const cwd = row.slice(row.indexOf(" ") + 1);
    if (!cwd || pending.has(row)) continue;
    const merging = yield* git(cwd, ["rev-parse", "--verify", "MERGE_HEAD"]).pipe(Effect.isSuccess);
    if (merging) {
      pending.add(row);
      continue;
    }
    // A run can stop after branch creation but before Git writes MERGE_HEAD.
    const branch = row.slice(0, row.indexOf(" "));
    const pinned = pinnedBranch.exec(branch);
    if (
      pinned &&
      (yield* revision(`refs/heads/${branch}`)).startsWith(pinned[1]!) &&
      (yield* gitLines(".", ["rev-list", "-1", `origin/main..${pinned[2]}`])).length
    )
      pending.add(row);
  }
  return [...pending];
});

export const revision = Effect.fn("sync.revision")(function* (name: string) {
  return (yield* git(".", ["rev-parse", "--verify", `${name}^{commit}`])).toString().trim();
});

export const syncDirectory = Effect.fn("sync.directory")(function* () {
  const path = yield* Path.Path;
  const dir = (yield* git(".", ["rev-parse", "--absolute-git-dir"])).toString().trim();
  return path.join(dir, "fork-sync");
});

const decodeProgress = Schema.decodeEffect(
  Schema.fromJsonString(
    Schema.Struct({
      status: Schema.String,
      summary: Schema.optional(Schema.Array(Schema.String)),
    }),
  ),
);

const reportProgress = Effect.fn("sync.reportProgress")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const head = yield* revision("HEAD");
  const dir = path.join(yield* syncDirectory(), head);
  const file = path.join(dir, "verification.json");
  if (!(yield* fs.exists(file))) return;
  const record = yield* decodeProgress(yield* fs.readFileString(file));
  yield* Console.log(`Last verification of ${head.slice(0, 12)}: ${record.status} (${dir})`);
  for (const line of record.summary ?? []) {
    if (/^\s*(FAIL|TIMEOUT)\b/.test(line)) yield* Console.log(line);
  }
});

export const currentRange = Effect.fn("sync.currentRange")(function* () {
  const branch = (yield* git(".", ["branch", "--show-current"])).toString().trim();
  // The branch itself checkpoints the inputs, even if a run stops before git merge.
  const match = pinnedBranch.exec(branch);
  if (!match) return undefined;
  return { base: yield* revision(match[1]!), target: yield* revision(match[2]!) };
});

export const remoteRange = Effect.fn("sync.remoteRange")(function* () {
  return { base: yield* revision("origin/main"), target: yield* revision("upstream/main") };
});

export const buildPlan = Effect.fn("sync.plan")(function* ({ base, target }: SyncRange) {
  const common = (yield* git(".", ["merge-base", base, target])).toString().trim();
  const fork = new Set(yield* gitLines(".", ["diff", "--name-only", "--no-renames", common, base]));
  const incoming = yield* gitLines(".", ["diff", "--numstat", "--no-renames", common, target]);
  const deleted = new Set(
    yield* gitLines(".", [
      "diff",
      "--name-only",
      "--no-renames",
      "--diff-filter=D",
      common,
      target,
    ]),
  );
  const overlap: string[] = [];
  const review = [];
  for (const line of incoming) {
    const [added, removed, file] = line.split("\t");
    if (!file || !fork.has(file)) continue;
    overlap.push(file);
    if (!/\.[cm]?[jt]sx?$/.test(file) || /\.test\./.test(file)) continue;
    if (Number(removed) - Number(added) < 60 && !deleted.has(file)) continue;
    const commits = yield* gitLines(".", ["log", "--oneline", `${common}..${base}`, "--", file]);
    review.push({ file, added, removed, commits });
  }
  const commits = yield* gitLines(".", ["log", "--no-merges", "--oneline", `${base}..${target}`]);
  const renames = (yield* gitLines(".", ["diff", "--name-status", "-M", common, target])).filter(
    (line) => {
      const [status, from] = line.split("\t");
      return status?.startsWith("R") && from && fork.has(from);
    },
  );
  const changed = new Set(incoming.map((line) => line.split("\t")[2]));
  const features = syncFeatures.filter(
    ({ caller, test }) => changed.has(caller) || changed.has(test),
  );
  return { base, target, common, commits, overlap, review, renames, features };
});

export const showHotspots = Effect.fn("sync.hotspots")(function* () {
  const log = yield* git(".", [
    "log",
    "origin/main",
    "--merges",
    "--all-match",
    "--grep=^# Conflicts:",
    "--grep=^.*\\(upstream/main\\|sync-upstream-\\)",
    "-10",
    "--format=%B%x00",
  ]);
  const counts = new Map<string, number>();
  let merges = 0;
  let conflicts = 0;
  let catalogs = 0;
  for (const message of log.toString().split("\0")) {
    const paths = new Set([...message.matchAll(/^#\t(.+)$/gm)].map((match) => match[1]!));
    if (!paths.size) continue;
    merges++;
    for (const file of paths) {
      conflicts++;
      if (file.includes("/i18n/translations/")) catalogs++;
      else counts.set(file, (counts.get(file) ?? 0) + 1);
    }
  }
  yield* Console.log(
    `${merges} recorded sync merges: ${conflicts} conflicts including ${catalogs} translations`,
  );
  for (const [file, count] of [...counts].sort((a, b) => b[1] - a[1]).slice(0, 20))
    yield* Console.log(`${count}/${merges} ${file}`);
});

export const showPlan = Effect.fn("sync.showPlan")(function* (range: SyncRange, save: boolean) {
  const plan = yield* buildPlan(range);
  yield* Console.log(
    `${plan.base.slice(0, 12)} → ${plan.target.slice(0, 12)}: ${plan.commits.length} upstream non-merge commits, ${plan.overlap.length} shared paths`,
  );
  for (const row of plan.renames) yield* Console.log(row);
  if (plan.features.length)
    yield* Console.log(
      `Changed integration points or tests: ${plan.features.map((f) => f.name).join(", ")}`,
    );
  for (const item of plan.review)
    yield* Console.log(
      `Check moved behavior: ${item.file} +${item.added}/-${item.removed} (${item.commits.length} fork commits)`,
    );
  if (!save) return;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const dir = yield* syncDirectory();
  yield* fs.makeDirectory(dir, { recursive: true });
  yield* fs.writeFileString(path.join(dir, "plan.json"), yield* encodeRecord(plan));
  const notes = [
    `Fork base: ${plan.base}; upstream: ${plan.target}`,
    "## Upstream commits",
    ...plan.commits.map((line) => `- ${line.replace(/\(#(\d+)\)/g, "(pingdotgg/t3code#$1)")}`),
    "## Fork features touched",
    ...plan.features.map(({ name, caller, test }) => `- ${name}: \`${caller}\` → \`${test}\``),
    "## Port checklist",
    ...plan.review.flatMap(({ file, commits }) => [
      `### \`${file}\``,
      ...commits.map((line) => `- [ ] ${line}`),
    ]),
  ];
  yield* fs.writeFileString(path.join(dir, "notes.md"), notes.join("\n") + "\n");
  yield* Console.log(`Plan and PR inputs: ${dir}`);
});

export const requireClean = Effect.fn("sync.requireClean")(function* () {
  if ((yield* gitLines(".", ["status", "--porcelain", "--untracked-files=all"])).length) {
    return yield* Effect.fail(
      "Working tree has changes. Preserve them and finish the current step first.",
    );
  }
});

export const requireMerge = Effect.fn("sync.requireMerge")(function* ({ base, target }: SyncRange) {
  const parents = yield* gitLines(".", [
    "log",
    "--first-parent",
    "--merges",
    "--format=%P",
    `${base}..HEAD`,
  ]);
  if (!parents.includes(`${base} ${target}`))
    return yield* Effect.fail(
      "Pinned merge not found on this branch. Do not verify a different range.",
    );
});

export const prepareSync = Effect.fn("sync.prepare")(function* () {
  const existing = yield* currentRange();
  let range = existing;
  if (!range) {
    yield* requireClean();
    yield* git(".", ["fetch", "origin"]);
    yield* git(".", ["fetch", "upstream"]);
    range = yield* remoteRange();
    if (!(yield* gitLines(".", ["rev-list", "-1", `${range.base}..${range.target}`])).length) {
      return yield* Console.log("Already up to date.");
    }
    const pending = yield* pendingSyncs();
    const active = pending.filter((line) => line.trim().includes(" "));
    if (active.length)
      return yield* Effect.fail(`Check unfinished syncs before starting:\n${active.join("\n")}`);
    const date = DateTime.formatIso(yield* DateTime.now).slice(0, 10);
    const branch = `t3code/sync-upstream-${date}-${range.base.slice(0, 12)}-${range.target.slice(0, 12)}`;
    yield* git(".", ["switch", "-c", branch, range.base]);
  }
  yield* showPlan(range, true);
  const fs = yield* FileSystem.FileSystem;
  const mergeHead = (yield* git(".", ["rev-parse", "--git-path", "MERGE_HEAD"])).toString().trim();
  if (yield* fs.exists(mergeHead)) {
    if (
      (yield* revision("MERGE_HEAD")) !== range.target ||
      (yield* revision("HEAD")) !== range.base
    ) {
      return yield* Effect.fail("A different merge is active. Leaving it untouched.");
    }
    return yield* Console.log("Resume the existing merge. No files changed.");
  }
  if ((yield* revision("HEAD")) !== range.base) {
    yield* requireMerge(range);
    yield* reportProgress();
    return yield* Console.log("Merge already committed. Resume verification.");
  }
  yield* requireClean();
  yield* git(".", ["merge", "--no-ff", range.target, "-m", "merge upstream/main into fork"]).pipe(
    Effect.catch((error) =>
      Effect.gen(function* () {
        if (!(yield* fs.exists(mergeHead))) return yield* Effect.fail(error);
        const conflicts = yield* gitLines(".", ["diff", "--name-only", "--diff-filter=U"]);
        if (!conflicts.length) return yield* Effect.fail(error);
        const path = yield* Path.Path;
        yield* fs.writeFileString(
          path.join(yield* syncDirectory(), "conflicts.txt"),
          conflicts.join("\n") + "\n",
        );
        yield* Console.log(
          `${conflicts.length} conflicts; resolve and commit before verification.`,
        );
      }),
    ),
  );
});
