import { useAtomValue } from "@effect/atom-react";
import {
  type SyncChoice,
  syncChangeText,
  syncChoiceExcept,
  syncChoiceFrom,
  syncChoiceWith,
  syncedSettingName,
  syncedSettingViews,
  syncExceptions,
  syncMachineRows,
  syncPreviewRows,
  syncProblems,
} from "@t3tools/client-runtime/settings-sync-view";
import {
  atomCommandFailureMessage,
  isAtomCommandInterrupted,
  runAtomCommand,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { SettingsSyncOverview, SettingsSyncPreview } from "@t3tools/contracts/settingsSync";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg } from "gt-i18n";
import { type StackNavigationProp, useNavigation, useRoute } from "nitro-ui-navigation";
import { type ReactNode, useEffect, useEffectEvent, useRef, useState } from "react";

import { m as mNow, useMessages } from "../../i18n/messages.ts";
import type { SettingsRoutes } from "../../routes.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { settingsSyncEnvironment, useUpdateSettingsSync } from "../../state/settingsSync.ts";
import { GroupedRow, GroupedSection } from "../../ui/Grouped.tsx";
import { useTheme } from "../../ui/theme.ts";
import { confirm } from "../../ui/uikit.ts";
import { ActionRow, ChoiceMenuRow, SettingsPage, ToggleRow } from "./controls.tsx";
import { ProblemRow } from "./ProblemRow.tsx";

interface SyncPageProps {
  readonly environmentId: EnvironmentId;
  readonly overview: SettingsSyncOverview;
}

/** A page about settings sync, once the machine has said how it stands. */
function SyncPage({
  environmentId,
  children,
}: {
  readonly environmentId: EnvironmentId;
  readonly children: (overview: SettingsSyncOverview) => ReactNode;
}) {
  const m = useMessages();
  const result = useAtomValue(settingsSyncEnvironment.overview({ environmentId, input: {} }));
  const overview = AsyncResult.getOrElse(result, () => null);
  return (
    <SettingsPage>
      {overview !== null ? (
        children(overview)
      ) : (
        <GroupedSection>
          {result._tag === "Failure" ? (
            <ProblemRow
              title={m(msg("Could not load settings sync"))}
              reason={atomCommandFailureMessage(result, m)}
            />
          ) : (
            <GroupedRow title={m(msg("Loading settings sync…"))} disabled />
          )}
        </GroupedSection>
      )}
    </SettingsPage>
  );
}

/** Whether the machines linked to this one have the same settings, and what stands apart. */
export function SettingsSyncScreen() {
  const { environmentId } = useRoute().params as SettingsRoutes["SettingsSync"];
  return (
    <SyncPage environmentId={environmentId}>
      {(overview) => <SyncOverview environmentId={environmentId} overview={overview} />}
    </SyncPage>
  );
}

