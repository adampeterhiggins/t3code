import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { canonicalJsonDigest } from "@t3tools/contracts/canonicalDigest";
import { isRuntimeModeAbove, type RuntimeMode } from "@t3tools/contracts/providerPolicy";
import {
  ENCODED_DEFAULT_SERVER_SETTINGS,
  SPARSE_NESTED_SETTINGS_KEYS,
  withIdleCompaction,
  type ServerSettings,
} from "@t3tools/contracts/settings";
import {
  EVERY_MACHINE,
  type SettingRisk,
  type SettingsSyncDoc,
  type SettingsSyncMachine,
  type SettingsSyncOverview,
  type SettingsSyncStamp,
} from "@t3tools/contracts/settingsSync";

import { resolveBackgroundActivitySettings } from "./backgroundActivitySettings.ts";

export type SettingSyncKind =
  /** One value for every machine. */
  | "syncs"
  /** A record of named things, each synced alone, so machines can add different ones while apart. */
  | "entries"
  /** Derived from another setting on every write. */
  | "mirror"
  /** Names a path, device, app or server of this machine, or how others reach it. */
  | "machine"
  /** Can hold a credential, or a command line with one. */
  | "secret"
  /** Keyed by project ids, which differ between machines. */
  | "project"
  /** What this machine has done or shown, not a choice. */
  | "state";

