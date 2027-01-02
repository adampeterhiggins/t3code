import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import type { ServerSettings } from "@t3tools/contracts/settings";
import type {
  SettingRisk,
  SettingsSyncChange,
  SettingsSyncException,
  SettingsSyncHeldReason,
  SettingsSyncMachineState,
  SettingsSyncOverview,
  SettingsSyncPreview,
  SettingsSyncUpdateInput,
} from "@t3tools/contracts/settingsSync";
import { settingSyncKind, settingSyncs } from "@t3tools/shared/settingsSync";
import { mSource, msg, type M, type Msg } from "gt-i18n";

/** What web and mobile show of settings sync. */

type Text = string | Msg;

/** As the setting's own row calls it. A test fails when one that syncs has none. */
export const SYNCED_SETTING_NAMES: Readonly<Partial<Record<keyof ServerSettings, Text>>> = {
  favorites: msg("Favorite models"),
  providerModelPreferences: msg("Model lists"),
  worktreeCleanup: msg("Worktree cleanup"),
  storageCleanup: msg("Storage cleanup"),
  fastWorktreeCheckout: msg("Fast worktree checkout"),
  deleteOldToolCalls: msg("Delete old tool calls"),
  responseStreamingMode: msg("Response streaming"),
  agentFeedback: msg("Agent feedback"),
  enableProviderUpdateChecks: msg("Provider update checks"),
  terminalActivatePythonEnvironment: msg("Activate Python environment in terminals"),
  enableSlackIntegration: "Slack",
  enableDiscordIntegration: "Discord",
  enableNotionIntegration: "Notion",
  enableGoogleIntegration: "Google",
  enableGranolaIntegration: "Granola",
  autoUpdateProviders: msg("Automatically update provider CLIs"),
  continueThreadsAfterServerUpdate: msg("Continue threads after restarts"),
  keepAwakeWhileAgentsWork: msg("Keep awake while agents work"),
  holdPhoneAlertsAtComputer: msg("Hold phone alerts at the computer"),
  enableAgentBrowserAccess: msg("Agent browser access"),
  speechModelUnloadTimeout: msg("Transcription model unloading"),
  speechProjectCustomWords: msg("Shared dictionary"),
  speechPostProcessingModelSelection: msg("Cleanup model"),
  defaultAutoPull: msg("Automatically pull"),
  defaultProjectScripts: msg("Actions"),
  defaultModelSelection: msg("Default model"),
  fallbackModelSelection: msg("Fallback model"),
  defaultRuntimeMode: msg("Permissions"),
  enableAgentDeviceAccess: msg("Agents can use devices"),
  enableDeviceSupport: msg("Use devices"),
  sidebarAutoSettleAfterDays: msg("Auto-settle inactive threads"),
  idleCompaction: msg("Compact idle threads"),
  snoozeLimitedThreads: msg("Snooze until limits reset"),
  stopAtSubscriptionLimit: msg("Stop at subscription limit"),
  autoResumeLimitedThreads: msg("Resume after usage limits"),
  snoozePresets: msg("Snooze options"),
  hiddenThreadTags: msg("Hidden tags"),
  hideTaggedThreads: msg("Hide tagged threads"),
  threadGroupsEnabled: msg("Thread groups"),
  captainsEnabled: "T3 Captains",
  workflowsEnabled: msg("Workflows"),
  workflowSkippedRunsKept: msg("Skipped workflow runs kept"),
  promptSuggestionsEnabled: msg("Suggest next prompt"),
  backgroundCompactionEnabled: msg("Background compaction"),
  disabledAgentMcpServers: msg("MCP servers turned off for agents"),
  sidebarAutoSettleKeepPullRequests: msg("Keep threads with a PR"),
  sidebarAutoSettleOnMerge: msg("Auto-settle merged threads"),
  automationsShowSettled: msg("Settled threads in Automations"),
  threadGroups: msg("Thread group"),
  organisations: msg("Organisation"),
  defaultThreadGroup: msg("Group for new threads"),
  backgroundActivity: msg("Background activity"),
  syncedTheme: msg("Theme"),
  defaultThreadEnvMode: msg("New threads"),
  newWorktreesStartFromOrigin: msg("Start from remote"),
  worktreeSubmodules: msg("Submodules"),
  contextRepositoryOwners: msg("Repository owners"),
  contextRepositoryDirectory: msg("Repository folder"),
  ghqCloneLayout: msg("Clone into host folders"),
  textGenerationModelSelection: msg("Text generation model"),
  threadTitleInstructions: msg("Thread title instructions"),
  branchNamingMode: msg("Worktree branch naming"),
  branchNamePrefix: msg("Branch prefix"),
  branchNameInstructions: msg("Branch naming instructions"),
  removeAgentCreditsOnMerge: msg("Remove agent credits when merging"),
  sourceControlWritingStyle: msg("Commit and pull request writing"),
  sourceControlWriterModelSelection: msg("Source control writer model"),
  worktreeCleanupModelSelection: msg("Model for suggestions"),
  reviewGuidesEnabled: msg("Review guides (beta)"),
  reviewGuideModelSelection: msg("Review guide model"),
  reviewGuideInstructions: msg("Review guide instructions"),
  pullRequestMergeMethod: msg("Default merge method"),
  offeredSourceControlProviders: msg("Offered source control provider"),
  usageHistoryRetentionDays: msg("Usage history"),
  usagePriceOverrides: msg("Model price"),
  usageModelAliases: msg("Model alias"),
  usageModelFilter: msg("Models shown in usage"),
  disabledSkills: msg("Skills turned off"),
};

