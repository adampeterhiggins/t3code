import { DEFAULT_SERVER_SETTINGS, ServerSettings } from "@t3tools/contracts/settings";
import type { SettingRisk } from "@t3tools/contracts/settingsSync";
import { describe, expect, it } from "vite-plus/test";

import {
  SERVER_SETTING_SYNC,
  settingRisk,
  settingSyncKind,
  settingSyncs,
  syncedValuesOf,
  withoutProviders,
  losesParts,
  withUnreadParts,
} from "./settingsSync.ts";

describe("which settings sync", () => {
  it("decides for every setting", () => {
    expect(Object.keys(SERVER_SETTING_SYNC).sort()).toEqual(
      Object.keys(ServerSettings.fields).sort(),
    );
  });

  it("keeps what belongs to one machine, or can hold a secret, out of what is sent", () => {
    const stays = [
      "environmentName",
      "mcpServers",
      "providerInstances",
      "providerAuthMethods",
      "secretProviders",
      "cloudSpeechCredentials",
      "sourceControlHosts",
      "observability",
      "usageLimitSources",
      "textGenerators",
      "threadBackups",
      "projectSettingsOverrides",
      "pythonInterpreterPath",
      "worktreesDirectory",
      "guestSharingEnabled",
      "requireConnectDeviceApproval",
      "enablePreviewTunnel",
      "codexMcpToolApprovals",
    ];
    expect(stays.filter(settingSyncs)).toEqual([]);
    expect(
      syncedValuesOf(Object.fromEntries(stays.map((setting) => [setting, { a: "secret" }]))),
    ).toEqual({});
  });

  it("knows nothing of names that are no setting", () => {
    expect(settingSyncKind("constructor")).toBeUndefined();
    expect(settingSyncs("notASetting")).toBe(false);
  });
});

describe("what a change can do", () => {
  const cases: ReadonlyArray<readonly [string, unknown, unknown, SettingRisk | null]> = [
    ["defaultRuntimeMode", "approval-required", "full-access", "agent_permissions"],
    ["defaultRuntimeMode", "full-access", "approval-required", null],
    // The default is full access, which settings.json leaves out.
    ["defaultRuntimeMode", "approval-required", undefined, "agent_permissions"],
    ["enableAgentBrowserAccess", false, true, "agent_tools"],
    ["enableAgentBrowserAccess", true, false, null],
    ["disabledSkills", ["deploy", "pay"], ["pay"], "agent_tools"],
    ["disabledSkills", ["pay"], ["deploy", "pay"], null],
    ["defaultProjectScripts", [], [{ id: "a", command: "rm -rf ." }], "runs_commands"],
    ["storageCleanup", undefined, { worktreeAfterDays: 3 }, "deletes_worktrees"],
    ["storageCleanup", { worktreeAfterDays: 3 }, { worktreeAfterDays: 9 }, null],
    ["storageCleanup", { worktreeAfterDays: 9 }, { worktreeAfterDays: 3 }, "deletes_worktrees"],
    ["storageCleanup", { worktreeOnMerge: true }, undefined, null],
    ["storageCleanup", undefined, { logsAfterDays: 3 }, "deletes_files"],
    [
      "storageCleanup",
      { worktreeOnMerge: true },
      { worktreeOnMerge: true, worktreeKeepWhen: "never" },
      "deletes_worktrees",
    ],
    ["storageCleanup", undefined, { worktreeCleanupIgnoredNames: ["src"] }, "deletes_worktrees"],
    ["usageHistoryRetentionDays", 90, 30, "deletes_history"],
    ["usageHistoryRetentionDays", null, 30, "deletes_history"],
    ["stopAtSubscriptionLimit", true, false, "spending"],
    ["requireConnectDeviceApproval", true, false, "remote_access"],
    ["guestSharingEnabled", false, true, "remote_access"],
    ["slackMentionTrigger", { enabled: false }, { enabled: true }, "starts_agents"],
    ["slackMentionTrigger", { enabled: true }, { enabled: false }, null],
    ["linearAssignmentTriggers", [], [{ id: "a", prompt: "go" }], "starts_agents"],
    ["customEditors", [], [{ id: "custom:a", command: "run" }], "runs_commands"],
    ["branchNamePrefix", "a", "b", null],
  ];
  it.each(cases)("%s: %j to %j", (setting, before, after, risk) => {
    expect(settingRisk(setting, after, { value: before })).toBe(risk);
  });

  it("is as careful as the setting gets where the value before is not known", () => {
    expect(settingRisk("defaultRuntimeMode", "auto-accept-edits")).toBe("agent_permissions");
    expect(settingRisk("defaultRuntimeMode", "approval-required")).toBeNull();
    expect(settingRisk("stopAtSubscriptionLimit", false)).toBe("spending");
    expect(settingRisk("disabledSkills", [])).toBe("agent_tools");
    expect(settingRisk("worktreeCleanup", undefined)).toBe("deletes_worktrees");
  });

  it("finds no risk in any default that stays", () => {
    for (const setting of Object.keys(DEFAULT_SERVER_SETTINGS)) {
      expect([setting, settingRisk(setting, undefined, { value: undefined })]).toEqual([
        setting,
        null,
      ]);
    }
  });
});

it("lets go of a removed provider's choices, as removing it does", () => {
  const has = (instanceId: string) => instanceId === "codex";
  const both = [{ provider: "codex" }, { provider: "gone" }];
  expect(withoutProviders("favorites", both, has)).toEqual([{ provider: "codex" }]);
  expect(withoutProviders("providerModelPreferences", { codex: 1, gone: 2 }, has)).toEqual({
    codex: 1,
  });
  expect(withoutProviders("defaultModelSelection", { instanceId: "gone" }, has)).toBeUndefined();
  expect(withoutProviders("branchNamePrefix", "gone", has)).toBe("gone");
});

it("keeps what an older version could not read of a value it edits", () => {
  const held = { mode: "a", added: 1, rules: { days: 3, newer: true } };
  const seen = { mode: "a", rules: { days: 3 } };
  expect(withUnreadParts({ mode: "b", rules: { days: 4 } }, held, seen)).toEqual({
    mode: "b",
    added: 1,
    rules: { days: 4, newer: true },
  });
  // A part it could read and took away stays away.
  expect(withUnreadParts({ rules: {} }, held, seen)).toEqual({
    added: 1,
    rules: { newer: true },
  });
  // Items of a list have no names, so only one left as it was keeps what came with it.
  const list = [
    { id: 1, newer: true },
    { id: 2, newer: true },
  ];
  const read = [{ id: 1 }, { id: 2 }];
  expect(withUnreadParts([{ id: 2 }, { id: 3 }], list, read)).toEqual([
    { id: 2, newer: true },
    { id: 3 },
  ]);
  expect(losesParts(list, read)).toBe(true);
  expect(losesParts(held, seen)).toBe(true);
  expect(losesParts(seen, held)).toBe(false);
});
