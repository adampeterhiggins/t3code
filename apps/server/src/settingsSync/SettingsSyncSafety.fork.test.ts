/** What must not happen: a value lost, or a machine loosened by one that may not. */
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import type { PeerLinkSettingsSyncResponse } from "@t3tools/contracts/settingsSync";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";

import {
  reconcile,
  settled,
  trustVouched,
  type LocalSettings,
  type Membership,
} from "./reconcile.ts";
import { id, makeFleet, type Name, NAMES } from "./SettingsSync.testkit.ts";

const strict = { defaultRuntimeMode: "approval-required" } as const;
const loose = { defaultRuntimeMode: "full-access" } as const;
type Fleet = Effect.Success<ReturnType<typeof makeFleet>>;

const modes = (fleet: Fleet, ...names: ReadonlyArray<Name>) =>
  Effect.forEach(names, (name) =>
    fleet.settings(name).pipe(Effect.map((settings) => settings.defaultRuntimeMode)),
  );
const prefixes = (fleet: Fleet, ...names: ReadonlyArray<Name>) =>
  Effect.forEach(names, (name) =>
    fleet.settings(name).pipe(Effect.map((settings) => settings.branchNamePrefix)),
  );

/** Air only hears of pro's settings through old, which answers as `change` makes it. */
const withForger = Effect.fn("test.withForger")(function* (
  change: (
    answer: Extract<PeerLinkSettingsSyncResponse, { status: "ok" }>,
  ) => PeerLinkSettingsSyncResponse,
) {
  const fleet = yield* makeFleet({ pro: strict, air: strict, old: strict });
  yield* fleet.turnOn("pro", "pro");
  yield* fleet.everyone;
  fleet.link("old", "pro", "no_link");
  fleet.link("old", "air", "no_link");
  yield* TestClock.adjust("5 minutes");
  const old = fleet.sync("old") as { answer: ReturnType<Fleet["sync"]>["answer"] };
  const answer = old.answer;
  old.answer = (request) =>
    answer(request).pipe(
      Effect.map((real) => {
        if (request.type !== "exchange" || real.status !== "ok") return real;
        const doc = request.doc ?? real.doc;
        return doc === undefined ? { ...real, digest: "other" } : change({ ...real, doc });
      }),
    );
  return fleet;
});