/** Every server setting, so a new one does not compile until someone decides. */
export const SERVER_SETTING_SYNC: Readonly<Record<keyof ServerSettings, SettingSyncKind>> = {
  customEditors: "machine",
  fileOpenDefault: "machine",
  fileOpenRules: "machine",
  workspaceOpenDefault: "machine",
  favorites: "syncs",
  providerModelPreferences: "syncs",
  worktreeCleanup: "syncs",
  storageCleanup: "syncs",
  worktreesDirectory: "machine",
  fastWorktreeCheckout: "syncs",
  deleteOldToolCalls: "syncs",
  previousWorktreesDirectories: "machine",
  responseStreamingMode: "syncs",
  agentFeedback: "syncs",
  // Consent, given on each machine.
  telemetryTier: "machine",
  telemetryTierUpdatedAt: "state",
  enableProviderUpdateChecks: "syncs",
  terminalActivatePythonEnvironment: "syncs",
  pythonInterpreterPath: "machine",
  enableSlackIntegration: "syncs",
  // A trigger on two machines starts the same work twice.
  slackMentionTrigger: "machine",
  enableDiscordIntegration: "syncs",
  discordMentionTrigger: "machine",
  enableNotionIntegration: "syncs",
  enableGoogleIntegration: "syncs",
  enableGranolaIntegration: "syncs",
  linearAssignmentTriggers: "machine",
  autoUpdateProviders: "syncs",
  continueThreadsAfterServerUpdate: "syncs",
  keepAwakeWhileAgentsWork: "syncs",
  holdPhoneAlertsAtComputer: "syncs",
  requireConnectDeviceApproval: "machine",
  enableAgentBrowserAccess: "syncs",
  enablePreviewTunnel: "machine",
  cloudSpeechCredentials: "secret",
  // A downloaded model and the hardware that runs it.
  speechModelId: "machine",
  speechAcceleration: "machine",
  speechModelUnloadTimeout: "syncs",
  speechProjectCustomWords: "syncs",
  speechPostProcessingModelSelection: "syncs",
  projectAgentBrowserAccessOverrides: "project",
  defaultAutoPull: "syncs",
  defaultProjectScripts: "syncs",
  projectScriptOverrides: "project",
  projectAutoPullOverrides: "project",
  defaultModelSelection: "syncs",
  fallbackModelSelection: "syncs",
  defaultRuntimeMode: "syncs",
  projectSettingsOverrides: "project",
  projectSettingsFolded: "state",
  providerDisplayNamesMigrated: "state",
  enableAgentDeviceAccess: "syncs",
  enableDeviceSupport: "syncs",
  deviceOnboardingCompleted: "state",
  githubStarPromptDismissed: "state",
  deviceHosts: "machine",
  easDeviceHosts: "machine",
  simlockDeviceHosts: "machine",
  sidebarAutoSettleAfterDays: "syncs",
  compactIdleThreads: "mirror",
  idleCompaction: "syncs",
  snoozeLimitedThreads: "syncs",
  stopAtSubscriptionLimit: "syncs",
  autoResumeLimitedThreads: "syncs",
  snoozePresets: "syncs",
  hiddenThreadTags: "syncs",
  hideTaggedThreads: "syncs",
  guestSharingEnabled: "machine",
  threadGroupsEnabled: "syncs",
  captainsEnabled: "syncs",
  workflowsEnabled: "syncs",
  workflowSkippedRunsKept: "syncs",
  promptSuggestionsEnabled: "syncs",
  backgroundCompactionEnabled: "syncs",
  // Names from `mcpServers`, which stays.
  eagerMcpServers: "machine",
  dismissedMcpSignIns: "state",
  disabledAgentMcpServers: "syncs",
  sidebarAutoSettleKeepPullRequests: "syncs",
  sidebarAutoSettleOnMerge: "syncs",
  automationsShowSettled: "syncs",
  threadGroups: "entries",
  organisations: "entries",
  defaultThreadGroup: "syncs",
  threadBackups: "machine",
  backgroundActivity: "syncs",
  automaticGitFetchInterval: "mirror",
  providerHealthRefreshInterval: "mirror",
  backgroundActivityProfile: "mirror",
  // What a machine looks like to a browser that has not chosen; `syncedTheme` is the choice.
  defaultTheme: "machine",
  defaultThemeSetAt: "state",
  syncedTheme: "syncs",
  defaultAppearance: "machine",
  defaultAppearanceSetAt: "state",
  defaultSidebarRowLayout: "machine",
  defaultSidebarRowLayoutSetAt: "state",
  environmentIcon: "machine",
  environmentName: "machine",
  defaultThreadEnvMode: "syncs",
  newWorktreesStartFromOrigin: "syncs",
  worktreeSubmodules: "syncs",
  addProjectBaseDirectory: "machine",
  contextRepositoryOwners: "syncs",
  contextRepositoryOwner: "mirror",
  contextRepositoryDirectory: "syncs",
  ghqCloneLayout: "syncs",
  textGenerationModelSelection: "syncs",
  threadTitleInstructions: "syncs",
  branchNamingMode: "syncs",
  branchNamePrefix: "syncs",
  branchNameInstructions: "syncs",
  removeAgentCreditsOnMerge: "syncs",
  sourceControlWritingStyle: "syncs",
  sourceControlWriterModelSelection: "syncs",
  worktreeCleanupModelSelection: "syncs",
  reviewGuidesEnabled: "syncs",
  reviewGuideModelSelection: "syncs",
  reviewGuideInstructions: "syncs",
  pullRequestMergeMethod: "syncs",
  providerInstances: "secret",
  providerAuthMethods: "machine",
  observability: "secret",
  sourceControlHosts: "secret",
  offeredSourceControlProviders: "entries",
  usageLimitSources: "secret",
  textGenerators: "secret",
  secretProviders: "secret",
  cursorKeychainUsageEnabled: "machine",
  usageHistoryRetentionDays: "syncs",
  usagePriceOverrides: "entries",
  usageModelAliases: "entries",
  usageModelFilter: "syncs",
  mcpServers: "secret",
  // Standing approvals, given on each machine.
  codexMcpToolApprovals: "machine",
  disabledSkills: "syncs",
};

export const settingSyncKind = (setting: string): SettingSyncKind | undefined =>
  Object.hasOwn(SERVER_SETTING_SYNC, setting)
    ? SERVER_SETTING_SYNC[setting as keyof ServerSettings]
    : undefined;

export const settingSyncs = (setting: string): boolean => {
  const kind = settingSyncKind(setting);
  return kind === "syncs" || kind === "entries";
};

/** Settings as the sync holds them: register to encoded value, with defaults left out. */
export type SyncedValues = Readonly<Record<string, unknown>>;

export const settingOfRegister = (register: string): string => {
  const slash = register.indexOf("/");
  return slash === -1 ? register : register.slice(0, slash);
};

export const entryOfRegister = (register: string): string | null => {
  const slash = register.indexOf("/");
  return slash === -1 ? null : register.slice(slash + 1);
};

