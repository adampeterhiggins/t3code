import bundledManifest from "./model-manifest.json" with { type: "json" };
import { assert, describe, it } from "@effect/vitest";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import * as ModelManifest from "./ModelManifest.ts";
import { BUILT_IN_DRIVERS } from "./builtInDrivers.ts";
import * as Schema from "effect/Schema";
import {
  applyProviderCompatibility,
  ProviderCompatibilityPolicy,
  resolveProviderCompatibility,
} from "./providerCompatibility.ts";

const decodeCompatibilityPolicies = Schema.decodeUnknownSync(
  Schema.Array(ProviderCompatibilityPolicy),
);

const driver = ProviderDriverKind.make("codex");
const policy: ProviderCompatibilityPolicy = {
  driver,
  t3CodeRange: ">=0.0.0",
  recommendedVersion: "2.0.0",
  recommendedRange: ">=2.0.0 <3.0.0",
  ranges: [
    { range: "<1.0.0", status: "broken" },
    { range: ">=1.0.0 <1.5.0", status: "unsupported" },
    { range: ">=1.5.0 <2.0.0", status: "graceful" },
    { range: ">=2.0.0 <3.0.0", status: "supported" },
  ],
};
const provider: ServerProvider = {
  driver,
  instanceId: ProviderInstanceId.make("codex-work"),
  enabled: true,
  installed: true,
  version: "0.9.0",
  status: "error",
  message: "Authentication failed",
  checkedAt: "2026-09-22T00:00:00Z",
  auth: { status: "unauthenticated" },
  models: [],
  skills: [],
  slashCommands: [],
};

const V2_RELEASE = "0.0.46";

