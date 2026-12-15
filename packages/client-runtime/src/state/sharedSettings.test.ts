import { describe, it, expect } from "@effect/vitest";
import {
  filterSharedServerPatch,
  splitSharedServerPatch,
  mergeSharedSettingMaps,
  supportsSharedSettingsSync,
} from "./sharedSettings.ts";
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
