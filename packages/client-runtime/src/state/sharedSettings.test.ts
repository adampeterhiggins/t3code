import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";

import type { ProjectGroup } from "./projectGrouping.ts";
import {
  filterSharedServerPatch,
  splitSharedServerPatch,
  mergeSharedSettingMaps,
  supportsSharedSettingsSync,
} from "./sharedSettings.ts";
import { isSettingsConfigPending, isSettingsScopeConfigPending } from "./sharedSettings.ts";

const ready = { connection: { phase: "connected" as const }, serverConfig: {} };
const awaitingConfig = { connection: { phase: "connected" as const }, serverConfig: null };
const connecting = { connection: { phase: "connecting" as const }, serverConfig: null };
const offline = { connection: { phase: "offline" as const }, serverConfig: null };

describe("isSettingsConfigPending", () => {
  it("waits while an environment is connecting or its config is arriving, unless one is ready", () => {
    expect(isSettingsConfigPending([offline, connecting])).toBe(true);
    expect(isSettingsConfigPending([awaitingConfig])).toBe(true);
    expect(isSettingsConfigPending([connecting, ready])).toBe(false);
    expect(isSettingsConfigPending([offline])).toBe(false);
  });
});

describe("isSettingsScopeConfigPending", () => {
  const local = EnvironmentId.make("local");
  const remote = EnvironmentId.make("remote");
  const environments = [
    [local, connecting],
    [remote, ready],
  ] as const;
  const projectGroups = [
    { key: "app", members: [{ project: { environmentId: local } }] },
  ] as unknown as ProjectGroup[];

  it("a selected project waits for its own environments even when another is ready", () => {
    expect(
      isSettingsScopeConfigPending(environments, {
        selectedIds: null,
        selectedProjectKey: null,
        projectGroups,
      }),
    ).toBe(false);
    expect(
      isSettingsScopeConfigPending(environments, {
        selectedIds: null,
        selectedProjectKey: "app",
        projectGroups,
      }),
    ).toBe(true);
    expect(
      isSettingsScopeConfigPending(environments, {
        selectedIds: new Set([remote]),
        selectedProjectKey: "app",
        projectGroups,
      }),
    ).toBe(false);
  });
});

describe("supportsSharedSettingsSync", () => {
  it("accepts connected servers with a loaded config", () => {
    expect(
      supportsSharedSettingsSync({
        connection: { phase: "connected" },
        serverConfig: { environment: { capabilities: { threadAutoSettlement: true } } },
      }),
    ).toBe(true);
    expect(
      supportsSharedSettingsSync({
        connection: { phase: "connected" },
        serverConfig: null,
      }),
    ).toBe(false);
    expect(
      supportsSharedSettingsSync({
        connection: { phase: "reconnecting" },
        serverConfig: { environment: { capabilities: { threadAutoSettlement: true } } },
      }),
    ).toBe(false);
  });
});

describe("mergeSharedSettingMaps", () => {
  it("unions entries, and the first environment to hold an entry wins", () => {
    expect(
      mergeSharedSettingMaps([{}, { acme: "first", zed: "only" }, { acme: "second" }]),
    ).toEqual({ acme: "first", zed: "only" });
  });
});

describe("filterSharedServerPatch", () => {
  it("keeps thread group styles away from servers without thread groups", () => {
    const patch = { threadGroups: { Research: { accent: "blue" as const } } };
    expect(filterSharedServerPatch(patch, {})).toEqual({});
    expect(filterSharedServerPatch(patch, { threadGroups: true })).toEqual(patch);
  });

  it("keeps organisation styles away from servers that cannot store them", () => {
    const patch = { organisations: { "github.com/acme": { name: "Acme" } } };
    expect(filterSharedServerPatch(patch, {})).toEqual({});
    expect(
      filterSharedServerPatch(patch, {
        organisationStyles: true,
      }),
    ).toEqual(patch);
  });
});
it("keeps generation models local when sharing group styles", () => {
  const patch = { threadGroups: {}, textGenerationModelSelection: { model: "local-model" } };
  expect(splitSharedServerPatch(patch)).toEqual({
    sharedPatch: { threadGroups: {} },
    localPatch: { textGenerationModelSelection: patch.textGenerationModelSelection },
  });
});