export const syncedSettingName = (
  { setting, entry = null }: { readonly setting: string; readonly entry?: string | null },
  m: M = mSource,
): string => {
  const name = m(SYNCED_SETTING_NAMES[setting as keyof ServerSettings] ?? setting);
  return entry === null ? name : `${name} · ${entry}`;
};

const MACHINE_STATES: Readonly<Record<SettingsSyncMachineState, Text>> = {
  synced: msg("Up to date"),
  waiting: msg("Getting changes"),
  offline: msg("Offline. Gets the changes when it is back."),
  not_added: msg("Not added yet"),
  no_link: msg("Not linked, so nothing can reach it from here"),
  limited: msg("Its link has less than full access"),
  expired: msg("Its link has expired"),
  old: msg("Update T3 Code there first"),
  unreadable: msg("Its settings file cannot be read"),
  other_sync: msg("Already syncs with other machines. Add this one from there."),
  lost_track: msg("Lost what it kept about settings sync. Turn sync on again."),
};

const syncStateText = (state: SettingsSyncMachineState, m: M = mSource): string =>
  m(MACHINE_STATES[state]);

const HELD: Readonly<Record<SettingsSyncHeldReason, Text>> = {
  untrusted: msg("Kept its own: this would loosen it, and the change came without full access"),
  provider: msg("Waits for a provider this machine does not have"),
  version: msg("Its T3 Code is too old for this one"),
  managed: msg("Set by an administrator there"),
  failed: msg("Could not be saved there"),
};
export const syncHeldText = (reason: string, m: M = mSource): string =>
  m(HELD[reason as SettingsSyncHeldReason] ?? HELD.failed);

const RISKS: Readonly<Record<SettingRisk, Text>> = {
  agent_permissions: msg("Agents can do more without asking"),
  agent_tools: msg("Agents can use something new"),
  runs_commands: msg("Runs commands by itself"),
  deletes_worktrees: msg("Deletes worktrees by itself"),
  deletes_files: msg("Deletes older files"),
  deletes_history: msg("Deletes older history"),
  spending: msg("Can cost extra"),
  starts_agents: msg("Starts agents from what others write"),
  sends_data: msg("Sends more about how you use T3 Code"),
  remote_access: msg("Opens the machine to others"),
};
export const syncRiskText = (risk: string, m: M = mSource): string =>
  m(RISKS[risk as SettingRisk] ?? risk);