function SyncOverview({ environmentId, overview }: SyncPageProps) {
  const m = useMessages();
  const theme = useTheme();
  const navigation = useNavigation<StackNavigationProp<SettingsRoutes>>();
  const { run, busy, canUpdate } = useUpdateSettingsSync(environmentId);
  const machines = syncMachineRows(overview, m);
  const alone = machines.length < 2 && !overview.on;
  const turnOff = async () => {
    const confirmed = await confirm({
      title: m(msg("Turn off settings sync?")),
      message: m(msg("Every machine keeps the settings it has now.")),
      confirmText: m(msg("Turn off")),
    });
    if (confirmed) await run({ type: "turn_off" });
  };
  const remove = async (machine: EnvironmentId, label: string) => {
    const confirmed = await confirm({
      title: m(msg`Stop syncing settings with ${{ label }}?`),
      message: m(msg("It keeps the settings it has now.")),
      confirmText: m(msg("Stop syncing")),
    });
    if (confirmed) await run({ type: "remove_machine", environmentId: machine });
  };
  const add = (adding: ReadonlyArray<EnvironmentId>) =>
    navigation.push("SettingsSyncPreview", { environmentId, adding });
  return (
    <>
      <GroupedSection
        footer={
          alone
            ? m(msg("Link another machine first."))
            : m(
                msg(
                  "Change a setting on one machine and the others follow. What belongs to one machine stays there, such as its folders, network access and sign-ins.",
                ),
              )
        }
      >
        <ToggleRow
          title={m(msg("Keep settings the same on every machine"))}
          value={overview.on}
          disabled={busy || !canUpdate || alone}
          onChange={(on) => {
            if (!on) void turnOff();
            else add(machines.filter(({ here }) => !here).map((one) => one.environmentId));
          }}
        />
      </GroupedSection>
      {overview.on ? (
        <GroupedSection separated title={m(msg("Machines"))}>
          {machines.map((machine) => (
            <GroupedRow
              key={machine.environmentId}
              title={machine.label}
              subtitle={machine.status}
              {...(machine.tone === "attention" ? { subtitleColor: theme.warningForeground } : {})}
              {...(!canUpdate || machine.here
                ? {}
                : {
                    chevron: true,
                    disabled: busy,
                    ...(machine.member ? {} : { detail: m(msg("Add")) }),
                    onPress: () =>
                      machine.member
                        ? void remove(machine.environmentId, machine.label)
                        : add([machine.environmentId]),
                  })}
            />
          ))}
        </GroupedSection>
      ) : null}
      {overview.on ? <SyncDetails environmentId={environmentId} overview={overview} /> : null}
    </>
  );
}

function SyncDetails({ environmentId, overview }: SyncPageProps) {
  const m = useMessages();
  const theme = useTheme();
  const navigation = useNavigation<StackNavigationProp<SettingsRoutes>>();
  const problems = syncProblems(overview, m);
  const exceptions = syncExceptions(overview, m);
  const open = (setting: string) => navigation.push("SyncedSetting", { environmentId, setting });
  return (
    <>
      {problems.length === 0 ? null : (
        <GroupedSection separated title={m(msg("Needs attention"))}>
          {problems.map((problem) => (
            <GroupedRow
              key={problem.key}
              title={problem.name}
              subtitle={`${problem.machine} · ${problem.reason}`}
              subtitleColor={theme.warningForeground}
              chevron
              onPress={() => open(problem.setting)}
            />
          ))}
        </GroupedSection>
      )}
      <GroupedSection
        separated
        title={m(msg("Exceptions"))}
        {...(exceptions.length === 0
          ? { footer: m(msg("Everything syncs. Pick a setting to keep it apart.")) }
          : {})}
      >
        {exceptions.map((exception) => (
          <GroupedRow
            key={exception.setting}
            title={exception.name}
            subtitle={
              exception.everyMachine
                ? m(msg("Each machine keeps its own"))
                : `${m(msg("Keeps its own value"))} · ${exception.machines.join(", ")}`
            }
            chevron
            onPress={() => open(exception.setting)}
          />
        ))}
        <GroupedRow
          key="all"
          title={m(msg("All synced settings"))}
          chevron
          onPress={() => navigation.push("SyncedSettings", { environmentId })}
        />
      </GroupedSection>
    </>
  );
}

/** Every setting that syncs, each opening where it can be kept apart. */
export function SyncedSettingsScreen() {
  const { environmentId } = useRoute().params as SettingsRoutes["SyncedSettings"];
  const m = useMessages();
  const theme = useTheme();
  const navigation = useNavigation<StackNavigationProp<SettingsRoutes>>();
  return (
    <SyncPage environmentId={environmentId}>
      {(overview) => (
        <GroupedSection separated>
          {syncedSettingViews(overview, m).map(({ setting, name, state, summary }) => (
            <GroupedRow
              key={setting}
              title={name}
              {...(state === "synced" ? {} : { subtitle: summary })}
              {...(state === "attention" ? { subtitleColor: theme.warningForeground } : {})}
              chevron
              onPress={() => navigation.push("SyncedSetting", { environmentId, setting })}
            />
          ))}
        </GroupedSection>
      )}
    </SyncPage>
  );
}

