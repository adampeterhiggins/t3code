import { useAtomValue } from "@effect/atom-react";
import type { StaticScreenProps } from "@react-navigation/native";
import {
  currentRestore,
  historyTransferSummary,
  historyTransferTitle,
} from "@t3tools/client-runtime/state/history-transfer";
import {
  type AtomCommandResult,
  atomCommandFailureMessage,
  isAtomCommandInterrupted,
} from "@t3tools/client-runtime/state/runtime";
import {
  isThreadBackupRunning,
  THREAD_BACKUP_DAY_CHOICES,
  THREAD_BACKUP_VERSION_CHOICES,
  threadBackupChoices,
  threadBackupSummary,
} from "@t3tools/client-runtime/state/thread-backups";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ThreadBackupSettings, ThreadBackupStatus } from "@t3tools/contracts/threadBackup";
import { part, plural, useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import * as Dialog from "../../components/ui/Dialog";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { useEnvironmentServerConfig } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import {
  historyTransferEnvironment,
  requestThreadBackupJob,
  threadBackupEnvironment,
  useThreadBackupStatus,
} from "../../state/threadBackups";
import { useAtomCommand } from "../../state/use-atom-command";
import { ProblemRow } from "./components/ProblemRow";
import { SettingsScreen } from "./components/SettingsScreen";
import { SettingsSection } from "./components/SettingsSection";
import { SettingsSelectRow } from "./components/SettingsSelectRow";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";

/** How one machine's thread backups stand. Turning them on and restoring need a computer. */
export function SettingsThreadBackupsRouteScreen({
  route,
}: StaticScreenProps<{ readonly environmentId: EnvironmentId }>) {
  const { environmentId } = route.params;
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const settings = useEnvironmentServerConfig(environmentId)?.settings.threadBackups;
  const status = useThreadBackupStatus(environmentId);
  return (
    <SettingsScreen title={gt`Thread backups`}>
      <ScreenScrollView
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerClassName="gap-6 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        {status.error ? (
          <SettingsSection>
            <ProblemRow title={gt`Could not load backups`} reason={status.error} />
          </SettingsSection>
        ) : status.data === null || settings === undefined ? (
          <SettingsSection>
            <ListActionRow label={gt`Loading backups…`} loading onPress={() => undefined} />
          </SettingsSection>
        ) : (
          <Backups environmentId={environmentId} settings={settings} status={status.data} />
        )}
      </ScreenScrollView>
    </SettingsScreen>
  );
}

