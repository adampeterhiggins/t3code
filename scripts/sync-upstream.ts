#!/usr/bin/env node
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import { Command, Flag } from "effect/cli";
import { git, gitLines } from "./check-changed.ts";
import {
  currentRange,
  pendingSyncs,
  prepareSync,
  remoteRange,
  revision,
  showPlan,
} from "./sync-plan.ts";
import { verifySync } from "./sync-verify.ts";

function catalog(text: string) {
  const value: unknown = JSON.parse(text);
  if (!value || typeof value !== "object" || Array.isArray(value)) return;
  const entries = Object.entries(value);
  if (entries.some(([key]) => !/^[a-f0-9]{16}$/.test(key))) return;
  // Keep GT's compact arrays intact; never splice inside a plural or rich message.
  const rows = text
    .trim()
    .slice(2, -2)
    .split(/,\n(?=  ")/);
  const result = new Map<string, string>();
  for (const row of rows) {
    const key = /^  "([a-f0-9]{16})": /.exec(row)?.[1];
    if (!key || !Object.hasOwn(value, key)) return;
    if (result.has(key) && result.get(key) !== row) return;
    result.set(key, row);
  }
  if (result.size === entries.length) return result;
  return undefined;
}

export function mergeCatalog(base: string, ours: string, theirs: string) {
  const a = catalog(base);
  const b = catalog(ours);
  const c = catalog(theirs);
  if (!a || !b || !c) return;
  const result: string[] = [];
  for (const key of [...new Set([...a.keys(), ...b.keys(), ...c.keys()])].sort()) {
    const before = a.get(key);
    const left = b.get(key);
    const right = c.get(key);
    if (left !== right && left !== before && right !== before) return;
    const row = left === before ? right : left;
    if (row !== undefined) result.push(row);
  }
  const output = `{\n${result.join(",\n")}\n}\n`;
  if (catalog(output)) return output;
  return undefined;
}

export const inspectSync = Effect.fn("sync.inspect")(function* (apply: boolean) {
  const fs = yield* FileSystem.FileSystem;
  const pending = yield* pendingSyncs();
  for (const line of pending) yield* Console.log(`Check before starting another sync: ${line}`);
  const files = yield* gitLines(".", ["diff", "--name-only", "--diff-filter=U"]);
  yield* Console.log(`${files.length} unresolved paths`);
  if (!files.length) return;
  if (apply) {
    const range = yield* currentRange();
    if (
      !range ||
      (yield* revision("HEAD")) !== range.base ||
      (yield* revision("MERGE_HEAD")) !== range.target
    )
      return yield* Effect.fail("Not the pinned sync merge");
  }
  for (const file of files) {
    if (!/^apps\/(web|mobile|desktop)\/src\/i18n\/translations\/[\w-]+\.json$/.test(file)) continue;
    const stages = yield* gitLines(".", ["ls-files", "-u", "--", file]);
    if (stages.length !== 3 || stages.some((line) => !line.startsWith("100644 "))) continue;
    const read = (stage: number) =>
      git(".", ["show", `:${stage}:${file}`]).pipe(Effect.map((bytes) => bytes.toString()));
    const inputs = yield* Effect.all([read(1), read(2), read(3)]);
    const merged = yield* Effect.try({
      try: () => mergeCatalog(...inputs),
      catch: () => `Invalid catalog: ${file}`,
    }).pipe(Effect.orElseSucceed(() => undefined));
    if (!merged) {
      yield* Console.log(`Manual review: ${file}`);
      continue;
    }
    if (apply) {
      const original = yield* git(".", ["rev-parse", "--verify", `AUTO_MERGE:${file}`]);
      const current = yield* git(".", ["hash-object", "--no-filters", "--", file]);
      if (!current.equals(original) || (yield* fs.lstat(file)).type !== "File") {
        yield* Console.log(`Already edited: ${file}`);
        continue;
      }
      yield* fs.writeFileString(file, merged);
    }
    yield* Console.log(`${apply ? "Wrote (unstaged)" : "Can merge"}: ${file}`);
  }
});

if (import.meta.main) {
  const command = Command.make(
    "sync-upstream",
    {
      apply: Flag.Boolean("apply-catalogs").pipe(Flag.withDefault(false)),
      prepare: Flag.Boolean("prepare").pipe(
        Flag.withDefault(false),
        Flag.withDescription(
          "Fetch, pin and merge in a clean sync checkout, or resume its pinned range.",
        ),
      ),
      plan: Flag.Boolean("plan").pipe(
        Flag.withDefault(false),
        Flag.withDescription(
          "Inspect shared paths and potential upstream splits without changing Git state.",
        ),
      ),
      verify: Flag.Boolean("verify").pipe(
        Flag.withDefault(false),
        Flag.withDescription("Check the committed merge, isolate failures and record results."),
      ),
      baseline: Flag.String("baseline").pipe(
        Flag.optional,
        Flag.withDescription(
          "Clean fork-base checkout for failing test comparisons with --verify.",
        ),
      ),
    },
    Effect.fn("sync.command")(function* ({ apply, prepare, plan, verify, baseline }) {
      if (
        [apply, prepare, plan, verify].filter(Boolean).length > 1 ||
        (Option.isSome(baseline) && !verify)
      )
        return yield* Effect.fail("Choose one action; --baseline requires --verify.");
      if (prepare) return yield* prepareSync();
      if (verify) return yield* verifySync(Option.getOrUndefined(baseline));
      if (plan) return yield* showPlan((yield* currentRange()) ?? (yield* remoteRange()), false);
      return yield* inspectSync(apply);
    }),
  );
  Command.run(command, { version: "0.0.0" }).pipe(
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );
}