const MAX_REGISTER_LENGTH = 600;

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** Undefined is no value, which a null is: it may be a choice, such as never. */
export const sameValue = (left: unknown, right: unknown): boolean =>
  Object.is(left, right) ||
  (left !== undefined &&
    right !== undefined &&
    canonicalJsonDigest(left) === canonicalJsonDigest(right));

/** The registers of sparse settings. Only settings that sync come back. */
export function syncedValuesOf(sparse: Readonly<Record<string, unknown>>): SyncedValues {
  const values: Record<string, unknown> = {};
  for (const [setting, value] of Object.entries(sparse)) {
    const kind = settingSyncKind(setting);
    if (kind === "syncs") values[setting] = value;
    if (kind !== "entries" || !isRecord(value)) continue;
    for (const [entry, entryValue] of Object.entries(value)) {
      const register = `${setting}/${entry}`;
      if (register.length <= MAX_REGISTER_LENGTH) values[register] = entryValue;
    }
  }
  return values;
}

/** Sets registers in sparse settings. Undefined removes one, which is its default. */
export function withSyncedValues(
  sparse: Readonly<Record<string, unknown>>,
  changes: ReadonlyMap<string, unknown>,
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...sparse };
  for (const [register, value] of changes) {
    const setting = settingOfRegister(register);
    const entry = entryOfRegister(register);
    if (entry === null) {
      if (value === undefined) delete next[setting];
      else next[setting] = value;
      continue;
    }
    const entries: Record<string, unknown> = isRecord(next[setting]) ? { ...next[setting] } : {};
    if (value === undefined) delete entries[entry];
    else entries[entry] = value;
    if (Object.keys(entries).length === 0) delete next[setting];
    else next[setting] = entries;
  }
  return next;
}

/** `settings`, in which `changed` were just set, with what mirrors those derived again. */
export function withMirroredSettings(
  settings: ServerSettings,
  changed: ReadonlySet<string>,
): ServerSettings {
  let next = settings;
  if (changed.has("backgroundActivity")) {
    const activity = resolveBackgroundActivitySettings(settings.backgroundActivity);
    next = {
      ...next,
      automaticGitFetchInterval: activity.automaticGitFetchInterval,
      providerHealthRefreshInterval: activity.providerHealthRefreshInterval,
      backgroundActivityProfile: activity.profile,
    };
  }
  if (changed.has("contextRepositoryOwners")) {
    next = { ...next, contextRepositoryOwner: settings.contextRepositoryOwners[0] ?? "" };
  }
  return changed.has("idleCompaction")
    ? withIdleCompaction(next, settings.idleCompaction ?? "onReturn")
    : next;
}

/** The provider instances a value's model choices name. */
export function providersIn(value: unknown): ReadonlyArray<string> {
  return isRecord(value) && typeof value.instanceId === "string" ? [value.instanceId] : [];
}

/** What is left of a value once the providers `has` does not know are gone, as removing one does. */
export function withoutProviders(
  setting: string,
  value: unknown,
  has: (instanceId: string) => boolean,
): unknown {
  if (setting === "favorites" && Array.isArray(value)) {
    return value.filter((one) => !isRecord(one) || has(String(one.provider)));
  }
  if (setting === "providerModelPreferences" && isRecord(value)) {
    return Object.fromEntries(Object.entries(value).filter(([instanceId]) => has(instanceId)));
  }
  return providersIn(value).every(has) ? value : undefined;
}

/** Every provider instance a value of a setting names. */
export function providersNamed(setting: string, value: unknown): ReadonlySet<string> {
  const names = new Set<string>();
  withoutProviders(setting, value, (instanceId) => names.add(instanceId).size > 0);
  return names;
}

/** What going from `before` to `after` can do. */
type Guard = (before: unknown, after: unknown) => SettingRisk | null;
/** In place of a value that is not known: as strict as the setting gets. */
const UNKNOWN = Symbol("unknown");

const turnsOn =
  (risk: SettingRisk): Guard =>
  (before, after) =>
    before !== true && after === true ? risk : null;

const turnsOff =
  (risk: SettingRisk): Guard =>
  (before, after) =>
    (before === true || before === UNKNOWN) && after !== true ? risk : null;

/** Fewer days or runs kept. Anything but a number keeps them all. */
const keepsLess =
  (risk: SettingRisk): Guard =>
  (before, after) =>
    typeof after === "number" && (typeof before !== "number" || after < before) ? risk : null;

