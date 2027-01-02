import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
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
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { SettingsSyncOverview, SettingsSyncPreview } from "@t3tools/contracts/settingsSync";
import { useGT, useMessages } from "gt-react-native";
import { type ReactNode, useEffect, useEffectEvent, useRef, useState } from "react";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import * as Dialog from "../../components/ui/Dialog";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListRow } from "../../components/ui/ListRow";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { ListToggleRow } from "../../components/ui/ListToggleRow";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { useEnvironmentQuery } from "../../state/query";
import { settingsSyncEnvironment, useUpdateSettingsSync } from "../../state/settingsSync";
import { useAtomCommand } from "../../state/use-atom-command";
import { ProblemRow } from "./components/ProblemRow";
import { SettingsScreen } from "./components/SettingsScreen";
import { SettingsSection } from "./components/SettingsSection";
import { SettingsSelectRow } from "./components/SettingsSelectRow";

interface SyncPageProps {
  readonly environmentId: EnvironmentId;
  readonly overview: SettingsSyncOverview;
}

/** A page about settings sync, once the machine has said how it stands. */
function SyncPage({
  environmentId,
  title,
  children,
}: {
  readonly environmentId: EnvironmentId;
  readonly title: string;
  readonly children: (overview: SettingsSyncOverview) => ReactNode;
}) {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const { data, error } = useEnvironmentQuery(
    settingsSyncEnvironment.overview({ environmentId, input: {} }),
  );
  return (
    <SettingsScreen title={title}>
      <ScreenScrollView
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerClassName="gap-6 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        {data !== null ? (
          children(data)
        ) : (
          <SettingsSection>
            {error ? (
              <ProblemRow title={gt`Could not load settings sync`} reason={error} />
            ) : (
              <ListActionRow label={gt`Loading settings sync…`} loading onPress={() => undefined} />
            )}
          </SettingsSection>
        )}
      </ScreenScrollView>
    </SettingsScreen>
  );
}

/** Whether the machines linked to this one have the same settings, and what stands apart. */
export function SettingsSyncRouteScreen({
  route,
}: StaticScreenProps<{ readonly environmentId: EnvironmentId }>) {
  const { environmentId } = route.params;
  const gt = useGT();
  return (
    <SyncPage environmentId={environmentId} title={gt`Settings sync`}>
      {(overview) => <SyncOverview environmentId={environmentId} overview={overview} />}
    </SyncPage>
  );
}

function SyncOverview({ environmentId, overview }: SyncPageProps) {
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const { run, busy, canUpdate } = useUpdateSettingsSync(environmentId);
  const machines = syncMachineRows(overview, m);
  const alone = machines.length < 2 && !overview.on;
  const turnOff = () =>
    void Dialog.confirm({
      title: gt`Turn off settings sync?`,
      message: gt`Every machine keeps the settings it has now.`,
      confirmText: gt`Turn off`,
      onConfirm: () => void run({ type: "turn_off" }),
    });
  const add = (adding: ReadonlyArray<EnvironmentId>) =>
    navigation.navigate("SettingsSyncPreview", { environmentId, adding });
  const remove = (machine: EnvironmentId, label: string) =>
    void Dialog.confirm({
      title: gt`Stop syncing settings with ${{ label }}?`,
      message: gt`It keeps the settings it has now.`,
      confirmText: gt`Stop syncing`,
      onConfirm: () => void run({ type: "remove_machine", environmentId: machine }),
    });
  return (
    <>
      <SettingsSection
        footer={
          alone
            ? gt`Link another machine first.`
            : gt`Change a setting on one machine and the others follow. What belongs to one machine stays there, such as its folders, network access and sign-ins.`
        }
      >
        <ListToggleRow
          label={gt`Keep settings the same on every machine`}
          value={overview.on}
          disabled={busy || !canUpdate || alone}
          onValueChange={(on) => {
            if (!on) turnOff();
            else add(machines.filter(({ here }) => !here).map((one) => one.environmentId));
          }}
        />
      </SettingsSection>
      {overview.on ? (
        <SettingsSection separated title={gt`Machines`}>
          {machines.map((machine) => {
            const row = {
              label: machine.label,
              description: machine.status,
              descriptionTone: machine.tone === "attention" ? "warning" : "muted",
            } as const;
            return !canUpdate || machine.here ? (
              <ListRowLayout key={machine.environmentId} {...row} />
            ) : (
              <ListRow
                key={machine.environmentId}
                {...row}
                disabled={busy}
                detail={machine.member ? "" : gt`Add`}
                onPress={() =>
                  machine.member
                    ? remove(machine.environmentId, machine.label)
                    : add([machine.environmentId])
                }
              />
            );
          })}
        </SettingsSection>
      ) : null}
      {overview.on ? <SyncDetails environmentId={environmentId} overview={overview} /> : null}
    </>
  );
}