function Backups({
  environmentId,
  settings,
  status,
}: {
  readonly environmentId: EnvironmentId;
  readonly settings: ThreadBackupSettings;
  readonly status: ThreadBackupStatus;
}) {
  const gt = useGT();
  const m = useMessages();
  const canStart = useAtomValue(threadBackupEnvironment.start.permissionAtom(environmentId));
  const canWrite = useAtomValue(serverEnvironment.updateSettings.permissionAtom(environmentId));
  const update = useAtomCommand(serverEnvironment.updateSettings, { reportFailure: false });
  const cancel = useAtomCommand(threadBackupEnvironment.cancel);
  const catchUp = useAtomCommand(threadBackupEnvironment.catchUp, { reportFailure: false });
  const canRestore = useAtomValue(threadBackupEnvironment.catchUp.permissionAtom(environmentId));
  const stopRestore = useAtomCommand(historyTransferEnvironment.cancel);
  const restore = currentRestore(
    useEnvironmentQuery(
      canRestore ? historyTransferEnvironment.status({ environmentId, input: {} }) : null,
    ).data,
  );
  const [starting, setStarting] = useState(false);
  const [catchingUp, setCatchingUp] = useState(false);
  const summary = threadBackupSummary(status, m);
  const running = isThreadBackupRunning(status);
  const ready = status.state === "ready";

  const report = (result: AtomCommandResult<unknown, unknown>, title: string) => {
    if (result._tag === "Success" || isAtomCommandInterrupted(result)) return;
    Dialog.alert(title, atomCommandFailureMessage(result, m));
  };
  const save = (patch: Partial<ThreadBackupSettings>) =>
    void update({ environmentId, input: { patch: { threadBackups: patch } } }).then((result) =>
      report(result, gt`Could not change the backup settings`),
    );
  const backUp = async () => {
    setStarting(true);
    const notice = await requestThreadBackupJob("backup", environmentId, {});
    setStarting(false);
    if (notice?.type === "error") Dialog.alert(notice.title, notice.detail);
  };
  const runCatchUp = async () => {
    setCatchingUp(true);
    const result = await catchUp({ environmentId, input: {} });
    setCatchingUp(false);
    report(result, gt`Could not catch up`);
  };
  const days = (count: number) =>
    gt`${plural({ count }, { one: part`${{ count }} day`, other: part`${{ count }} days` })}`;

  return (
    <>
      <SettingsSection
        separated
        footer={
          ready
            ? gt`Find and restore saved threads in Settings on desktop or web.`
            : gt`Set up backups in Settings on desktop or web.`
        }
      >
        <ListRowLayout
          label={summary.title}
          {...(summary.problem === null
            ? { description: summary.detail }
            : { problem: `${summary.detail} ${summary.problem}` })}
        />
        {ready && status.device !== null ? (
          <ListRowLayout label={gt`Storage device`} detail={status.device.label} />
        ) : null}
        {ready && canStart ? (
          running ? (
            <ListActionRow
              icon="stop.fill"
              label={gt`Stop`}
              onPress={() => void cancel({ environmentId, input: {} })}
            />
          ) : (
            <ListActionRow
              icon="arrow.clockwise"
              label={gt`Back up now`}
              loading={starting}
              onPress={() => void backUp()}
            />
          )
        ) : null}
      </SettingsSection>
      {ready ? (
        <>
          <SettingsSection
            footer={gt`Backs up what changed, once a day. When off, only threads whose backup behavior is Enabled are backed up every day.`}
          >
            <SettingsSwitchRow
              label={gt`Back up automatically`}
              value={settings.automatic}
              disabled={!canWrite}
              onValueChange={(automatic) => save({ automatic })}
            />
          </SettingsSection>
          <SettingsSection separated>
            <SettingsSelectRow
              label={gt`Versions to keep`}
              value={String(settings.keepVersions)}
              disabled={!canWrite}
              actions={threadBackupChoices(
                THREAD_BACKUP_VERSION_CHOICES,
                settings.keepVersions,
              ).map((count) => ({
                id: String(count),
                title: String(count),
                state: count === settings.keepVersions ? "on" : "off",
              }))}
              onSelect={(id) => save({ keepVersions: Number(id) })}
            />
            <SettingsSelectRow
              label={gt`Keep deleted threads for`}
              value={days(settings.keepDeletedDays)}
              disabled={!canWrite}
              actions={threadBackupChoices(THREAD_BACKUP_DAY_CHOICES, settings.keepDeletedDays).map(
                (count) => ({
                  id: String(count),
                  title: days(count),
                  state: count === settings.keepDeletedDays ? "on" : "off",
                }),
              )}
              onSelect={(id) => save({ keepDeletedDays: Number(id) })}
            />
          </SettingsSection>
          <SettingsSection
            separated
            footer={gt`Adds what other machines did to threads that are on this one too, after each backup. Threads carried on in both places are left alone.`}
          >
            <SettingsSwitchRow
              label={gt`Catch up from other machines`}
              value={settings.catchUp}
              disabled={!canWrite}
              onValueChange={(next) => save({ catchUp: next })}
            />
            {restore === null ? null : (
              <ListRowLayout
                label={historyTransferTitle(restore, m)}
                {...(restore.status === "failed"
                  ? { problem: historyTransferSummary(restore, m) }
                  : { description: historyTransferSummary(restore, m) })}
              />
            )}
            {restore?.status === "running" ? (
              <ListActionRow
                icon="stop.fill"
                label={gt`Stop`}
                onPress={() => void stopRestore({ environmentId, input: {} })}
              />
            ) : canStart ? (
              <ListActionRow
                icon="arrow.down.circle"
                label={gt`Catch up now`}
                loading={catchingUp}
                disabled={running}
                onPress={() => void runCatchUp()}
              />
            ) : null}
          </SettingsSection>
        </>
      ) : null}
    </>
  );
}