/** An item taken off a list of what is turned off may have been put there on purpose. */
const allowsAgain: Guard = (before, after) => {
  if (before === UNKNOWN) return "agent_tools";
  const now = new Set(Array.isArray(after) ? after : []);
  return Array.isArray(before) && before.some((name) => !now.has(name)) ? "agent_tools" : null;
};

/** One that is new on a list, such as a command, or not the one it was. */
const addsTo =
  (risk: SettingRisk): Guard =>
  (before, after) =>
    Array.isArray(after) &&
    after.some((one) => !Array.isArray(before) || !before.some((was) => sameValue(was, one)))
      ? risk
      : null;

const WORKTREE_DAYS = ["worktreeAfterDays", "worktreeSettledAfterDays"];
const WORKTREE_SWITCHES = ["worktreeOnMerge", "worktreeOnDelete", "worktreeUnchanged"];
const FILE_DAYS = ["browserArtifactsAfterDays", "logsAfterDays"];

const cleansUpMore: Guard = (before, after) => {
  const from = isRecord(before) ? before : {};
  const to = isRecord(after) ? after : {};
  const sooner = (key: string) =>
    keepsLess("deletes_worktrees")(from[key] ?? null, to[key]) !== null;
  // Files with these names count as nothing worth keeping, whichever rules then delete.
  const ignoresMore = addsTo("deletes_worktrees")(
    from.worktreeCleanupIgnoredNames,
    to.worktreeCleanupIgnoredNames,
  );
  const deletes =
    WORKTREE_DAYS.some((key) => typeof to[key] === "number") ||
    WORKTREE_SWITCHES.some((key) => to[key] === true);
  if (
    ignoresMore !== null ||
    WORKTREE_DAYS.some(sooner) ||
    WORKTREE_SWITCHES.some((key) => from[key] !== true && to[key] === true) ||
    (deletes && !sameValue(from.worktreeKeepWhen, to.worktreeKeepWhen))
  ) {
    return "deletes_worktrees";
  }
  return FILE_DAYS.some(sooner) ? "deletes_files" : null;
};

/** Lets what happens elsewhere start work here, or changes the work it starts. */
const startsAgents: Guard = (before, after) => {
  const on = isRecord(after) && after.enabled === true;
  return on && !sameValue(before, after) ? "starts_agents" : null;
};

/** Settings whose changes can need the user's agreement. */
const GUARDS = {
  defaultRuntimeMode: (before, after) =>
    isRuntimeModeAbove(
      after as RuntimeMode,
      before === UNKNOWN ? "approval-required" : (before as RuntimeMode),
    )
      ? "agent_permissions"
      : null,
  enableAgentBrowserAccess: turnsOn("agent_tools"),
  enableAgentDeviceAccess: turnsOn("agent_tools"),
  enableSlackIntegration: turnsOn("agent_tools"),
  enableDiscordIntegration: turnsOn("agent_tools"),
  enableNotionIntegration: turnsOn("agent_tools"),
  enableGoogleIntegration: turnsOn("agent_tools"),
  enableGranolaIntegration: turnsOn("agent_tools"),
  disabledAgentMcpServers: allowsAgain,
  disabledSkills: allowsAgain,
  workflowsEnabled: turnsOn("runs_commands"),
  defaultProjectScripts: addsTo("runs_commands"),
  storageCleanup: cleansUpMore,
  worktreeCleanup: (before, after) => {
    // Without rules of its own it follows `storageCleanup`, whatever that says.
    if (!isRecord(after)) {
      return isRecord(before) || before === UNKNOWN ? "deletes_worktrees" : null;
    }
    return after.mode === "off"
      ? null
      : cleansUpMore(isRecord(before) ? before.rules : undefined, after.rules);
  },
  deleteOldToolCalls: turnsOn("deletes_history"),
  usageHistoryRetentionDays: keepsLess("deletes_history"),
  workflowSkippedRunsKept: keepsLess("deletes_history"),
  stopAtSubscriptionLimit: turnsOff("spending"),
  agentFeedback: (before, after) => {
    const mode = (value: unknown) => (isRecord(value) ? value.mode : undefined);
    return mode(after) === "auto" && mode(before) !== "auto" ? "sends_data" : null;
  },
  // These never sync. Agents can still set them.
  telemetryTier: (before, after) => (before === after ? null : "sends_data"),
  requireConnectDeviceApproval: turnsOff("remote_access"),
  enablePreviewTunnel: turnsOn("remote_access"),
  guestSharingEnabled: turnsOn("remote_access"),
  slackMentionTrigger: startsAgents,
  discordMentionTrigger: startsAgents,
  linearAssignmentTriggers: addsTo("starts_agents"),
  customEditors: addsTo("runs_commands"),
  pythonInterpreterPath: (before, after) =>
    after !== "" && !sameValue(before, after) ? "runs_commands" : null,
} satisfies { readonly [Setting in keyof ServerSettings]?: Guard };