function SyncDetails({ environmentId, overview }: SyncPageProps) {
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const problems = syncProblems(overview, m);
  const exceptions = syncExceptions(overview, m);
  const open = (setting: string) =>
    navigation.navigate("SettingsSyncedSetting", { environmentId, setting });
  return (
    <>
      {problems.length === 0 ? null : (
        <SettingsSection separated title={gt`Needs attention`}>
          {problems.map((problem) => (
            <ListRow
              key={problem.key}
              label={problem.name}
              description={`${problem.machine} · ${problem.reason}`}
              descriptionTone="warning"
              onPress={() => open(problem.setting)}
            />
          ))}
        </SettingsSection>
      )}
      <SettingsSection
        separated
        title={gt`Exceptions`}
        {...(exceptions.length === 0
          ? { footer: gt`Everything syncs. Pick a setting to keep it apart.` }
          : {})}
      >
        {exceptions.map((exception) => (
          <ListRow
            key={exception.setting}
            label={exception.name}
            description={
              exception.everyMachine
                ? gt`Each machine keeps its own`
                : `${gt`Keeps its own value`} · ${exception.machines.join(", ")}`
            }
            onPress={() => open(exception.setting)}
          />
        ))}
        <ListRow
          label={gt`All synced settings`}
          onPress={() => navigation.navigate("SettingsSyncedSettings", { environmentId })}
        />
      </SettingsSection>
    </>
  );
}

/** Every setting that syncs, each opening where it can be kept apart. */
export function SettingsSyncedSettingsRouteScreen({
  route,
}: StaticScreenProps<{ readonly environmentId: EnvironmentId }>) {
  const { environmentId } = route.params;
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  return (
    <SyncPage environmentId={environmentId} title={gt`Synced settings`}>
      {(overview) => (
        <SettingsSection separated>
          {syncedSettingViews(overview, m).map(({ setting, name, state, summary }) => (
            <ListRow
              key={setting}
              label={name}
              {...(state === "synced"
                ? {}
                : {
                    description: summary,
                    descriptionTone: state === "attention" ? "warning" : "muted",
                  })}
              onPress={() =>
                navigation.navigate("SettingsSyncedSetting", { environmentId, setting })
              }
            />
          ))}
        </SettingsSection>
      )}
    </SyncPage>
  );
}