/** Which machines take one setting from the others. */
export function SyncedSettingScreen() {
  const { environmentId, setting } = useRoute().params as SettingsRoutes["SyncedSetting"];
  return (
    <SyncPage environmentId={environmentId}>
      {(overview) => (
        <SyncedSetting environmentId={environmentId} overview={overview} setting={setting} />
      )}
    </SyncPage>
  );
}

function SyncedSetting({
  environmentId,
  overview,
  setting,
}: SyncPageProps & { readonly setting: string }) {
  const m = useMessages();
  const { run, busy, canUpdate } = useUpdateSettingsSync(environmentId);
  const view = syncedSettingViews(overview, m).find((one) => one.setting === setting);
  if (view === undefined) return null;
  const except = (machine: EnvironmentId | null, excepted: boolean) =>
    void run({ type: "except", setting, environmentId: machine, excepted });
  return (
    <>
      <GroupedSection
        {...(view.off
          ? {
              footer: m(
                msg(
                  "Each machine keeps its own. Turn it on to give every machine this one's value.",
                ),
              ),
            }
          : {})}
      >
        <ToggleRow
          title={m(msg("Sync this setting"))}
          value={!view.off}
          disabled={busy || !canUpdate}
          onChange={(on) => except(null, !on)}
        />
      </GroupedSection>
      {view.off ? null : (
        <GroupedSection separated title={m(msg("Machines"))}>
          {view.machines.map((machine) => (
            <ToggleRow
              key={machine.environmentId}
              title={machine.label}
              {...(machine.note === null ? {} : { description: machine.note })}
              value={machine.follows}
              disabled={busy || !canUpdate}
              onChange={(follows) => except(machine.environmentId, !follows)}
            />
          ))}
        </GroupedSection>
      )}
      {view.shareable && canUpdate ? (
        <GroupedSection>
          <ActionRow
            icon="square.and.arrow.up"
            title={m(msg("Share this value with the other machines"))}
            busy={busy}
            onPress={() => void run({ type: "share", setting })}
          />
        </GroupedSection>
      ) : null}
    </>
  );
}

/** What turning sync on, or adding machines to it, changes on each one before it does. */
export function SettingsSyncPreviewScreen() {
  const { environmentId, adding } = useRoute().params as SettingsRoutes["SettingsSyncPreview"];
  return (
    <SyncPage environmentId={environmentId}>
      {(overview) => (
        <SyncPreview environmentId={environmentId} overview={overview} adding={adding} />
      )}
    </SyncPage>
  );
}

