#!/usr/bin/env node
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";
import { git, gitLines } from "./check-changed.ts";
import { mergeCatalog, scanMessages } from "./sync-catalogs.ts";
import {
  currentRange,
  pendingSyncs,
  prepareSync,
  remoteRange,
  revision,
  selectBatch,
  showHotspots,
  showPlan,
} from "./sync-plan.ts";
import { verifySync } from "./sync-verify.ts";

export const inspectSync = Effect.fn("sync.inspect")(function* (apply: boolean) {
  const fs = yield* FileSystem.FileSystem;
  const pending = yield* pendingSyncs();
  for (const line of pending) yield* Console.log(`Check before starting another sync: ${line}`);
  const files = yield* gitLines(".", ["diff", "--name-only", "--diff-filter=U"]);
  yield* Console.log(`${files.length} unresolved paths`);
  if (!files.length || !apply) return;
  const range = yield* currentRange();
  if (
    !range ||
    (yield* revision("HEAD")) !== range.base ||
    (yield* revision("MERGE_HEAD")) !== range.target
  )
    return yield* Effect.fail("Not the pinned sync merge");
  const catalogPath = /^(apps\/(?:web|mobile|desktop))\/src\/i18n\/translations\/[\w-]+\.json$/;
  if (files.some((file) => !catalogPath.test(file)))
    return yield* Effect.fail("Resolve and stage non-catalog conflicts before scanning messages.");
  const scans = new Map<string, ReadonlyMap<string, string>>();
  for (const file of files) {
    const app = catalogPath.exec(file)?.[1];
    if (!app) continue;
    const stages = yield* gitLines(".", ["ls-files", "-u", "--", file]);
    if (stages.length !== 3 || stages.some((line) => !line.startsWith("100644 "))) continue;
    const read = (stage: number) =>
      git(".", ["show", `:${stage}:${file}`]).pipe(Effect.map((bytes) => bytes.toString()));
    const inputs = yield* Effect.all([read(1), read(2), read(3)]);
    const messages = scans.get(app) ?? (yield* scanMessages(app));
    scans.set(app, messages);
    const merged = yield* Effect.try({
      try: () => mergeCatalog(...inputs, messages, file.endsWith("/en.json")),
      catch: () => `Invalid catalog: ${file}`,
    }).pipe(Effect.orElseSucceed(() => undefined));
    if (!merged) {
      yield* Console.log(`Manual review: ${file}`);
      continue;
    }
    const original = yield* git(".", ["rev-parse", "--verify", `AUTO_MERGE:${file}`]);
    const current = yield* git(".", ["hash-object", "--no-filters", "--", file]);
    if (!current.equals(original) || (yield* fs.lstat(file)).type !== "File") {
      yield* Console.log(`Already edited: ${file}`);
      continue;
    }
    yield* fs.writeFileString(file, merged);
    yield* Console.log(`Wrote (unstaged): ${file}`);
  }
});

if (import.meta.main) {
  const command = Command.make(
    "sync-upstream",
    {
      apply: Flag.Boolean("apply-catalogs").pipe(Flag.withDefault(false)),
      hotspots: Flag.Boolean("hotspots").pipe(
        Flag.withDefault(false),
        Flag.withDescription("Rank recurring conflicts from recent sync merge messages."),
      ),
      prepare: Flag.Boolean("prepare").pipe(
        Flag.withDefault(false),
        Flag.withDescription(
          "Fetch, pin and merge in a clean sync checkout, or resume its pinned range.",
        ),
      ),
      plan: Flag.Boolean("plan").pipe(
        Flag.withDefault(false),
        Flag.withDescription(
          "Forecast conflicts and potential upstream splits without changing branches or files.",
        ),
      ),
      files: Flag.Int("max-conflicts").pipe(
        Flag.optional,
        Flag.withDescription(
          "Limit conflicted non-catalog paths in a new --plan or --prepare batch.",
        ),
      ),
      hotspotLimit: Flag.Int("max-hotspots").pipe(
        Flag.optional,
        Flag.withDescription("Limit conflicted hotspot paths in a new --plan or --prepare batch."),
      ),
      base: Flag.String("base").pipe(
        Flag.optional,
        Flag.withDescription(
          "Fork base for a new --plan or --prepare batch, such as an open sync PR's head. Default: origin/main.",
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
    Effect.fn("sync.command")(function* ({
      apply,
      prepare,
      plan,
      verify,
      baseline,
      hotspots,
      files,
      hotspotLimit,
      base,
    }) {
      if (
        [apply, prepare, plan, verify, hotspots].filter(Boolean).length > 1 ||
        (Option.isSome(baseline) && !verify)
      )
        return yield* Effect.fail("Choose one action; --baseline requires --verify.");
      const limits = {
        files: Option.getOrUndefined(files),
        hotspots: Option.getOrUndefined(hotspotLimit),
      };
      if (
        Object.values(limits).some(
          (value) => value !== undefined && (value < 0 || (!plan && !prepare)),
        )
      )
        return yield* Effect.fail("Limits must be non-negative and require --plan or --prepare.");
      if (Option.isSome(base) && !plan && !prepare)
        return yield* Effect.fail("--base requires --plan or --prepare.");
      if (hotspots) return yield* showHotspots();
      if (prepare) return yield* prepareSync(limits, Option.getOrUndefined(base));
      if (verify) return yield* verifySync(Option.getOrUndefined(baseline));
      if (plan) {
        const pinned = yield* currentRange();
        const batch = yield* selectBatch(
          pinned ?? (yield* remoteRange(Option.getOrUndefined(base))),
          pinned ? undefined : limits,
        );
        return yield* showPlan(batch, false);
      }
      return yield* inspectSync(apply);
    }),
  );
  Command.run(command, { version: "0.0.0" }).pipe(
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );
}