/** Every other setting, so a new one does not compile until someone decides if it needs a guard. */
const UNGUARDED_SETTINGS: Readonly<
  Record<Exclude<keyof ServerSettings, keyof typeof GUARDS>, true>
> = {
  fileOpenDefault: true,
  fileOpenRules: true,
  workspaceOpenDefault: true,
  favorites: true,
  providerModelPreferences: true,
  worktreesDirectory: true,
  fastWorktreeCheckout: true,
  previousWorktreesDirectories: true,
  responseStreamingMode: true,
  telemetryTierUpdatedAt: true,
  enableProviderUpdateChecks: true,
  terminalActivatePythonEnvironment: true,
  autoUpdateProviders: true,
  continueThreadsAfterServerUpdate: true,
  keepAwakeWhileAgentsWork: true,
  holdPhoneAlertsAtComputer: true,
  cloudSpeechCredentials: true,
  speechModelId: true,
  speechAcceleration: true,
  speechModelUnloadTimeout: true,
  speechProjectCustomWords: true,
  speechPostProcessingModelSelection: true,
  projectAgentBrowserAccessOverrides: true,
  defaultAutoPull: true,
  projectScriptOverrides: true,
  projectAutoPullOverrides: true,
  defaultModelSelection: true,
  fallbackModelSelection: true,
  projectSettingsOverrides: true,
  projectSettingsFolded: true,
  providerDisplayNamesMigrated: true,
  enableDeviceSupport: true,
  deviceOnboardingCompleted: true,
  githubStarPromptDismissed: true,
  deviceHosts: true,
  easDeviceHosts: true,
  simlockDeviceHosts: true,
  sidebarAutoSettleAfterDays: true,
  compactIdleThreads: true,
  idleCompaction: true,
  snoozeLimitedThreads: true,
  autoResumeLimitedThreads: true,
  snoozePresets: true,
  hiddenThreadTags: true,
  hideTaggedThreads: true,
  threadGroupsEnabled: true,
  captainsEnabled: true,
  promptSuggestionsEnabled: true,
  backgroundCompactionEnabled: true,
  eagerMcpServers: true,
  dismissedMcpSignIns: true,
  sidebarAutoSettleKeepPullRequests: true,
  sidebarAutoSettleOnMerge: true,
  automationsShowSettled: true,
  threadGroups: true,
  organisations: true,
  defaultThreadGroup: true,
  threadBackups: true,
  backgroundActivity: true,
  automaticGitFetchInterval: true,
  providerHealthRefreshInterval: true,
  backgroundActivityProfile: true,
  defaultTheme: true,
  defaultThemeSetAt: true,
  syncedTheme: true,
  defaultAppearance: true,
  defaultAppearanceSetAt: true,
  defaultSidebarRowLayout: true,
  defaultSidebarRowLayoutSetAt: true,
  environmentIcon: true,
  environmentName: true,
  defaultThreadEnvMode: true,
  newWorktreesStartFromOrigin: true,
  worktreeSubmodules: true,
  addProjectBaseDirectory: true,
  contextRepositoryOwners: true,
  contextRepositoryOwner: true,
  contextRepositoryDirectory: true,
  ghqCloneLayout: true,
  textGenerationModelSelection: true,
  threadTitleInstructions: true,
  branchNamingMode: true,
  branchNamePrefix: true,
  branchNameInstructions: true,
  removeAgentCreditsOnMerge: true,
  sourceControlWritingStyle: true,
  sourceControlWriterModelSelection: true,
  worktreeCleanupModelSelection: true,
  reviewGuidesEnabled: true,
  reviewGuideModelSelection: true,
  reviewGuideInstructions: true,
  pullRequestMergeMethod: true,
  providerInstances: true,
  providerAuthMethods: true,
  observability: true,
  sourceControlHosts: true,
  offeredSourceControlProviders: true,
  usageLimitSources: true,
  textGenerators: true,
  secretProviders: true,
  cursorKeychainUsageEnabled: true,
  usagePriceOverrides: true,
  usageModelAliases: true,
  usageModelFilter: true,
  mcpServers: true,
  codexMcpToolApprovals: true,
};