/** Which machines take one setting from the others. */
export function SettingsSyncedSettingRouteScreen({
  route,
}: StaticScreenProps<{ readonly environmentId: EnvironmentId; readonly setting: string }>) {
  const { environmentId, setting } = route.params;
  const m = useMessages();
  return (
    <SyncPage environmentId={environmentId} title={syncedSettingName({ setting }, m)}>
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
  const gt = useGT();
  const m = useMessages();
  const { run, busy, canUpdate } = useUpdateSettingsSync(environmentId);
  const view = syncedSettingViews(overview, m).find((one) => one.setting === setting);
  if (view === undefined) return null;
  const except = (machine: EnvironmentId | null, excepted: boolean) =>
    void run({ type: "except", setting, environmentId: machine, excepted });
  return (
    <>
      <SettingsSection
        {...(view.off
          ? {
              footer: gt`Each machine keeps its own. Turn it on to give every machine this one's value.`,
            }
          : {})}
      >
        <ListToggleRow
          label={gt`Sync this setting`}
          value={!view.off}
          disabled={busy || !canUpdate}
          onValueChange={(on) => except(null, !on)}
        />
      </SettingsSection>
      {view.off ? null : (
        <SettingsSection separated title={gt`Machines`}>
          {view.machines.map((machine) => (
            <ListToggleRow
              key={machine.environmentId}
              label={machine.label}
              {...(machine.note === null ? {} : { description: machine.note })}
              value={machine.follows}
              disabled={busy || !canUpdate}
              onValueChange={(follows) => except(machine.environmentId, !follows)}
            />
          ))}
        </SettingsSection>
      )}
      {view.shareable && canUpdate ? (
        <SettingsSection>
          <ListActionRow
            label={gt`Share this value with the other machines`}
            loading={busy}
            onPress={() => void run({ type: "share", setting })}
          />
        </SettingsSection>
      ) : null}
    </>
  );
}

/** What turning sync on, or adding machines to it, changes on each one before it does. */
export function SettingsSyncPreviewRouteScreen({
  route,
}: StaticScreenProps<{
  readonly environmentId: EnvironmentId;
  readonly adding: ReadonlyArray<EnvironmentId>;
}>) {
  const { environmentId, adding } = route.params;
  const gt = useGT();
  return (
    <SyncPage environmentId={environmentId} title={gt`What changes`}>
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
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const loadPreview = useAtomCommand(settingsSyncEnvironment.preview, {
    label: "preview settings sync",
    reportFailure: false,
  });
  const update = useAtomCommand(settingsSyncEnvironment.update, {
    label: "turn on settings sync",
    reportFailure: false,
  });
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
    return loadPreview({ environmentId, input: next }).then((result) => {
      if (turn !== asked.current) return;
      setLoading(false);
      if (result._tag === "Success") setPreview(result.value);
      else if (!isAtomCommandInterrupted(result)) {
        setPreview(null);
        setError(atomCommandFailureMessage(result, m));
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
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks the server for the first preview once the page shows
  useEffect(() => askFirst(), []);
  const turnOn = async () => {
    if (preview === null) return;
    setSaving(true);
    const result = await update({
      environmentId,
      input: { type: "turn_on", ...choice, previewId: preview.id },
    });
    setSaving(false);
    if (result._tag === "Success") {
      if (navigation.isFocused()) navigation.goBack();
      return;
    }
    if (isAtomCommandInterrupted(result)) return;
    const message = atomCommandFailureMessage(result, m);
    // Something moved since the preview, so show what it would do now.
    await load(choice);
    setError(message);
  };
  const disabled = loading || saving;
  const machines = syncMachineRows(overview, m);
  return (
    <>
      {/* Members already have the shared values, so a machine that joins can only start there. */}
      {joining ? null : (
        <SettingsSection>
          <SettingsSelectRow
            label={gt`Start from`}
            value={
              machines.find((machine) => machine.environmentId === choice.startFrom)?.label ?? ""
            }
            disabled={saving}
            actions={machines.map((machine) => ({
              id: machine.environmentId,
              title: machine.label,
              state: machine.environmentId === choice.startFrom ? "on" : "off",
            }))}
            onSelect={(startFrom) => void load(syncChoiceFrom(choice, startFrom as EnvironmentId))}
          />
        </SettingsSection>
      )}
      {error === null ? null : (
        <SettingsSection>
          <ProblemRow
            title={gt`Could not do this`}
            reason={error}
            retry={() => void load(choice)}
          />
        </SettingsSection>
      )}
      {preview === null ? (
        loading ? (
          <SettingsSection>
            <ListActionRow label={gt`Comparing settings…`} loading onPress={() => undefined} />
          </SettingsSection>
        ) : null
      ) : (
        syncPreviewRows(overview, adding, choice, preview, m).map((row) => (
          <SettingsSection
            key={row.environmentId}
            separated
            title={row.label}
            {...(row.changes.length === 0 ? {} : { footer: gt`Turn one off to keep what it has.` })}
          >
            {row.optional ? (
              <ListToggleRow
                label={gt`Sync this machine`}
                {...(row.note === null ? {} : { description: row.note })}
                value={row.included}
                disabled={disabled}
                onValueChange={(included) =>
                  void load(syncChoiceWith(choice, row.environmentId, included))
                }
              />
            ) : row.note === null ? null : (
              <ListRowLayout label={row.note} />
            )}
            {row.changes.map((change) => (
              <ListToggleRow
                key={`${change.setting}/${change.entry ?? ""}`}
                label={syncedSettingName(change, m)}
                description={syncChangeText(change, m)}
                descriptionTone={change.risk === null ? "muted" : "warning"}
                value
                disabled={disabled}
                onValueChange={() =>
                  void load(syncChoiceExcept(choice, change.setting, row.environmentId, true))
                }
              />
            ))}
            {row.kept.map(({ setting }) => (
              <ListToggleRow
                key={setting}
                label={syncedSettingName({ setting }, m)}
                description={gt`Keeps its own value`}
                value={false}
                disabled={disabled}
                onValueChange={() =>
                  void load(syncChoiceExcept(choice, setting, row.environmentId, false))
                }
              />
            ))}
          </SettingsSection>
        ))
      )}
      <SettingsSection footer={gt`Nothing changes until you confirm.`}>
        <ListActionRow
          label={joining ? gt`Add to settings sync` : gt`Turn on settings sync`}
          loading={saving}
          disabled={preview === null || loading || choice.machines.length === 0}
          onPress={() => void turnOn()}
        />
      </SettingsSection>
    </>
  );
}
