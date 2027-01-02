import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  SettingsSyncChange,
  SettingsSyncMachine,
  SettingsSyncOverview,
} from "@t3tools/contracts/settingsSync";
import { SERVER_SETTING_SYNC, settingSyncs } from "@t3tools/shared/settingsSync";
import { describe, expect, it } from "vite-plus/test";

import {
  settingSyncView,
  syncChangeLines,
  type SyncChoice,
  syncChoiceExcept,
  syncChoiceFrom,
  syncChoiceWith,
  SYNCED_SETTING_NAMES,
  syncExceptions,
  syncMachineRows,
  syncPreviewRows,
  syncProblems,
} from "./settingsSyncView.ts";

const id = (name: string) => EnvironmentId.make(name);
const machine = (name: string, more: Partial<SettingsSyncMachine> = {}): SettingsSyncMachine => ({
  environmentId: id(name),
  label: name,
  here: name === "pro",
  state: "synced",
  syncedAt: null,
  waiting: [],
  held: [],
  unsent: [],
  ...more,
});
const overview = (more: Partial<SettingsSyncOverview> = {}): SettingsSyncOverview => ({
  environmentId: id("pro"),
  on: true,
  machines: [machine("pro"), machine("air")],
  exceptions: [],
  ...more,
});

it("has a name for every setting that syncs", () => {
  expect(
    Object.keys(SERVER_SETTING_SYNC).filter(
      (setting) => settingSyncs(setting) && !Object.hasOwn(SYNCED_SETTING_NAMES, setting),
    ),
  ).toEqual([]);
});

describe("one setting", () => {
  const stateOf = (from: SettingsSyncOverview, setting = "branchNamePrefix") => {
    const view = settingSyncView(from, setting);
    return typeof view === "object" ? view.state : view;
  };

  it("says nothing while sync is off, and never for what belongs to a machine", () => {
    expect(stateOf(overview({ on: false }))).toBeUndefined();
    expect(stateOf(overview(), "environmentName")).toBe("never");
    expect(stateOf(overview(), "automaticGitFetchInterval")).toBeUndefined();
  });

  it("tells a choice apart from a problem", () => {
    const keeps = { setting: "branchNamePrefix", environmentId: id("air") };
    const held = [{ setting: "branchNamePrefix", reason: "untrusted" }];
    const machines = [machine("pro"), machine("air", { held })];
    expect(stateOf(overview())).toBe("synced");
    expect(stateOf(overview({ exceptions: [keeps] }))).toBe("kept");
    expect(stateOf(overview({ machines }))).toBe("attention");
    // One the user keeps apart has no problem to solve.
    expect(stateOf(overview({ machines, exceptions: [keeps] }))).toBe("kept");
  });

  it("offers to share only from the machine it was changed on", () => {
    const shareable = (name: string) => {
      const unsent = ["branchNamePrefix"];
      const view = settingSyncView(
        overview({
          machines: ["pro", "air"].map((one) => machine(one, one === name ? { unsent } : {})),
        }),
        "branchNamePrefix",
      );
      return typeof view === "object" && view.shareable;
    };
    expect([shareable("pro"), shareable("air")]).toEqual([true, false]);
  });
});

it("lists an exception once, with what ends it everywhere", () => {
  const [exception, ...others] = syncExceptions(
    overview({
      exceptions: ["pro", "air"].map((name) => ({
        setting: "branchNamePrefix",
        environmentId: id(name),
      })),
    }),
  );
  expect(others).toEqual([]);
  expect(exception?.machines).toEqual(["pro", "air"]);
  expect(exception?.undo).toHaveLength(2);
});

it("points at machines that need something, and not at ones that only wait", () => {
  const rows = syncMachineRows(
    overview({
      machines: [
        machine("pro"),
        machine("air", { state: "waiting" }),
        machine("old", { state: "expired" }),
        machine("new", { state: "not_added" }),
      ],
    }),
  );
  expect(rows.map(({ member, tone }) => [member, tone])).toEqual([
    [true, "fine"],
    [true, "fine"],
    [true, "attention"],
    [false, "quiet"],
  ]);
  const unsent = ["defaultRuntimeMode"];
  expect(syncProblems(overview({ machines: [machine("pro", { unsent })] }))).toMatchObject([
    { machine: "pro", shareable: true },
  ]);
});

it("shows what can do harm whole, and only the parts that change", () => {
  const command = "x".repeat(200);
  const change = {
    setting: "defaultProjectScripts",
    before: { a: 1, command: "" },
    after: { a: 1, command },
  };
  const [harmful, ...rest] = syncChangeLines({ ...change, risk: "runs_commands" });
  expect(rest).toEqual([]);
  expect(harmful).toMatchObject({ part: "Command", after: command });
  expect(syncChangeLines({ ...change, risk: null })[0]!.after).toHaveLength(81);
});

describe("choosing before sync is turned on", () => {
  const choice: SyncChoice = {
    startFrom: id("pro"),
    machines: [id("pro"), id("air")],
    exceptions: [{ setting: "branchNamePrefix", environmentId: id("air") }],
  };
  const change: SettingsSyncChange = {
    setting: "branchNamePrefix",
    entry: null,
    before: "air/",
    after: "pro/",
    risk: null,
    held: null,
  };
  const off = overview({
    on: false,
    machines: ["pro", "air", "old"].map((name) => machine(name, { state: "not_added" })),
  });
  const rows = (from: SyncChoice) =>
    syncPreviewRows(off, [id("air"), id("old")], from, {
      id: "preview",
      startFrom: from.startFrom,
      machines: [{ environmentId: id("air"), label: "air", problem: null, changes: [change] }],
    }).map(({ label, included, changes, kept }) => ({
      label,
      included,
      changes: changes.length,
      kept: kept.length,
    }));

  it("lists what changes on the machines that take part, and the ones left out", () => {
    expect(rows(choice)).toEqual([
      { label: "air", included: true, changes: 1, kept: 1 },
      { label: "old", included: false, changes: 0, kept: 0 },
    ]);
    // Left out, a machine shows nothing that would change there.
    expect(rows(syncChoiceWith(choice, id("air"), false))[0]).toEqual({
      label: "air",
      included: false,
      changes: 0,
      kept: 0,
    });
  });

  it("drops the exceptions when another machine's settings are the start", () => {
    expect(syncChoiceFrom(choice, id("old"))).toEqual({
      startFrom: id("old"),
      machines: [id("pro"), id("air"), id("old")],
      exceptions: [],
    });
  });

  it("keeps and gives up one machine's own value without touching another's", () => {
    const both = syncChoiceExcept(choice, "branchNamePrefix", id("old"), true);
    expect(both.exceptions.map(({ environmentId }) => environmentId)).toEqual([
      id("air"),
      id("old"),
    ]);
    expect(syncChoiceExcept(both, "branchNamePrefix", id("air"), false).exceptions).toEqual([
      { setting: "branchNamePrefix", environmentId: id("old") },
    ]);
  });
});