const guardOf = (setting: string): Guard | undefined =>
  Object.hasOwn(UNGUARDED_SETTINGS, setting) || !Object.hasOwn(GUARDS, setting)
    ? undefined
    : GUARDS[setting as keyof typeof GUARDS];

/** A whole value from a sparse one, which leaves out what is at its default. */
export const withDefault = (setting: string, value: unknown): unknown => {
  const standard = ENCODED_DEFAULT_SERVER_SETTINGS[setting];
  return SPARSE_NESTED_SETTINGS_KEYS.has(setting) && isRecord(value) && isRecord(standard)
    ? { ...standard, ...value }
    : value === undefined
      ? standard
      : value;
};

/** What a register stands for. An entry has no default: it is there or not. */
export const wholeValue = (register: string, value: unknown): unknown =>
  entryOfRegister(register) === null ? withDefault(register, value) : value;

/** Whether two values of a register come to the same, one written out and one left at its default. */
export const sameRegister = (register: string, left: unknown, right: unknown): boolean =>
  sameValue(wholeValue(register, left), wholeValue(register, right));

/**
 * What going from one value to another can do that the user should agree to. Values are as sync
 * holds them, undefined being the default. Leave `before` out when it is not known.
 */
export function settingRisk(
  setting: string,
  after: unknown,
  before?: { readonly value: unknown },
): SettingRisk | null {
  return (
    guardOf(setting)?.(
      before === undefined ? UNKNOWN : withDefault(setting, before.value),
      withDefault(setting, after),
    ) ?? null
  );
}

/** Later wins. At the same moment, the machine whose id sorts last. */
const isLater = (stamp: SettingsSyncStamp, than: SettingsSyncStamp | undefined): boolean =>
  than === undefined || stamp.at > than.at || (stamp.at === than.at && stamp.by > than.by);

export const sameStamp = (left: SettingsSyncStamp | undefined, right: SettingsSyncStamp) =>
  left !== undefined && left.at === right.at && left.by === right.by;

/**
 * Stamps are moved past every one their machine knew, so those of a clock that ran ahead only put
 * later changes ahead too. Without an end to it, one could leave no room for anything after.
 */
const LAST_STAMP = Date.UTC(2200, 0);

const laterOf = <R extends SettingsSyncStamp>(
  ours: Readonly<Record<string, R>>,
  theirs: Readonly<Record<string, R>>,
): Record<string, R> => {
  const merged: Record<string, R> = { ...ours };
  for (const [key, register] of Object.entries(theirs)) {
    if (
      register.at <= LAST_STAMP &&
      isLater(register, Object.hasOwn(ours, key) ? ours[key] : undefined)
    )
      merged[key] = register;
  }
  return merged;
};

/** Merges what another machine of the same generation has. In any order, the result is the same. */
export function mergeSyncDocs(ours: SettingsSyncDoc, theirs: SettingsSyncDoc): SettingsSyncDoc {
  if (ours.generation !== theirs.generation) return ours;
  const exceptions: Record<string, SettingsSyncDoc["exceptions"][string]> = { ...ours.exceptions };
  for (const [setting, machines] of Object.entries(theirs.exceptions)) {
    exceptions[setting] = laterOf(exceptions[setting] ?? {}, machines);
  }
  return {
    generation: ours.generation,
    on: theirs.on.at <= LAST_STAMP && isLater(theirs.on, ours.on) ? theirs.on : ours.on,
    machines: laterOf(ours.machines, theirs.machines) as SettingsSyncDoc["machines"],
    values: laterOf(ours.values, theirs.values),
    exceptions,
  };
}

