import { describe, expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";

import { DEFAULT_READ_ALOUD_SETTINGS } from "./readAloud.ts";
import { type CommandId, ProjectId } from "./baseSchemas.ts";
import {
  ProviderDriverKind,
  ProviderInstanceEnvironment,
  ProviderInstanceId,
} from "./providerInstance.ts";
import {
  ClientSettingsSchema,
  ClaudeSettings,
  DEFAULT_SERVER_SETTINGS,
  parseWorktreeCleanupIgnoredNames,
  requiredScopesForProjectMutation,
  resolveIdleCompaction,
  resolveProjectProviderInstanceEnabled,
  resolveProviderInstanceEnabled,
  requiredScopesForServerSettingsPatch,
  resolveReportedProviderEnabled,
  ServerSettings,
  ServerSettingsPatch,
  WORKTREE_CLEANUP_IGNORED_NAME_MAX_COUNT,
  withIdleCompaction,
} from "./settings.ts";

const decodeClientSettings = Schema.decodeUnknownSync(ClientSettingsSchema);
const encodeClientSettings = Schema.encodeSync(ClientSettingsSchema);
const decodeServerSettings = Schema.decodeUnknownSync(ServerSettings);
const encodeProviderInstanceEnvironment = Schema.encodeSync(ProviderInstanceEnvironment);
const decodeProviderInstanceEnvironment = Schema.decodeSync(ProviderInstanceEnvironment);
// The environment variable shape builds released before secret references decode.
const decodeStringOnlyEnvironment = Schema.decodeUnknownSync(
  Schema.Array(
    Schema.Struct({ name: Schema.String, value: Schema.String, sensitive: Schema.Boolean }),
  ),
);
const decodeServerSettingsPatch = Schema.decodeUnknownSync(ServerSettingsPatch);
const encodeServerSettings = Schema.encodeSync(ServerSettings);
const encodeServerSettingsPatch = Schema.encodeSync(ServerSettingsPatch);
const decodeClaudeSettings = Schema.decodeUnknownSync(ClaudeSettings);

describe("Slack integration settings", () => {
  it("preserves existing Slack behavior unless explicitly disabled", () => {
    expect(decodeServerSettings({}).enableSlackIntegration).toBe(true);
  });

  it.each([false, true])("persists an explicit %s preference", (enabled) => {
    const preference = { enableSlackIntegration: enabled };
    expect(decodeServerSettingsPatch(preference)).toEqual(preference);
    expect(encodeServerSettings(decodeServerSettings(preference))).toMatchObject(preference);
  });
});

describe("Notion integration settings", () => {
  it("preserves existing Notion behavior unless explicitly disabled", () => {
    expect(decodeServerSettings({}).enableNotionIntegration).toBe(true);
  });

  it.each([false, true])("persists an explicit %s preference", (enabled) => {
    const preference = { enableNotionIntegration: enabled };
    expect(decodeServerSettingsPatch(preference)).toEqual(preference);
    expect(encodeServerSettings(decodeServerSettings(preference))).toMatchObject(preference);
  });
});

describe("ServerSettings response streaming", () => {
  it("defaults to paragraph buffering", () => {
    expect(decodeServerSettings({}).responseStreamingMode).toBe("paragraph");
  });

  it.each(["turn", "paragraph"])(
    "round-trips %s as an environment setting and project override",
    (responseStreamingMode) => {
      const input = {
        responseStreamingMode,
        projectSettingsOverrides: { project: { responseStreamingMode } },
      };
      expect(encodeServerSettings(decodeServerSettings(input))).toMatchObject(input);
      expect(decodeServerSettingsPatch(input)).toEqual(input);
    },
  );

  it.each(["token", "unsupported"])("rejects %s in settings snapshots and writes", (mode) => {
    for (const input of [
      { responseStreamingMode: mode },
      { projectSettingsOverrides: { project: { responseStreamingMode: mode } } },
    ]) {
      expect(() => decodeServerSettings(input)).toThrow();
      expect(() => decodeServerSettingsPatch(input)).toThrow();
    }
  });
});

describe("storage cleanup settings", () => {
  it("keeps cleanup disabled for existing installations", () => {
    expect(decodeServerSettings({}).worktreeCleanup).toBeNull();
    expect(decodeServerSettings({}).storageCleanup).toEqual({
      worktreeAfterDays: null,
      worktreeSettledAfterDays: null,
      worktreeOnMerge: false,
      worktreeOnDelete: false,
      worktreeUnchanged: false,
      worktreeKeepWhen: "uncommitted-changes",
      browserArtifactsAfterDays: null,
      logsAfterDays: null,
      worktreeCleanupIgnoredNames: [],
    });
  });

  it("accepts extra ignored names and rejects globs, paths, and lists that are too long", () => {
    expect(
      decodeServerSettingsPatch({
        storageCleanup: { worktreeCleanupIgnoredNames: ["target", "dist"] },
      }),
    ).toEqual({ storageCleanup: { worktreeCleanupIgnoredNames: ["target", "dist"] } });
    expect(parseWorktreeCleanupIgnoredNames("target\n\ndist\ntarget\n")).toEqual([
      "target",
      "dist",
    ]);
    expect(parseWorktreeCleanupIgnoredNames("")).toEqual([]);
    for (const name of ["*", "a/b", "a\\b", ".", "..", "has space"]) {
      expect(() =>
        decodeServerSettingsPatch({ storageCleanup: { worktreeCleanupIgnoredNames: [name] } }),
      ).toThrow();
      expect(parseWorktreeCleanupIgnoredNames(name)).toBeNull();
    }
    expect(() =>
      decodeServerSettingsPatch({ storageCleanup: { worktreeCleanupIgnoredNames: [""] } }),
    ).toThrow();
    expect(
      parseWorktreeCleanupIgnoredNames(
        Array.from(
          { length: WORKTREE_CLEANUP_IGNORED_NAME_MAX_COUNT + 1 },
          (_, index) => `name-${index}`,
        ).join("\n"),
      ),
    ).toBeNull();
  });

  it("decodes older custom rules with the default local-file policy", () => {
    const settings = decodeServerSettings({
      worktreeCleanup: {
        mode: "custom",
        rules: {
          worktreeAfterDays: 8,
          worktreeOnMerge: false,
          worktreeOnDelete: false,
          worktreeUnchanged: false,
        },
      },
    });
    expect(settings.worktreeCleanup).toMatchObject({
      rules: { worktreeKeepWhen: "uncommitted-changes" },
    });
    expect(
      decodeServerSettingsPatch({ storageCleanup: { worktreeKeepWhen: "tracked-changes" } }),
    ).toEqual({ storageCleanup: { worktreeKeepWhen: "tracked-changes" } });
    expect(() =>
      decodeServerSettingsPatch({ storageCleanup: { worktreeKeepWhen: "unknown" } }),
    ).toThrow();
  });

  it.each([0, -1, 1.5, 3651])("rejects invalid retention %s", (days) => {
    expect(() =>
      decodeServerSettingsPatch({ storageCleanup: { browserArtifactsAfterDays: days } }),
    ).toThrow();
  });

  it.each([-1, 1.5, 3651])("rejects invalid settled retention %s", (days) => {
    expect(() =>
      decodeServerSettingsPatch({ storageCleanup: { worktreeSettledAfterDays: days } }),
    ).toThrow();
  });
});

describe("subagent tool call steps", () => {
  it("shows step dividers until the device hides them", () => {
    expect(decodeClientSettings({}).showSubagentToolCallSteps).toBe(true);
    for (const showSubagentToolCallSteps of [true, false]) {
      const preference = { showSubagentToolCallSteps };
      expect(encodeClientSettings(decodeClientSettings(preference))).toMatchObject(preference);
    }
    expect(() => decodeClientSettings({ showSubagentToolCallSteps: "yes" })).toThrow();
  });
});

describe("ClientSettings rich text composer", () => {
  it("keeps math opt-in and preserves its preference through persistence", () => {
    expect(decodeClientSettings({}).mathRenderingEnabled).toBe(false);
    for (const mathRenderingEnabled of [true, false]) {
      const preference = { mathRenderingEnabled };
      expect(encodeClientSettings(decodeClientSettings(preference))).toMatchObject(preference);
    }
    expect(() => decodeClientSettings({ mathRenderingEnabled: "yes" })).toThrow();
  });
  it("enables rich text for new and existing settings without a saved preference", () => {
    expect(decodeClientSettings({}).composerRichTextEnabled).toBe(true);
    expect(decodeClientSettings({ sendShortcut: "mod-enter" }).composerRichTextEnabled).toBe(true);
  });

  it("preserves an explicit opt-out through persistence", () => {
    const preference = { composerRichTextEnabled: false };
    expect(encodeClientSettings(decodeClientSettings(preference))).toMatchObject(preference);
  });
});

describe("ServerSettings default permissions", () => {
  it("keeps full access for settings saved before a default was configured", () => {
    expect(decodeServerSettings({}).defaultRuntimeMode).toBe("full-access");
    expect(DEFAULT_SERVER_SETTINGS.defaultRuntimeMode).toBe("full-access");
  });

  it.each(["approval-required", "auto-accept-edits", "auto", "full-access"])(
    "round-trips %s as an environment default and project override",
    (defaultRuntimeMode) => {
      const input = {
        defaultRuntimeMode,
        projectSettingsOverrides: { project: { defaultRuntimeMode } },
      };
      expect(encodeServerSettings(decodeServerSettings(input))).toMatchObject(input);
      expect(decodeServerSettingsPatch(input)).toEqual(input);
    },
  );

  it("rejects unsupported permission defaults", () => {
    expect(() => decodeServerSettings({ defaultRuntimeMode: "unsupported" })).toThrow();
    expect(() => decodeServerSettingsPatch({ defaultRuntimeMode: "unsupported" })).toThrow();
    expect(() =>
      decodeServerSettingsPatch({
        projectSettingsOverrides: { project: { defaultRuntimeMode: "unsupported" } },
      }),
    ).toThrow();
  });
});

describe("ServerSettings secret providers", () => {
  it("stores a provider environment secret reference in a layout older builds still decode", () => {
    const providerInstances = (secret: unknown) => ({
      codex: {
        driver: "codex",
        environment: [
          { name: "OPENAI_API_KEY", sensitive: true, value: "", secret },
          { name: "BASE_URL", value: "https://example.test" },
        ],
      },
    });
    const secret = { provider: "personal", reference: "op://Private/OpenAI/credential" };
    const environment = decodeServerSettings({ providerInstances: providerInstances(secret) })
      .providerInstances[ProviderInstanceId.make("codex")]?.environment;
    expect(environment).toEqual([
      { name: "OPENAI_API_KEY", value: secret, sensitive: true },
      { name: "BASE_URL", value: "https://example.test", sensitive: false },
    ]);

    const encoded = encodeProviderInstanceEnvironment(environment ?? []);
    expect(encoded).toEqual([
      { name: "OPENAI_API_KEY", value: "", sensitive: true, secret },
      { name: "BASE_URL", value: "https://example.test", sensitive: false },
    ]);
    expect(decodeProviderInstanceEnvironment(encoded)).toEqual(environment);
    expect(decodeStringOnlyEnvironment(encoded)).toEqual([
      { name: "OPENAI_API_KEY", value: "", sensitive: true },
      { name: "BASE_URL", value: "https://example.test", sensitive: false },
    ]);

    for (const invalid of [
      { provider: "My Vault", reference: "op://a/b/c" },
      { provider: "personal", reference: " " },
      { provider: "personal", reference: "op://Private/OpenAI\n/credential" },
      { provider: "personal", reference: "x".repeat(1025) },
    ]) {
      expect(() =>
        decodeServerSettings({ providerInstances: providerInstances(invalid) }),
      ).toThrow();
    }
  });
});

describe("custom model settings", () => {
  const capabilities = {
    optionDescriptors: [
      {
        id: "effort",
        label: "Reasoning",
        type: "select",
        options: [{ id: "high", label: "High", isDefault: true }],
      },
    ],
  };

  it("accepts legacy bare slugs alongside full entries", () => {
    const decoded = decodeClaudeSettings({
      customModels: ["bare-slug", { slug: "named", name: "Named", capabilities }],
    });
    expect(decoded.customModels).toEqual([
      "bare-slug",
      { slug: "named", name: "Named", capabilities },
    ]);
  });
});

describe("resolveIdleCompaction", () => {
  it("lets a Claude instance override the global default", () => {
    const settings = decodeServerSettings({
      idleCompaction: "off",
      providerInstances: {
        claude_work: { driver: "claudeAgent", config: { idleCompaction: "onReturn" } },
        claude_personal: { driver: "claudeAgent" },
      },
    });
    expect(resolveIdleCompaction(settings, ProviderInstanceId.make("claude_work"))).toBe(
      "onReturn",
    );
    expect(resolveIdleCompaction(settings, ProviderInstanceId.make("claude_personal"))).toBe("off");
    expect(resolveIdleCompaction(settings, ProviderInstanceId.make("claudeAgent"))).toBe("off");
  });

  it("keeps the legacy switch a boolean, as shipped clients decode it", () => {
    const encode = Schema.encodeSync(Schema.toCodecJson(ServerSettings));
    for (const mode of ["onReturn", "beforeCacheExpires", "off"] as const) {
      const encoded = encode(withIdleCompaction(DEFAULT_SERVER_SETTINGS, mode)) as {
        readonly compactIdleThreads: unknown;
        readonly idleCompaction: unknown;
      };
      expect(encoded.compactIdleThreads).toBe(mode === "beforeCacheExpires");
      expect(encoded.idleCompaction).toBe(mode);
    }
  });
});

describe("ClientSettings quit confirmation", () => {
  it.each([
    [true, "hold"],
    [false, "direct"],
  ] as const)("migrates the legacy %s value to %s", (legacyValue, mode) => {
    const settings = decodeClientSettings({ confirmQuit: legacyValue });

    expect(settings.confirmQuit).toBe(mode);
    expect(encodeClientSettings(settings).confirmQuit).toBe(mode);
  });
});

describe("provider enabled defaults", () => {
  it("keeps Muse disabled until a configured instance opts in", () => {
    const muse = ProviderDriverKind.make("muse");
    expect(resolveProviderInstanceEnabled({ driver: muse, config: {} })).toBe(false);
    expect(resolveProviderInstanceEnabled({ driver: muse, enabled: true, config: {} })).toBe(true);
    expect(
      resolveProviderInstanceEnabled({ driver: muse, enabled: true, config: { enabled: false } }),
    ).toBe(false);
  });

  it("enables only the stable bindings by default", () => {
    const enabledByDefault = (driver: string) =>
      resolveProviderInstanceEnabled({ driver: ProviderDriverKind.make(driver), config: {} });
    expect(enabledByDefault("codex")).toBe(true);
    expect(enabledByDefault("claudeAgent")).toBe(true);
    for (const driver of ["cursor", "grok", "muse", "pi", "opencode", "antigravity", "devin"]) {
      expect(enabledByDefault(driver)).toBe(false);
    }
    // Custom ACP instances exist only once added, so they start enabled.
    expect(enabledByDefault("customAcp")).toBe(true);
  });

  it("resolves instance enabled state with explicit false winning", () => {
    const cursor = ProviderDriverKind.make("cursor");
    const codex = ProviderDriverKind.make("codex");
    expect(resolveProviderInstanceEnabled({ driver: cursor, config: {} })).toBe(false);
    expect(resolveProviderInstanceEnabled({ driver: codex, config: {} })).toBe(true);
    expect(
      resolveProviderInstanceEnabled({ driver: ProviderDriverKind.make("ollama"), config: {} }),
    ).toBe(true);
    expect(resolveProviderInstanceEnabled({ driver: cursor, enabled: true, config: {} })).toBe(
      true,
    );
    expect(resolveProviderInstanceEnabled({ driver: codex, enabled: false, config: {} })).toBe(
      false,
    );
    expect(resolveProviderInstanceEnabled({ driver: cursor, config: { enabled: true } })).toBe(
      true,
    );
    expect(
      resolveProviderInstanceEnabled({ driver: cursor, enabled: true, config: { enabled: false } }),
    ).toBe(false);
    expect(
      resolveProviderInstanceEnabled({ driver: codex, enabled: false, config: { enabled: true } }),
    ).toBe(false);
  });

  it("allows enabling the Grok ACP driver explicitly", () => {
    expect(
      resolveProviderInstanceEnabled({
        driver: ProviderDriverKind.make("grok"),
        enabled: true,
        config: { enabled: true },
      }),
    ).toBe(true);
  });
});

describe("ServerSettings.sourceControlWritingStyle", () => {
  it.each([
    { legacy: "", mode: "repo_conventions", customInstructions: "" },
    {
      legacy: "  Prefer concise wording.\nKeep issue references.  ",
      mode: "custom",
      customInstructions: "Prefer concise wording.\nKeep issue references.",
    },
  ])("normalizes legacy writing style $legacy in snapshots only", ({ legacy, ...expected }) => {
    const style = { ...expected, followChangeRequestTemplates: true };
    for (const [input, normalized] of [
      [{ sourceControlWritingStyle: legacy }, { sourceControlWritingStyle: style }],
      [
        { projectSettingsOverrides: { project: { sourceControlWritingStyle: legacy } } },
        { projectSettingsOverrides: { project: { sourceControlWritingStyle: style } } },
      ],
    ] as const) {
      const settings = decodeServerSettings(input);
      expect(settings).toMatchObject(normalized);
      expect(encodeServerSettings(settings)).toMatchObject(normalized);
      expect(() => decodeServerSettingsPatch(input)).toThrow();
    }
  });
});

const decodeDeviceHostSettings = Schema.decodeSync(ServerSettings);

it("validates remote device hosts and rejects ambiguous host ids", () => {
  const host = { id: "mini", label: "Mac mini", target: "user@mini", port: 2222 };
  // Hosts saved before Expo hosts existed have no `kind`; they are SSH hosts.
  expect(decodeDeviceHostSettings({ deviceHosts: [host] }).deviceHosts).toEqual([
    { kind: "ssh", ...host },
  ]);
  expect(() => decodeDeviceHostSettings({ deviceHosts: [host, host] })).toThrow();
  expect(() => decodeDeviceHostSettings({ deviceHosts: [{ ...host, id: "local" }] })).toThrow();
  expect(() =>
    decodeDeviceHostSettings({ deviceHosts: [{ ...host, target: "-oProxyCommand=bad" }] }),
  ).toThrow();
  expect(() => decodeDeviceHostSettings({ deviceHosts: [{ ...host, port: 0 }] })).toThrow();
});

describe("branch naming settings", () => {
  it("defaults existing settings to the t3 static prefix", () => {
    expect(decodeServerSettings({})).toMatchObject({
      branchNamingMode: "static",
      branchNamePrefix: "t3",
      branchNameInstructions: "",
    });
  });
  it.each(["static", "semantic", "custom"])(
    "round-trips %s and project overrides",
    (branchNamingMode) => {
      const naming = {
        branchNamingMode,
        branchNamePrefix: "team/",
        branchNameInstructions: "Include the issue ID.",
      };
      const input = { ...naming, projectSettingsOverrides: { project: naming } };
      expect(encodeServerSettings(decodeServerSettings(input))).toMatchObject(input);
      expect(decodeServerSettingsPatch(input)).toEqual(input);
    },
  );
});

describe("ServerSettings.removeAgentCreditsOnMerge", () => {
  it("keeps agent credits by default and accepts opt-in patches", () => {
    expect(decodeServerSettings({}).removeAgentCreditsOnMerge).toBe(false);
    expect(
      decodeServerSettingsPatch({ removeAgentCreditsOnMerge: true }).removeAgentCreditsOnMerge,
    ).toBe(true);
    expect(
      decodeServerSettings({
        projectSettingsOverrides: { project: { removeAgentCreditsOnMerge: true } },
      }).projectSettingsOverrides["project" as ProjectId]?.removeAgentCreditsOnMerge,
    ).toBe(true);
  });
});

describe("ClientSettings sidebar thread views", () => {
  it("gives hidden threads detailed cards when upgrading existing settings", () => {
    expect(decodeClientSettings({}).sidebarThreadViews).toEqual({
      active: "card",
      pinned: "card",
      working: "card",
      grouped: "card",
      automations: "card",
      hidden: "card",
      snoozed: "slim",
      settled: "slim",
    });
  });

  it("round-trips independent category choices and defaults missing categories", () => {
    const decoded = decodeClientSettings({
      sidebarThreadViews: { hidden: "slim", settled: "card" },
    });
    expect(decoded.sidebarThreadViews.hidden).toBe("slim");
    expect(decoded.sidebarThreadViews.settled).toBe("card");
    expect(decoded.sidebarThreadViews.active).toBe("card");
    expect(
      decodeClientSettings({ sidebarThreadViews: decoded.sidebarThreadViews }).sidebarThreadViews,
    ).toEqual(decoded.sidebarThreadViews);
    expect(() => decodeClientSettings({ sidebarThreadViews: { hidden: "invalid" } })).toThrow();
  });
});

it("Slack mention trigger is off by default and requires both settings and orchestration grants", () => {
  expect(decodeServerSettings({}).slackMentionTrigger.enabled).toBe(false);
  expect(
    requiredScopesForServerSettingsPatch({
      slackMentionTrigger: DEFAULT_SERVER_SETTINGS.slackMentionTrigger,
    }),
  ).toEqual(["settings:write", "orchestration:operate"]);
});

describe("ServerSettings project overrides across versions", () => {
  it("sends back an override key from a newer server when an older client edits the entry", () => {
    const projectId = ProjectId.make("project-a");
    // As an older client reads a newer server's settings, with one key it does not know.
    const entry = decodeServerSettings({
      projectSettingsOverrides: {
        [projectId]: { defaultAutoPull: true, addedByNewerServer: { mode: "kept" } },
      },
    }).projectSettingsOverrides[projectId];

    const sent = encodeServerSettingsPatch({
      projectSettingsOverrides: { [projectId]: { ...entry, defaultAutoPull: false } },
    });

    expect(decodeServerSettingsPatch(sent).projectSettingsOverrides?.[projectId]).toEqual({
      defaultAutoPull: false,
      addedByNewerServer: { mode: "kept" },
    });
  });
});

describe("resolveReportedProviderEnabled", () => {
  const instanceId = ProviderInstanceId.make("grok");
  const projectId = ProjectId.make("project-a");
  const grok = { driver: ProviderDriverKind.make("grok"), enabled: true };
  const settings: ServerSettings = {
    ...DEFAULT_SERVER_SETTINGS,
    providerInstances: { [instanceId]: grok },
  };
  // Older servers omit `availability`.
  const live = {
    instanceId,
    driver: "grok",
    enabled: true,
    installed: true,
    auth: { status: "authenticated" },
  };

  it("honors enabled Grok ACP settings independently of install and auth status", () => {
    expect(resolveReportedProviderEnabled(settings, null, live)).toBe(true);
    expect(
      resolveReportedProviderEnabled(settings, null, { ...live, auth: { status: "unknown" } }),
    ).toBe(true);
    expect(
      resolveReportedProviderEnabled(settings, null, {
        ...live,
        auth: { status: "unauthenticated" },
      }),
    ).toBe(true);
    expect(
      resolveReportedProviderEnabled(settings, null, {
        ...live,
        installed: false,
        availability: "unavailable",
      }),
    ).toBe(true);
  });

  it("still honors every off switch for a live legacy Grok", () => {
    const off = (instance: ServerSettings["providerInstances"][ProviderInstanceId]) =>
      resolveReportedProviderEnabled(
        { ...settings, providerInstances: { [instanceId]: instance } },
        null,
        live,
      );
    expect(off({ ...grok, enabled: false })).toBe(false);
    expect(off({ driver: grok.driver, config: { enabled: false } })).toBe(false);
    expect(
      resolveReportedProviderEnabled(
        {
          ...settings,
          projectSettingsOverrides: {
            [projectId]: { providerInstances: { [instanceId]: { enabled: false } } },
          },
        },
        projectId,
        live,
      ),
    ).toBe(false);
  });
});

describe("resolveProjectProviderInstanceEnabled", () => {
  const projectId = "project-a" as ProjectId;
  const instanceId = ProviderInstanceId.make("codex_work");

  it("lets a project disable an instance the machine enabled", () => {
    const settings: ServerSettings = {
      ...DEFAULT_SERVER_SETTINGS,
      providerInstances: {
        [instanceId]: { driver: ProviderDriverKind.make("codex"), enabled: true },
      },
      projectSettingsOverrides: {
        [projectId]: { providerInstances: { [instanceId]: { enabled: false } } },
      },
    };
    expect(resolveProjectProviderInstanceEnabled(settings, projectId, instanceId)).toBe(false);
  });
});

describe("requiredScopesForProjectMutation", () => {
  it("adds the settings scope only when a mutation carries scripts", () => {
    const projectId = "project-1" as ProjectId;
    const commandId = "command-1" as CommandId;
    expect(
      requiredScopesForProjectMutation({ type: "project.update", commandId, projectId }),
    ).toEqual(["orchestration:operate"]);
    expect(
      requiredScopesForProjectMutation({
        type: "project.update",
        commandId,
        projectId,
        scripts: [],
      }),
    ).toEqual(["orchestration:operate", "settings:write"]);
  });
});

describe("server model preferences", () => {
  it("distinguishes unmigrated lists from deliberately cleared lists", () => {
    expect(decodeServerSettings({})).toMatchObject({
      favorites: null,
      providerModelPreferences: null,
    });
    const input = { favorites: [], providerModelPreferences: {} };
    expect(encodeServerSettings(decodeServerSettings(input))).toMatchObject(input);
    expect(decodeServerSettingsPatch(input)).toEqual(input);
  });
});

it.each(["chatgpt", "openai"])(
  "disables retired %s read aloud without resetting other preferences",
  (provider) => {
    const settings = decodeClientSettings({
      speechCorrectionWord: "correct",
      readAloud: {
        ...DEFAULT_READ_ALOUD_SETTINGS,
        provider,
        speed: 1.25,
        backgroundPlayback: false,
      },
    });
    expect(settings.readAloud).toEqual({
      ...DEFAULT_READ_ALOUD_SETTINGS,
      provider: "off",
      speed: 1.25,
      backgroundPlayback: false,
    });
    expect(settings.speechCorrectionWord).toBe("correct");
  },
);

describe("quick message appearance settings", () => {
  it("preserves app appearance for existing installs and round-trips independent preferences", () => {
    expect(decodeClientSettings({})).toMatchObject({
      quickMessageThemeSource: "app",
      quickMessageAppearance: "app",
      quickMessageExtraContrast: 40,
    });
    const patch = {
      quickMessageThemeSource: "theme",
      quickMessageTheme: "grove",
      quickMessageAppearance: "dark",
      quickMessageExtraContrast: 65,
    };
    expect(decodeClientSettings(encodeClientSettings(decodeClientSettings(patch)))).toMatchObject(
      patch,
    );
  });
  it.each([-1, 101, 2.5])("rejects invalid extra contrast %s", (quickMessageExtraContrast) => {
    expect(() => decodeClientSettings({ quickMessageExtraContrast })).toThrow();
  });
});
