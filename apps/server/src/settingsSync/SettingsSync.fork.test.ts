import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as TestClock from "effect/testing/TestClock";

import { id, makeFleet, NAMES } from "./SettingsSync.testkit.ts";

const layer = it.layer(NodeServices.layer);

layer("SettingsSync", (it) => {
  describe("turning it on", () => {
    it.effect("previews each machine's changes, changes nothing, then does exactly that", () =>
      Effect.gen(function* () {
        const fleet = yield* makeFleet({
          pro: { branchNamePrefix: "adam", environmentName: "Pro" },
          air: { branchNamePrefix: "air", ghqCloneLayout: true, environmentName: "Air" },
        });
        const input = { startFrom: id("pro"), machines: [id("air")] };
        const preview = yield* fleet.sync("pro").preview(input);
        assert.deepEqual(
          preview.machines.map(({ label, changes }) => [label, changes.map((c) => c.setting)]),
          [
            ["pro", []],
            ["air", ["branchNamePrefix", "ghqCloneLayout"]],
          ],
        );
        assert.equal((yield* fleet.settings("air")).branchNamePrefix, "air");

        yield* fleet.sync("pro").update({ type: "turn_on", ...input, previewId: preview.id });
        const air = yield* fleet.settings("air");
        assert.equal(air.branchNamePrefix, "adam");
        assert.equal(air.ghqCloneLayout, false);
        assert.equal(air.environmentName, "Air");
        assert.equal((yield* fleet.stateOf("pro", "air")).state, "synced");
        assert.isTrue((yield* fleet.sync("air").overview).on);
      }),
    );

    it.effect("refuses when something changed since the preview", () =>
      Effect.gen(function* () {
        const fleet = yield* makeFleet({ pro: {}, air: {} });
        const input = { startFrom: id("pro"), machines: [id("air")] };
        const preview = yield* fleet.sync("pro").preview(input);
        yield* fleet.set("air", { branchNamePrefix: "mine" });
        const error = yield* fleet
          .sync("pro")
          .update({ type: "turn_on", ...input, previewId: preview.id })
          .pipe(Effect.flip);
        assert.equal(error.reason, "changed");
        assert.equal((yield* fleet.settings("air")).branchNamePrefix, "mine");
        assert.isFalse((yield* fleet.sync("air").overview).on);
      }),
    );

    it.effect("can start from another machine and leaves one that is away for later", () =>
      Effect.gen(function* () {
        const fleet = yield* makeFleet({
          pro: { branchNamePrefix: "pro" },
          air: { branchNamePrefix: "air" },
          old: { branchNamePrefix: "old" },
        });
        yield* fleet.cut("old");
        const preview = yield* fleet.turnOn("pro", "air");
        assert.equal(preview.machines.find(({ label }) => label === "old")?.problem, "offline");
        assert.equal((yield* fleet.settings("pro")).branchNamePrefix, "air");
        yield* fleet.returns("old");
        yield* fleet.everyone;
        assert.equal((yield* fleet.settings("old")).branchNamePrefix, "old");
        assert.equal((yield* fleet.stateOf("pro", "old")).state, "not_added");

        yield* fleet.turnOn("pro", "pro", ["old"]);
        assert.equal((yield* fleet.settings("old")).branchNamePrefix, "air");
        yield* fleet.set("old", { branchNamePrefix: "all" });
        yield* fleet.everyone;
        assert.equal((yield* fleet.settings("air")).branchNamePrefix, "all");
      }),
    );
  });

  describe("passing changes on", () => {
    it.effect("sends a change by itself, without an echo", () =>
      Effect.gen(function* () {
        const fleet = yield* makeFleet({ pro: {}, air: {}, old: {} });
        yield* fleet.turnOn("pro", "pro");
        yield* fleet.everyone;
        yield* fleet.set("air", { branchNamePrefix: "air" });
        yield* fleet.everyone;
        for (const name of NAMES) {
          assert.equal((yield* fleet.settings(name)).branchNamePrefix, "air");
        }
        // Everyone has the same, so no message carries settings any more.
        fleet.sent.length = 0;
        yield* fleet.everyone;
        assert.isAbove(fleet.sent.length, 0);
        assert.isFalse(fleet.sent.some(({ body }) => body.includes('"doc"')));
      }),
    );

    it.effect("keeps the later of two changes made while apart, and both new entries", () =>
      Effect.gen(function* () {
        const fleet = yield* makeFleet({ pro: {}, air: {} });
        yield* fleet.turnOn("pro", "pro");
        yield* fleet.cut("air");
        yield* TestClock.adjust("1 minute");
        yield* fleet.set("air", {
          branchNamePrefix: "earlier",
          threadGroups: { Home: { accent: "blue" } },
        });
        yield* TestClock.adjust("1 minute");
        yield* fleet.set("pro", {
          branchNamePrefix: "later",
          threadGroups: { Work: { accent: "green" } },
        });
        const waiting = yield* fleet.stateOf("pro", "air");
        assert.equal(waiting.state, "offline");
        assert.sameMembers([...waiting.waiting], ["branchNamePrefix", "threadGroups"]);

        yield* fleet.returns("air");
        yield* fleet.everyone;
        for (const name of ["pro", "air"] as const) {
          const settings = yield* fleet.settings(name);
          assert.equal(settings.branchNamePrefix, "later");
          assert.sameMembers(Object.keys(settings.threadGroups), ["Home", "Work"]);
        }
        // Removing one goes everywhere too, and does not come back.
        yield* fleet.set("air", { threadGroups: { Work: { accent: "green" } } });
        yield* fleet.everyone;
        assert.deepEqual(Object.keys((yield* fleet.settings("pro")).threadGroups), ["Work"]);
      }),
    );

    it.effect("works over a link that only goes one way, and through a machine in between", () =>
      Effect.gen(function* () {
        const fleet = yield* makeFleet({ pro: {}, air: {}, old: {} });
        yield* fleet.turnOn("pro", "pro");
        for (const [from, to] of [
          ["air", "pro"],
          ["air", "old"],
          ["old", "pro"],
          ["old", "air"],
        ] as const) {
          fleet.link(from, to, "no_link");
        }
        yield* fleet.set("air", { branchNamePrefix: "air" });
        yield* fleet.sync("pro").syncNow;
        yield* fleet.sync("pro").syncNow;
        assert.equal((yield* fleet.settings("pro")).branchNamePrefix, "air");
        assert.equal((yield* fleet.settings("old")).branchNamePrefix, "air");
        assert.equal((yield* fleet.stateOf("air", "pro")).state, "synced");
      }),
    );

    it.effect("says why a machine is not kept up to date", () =>
      Effect.gen(function* () {
        const fleet = yield* makeFleet({ pro: {}, air: {} });
        yield* fleet.turnOn("pro", "pro");
        for (const problem of ["limited", "expired", "old"] as const) {
          fleet.link("pro", "air", problem);
          fleet.link("air", "pro", problem);
          yield* TestClock.adjust("5 minutes");
          yield* fleet.set("pro", { branchNamePrefix: problem });
          const air = yield* fleet.stateOf("pro", "air");
          assert.equal(air.state, problem);
          assert.deepEqual([...air.waiting], ["branchNamePrefix"]);
        }
      }),
    );

    it.effect("carries on after a restart, with what changed while it was off", () =>
      Effect.gen(function* () {
        const fleet = yield* makeFleet({ pro: {}, air: {} });
        yield* fleet.turnOn("pro", "pro");
        yield* fleet.cut("air");
        yield* fleet.set("pro", { branchNamePrefix: "pro" });
        yield* fleet.restart("air");
        yield* fleet.returns("air");
        assert.equal((yield* fleet.settings("air")).branchNamePrefix, "pro");
      }),
    );

    it.effect("never sends what stays on a machine", () =>
      Effect.gen(function* () {
        const secret = "sk-do-not-send";
        const fleet = yield* makeFleet({
          pro: {
            mcpServers: {
              tool: { transport: { type: "stdio", command: secret, args: [], env: [] } },
            } as never,
            observability: { otlpTracesUrl: secret, otlpMetricsUrl: "", otlpLogsUrl: "" },
            worktreesDirectory: `/private/${secret}`,
          },
          air: {},
        });
        yield* fleet.turnOn("pro", "pro");
        yield* fleet.set("pro", {
          worktreesDirectory: `/other/${secret}`,
          hideTaggedThreads: true,
        });
        yield* fleet.everyone;
        assert.isTrue((yield* fleet.settings("air")).hideTaggedThreads);
        assert.isFalse(fleet.sent.some(({ body }) => body.includes(secret)));
      }),
    );
  });

  describe("exceptions", () => {
    it.effect("leaves a machine its own value until the exception ends", () =>
      Effect.gen(function* () {
        const fleet = yield* makeFleet({ pro: {}, air: {} });
        yield* fleet.turnOn("pro", "pro");
        const except = (excepted: boolean) =>
          fleet.sync("pro").update({
            type: "except",
            setting: "branchNamePrefix",
            environmentId: id("air"),
            excepted,
          });
        yield* except(true);
        yield* fleet.everyone;
        yield* fleet.set("air", { branchNamePrefix: "air" });
        yield* fleet.set("pro", { branchNamePrefix: "pro" });
        yield* fleet.everyone;
        assert.equal((yield* fleet.settings("pro")).branchNamePrefix, "pro");
        assert.equal((yield* fleet.settings("air")).branchNamePrefix, "air");

        yield* except(false);
        yield* fleet.everyone;
        assert.equal((yield* fleet.settings("air")).branchNamePrefix, "pro");
        assert.deepEqual((yield* fleet.sync("air").overview).exceptions, []);
      }),
    );

    it.effect("starts a setting no machine synced from the machine it is turned on at", () =>
      Effect.gen(function* () {
        const fleet = yield* makeFleet({
          pro: { branchNamePrefix: "pro" },
          air: { branchNamePrefix: "air" },
        });
        const everyone = { setting: "branchNamePrefix", environmentId: null };
        const preview = yield* fleet.turnOn("pro", "pro", ["air"], [everyone]);
        assert.deepEqual(
          preview.machines.flatMap(({ changes }) => changes),
          [],
        );
        assert.equal((yield* fleet.settings("air")).branchNamePrefix, "air");
        yield* fleet.sync("air").update({ type: "except", ...everyone, excepted: false });
        yield* fleet.everyone;
        assert.equal((yield* fleet.settings("pro")).branchNamePrefix, "air");
      }),
    );
  });

  describe("trust", () => {
    it.effect("passes a loosening on once the user made it, and not one found in the file", () =>
      Effect.gen(function* () {
        const strict = { defaultRuntimeMode: "approval-required" } as const;
        const fleet = yield* makeFleet({ pro: strict, air: strict });
        yield* fleet.turnOn("pro", "pro");
        yield* fleet.set("pro", { defaultRuntimeMode: "full-access" });
        yield* fleet.everyone;
        assert.equal((yield* fleet.settings("air")).defaultRuntimeMode, "approval-required");
        assert.deepEqual([...(yield* fleet.stateOf("air", "pro")).unsent], ["defaultRuntimeMode"]);

        yield* fleet.sync("pro").update({ type: "share", setting: "defaultRuntimeMode" });
        yield* fleet.everyone;
        assert.equal((yield* fleet.settings("air")).defaultRuntimeMode, "full-access");
        assert.deepEqual([...(yield* fleet.stateOf("air", "pro")).unsent], []);
      }),
    );

    it.effect("does not let a machine loosen one it has no full-access link to", () =>
      Effect.gen(function* () {
        const strict = { defaultRuntimeMode: "approval-required" } as const;
        const fleet = yield* makeFleet({ pro: strict, air: strict, old: strict });
        yield* fleet.turnOn("pro", "pro");
        // Old reaches pro only through air.
        fleet.link("old", "pro", "no_link");
        yield* fleet.userSets("old", { defaultRuntimeMode: "full-access" });
        yield* fleet.everyone;
        yield* fleet.everyone;
        assert.equal((yield* fleet.settings("air")).defaultRuntimeMode, "full-access");
        assert.equal((yield* fleet.settings("pro")).defaultRuntimeMode, "approval-required");
        assert.deepEqual(
          (yield* fleet.stateOf("air", "pro")).held.map(({ reason }) => reason),
          ["untrusted"],
        );
        // Tightening needs no trust.
        yield* fleet.userSets("old", { defaultRuntimeMode: "approval-required" });
        yield* fleet.everyone;
        assert.equal((yield* fleet.settings("air")).defaultRuntimeMode, "approval-required");

        // With a link of its own, old could set it there anyway.
        yield* fleet.userSets("old", { defaultRuntimeMode: "auto" });
        yield* fleet.everyone;
        fleet.link("old", "pro", null);
        yield* fleet.everyone;
        yield* fleet.everyone;
        assert.equal((yield* fleet.settings("pro")).defaultRuntimeMode, "auto");
      }),
    );
  });

  describe("values a machine cannot take", () => {
    it.effect("keeps its model while it lacks the provider, and takes it once it has it", () =>
      Effect.gen(function* () {
        const work = { driver: "codex", enabled: true } as never;
        const fleet = yield* makeFleet({
          pro: { providerInstances: { codex_work: work } as never },
          air: {},
        });
        yield* fleet.turnOn("pro", "pro");
        yield* fleet.set("pro", {
          defaultModelSelection: { instanceId: "codex_work", model: "gpt-6" } as never,
        });
        yield* fleet.everyone;
        assert.equal((yield* fleet.settings("air")).defaultModelSelection, null);
        assert.deepEqual((yield* fleet.stateOf("pro", "air")).held, [
          { setting: "defaultModelSelection", reason: "provider" },
        ]);
        yield* fleet.set("air", { providerInstances: { codex_work: work } as never });
        assert.equal(
          (yield* fleet.settings("air")).defaultModelSelection?.instanceId,
          "codex_work",
        );
      }),
    );

    it.effect("passes on settings of a newer version without touching them", () =>
      Effect.gen(function* () {
        const fleet = yield* makeFleet({ pro: {}, air: {} });
        yield* fleet.turnOn("pro", "pro");
        const opening = { from: id("pro"), label: "pro" };
        const own = yield* fleet.sync("air").answer({
          type: "exchange",
          ...opening,
          generation: (yield* fleet.sync("air").snapshot).pipe(Option.getOrThrow).generation!,
          digest: "",
          report: { held: [], unsent: [] },
          vouched: [],
        });
        assert.equal(own.status, "ok");
        if (own.status !== "ok" || own.doc === undefined) return;
        const fromNewer = { value: { shape: "new" }, at: 1, by: id("pro") };
        const answer = yield* fleet.sync("air").answer({
          type: "exchange",
          ...opening,
          generation: own.doc.generation,
          digest: "",
          report: { held: [], unsent: [] },
          vouched: [],
          doc: { ...own.doc, values: { ...own.doc.values, settingFromTheFuture: fromNewer } },
        });
        assert.equal(answer.status, "ok");
        if (answer.status !== "ok") return;
        assert.deepEqual(answer.doc?.values.settingFromTheFuture, fromNewer);
        assert.deepEqual(answer.report.held, [
          { setting: "settingFromTheFuture", reason: "version" },
        ]);
        yield* fleet.set("air", { branchNamePrefix: "air" });
        assert.equal((yield* fleet.settings("pro")).branchNamePrefix, "air");
      }),
    );
  });

  describe("turning it off", () => {
    it.effect("stops everywhere, keeps every value, and reaches one that was away", () =>
      Effect.gen(function* () {
        const fleet = yield* makeFleet({ pro: { branchNamePrefix: "pro" }, air: {}, old: {} });
        yield* fleet.turnOn("pro", "pro");
        yield* fleet.cut("old");
        yield* fleet.sync("air").update({ type: "turn_off" });
        yield* fleet.everyone;
        yield* fleet.returns("old");
        yield* fleet.everyone;
        for (const name of NAMES) {
          assert.isFalse((yield* fleet.sync(name).overview).on, name);
          assert.equal((yield* fleet.settings(name)).branchNamePrefix, "pro");
        }
        yield* fleet.set("old", { branchNamePrefix: "old" });
        yield* fleet.everyone;
        assert.equal((yield* fleet.settings("pro")).branchNamePrefix, "pro");
      }),
    );

    it.effect("does not take a removed machine's changes, nor give it any", () =>
      Effect.gen(function* () {
        const fleet = yield* makeFleet({ pro: {}, air: {}, old: {} });
        yield* fleet.turnOn("pro", "pro");
        yield* fleet.cut("old");
        yield* fleet.sync("pro").update({ type: "remove_machine", environmentId: id("old") });
        yield* fleet.set("old", { branchNamePrefix: "old" });
        yield* fleet.set("pro", { branchNamePrefix: "pro" });
        yield* fleet.returns("old");
        yield* fleet.everyone;
        assert.equal((yield* fleet.settings("old")).branchNamePrefix, "old");
        assert.equal((yield* fleet.settings("air")).branchNamePrefix, "pro");
        assert.isFalse((yield* fleet.sync("old").overview).on);
      }),
    );
  });
});