function SyncPreview({
  environmentId,
  overview,
  adding,
}: SyncPageProps & { readonly adding: ReadonlyArray<EnvironmentId> }) {
  const m = useMessages();
  const navigation = useNavigation();
  // Turning it on changes the overview before this page closes.
  const [joining] = useState(overview.on);
  const [choice, setChoice] = useState<SyncChoice>({
    startFrom: overview.environmentId,
    machines: adding,
    exceptions: [],
  });
  const [preview, setPreview] = useState<SettingsSyncPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  // Only the newest answer counts: an offline machine can take long to give up on.
  const asked = useRef(0);
  const ask = (next: SyncChoice) => {
    const turn = ++asked.current;
    return runAtomCommand(
      appAtomRegistry,
      settingsSyncEnvironment.preview,
      { environmentId, input: next },
      { reportFailure: false },
    ).then((result) => {
      if (turn !== asked.current) return;
      setLoading(false);
      if (result._tag === "Success") setPreview(result.value);
      else if (!isAtomCommandInterrupted(result)) {
        setPreview(null);
        setError(atomCommandFailureMessage(result, mNow));
      }
    });
  };
  const load = (next: SyncChoice) => {
    setChoice(next);
    setLoading(true);
    setError(null);
    return ask(next);
  };
  const askFirst = useEffectEvent(() => void ask(choice));
  useEffect(() => askFirst(), []);
  const turnOn = async () => {
    if (preview === null) return;
    setSaving(true);
    const result = await runAtomCommand(
      appAtomRegistry,
      settingsSyncEnvironment.update,
      { environmentId, input: { type: "turn_on", ...choice, previewId: preview.id } },
      { reportFailure: false },
    );
    setSaving(false);
    if (result._tag === "Success") {
      if (navigation.isFocused()) navigation.goBack();
      return;
    }
    if (isAtomCommandInterrupted(result)) return;
    const message = atomCommandFailureMessage(result, mNow);
    // Something moved since the preview, so show what it would do now.
    await load(choice);
    setError(message);
  };
  const disabled = loading || saving;
  return (
    <>
      {/* Members already have the shared values, so a machine that joins can only start there. */}
      {joining ? null : (
        <GroupedSection>
          <ChoiceMenuRow
            label={m(msg("Start from"))}
            options={syncMachineRows(overview, m).map((machine) => ({
              id: machine.environmentId,
              title: machine.label,
            }))}
            selected={choice.startFrom}
            disabled={saving}
            onSelect={(startFrom) => void load(syncChoiceFrom(choice, startFrom))}
          />
        </GroupedSection>
      )}
      {error === null ? null : (
        <GroupedSection>
          <ProblemRow
            title={m(msg("Could not do this"))}
            reason={error}
            retry={() => void load(choice)}
          />
        </GroupedSection>
      )}
      {preview === null ? (
        loading ? (
          <GroupedSection>
            <GroupedRow title={m(msg("Comparing settings…"))} disabled />
          </GroupedSection>
        ) : null
      ) : (
        syncPreviewRows(overview, adding, choice, preview, m).map((row) => (
          <GroupedSection
            key={row.environmentId}
            separated
            title={row.label}
            {...(row.changes.length === 0
              ? {}
              : { footer: m(msg("Turn one off to keep what it has.")) })}
          >
            {row.optional ? (
              <ToggleRow
                key="machine"
                title={m(msg("Sync this machine"))}
                {...(row.note === null ? {} : { description: row.note })}
                value={row.included}
                disabled={disabled}
                onChange={(included) =>
                  void load(syncChoiceWith(choice, row.environmentId, included))
                }
              />
            ) : row.note === null ? null : (
              <GroupedRow key="machine" title={row.note} />
            )}
            {row.changes.map((change) => (
              <ToggleRow
                key={`${change.setting}/${change.entry ?? ""}`}
                title={syncedSettingName(change, m)}
                description={syncChangeText(change, m)}
                warns={change.risk !== null}
                value
                disabled={disabled}
                onChange={() =>
                  void load(syncChoiceExcept(choice, change.setting, row.environmentId, true))
                }
              />
            ))}
            {row.kept.map(({ setting }) => (
              <ToggleRow
                key={setting}
                title={syncedSettingName({ setting }, m)}
                description={m(msg("Keeps its own value"))}
                value={false}
                disabled={disabled}
                onChange={() =>
                  void load(syncChoiceExcept(choice, setting, row.environmentId, false))
                }
              />
            ))}
          </GroupedSection>
        ))
      )}
      <GroupedSection footer={m(msg("Nothing changes until you confirm."))}>
        <ActionRow
          icon="arrow.triangle.2.circlepath"
          title={joining ? m(msg("Add to settings sync")) : m(msg("Turn on settings sync"))}
          busy={saving}
          disabled={preview === null || loading || choice.machines.length === 0}
          onPress={() => void turnOn()}
        />
      </GroupedSection>
    </>
  );
}