export interface SyncMachineRow {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly here: boolean;
  readonly member: boolean;
  /** "attention" when the user may want to act. An offline machine only takes time. */
  readonly tone: "fine" | "attention" | "quiet";
  readonly status: string;
}

/** The machines, with what each waits for. */
export const syncMachineRows = (
  overview: SettingsSyncOverview,
  m: M = mSource,
): ReadonlyArray<SyncMachineRow> =>
  overview.machines.map(({ environmentId, label, here, state, held, unsent }) => {
    const member = overview.on && state !== "not_added";
    const kept = held.length + unsent.length;
    return {
      environmentId,
      label,
      here,
      member,
      tone:
        state === "offline" || (state === "not_added" && kept === 0)
          ? "quiet"
          : kept > 0 || (state !== "synced" && state !== "waiting")
            ? "attention"
            : member
              ? "fine"
              : "quiet",
      status:
        overview.on && state === "synced" && kept > 0
          ? m(msg("Some settings are not synced"))
          : here && overview.on && state === "synced"
            ? m(msg("This machine"))
            : !overview.on && ["not_added", "synced", "waiting"].includes(state)
              ? m(msg("Ready"))
              : syncStateText(state, m),
    };
  });

/** Settings a machine keeps apart from the others without the user having said so. */
export const syncProblems = (overview: SettingsSyncOverview, m: M = mSource) =>
  overview.machines.flatMap(({ environmentId, label, here, held, unsent }) => [
    ...unsent.map((setting) => ({
      key: `${environmentId}:unsent:${setting}`,
      setting,
      name: syncedSettingName({ setting }, m),
      machine: label,
      reason: m(msg("Changed outside T3 Code, so it stays there until you share it")),
      /** Only the machine it was changed on can share it. */
      shareable: here,
    })),
    ...held.map(({ setting, reason }) => ({
      key: `${environmentId}:held:${setting}`,
      setting,
      name: syncedSettingName({ setting }, m),
      machine: label,
      reason: syncHeldText(reason, m),
      shareable: false,
    })),
  ]);