describe("provider compatibility", () => {
  it("offers Homebrew metadata recovery only while installed and latest versions are incompatible", () => {
    const versionAdvisory = {
      status: "current",
      currentVersion: "1.0.0",
      latestVersion: "1.0.0",
      canUpdate: true,
      updateCommand: "brew upgrade --cask codex",
      checkedAt: provider.checkedAt,
      message: null,
    } as const;
    for (const [version, command] of [
      ["1.0.0", "brew upgrade --cask codex"],
      ["0.9.0", "brew upgrade codex"],
    ] as const) {
      const stale = {
        ...provider,
        version,
        versionAdvisory: {
          ...versionAdvisory,
          currentVersion: version,
          latestVersion: version,
          updateCommand: command,
        },
      };
      const result = applyProviderCompatibility(stale, [policy], []);
      assert.include(result.compatibilityAdvisory?.message ?? "", `brew update && ${command}`);
      assert.include(result.compatibilityAdvisory?.message ?? "", "environment's host");
      assert.include(result.compatibilityAdvisory?.message ?? "", "refresh provider status");
      assert.strictEqual(result.message, provider.message);
      assert.deepStrictEqual(result.versionAdvisory, stale.versionAdvisory);

      const refreshed = applyProviderCompatibility(
        { ...result, versionAdvisory: { ...stale.versionAdvisory, latestVersion: "2.0.0" } },
        [policy],
        [],
      );
      assert.strictEqual(refreshed.compatibilityAdvisory?.latestVersionStatus, "supported");
      assert.notInclude(refreshed.compatibilityAdvisory?.message ?? "", "brew update");
    }

    for (const advisory of [
      { ...versionAdvisory, updateCommand: "npm install -g @openai/codex@latest" },
      { ...versionAdvisory, updateCommand: null, canUpdate: false },
      { ...versionAdvisory, latestVersion: null },
      { ...versionAdvisory, latestVersion: "9.0.0" },
    ]) {
      const result = applyProviderCompatibility(
        { ...provider, versionAdvisory: advisory },
        [policy],
        [],
      );
      assert.notInclude(result.compatibilityAdvisory?.message ?? "", "brew update");
    }
  });

  it("bundles a compatibility policy for every built-in harness", () => {
    const driverKinds = BUILT_IN_DRIVERS.map((builtIn) => builtIn.driverKind);
    assert.ok(driverKinds.some((kind) => kind === "devin"));
    assert.ok(driverKinds.some((kind) => kind === "customAcp"));
    for (const builtIn of BUILT_IN_DRIVERS) {
      // Registry and custom ACP entries are arbitrary external agents, not one
      // versioned harness.
      if (builtIn.driverKind === "acpRegistry" || builtIn.driverKind === "customAcp") continue;
      assert.isDefined(
        resolveProviderCompatibility(
          ModelManifest.BUNDLED_MODEL_MANIFEST.compatibility,
          builtIn.driverKind,
          null,
          V2_RELEASE,
        ),
        `Missing bundled compatibility policy for ${builtIn.driverKind}`,
      );
    }
  });

  it("keeps releases before V2 on the OpenCode 1 policy they shipped with", () => {
    // Older builds fetch main's manifest; their V1 orchestrator cannot drive OpenCode 2.
    const opencode = ProviderDriverKind.make("opencode");
    for (const [version, expected] of [
      ["1.14.19", "supported"],
      ["2.0.18", "broken"],
      ["1.14.18", "broken"],
    ] as const) {
      const advisory = resolveProviderCompatibility(
        ModelManifest.BUNDLED_MODEL_MANIFEST.compatibility,
        opencode,
        version,
        "0.0.45",
      );
      assert.strictEqual(advisory?.status, expected, `OpenCode ${version} on 0.0.45`);
      assert.strictEqual(advisory?.recommendedVersion, "1.14.19");
    }
    // The current policy rates a prerelease or build by its base version.
    for (const [version, expected] of [
      ["1.13.0-beta.1", "broken"],
      ["1.13.0+abc123", "broken"],
      ["2.1.0-rc.1", "supported"],
    ] as const) {
      assert.strictEqual(
        resolveProviderCompatibility(
          ModelManifest.BUNDLED_MODEL_MANIFEST.compatibility,
          opencode,
          version,
        )?.status,
        expected,
        `OpenCode ${version}`,
      );
    }
    assert.isUndefined(
      resolveProviderCompatibility(
        ModelManifest.BUNDLED_MODEL_MANIFEST.compatibility,
        ProviderDriverKind.make("pi"),
        "1.0.0",
        "0.0.45",
      ),
    );
  });

  it("supports OpenCode 2 and gives OpenCode 1.x limited support", () => {
    const opencode = ProviderDriverKind.make("opencode");
    for (const [version, expected] of [
      ["2.0.18", "supported"],
      ["2.1.0", "supported"],
      ["2.0.17", "unsupported"],
      ["2.0.0", "unsupported"],
      ["1.99.0", "graceful"],
      ["1.14.19", "graceful"],
      ["1.14.18", "broken"],
    ] as const) {
      for (const t3CodeVersion of [V2_RELEASE, "0.0.46-preview.20261002.2598"]) {
        const advisory = resolveProviderCompatibility(
          ModelManifest.BUNDLED_MODEL_MANIFEST.compatibility,
          opencode,
          version,
          t3CodeVersion,
        );
        assert.strictEqual(advisory?.status, expected, `OpenCode ${version} on ${t3CodeVersion}`);
        assert.strictEqual(advisory?.recommendedRange, ">=2.0.18");
      }
    }
    const ready = applyProviderCompatibility(
      { ...provider, driver: opencode, version: "1.18.33", status: "ready", message: undefined },
      undefined,
      ModelManifest.BUNDLED_MODEL_MANIFEST.compatibility,
    );
    assert.strictEqual(ready.status, "ready");
    assert.strictEqual(
      ready.compatibilityAdvisory?.status,
      resolveProviderCompatibility(
        ModelManifest.BUNDLED_MODEL_MANIFEST.compatibility,
        opencode,
        "1.18.33",
      )?.status,
    );
  });

  it("compares Cursor build dates without treating semver prereleases as stable", () => {
    const cursor = ProviderDriverKind.make("cursor");
    const cursorPolicy: ProviderCompatibilityPolicy = {
      driver: cursor,
      t3CodeRange: policy.t3CodeRange,
      versionPattern: "^(\\d{4}\\.\\d{2}\\.\\d{2})-[a-f0-9]+$",
      ranges: [
        { range: "<2026.05.09", status: "unsupported" },
        { range: ">=2026.05.09", status: "supported" },
      ],
    };
    for (const [version, expected] of [
      ["2026.05.08-a1b2c3d", "unsupported"],
      ["2026.05.09-a1b2c3d", "supported"],
      ["2026.09.22-f2b0fcd", "supported"],
      ["2026.05.09", "supported"],
      ["2026.05.09-beta.1", "unknown"],
    ] as const) {
      assert.strictEqual(
        resolveProviderCompatibility([cursorPolicy], cursor, version)?.status,
        expected,
      );
    }
    assert.strictEqual(
      resolveProviderCompatibility([policy], driver, "2.0.0-a1b2c3d")?.status,
      "unknown",
    );
  });

  it("compares Muse versions by their release, ignoring the revision suffix", () => {
    const muse = ProviderDriverKind.make("muse");
    for (const [version, expected] of [
      ["1.4.3-R5018.1", "supported"],
      ["1.4.2-R4684", "supported"],
      ["1.4.1-R4100.2", "unknown"],
      ["1.4.3-beta.1", "unknown"],
    ] as const) {
      assert.strictEqual(
        resolveProviderCompatibility(
          ModelManifest.BUNDLED_MODEL_MANIFEST.compatibility,
          muse,
          version,
          V2_RELEASE,
        )?.status,
        expected,
      );
    }
  });

  it("marks Antigravity below 1.5 broken and recommends 1.5.22 in the bundled manifest", () => {
    const policies = decodeCompatibilityPolicies(bundledManifest.compatibility);
    const antigravity = ProviderDriverKind.make("antigravity");
    for (const version of [
      "1.1.1",
      "1.3.0",
      "1.4.1",
      "1.4.5",
      "1.4.9",
      "agy_acp_server_1.4.5",
      "1.4.5-beta",
    ]) {
      const advisory = resolveProviderCompatibility(policies, antigravity, version, "0.1.11");
      assert.strictEqual(advisory?.status, "broken", version);
    }
    const supported = resolveProviderCompatibility(
      policies,
      antigravity,
      "agy_acp_server_1.5.11",
      "0.1.11",
    );
    assert.strictEqual(
      resolveProviderCompatibility(
        policies,
        antigravity,
        "agy_acp_server_20260818_01_RC01",
        "0.1.11",
      )?.status,
      "unknown",
    );
    assert.strictEqual(supported?.status, "supported");
    assert.strictEqual(supported?.recommendedRange, ">=1.5.22 <2");
    // Stable releases before 0.1.10 cannot install the CLI, so they keep the policy they shipped with.
    assert.strictEqual(
      resolveProviderCompatibility(policies, antigravity, "1.4.5", "0.1.9")?.status,
      "supported",
    );
  });

  it("classifies boundaries and treats unlisted versions and release tags as unknown", () => {
    for (const [version, expected] of [
      ["0.9.9", "broken"],
      ["1.0.0", "unsupported"],
      ["1.5.0", "graceful"],
      ["2.0.0", "supported"],
      ["v2.0.0", "supported"],
      ["3.0.0", "unknown"],
      ["2.0.0-beta.1", "unknown"],
      [null, "unknown"],
    ] as const) {
      assert.strictEqual(resolveProviderCompatibility([policy], driver, version)?.status, expected);
    }
  });

  it("supports every driver without inventing policies for uncovered adapters", () => {
    for (const kind of [
      "codex",
      "claudeAgent",
      "cursor",
      "grok",
      "opencode",
      "antigravity",
      "devin",
      "customAcp",
      "pi",
      "muse",
      "customDriver",
    ]) {
      const adapter = ProviderDriverKind.make(kind);
      assert.strictEqual(
        resolveProviderCompatibility([{ ...policy, driver: adapter }], adapter, "2.0.0")?.status,
        "supported",
      );
      assert.isUndefined(resolveProviderCompatibility([], adapter, "2.0.0"));
    }
  });

  it("relaxes remote policy without losing probe errors, and falls back when a policy is omitted", () => {
    const broken = applyProviderCompatibility(provider, [], [policy]);
    assert.strictEqual(broken.compatibilityAdvisory?.status, "broken");
    const relaxed = { ...policy, ranges: [{ range: ">=0.0.0", status: "supported" as const }] };
    const supported = applyProviderCompatibility(broken, [relaxed], [policy]);
    assert.strictEqual(supported.compatibilityAdvisory?.status, "supported");
    assert.strictEqual(supported.status, "error");
    assert.strictEqual(supported.message, "Authentication failed");
    assert.strictEqual(
      applyProviderCompatibility(supported, [{ ...policy, t3CodeRange: "<0.0.0" }], [policy])
        .compatibilityAdvisory?.status,
      "broken",
    );
    const removed = applyProviderCompatibility(supported, [], []);
    assert.isUndefined(removed.compatibilityAdvisory);
    assert.strictEqual(removed.status, "error");
    assert.strictEqual(removed.message, "Authentication failed");
    assert.isUndefined(
      applyProviderCompatibility({ ...broken, enabled: false }, [], [policy]).compatibilityAdvisory,
    );
    assert.isUndefined(
      applyProviderCompatibility({ ...broken, installed: false }, [], [policy])
        .compatibilityAdvisory,
    );
  });
});

it("recomputes latest-version compatibility without losing the underlying update advisory", () => {
  const snapshot: ServerProvider = {
    ...provider,
    version: "2.0.0",
    versionAdvisory: {
      status: "behind_latest",
      currentVersion: "2.0.0",
      latestVersion: "4.0.0",
      canUpdate: true,
      updateCommand: "npm install -g fixture@latest",
      checkedAt: provider.checkedAt,
      message: null,
    },
  };
  const blockedPolicy: ProviderCompatibilityPolicy = {
    ...policy,
    ranges: [...policy.ranges, { range: ">=3.0.0", status: "broken" }],
  };
  const blocked = applyProviderCompatibility(snapshot, [blockedPolicy], []);
  assert.strictEqual(blocked.compatibilityAdvisory?.latestVersionStatus, "broken");
  const relaxed = applyProviderCompatibility(
    blocked,
    [{ ...policy, ranges: [{ range: ">=2.0.0", status: "supported" }] }],
    [],
  );
  assert.strictEqual(relaxed.compatibilityAdvisory?.latestVersionStatus, "supported");
  assert.deepStrictEqual(relaxed.versionAdvisory, snapshot.versionAdvisory);
});