/** Whether `doc` has a machine taken in, maybe once more, since what `known` says of it. */
export const isTakenInSince = (
  doc: SettingsSyncDoc,
  known: SettingsSyncDoc,
  machine: EnvironmentId,
): boolean => {
  const of = (one: SettingsSyncDoc) =>
    Object.hasOwn(one.machines, machine) ? one.machines[machine] : undefined;
  const entry = of(doc);
  return entry?.value.member === true && isLater(entry, of(known));
};

/** Names what a doc holds: a register, or `exceptionKey`. No setting has a space in it. */
export const exceptionKey = (setting: string, machine: string): string =>
  `exception ${setting} ${machine}`;

/** The changes a doc holds that another machine may have to answer for, by their names. */
export const syncDocKeys = (
  doc: SettingsSyncDoc,
): ReadonlyMap<string, SettingsSyncStamp & { readonly value?: unknown }> =>
  new Map([
    ...Object.entries(doc.values),
    ...Object.entries(doc.exceptions).flatMap(([setting, machines]) =>
      Object.entries(machines).map(
        ([machine, one]) => [exceptionKey(setting, machine), one] as const,
      ),
    ),
  ]);

export const syncDocDigest = (doc: SettingsSyncDoc): string => canonicalJsonDigest(doc);

/** The stamps of everything a doc holds. */
const docStamps = (doc: SettingsSyncDoc): ReadonlyArray<SettingsSyncStamp> => [
  doc.on,
  ...Object.values(doc.machines),
  ...Object.values(doc.values),
  ...Object.values(doc.exceptions).flatMap((machines) => Object.values(machines)),
];

/** After everything `doc` knows, whatever the clock says. */
export const nextStampAt = (doc: SettingsSyncDoc, now: number): number =>
  docStamps(doc).reduce((latest, stamp) => Math.max(latest, stamp.at + 1), now);

export const isExcepted = (
  exceptions: SettingsSyncDoc["exceptions"],
  setting: string,
  environmentId: string,
): boolean => {
  const machines = Object.hasOwn(exceptions, setting) ? exceptions[setting] : undefined;
  return machines?.[EVERY_MACHINE]?.value === true || machines?.[environmentId]?.value === true;
};

/** The machines a change made on this one is for, this one first. */
export const machinesReached = (
  overview: SettingsSyncOverview,
  setting: string,
): ReadonlyArray<SettingsSyncMachine> => {
  const keeps = (environmentId: string) =>
    overview.exceptions.some(
      (one) =>
        one.setting === setting &&
        (one.environmentId === null || one.environmentId === environmentId),
    );
  const spreads = overview.on && settingSyncs(setting) && !keeps(overview.environmentId);
  return overview.machines.filter(
    ({ environmentId, here, state }) =>
      here || (spreads && state !== "not_added" && !keeps(environmentId)),
  );
};

/**
 * `value` with the parts of `held` this version could not read, which the machine's own copy
 * (`seen`) therefore lacks: an older version that edits a setting must not drop what a newer one
 * added to it.
 */
export function withUnreadParts(value: unknown, held: unknown, seen: unknown): unknown {
  if (Array.isArray(value) && Array.isArray(held) && Array.isArray(seen)) {
    // Items have no names, so only one that is still as it was can be told.
    if (held.length !== seen.length) return value;
    return value.map((item) => {
      const at = seen.findIndex((one) => sameValue(one, item));
      return at === -1 ? item : held[at];
    });
  }
  if (!isRecord(value) || !isRecord(held) || !isRecord(seen)) return value;
  const next: Record<string, unknown> = { ...value };
  for (const [key, part] of Object.entries(held)) {
    if (!Object.hasOwn(seen, key) && !Object.hasOwn(value, key)) next[key] = part;
    else if (Object.hasOwn(value, key)) next[key] = withUnreadParts(value[key], part, seen[key]);
  }
  return next;
}

/** Whether parts of `value` are missing from `read`, which is what this version makes of it. */
export function losesParts(value: unknown, read: unknown): boolean {
  if (Array.isArray(value)) {
    return (
      !Array.isArray(read) ||
      read.length !== value.length ||
      value.some((item, index) => losesParts(item, read[index]))
    );
  }
  if (isRecord(value)) {
    return (
      !isRecord(read) ||
      Object.entries(value).some(
        ([key, part]) => !Object.hasOwn(read, key) || losesParts(part, read[key]),
      )
    );
  }
  return value !== undefined && read === undefined;
}