/** Every exception, one line for each setting. */
export const syncExceptions = (overview: SettingsSyncOverview, m: M = mSource) => {
  const bySetting = new Map<string, Array<SettingsSyncOverview["exceptions"][number]>>();
  for (const one of overview.exceptions) {
    bySetting.set(one.setting, [...(bySetting.get(one.setting) ?? []), one]);
  }
  return [...bySetting]
    .map(([setting, exceptions]) => ({
      setting,
      name: syncedSettingName({ setting }, m),
      everyMachine: exceptions.some(({ environmentId }) => environmentId === null),
      machines: exceptions.flatMap(({ environmentId }) =>
        environmentId === null
          ? []
          : [
              overview.machines.find((machine) => machine.environmentId === environmentId)?.label ??
                environmentId,
            ],
      ),
      /** Ends them all. */
      undo: exceptions.map(({ environmentId }): SettingsSyncUpdateInput => ({
        type: "except",
        setting,
        environmentId,
        excepted: false,
      })),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
};

/** What the user picks before sync is turned on, or before machines join it. */
export interface SyncChoice {
  readonly startFrom: EnvironmentId;
  readonly machines: ReadonlyArray<EnvironmentId>;
  readonly exceptions: ReadonlyArray<SettingsSyncException>;
}

export const syncChoiceFrom = (choice: SyncChoice, startFrom: EnvironmentId): SyncChoice => ({
  startFrom,
  machines: choice.machines.includes(startFrom) ? choice.machines : [...choice.machines, startFrom],
  // They named machines that would change, and now others do.
  exceptions: [],
});

export const syncChoiceWith = (
  choice: SyncChoice,
  machine: EnvironmentId,
  included: boolean,
): SyncChoice => ({
  ...choice,
  machines: [...choice.machines.filter((one) => one !== machine), ...(included ? [machine] : [])],
});

export const syncChoiceExcept = (
  choice: SyncChoice,
  setting: string,
  machine: EnvironmentId,
  excepted: boolean,
): SyncChoice => ({
  ...choice,
  exceptions: [
    ...choice.exceptions.filter((one) => one.setting !== setting || one.environmentId !== machine),
    ...(excepted ? [{ setting, environmentId: machine }] : []),
  ],
});

/** Each machine the choice is about, with what changes there. */
export const syncPreviewRows = (
  overview: SettingsSyncOverview,
  adding: ReadonlyArray<EnvironmentId>,
  choice: SyncChoice,
  preview: SettingsSyncPreview,
  m: M = mSource,
) =>
  syncMachineRows(overview, m).flatMap(({ environmentId, label, here, member }) => {
    const planned = preview.machines.find((one) => one.environmentId === environmentId);
    const asked = here || adding.includes(environmentId);
    if (environmentId === preview.startFrom || (!asked && !planned?.changes.length)) return [];
    const included = member || here || choice.machines.includes(environmentId);
    return [
      {
        environmentId,
        label,
        included,
        /** False for a machine that always takes part. */
        optional: !member && !here,
        note: !included
          ? m(msg("Left out"))
          : planned === undefined
            ? null
            : planned.problem !== null
              ? syncStateText(planned.problem, m)
              : planned.changes.length === 0
                ? m(msg("Nothing changes"))
                : null,
        changes: included ? (planned?.changes ?? []) : [],
        kept: included
          ? choice.exceptions.filter((one) => one.environmentId === environmentId)
          : [],
      },
    ];
  });

/** Every setting that syncs, by name, for a client whose own settings pages show only some. */
export const syncedSettingViews = (
  overview: SettingsSyncOverview,
  m: M = mSource,
): ReadonlyArray<SettingSyncView & { readonly name: string }> =>
  Object.keys(SYNCED_SETTING_NAMES)
    .flatMap((setting) => {
      const view = settingSyncView(overview, setting, m);
      return view === undefined || view === "never"
        ? []
        : [{ ...view, name: syncedSettingName(view, m) }];
    })
    .sort((a, b) => a.name.localeCompare(b.name));

export interface SettingSyncView {
  readonly setting: string;
  /** Every machine keeps its own. */
  readonly off: boolean;
  /** This one is kept apart, or waits for something. */
  readonly state: "synced" | "kept" | "attention";
  readonly summary: string;
  /** Changed outside T3 Code on the machine asked, so the user has to share it. */
  readonly shareable: boolean;
  readonly machines: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly label: string;
    readonly follows: boolean;
    /** Null when it has the same value. */
    readonly note: string | null;
  }>;
}

/**
 * How one setting stands. Undefined while sync is off, "never" for one that belongs to each
 * machine.
 */
export const settingSyncView = (
  overview: SettingsSyncOverview | null | undefined,
  setting: string,
  m: M = mSource,
): SettingSyncView | "never" | undefined => {
  if (!overview?.on) return undefined;
  // One that follows another says nothing of its own.
  if (settingSyncKind(setting) === "mirror") return undefined;
  if (!settingSyncs(setting)) return "never";
  const keeps = overview.exceptions.filter((one) => one.setting === setting);
  const off = keeps.some(({ environmentId }) => environmentId === null);
  const machines = overview.machines
    .filter(({ state }) => state !== "not_added")
    .map(({ environmentId, label, state, waiting, held, unsent }) => {
      const follows = !keeps.some((one) => one.environmentId === environmentId);
      const kept = held.find((one) => one.setting === setting);
      const unshared = unsent.includes(setting);
      return {
        environmentId,
        label,
        follows,
        problem: follows && (kept !== undefined || unshared),
        note: !follows
          ? m(msg("Keeps its own value"))
          : unshared
            ? m(msg("Changed outside T3 Code, so it stays there until you share it"))
            : kept !== undefined
              ? syncHeldText(kept.reason, m)
              : waiting.includes(setting)
                ? m(MACHINE_STATES[state === "synced" ? "waiting" : state])
                : null,
      };
    });
  const problem = !off && machines.some((machine) => machine.problem);
  const kept = off || machines.some(({ follows }) => !follows);
  return {
    setting,
    off,
    state: problem ? "attention" : kept ? "kept" : "synced",
    summary: off
      ? m(msg("Not synced"))
      : problem
        ? m(msg("Not the same on every machine yet"))
        : kept
          ? m(msg("Synced, except on some machines"))
          : m(msg("Synced")),
    shareable:
      !off && overview.machines.some(({ here, unsent }) => here && unsent.includes(setting)),
    machines,
  };
};

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** `logsAfterDays` as "Logs after days". */
const words = (key: string) => {
  const spaced = key.replace(/[A-Z]/g, (letter) => ` ${letter.toLowerCase()}`);
  return `${spaced.charAt(0).toUpperCase()}${spaced.slice(1)}`;
};

const MAX_LENGTH = 80;

/** Values a menu shows under another name. */
const RUNTIME_MODES: Readonly<Record<RuntimeMode, Text>> = {
  "approval-required": msg({ context: "permission mode, agent asks before acting" })`Supervised`,
  "auto-accept-edits": msg("Auto-accept edits"),
  auto: msg({ context: "permission mode, provider approves routine actions" })`Auto`,
  "full-access": msg("Full access"),
};

const valueText = (value: unknown, m: M, length = MAX_LENGTH): string => {
  if (value === undefined) return m(msg({ context: "built-in default value" })`Default`);
  if (value === null) return m(msg("Not set"));
  if (typeof value === "boolean") {
    return value
      ? m(msg({ context: "setting value" })`On`)
      : m(msg({ context: "setting value" })`Off`);
  }
  if (isRecord(value) && typeof value.model === "string") return value.model;
  const text =
    typeof value === "string"
      ? value === ""
        ? m(msg("Empty"))
        : value
      : typeof value === "number"
        ? String(value)
        : JSON.stringify(value);
  return text.length <= length ? text : `${text.slice(0, length)}…`;
};

/** What changes, in parts where the setting holds several choices. */
export const syncChangeLines = (
  {
    setting,
    before,
    after,
    risk,
  }: Pick<SettingsSyncChange, "setting" | "before" | "after" | "risk">,
  m: M = mSource,
): ReadonlyArray<{
  readonly part: string | null;
  readonly before: string;
  readonly after: string;
}> => {
  // What can do harm is shown whole: the rest of it would be agreed to unseen.
  const length = risk === null ? MAX_LENGTH : Infinity;
  const text = (value: unknown) =>
    setting === "defaultRuntimeMode" && typeof value === "string" && value in RUNTIME_MODES
      ? m(RUNTIME_MODES[value as RuntimeMode])
      : valueText(value, m, length);
  const whole = [{ part: null, before: text(before), after: text(after) }];
  const plain = (value: unknown) => value === undefined || isRecord(value);
  if (!plain(before) || !plain(after) || (before === undefined && after === undefined))
    return whole;
  const old = (before ?? {}) as Readonly<Record<string, unknown>>;
  const next = (after ?? {}) as Readonly<Record<string, unknown>>;
  if (typeof old.model === "string" || typeof next.model === "string") return whole;
  return [...new Set([...Object.keys(old), ...Object.keys(next)])]
    .filter((key) => JSON.stringify(old[key]) !== JSON.stringify(next[key]))
    .map((key) => ({
      part: words(key),
      before: valueText(old[key], m, length),
      after: valueText(next[key], m, length),
    }));
};

/** The same as lines of text, with why it waits and what it lets happen. */
export const syncChangeText = (change: SettingsSyncChange, m: M = mSource): string =>
  [
    ...syncChangeLines(change, m).map(
      ({ part, before, after }) => `${part === null ? "" : `${part}: `}${before} → ${after}`,
    ),
    ...(change.held === null ? [] : [syncHeldText(change.held, m)]),
    ...(change.risk === null ? [] : [syncRiskText(change.risk, m)]),
  ].join("\n");