it.layer(NodeServices.layer)("settings sync, safety", (it) => {
  describe("trust", () => {
    it.effect.each([{ signedAs: "pro" }, { signedAs: "air" }] as const)(
      "does not believe a machine that signs a change as $signedAs",
      ({ signedAs }) =>
        Effect.gen(function* () {
          const fleet = yield* withForger((answer) => ({
            ...answer,
            digest: "forged",
            doc: {
              ...answer.doc!,
              values: {
                ...answer.doc!.values,
                defaultRuntimeMode: { value: "full-access", at: 200_000, by: id(signedAs) },
              },
            },
          }));
          for (let round = 0; round < 4; round += 1) {
            yield* fleet.everyone;
            yield* TestClock.adjust("1 minute");
          }
          assert.deepEqual(yield* modes(fleet, "pro", "air"), [
            "approval-required",
            "approval-required",
          ]);
        }),
    );

    it.effect("does not let a machine without a full link end another's exception", () =>
      Effect.gen(function* () {
        const fleet = yield* makeFleet({ pro: strict, air: strict, old: strict });
        yield* fleet.turnOn("pro", "pro");
        fleet.link("old", "pro", "no_link");
        const exception = {
          type: "except",
          setting: "defaultRuntimeMode",
          environmentId: id("pro"),
        } as const;
        yield* fleet.sync("pro").update({ ...exception, excepted: true });
        yield* fleet.everyone;
        yield* fleet.userSets("air", loose);
        yield* fleet.sync("old").update({ ...exception, excepted: false });
        yield* fleet.everyone;
        yield* fleet.everyone;
        assert.deepEqual(yield* modes(fleet, "pro"), ["approval-required"]);
        assert.deepEqual((yield* fleet.stateOf("pro", "pro")).held, [
          { setting: "defaultRuntimeMode", reason: "untrusted" },
        ]);
        // Air has one, so there it counts.
        yield* fleet.sync("air").update({ ...exception, excepted: true });
        yield* fleet.sync("air").update({ ...exception, excepted: false });
        yield* fleet.everyone;
        yield* fleet.everyone;
        assert.deepEqual(yield* modes(fleet, "pro"), ["full-access"]);
      }),
    );

    it.effect("counts the user's word once, not for a later edit of settings.json", () =>
      Effect.gen(function* () {
        const fleet = yield* makeFleet({ pro: strict, air: strict });
        yield* fleet.turnOn("pro", "pro");
        yield* fleet.userSets("pro", loose);
        yield* fleet.userSets("air", strict);
        yield* fleet.everyone;
        assert.deepEqual(yield* modes(fleet, "pro", "air"), [
          "approval-required",
          "approval-required",
        ]);
        yield* fleet.set("pro", loose);
        yield* fleet.everyone;
        assert.deepEqual(yield* modes(fleet, "air"), ["approval-required"]);
        assert.deepEqual((yield* fleet.stateOf("pro", "pro")).unsent, ["defaultRuntimeMode"]);
      }),
    );

    it.effect("gives a machine that joins what the user agreed to, whoever set it", () =>
      Effect.gen(function* () {
        const fleet = yield* makeFleet({ pro: strict, air: strict, old: strict });
        yield* fleet.turnOn("pro", "pro", ["air"]);
        yield* fleet.userSets("air", loose);
        yield* fleet.everyone;
        fleet.link("air", "old", "no_link");
        const preview = yield* fleet.turnOn("pro", "pro", ["old"]);
        const change = preview.machines.find(({ label }) => label === "old")!.changes[0];
        assert.equal(change?.risk, "agent_permissions");
        assert.deepEqual(yield* modes(fleet, "old"), ["full-access"]);
      }),
    );
  });

  describe("machines that come and go", () => {
    it.effect("a machine taken out while away changes nothing once it is back", () =>
      Effect.gen(function* () {
        const fleet = yield* makeFleet({ pro: { branchNamePrefix: "x" }, air: {}, old: {} });
        yield* fleet.turnOn("pro", "pro");
        fleet.link("old", "pro", "no_link");
        fleet.link("old", "air", "no_link");
        yield* fleet.cut("old");
        yield* fleet.sync("pro").update({ type: "remove_machine", environmentId: id("old") });
        yield* fleet.everyone;
        yield* TestClock.adjust("1 minute");
        yield* fleet.set("old", { branchNamePrefix: "old" });
        yield* fleet.returns("old");
        yield* fleet.everyone;
        yield* fleet.everyone;
        assert.deepEqual(yield* prefixes(fleet, "pro", "air", "old"), ["x", "x", "old"]);
        assert.isFalse((yield* fleet.sync("old").overview).on);
        // It knows now, so nobody asks it again.
        const before = fleet.sent.filter(({ to }) => to === "old").length;
        yield* TestClock.adjust("10 minutes");
        yield* fleet.everyone;
        assert.equal(fleet.sent.filter(({ to }) => to === "old").length, before);
      }),
    );

    it.effect("a machine that was away while it was turned off and on again can be added", () =>
      Effect.gen(function* () {
        const fleet = yield* makeFleet({ pro: { branchNamePrefix: "x" }, air: {}, old: {} });
        yield* fleet.turnOn("pro", "pro");
        yield* fleet.cut("old");
        yield* fleet.sync("pro").update({ type: "turn_off" });
        yield* fleet.everyone;
        yield* fleet.turnOn("pro", "pro", ["air"]);
        fleet.link("old", "pro", "no_link");
        fleet.link("old", "air", "no_link");
        yield* fleet.returns("old");
        assert.isTrue((yield* fleet.sync("old").overview).on);
        yield* fleet.turnOn("pro", "pro", ["old"]);
        yield* fleet.set("pro", { branchNamePrefix: "y" });
        yield* fleet.everyone;
        assert.deepEqual(yield* prefixes(fleet, "air", "old"), ["y", "y"]);
      }),
    );

    it.effect("a machine that asks about a sync that is over turns it off", () =>
      Effect.gen(function* () {
        const fleet = yield* makeFleet({ pro: {}, air: {}, old: {} });
        yield* fleet.turnOn("pro", "pro");
        yield* fleet.cut("old");
        yield* fleet.sync("pro").update({ type: "turn_off" });
        yield* fleet.turnOn("pro", "pro", ["air"]);
        fleet.link("pro", "old", "no_link");
        fleet.link("air", "old", "no_link");
        yield* fleet.returns("old");
        assert.isFalse((yield* fleet.sync("old").overview).on);
        assert.isTrue((yield* fleet.sync("pro").overview).on);
      }),
    );

    it.effect("a machine that lost track is taken back in by turning it on", () =>
      Effect.gen(function* () {
        const fleet = yield* makeFleet({ pro: { branchNamePrefix: "x" }, air: {} });
        yield* fleet.turnOn("pro", "pro");
        yield* fleet.loseTrack("air");
        yield* fleet.restart("air");
        yield* fleet.everyone;
        assert.equal((yield* fleet.stateOf("air", "air")).state, "lost_track");
        assert.equal((yield* fleet.stateOf("pro", "air")).state, "not_added");
        yield* fleet.turnOn("pro", "pro", ["air"]);
        yield* fleet.set("pro", { branchNamePrefix: "y" });
        yield* fleet.everyone;
        assert.deepEqual(yield* prefixes(fleet, "air"), ["y"]);
      }),
    );

    it.effect("a machine that joined another sync since the preview stays in that one", () =>
      Effect.gen(function* () {
        const fleet = yield* makeFleet({ pro: {}, air: {}, old: {} });
        yield* fleet.turnOn("pro", "pro", ["air"]);
        const on = { value: true, at: 1, by: id("old") };
        const member = { value: { label: "one", member: true }, at: 1, by: id("old") };
        const answer = yield* fleet.sync("air").answer({
          type: "join",
          from: id("old"),
          label: "old",
          vouched: [],
          ended: [],
          doc: {
            generation: "another",
            on,
            machines: { [id("old")]: member, [id("air")]: member },
            values: {},
            exceptions: {},
          },
        });
        assert.equal(answer.status, "apart");
        yield* fleet.set("pro", { branchNamePrefix: "still" });
        yield* fleet.everyone;
        assert.deepEqual(yield* prefixes(fleet, "air"), ["still"]);
      }),
    );
  });

  describe("previews", () => {
    it.effect("says what the others get where the first machine keeps its own", () =>
      Effect.gen(function* () {
        const fleet = yield* makeFleet({
          pro: { branchNamePrefix: "pro" },
          air: { branchNamePrefix: "air" },
          old: { branchNamePrefix: "old" },
        });
        const preview = yield* fleet.turnOn(
          "pro",
          "pro",
          ["air", "old"],
          [{ setting: "branchNamePrefix", environmentId: id("pro") }],
        );
        assert.deepEqual(
          preview.machines.map(({ label, changes }) => [
            label,
            ...changes.map(({ before, after }) => [before, after]),
          ]),
          [["pro"], ["air"], ["old", ["old", "air"]]],
        );
        yield* fleet.everyone;
        yield* fleet.everyone;
        assert.deepEqual(yield* prefixes(fleet, "pro", "air", "old"), ["pro", "air", "air"]);
      }),
    );

    it.effect("says what a member that is away gets once it is back", () =>
      Effect.gen(function* () {
        const fleet = yield* makeFleet({
          pro: { branchNamePrefix: "pro" },
          air: {},
          old: { branchNamePrefix: "old" },
        });
        yield* fleet.turnOn("pro", "pro", ["air"]);
        yield* fleet.cut("air");
        const preview = yield* fleet.turnOn("pro", "old", ["old"]);
        const air = preview.machines.find(({ label }) => label === "air")!;
        assert.equal(air.problem, "offline");
        assert.deepEqual(
          air.changes.map(({ setting, before, after }) => [setting, before, after]),
          [["branchNamePrefix", "pro", "old"]],
        );
        yield* fleet.returns("air");
        assert.deepEqual(yield* prefixes(fleet, "air"), ["old"]);
      }),
    );

    it.effect("takes no machine out of a sync it is already in", () =>
      Effect.gen(function* () {
        const fleet = yield* makeFleet({ pro: {}, air: {}, old: {} });
        yield* fleet.turnOn("air", "air", ["old"]);
        const preview = yield* fleet
          .sync("pro")
          .preview({ startFrom: id("pro"), machines: [id("old")] });
        assert.equal(preview.machines.find(({ label }) => label === "old")!.problem, "other_sync");
        const refused = yield* Effect.flip(fleet.turnOn("pro", "pro", ["old"]));
        assert.include(refused.message, "already sync their settings");
        yield* fleet.set("air", { branchNamePrefix: "air" });
        assert.deepEqual(yield* prefixes(fleet, "old"), ["air"]);
      }),
    );
  });

  describe("values", () => {
    it.effect("a machine added again takes the others' values, as its preview said", () =>
      Effect.gen(function* () {
        const fleet = yield* makeFleet({ pro: { branchNamePrefix: "fleet" }, air: {}, old: {} });
        yield* fleet.turnOn("pro", "pro");
        yield* fleet.sync("pro").update({ type: "remove_machine", environmentId: id("old") });
        yield* fleet.everyone;
        yield* TestClock.adjust("1 minute");
        yield* fleet.set("old", { branchNamePrefix: "mine" });
        yield* fleet.turnOn("pro", "pro", ["old"]);
        yield* fleet.everyone;
        yield* fleet.everyone;
        assert.deepEqual(yield* prefixes(fleet, "pro", "air", "old"), ["fleet", "fleet", "fleet"]);
      }),
    );

    it.effect.each([{ heard: true }, { heard: false }])(
      "a machine added again does not loosen the others, having heard it was out: $heard",
      ({ heard }) =>
        Effect.gen(function* () {
          const fleet = yield* makeFleet({
            pro: { ...strict, branchNamePrefix: "fleet" },
            air: strict,
            old: strict,
          });
          yield* fleet.turnOn("pro", "pro");
          yield* fleet.everyone;
          yield* fleet.cut("old");
          yield* fleet.sync("pro").update({ type: "remove_machine", environmentId: id("old") });
          yield* TestClock.adjust("1 minute");
          yield* fleet.userSets("old", { ...loose, branchNamePrefix: "mine" });
          if (heard) yield* fleet.returns("old");
          else yield* Effect.sync(() => fleet.link("old", "pro", "no_link"));
          yield* fleet.returns("old");
          const preview = yield* fleet.turnOn("pro", "pro", ["old"]);
          assert.deepEqual(
            preview.machines.flatMap(({ label, changes }) =>
              changes.map(({ setting, after, risk }) => [label, setting, after, risk]),
            ),
            [
              ["old", "branchNamePrefix", "fleet", null],
              ["old", "defaultRuntimeMode", "approval-required", null],
            ],
          );
          fleet.link("old", "pro", null);
          yield* fleet.everyone;
          yield* fleet.everyone;
          assert.deepEqual(
            yield* modes(fleet, "pro", "air", "old"),
            NAMES.map(() => strict.defaultRuntimeMode),
          );
          assert.deepEqual(yield* prefixes(fleet, "pro", "air", "old"), [
            "fleet",
            "fleet",
            "fleet",
          ]);
        }),
    );

    it.effect("a machine just added can tell another member itself", () =>
      Effect.gen(function* () {
        const fleet = yield* makeFleet({ pro: {}, air: {}, old: {} });
        yield* fleet.turnOn("pro", "pro", ["air"]);
        yield* fleet.cut("air");
        yield* fleet.turnOn("pro", "pro", ["old"]);
        yield* fleet.cut("pro");
        yield* fleet.returns("air");
        yield* fleet.set("old", { branchNamePrefix: "old" });
        assert.deepEqual(yield* prefixes(fleet, "air"), ["old"]);
      }),
    );

    it.effect("turning it on ends where it was turned off while the machines were asked", () =>
      Effect.gen(function* () {
        const fleet = yield* makeFleet({ pro: {}, air: {}, old: {} });
        yield* fleet.turnOn("pro", "pro", ["air"]);
        const air = fleet.sync("air") as { answer: ReturnType<Fleet["sync"]>["answer"] };
        const { answer } = air;
        const input = { startFrom: id("pro"), machines: [id("old")] };
        const { id: previewId } = yield* fleet.sync("pro").preview(input);
        air.answer = (request) => {
          air.answer = answer;
          return fleet
            .sync("air")
            .update({ type: "turn_off" })
            .pipe(
              Effect.andThen(fleet.sync("air").syncNow),
              Effect.orDie,
              Effect.andThen(answer(request)),
            );
        };
        const refused = yield* fleet
          .sync("pro")
          .update({ type: "turn_on", ...input, previewId })
          .pipe(Effect.flip);
        assert.equal(refused.reason, "changed");
        yield* fleet.everyone;
        for (const name of NAMES) {
          assert.isFalse((yield* fleet.sync(name).overview).on, name);
        }
      }),
    );

    it.effect("removing a provider on one machine leaves the others' choices of it", () =>
      Effect.gen(function* () {
        const withWork = {
          providerInstances: { codex_work: { driver: "codex", enabled: true } },
          favorites: [
            { provider: "codex_work", model: "gpt-6" },
            { provider: "codex", model: "gpt-6" },
          ],
          defaultModelSelection: { instanceId: "codex_work", model: "gpt-6" },
          providerModelPreferences: { codex_work: { hiddenModels: ["a"], modelOrder: [] } },
        } as never;
        const fleet = yield* makeFleet({ pro: withWork, air: withWork });
        yield* fleet.turnOn("pro", "pro");
        yield* fleet
          .settingsService("air")
          .updateProviderInstance({ operation: "delete", instanceId: "codex_work" } as never);
        yield* fleet.everyone;
        yield* fleet.everyone;
        const pro = yield* fleet.settings("pro");
        assert.equal(pro.defaultModelSelection?.instanceId, "codex_work");
        assert.equal(pro.favorites?.length, 2);
        assert.property(pro.providerModelPreferences, "codex_work");
        assert.isNull((yield* fleet.settings("air")).defaultModelSelection);
        // Air still takes other changes, and says what it cannot use.
        yield* fleet.set("pro", { branchNamePrefix: "after" });
        assert.deepEqual(yield* prefixes(fleet, "air"), ["after"]);
        assert.deepInclude((yield* fleet.stateOf("air", "air")).held, {
          setting: "defaultModelSelection",
          reason: "provider",
        });
      }),
    );

    it.effect("passes on that the user removed a favourite whose provider is missing", () =>
      Effect.gen(function* () {
        const gone = { provider: "codex_gone", model: "gpt-6" };
        const kept = { provider: "codex", model: "gpt-6" };
        const both = { favorites: [gone, kept] } as never;
        const fleet = yield* makeFleet({ pro: both, air: both });
        yield* fleet.turnOn("pro", "pro");
        yield* fleet.set("pro", { favorites: [kept] } as never);
        yield* fleet.everyone;
        assert.deepEqual((yield* fleet.settings("air")).favorites, [kept] as never);
      }),
    );

    it.effect("keeps and passes on a change made while another one is taken in", () =>
      Effect.gen(function* () {
        const fleet = yield* makeFleet({ pro: {}, air: {} });
        yield* fleet.turnOn("pro", "pro");
        const service = fleet.settingsService("air") as {
          updateSavedSettings: ReturnType<Fleet["settingsService"]>["updateSavedSettings"];
        };
        const { updateSavedSettings } = service;
        service.updateSavedSettings = (update) => {
          service.updateSavedSettings = updateSavedSettings;
          return fleet
            .settingsService("air")
            .updateSettings({ branchNamePrefix: "typed" })
            .pipe(Effect.andThen(updateSavedSettings(update)));
        };
        yield* fleet.set("pro", { branchNamePrefix: "pro", threadTitleInstructions: "t" });
        yield* fleet.everyone;
        yield* fleet.everyone;
        assert.deepEqual(yield* prefixes(fleet, "pro", "air"), ["typed", "typed"]);
        assert.equal((yield* fleet.settings("air")).threadTitleInstructions, "t");
      }),
    );

    it.effect("takes the rest of a newer version's value once it is updated itself", () =>
      Effect.sync(() => {
        const newer = { value: { old: 1, added: 2 }, at: 5, by: id("air") };
        const before: LocalSettings = {
          environmentId: id("pro"),
          values: { setting: { old: 0 } },
          unchosen: {},
          settings: new Set(["setting"]),
          locked: new Set(),
          refuses: () => null,
          read: (_, value) => ({ old: (value as { readonly old: number }).old }),
          hasProvider: () => true,
        };
        const membership: Membership = {
          doc: {
            generation: "one",
            on: { value: true, at: 1, by: id("air") },
            machines: {},
            values: { setting: newer },
            exceptions: {},
          },
          seen: { setting: { old: 0 } },
          covered: ["setting"],
          applied: {},
          trusted: {},
        };
        const first = reconcile(membership, before, new Map(), 10);
        assert.deepEqual(first.report.held, [{ setting: "setting", reason: "version" }]);
        const partly = settled(first.membership, new Map([["setting", { old: 1 }]]));
        const same = { ...before, values: { setting: { old: 1 } } };
        assert.equal(reconcile(partly, same, new Map(), 11).apply.size, 0);
        const updated = reconcile(partly, { ...same, read: (_, value) => value }, new Map(), 12);
        assert.deepEqual([...updated.apply], [["setting", { old: 1, added: 2 }]]);
        assert.deepEqual(updated.report.held, []);
        assert.deepEqual(updated.membership.doc, membership.doc);
      }),
    );

    it.effect("takes the real value where a made-up one came first", () =>
      Effect.sync(() => {
        const by = id("air");
        const doc = (value: string): Membership["doc"] => ({
          generation: "one",
          on: { value: true, at: 1, by },
          machines: {},
          values: { defaultRuntimeMode: { value, at: 5, by } },
          exceptions: {},
        });
        const local: LocalSettings = {
          environmentId: id("pro"),
          values: { defaultRuntimeMode: "auto-accept-edits" },
          unchosen: {},
          settings: new Set(["defaultRuntimeMode"]),
          locked: new Set(),
          refuses: () => null,
          read: (_, value) => value,
          hasProvider: () => true,
        };
        const fooled: Membership = {
          doc: doc("auto-accept-edits"),
          seen: local.values,
          covered: ["defaultRuntimeMode"],
          applied: { defaultRuntimeMode: { at: 5, by } },
          trusted: {},
        };
        const real = trustVouched(fooled, doc("approval-required"), ["defaultRuntimeMode"], by);
        const { apply } = reconcile(real, local, new Map(), 10);
        assert.deepEqual([...apply], [["defaultRuntimeMode", "approval-required"]]);
      }),
    );

    it.effect("keeps syncing after a clock that was far ahead is put right", () =>
      Effect.gen(function* () {
        const fleet = yield* makeFleet({ pro: {}, air: {} });
        yield* TestClock.setTime(40 * 24 * 3_600_000);
        yield* fleet.turnOn("pro", "pro");
        yield* TestClock.setTime(24 * 3_600_000);
        yield* fleet.set("pro", { branchNamePrefix: "new" });
        yield* fleet.everyone;
        assert.deepEqual(yield* prefixes(fleet, "air"), ["new"]);
        yield* fleet.set("air", { branchNamePrefix: "newer" });
        yield* fleet.everyone;
        assert.deepEqual(yield* prefixes(fleet, "pro"), ["newer"]);
      }),
    );

    it.effect("keeps an entry's name as it is, spaces and all", () =>
      Effect.gen(function* () {
        const fleet = yield* makeFleet({ pro: {}, air: {} });
        yield* fleet.turnOn("pro", "pro");
        yield* fleet.set("pro", { threadGroups: { "Work ": { accent: "blue" } } } as never);
        yield* fleet.everyone;
        yield* fleet.everyone;
        assert.deepEqual(Object.keys((yield* fleet.settings("pro")).threadGroups), ["Work "]);
        assert.deepEqual(Object.keys((yield* fleet.settings("air")).threadGroups), ["Work "]);
      }),
    );

    it.effect("keeps a choice that an update made the default", () =>
      Effect.sync(() => {
        const stamp = { at: 5, by: id("pro") };
        const membership: Membership = {
          doc: {
            generation: "one",
            on: { value: true, ...stamp },
            machines: {},
            values: { continueThreadsAfterServerUpdate: { value: true, ...stamp } },
            exceptions: {},
          },
          // What it read as before the update, when it was not the default.
          seen: { continueThreadsAfterServerUpdate: true },
          covered: ["continueThreadsAfterServerUpdate"],
          applied: { continueThreadsAfterServerUpdate: stamp },
          trusted: {},
        };
        const local: LocalSettings = {
          environmentId: id("pro"),
          values: {},
          unchosen: {},
          settings: new Set(["continueThreadsAfterServerUpdate"]),
          locked: new Set(),
          refuses: () => null,
          read: (_, value) => value,
          hasProvider: () => true,
        };
        const { membership: after, apply } = reconcile(membership, local, new Map(), 10);
        assert.deepEqual(after.doc, membership.doc);
        assert.equal(apply.size, 0);
      }),
    );

    it.effect("sends a setting put back to its default as that value", () =>
      Effect.gen(function* () {
        const fleet = yield* makeFleet({ pro: { branchNamePrefix: "x" }, air: {} });
        yield* fleet.turnOn("pro", "pro");
        yield* fleet.set("pro", { branchNamePrefix: "" });
        yield* fleet.everyone;
        assert.deepEqual(yield* prefixes(fleet, "air"), [""]);
      }),
    );

    it.effect("passes on never, where the default is a number of days", () =>
      Effect.gen(function* () {
        const fleet = yield* makeFleet({ pro: {}, air: {} });
        yield* fleet.turnOn("pro", "pro");
        yield* fleet.set("pro", { sidebarAutoSettleAfterDays: null });
        yield* fleet.everyone;
        assert.isNull((yield* fleet.settings("air")).sidebarAutoSettleAfterDays);
      }),
    );

    it.effect("does not reset for everyone what an update can now read", () =>
      Effect.sync(() => {
        const stamp = { at: 5, by: id("air") };
        const whole = { rule: { old: 1, added: 2 } };
        const membership: Membership = {
          doc: {
            generation: "one",
            on: { value: true, ...stamp },
            machines: {},
            values: { setting: { value: whole, ...stamp } },
            exceptions: {},
          },
          seen: { setting: { rule: { old: 1 } } },
          covered: ["setting"],
          applied: { setting: stamp },
          trusted: {},
          unread: ["setting"],
        };
        const updated: LocalSettings = {
          environmentId: id("pro"),
          // The update fills in what is not in the file.
          values: { setting: { rule: { old: 1, added: null } } },
          unchosen: {},
          settings: new Set(["setting"]),
          locked: new Set(),
          refuses: () => null,
          read: (_, value) => ({
            rule: { added: null, ...(value as { readonly rule?: object } | undefined)?.rule },
          }),
          hasProvider: () => true,
        };
        const { membership: after, apply } = reconcile(membership, updated, new Map(), 10);
        assert.deepEqual(after.doc, membership.doc);
        assert.deepEqual([...apply], [["setting", whole]]);
      }),
    );
  });
});
