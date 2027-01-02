import { useAtomValue } from "@effect/atom-react";
import {
  historyTransferSummary,
  historyTransferTitle,
} from "@t3tools/client-runtime/state/history-transfer";
import {
  type AtomCommandResult,
  atomCommandFailureMessage,
  isAtomCommandInterrupted,
  runAtomCommand,
} from "@t3tools/client-runtime/state/runtime";
import {
  isThreadBackupRunning,
  THREAD_BACKUP_DAY_CHOICES,
  THREAD_BACKUP_VERSION_CHOICES,
  threadBackupChoices,
  threadBackupSummary,
} from "@t3tools/client-runtime/state/thread-backups";
import type { ThreadBackupSettings } from "@t3tools/contracts/threadBackup";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg, part, plural } from "gt-i18n";
import { useRoute } from "nitro-ui-navigation";
import { useState } from "react";

import { m as mNow, useMessages } from "../../i18n/messages.ts";
import type { SettingsRoutes } from "../../routes.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import {
  historyTransferEnvironment,
  requestThreadBackupJob,
  threadBackupEnvironment,
  useCurrentRestore,
  useThreadBackupStatus,
} from "../../state/threadBackups.ts";
import { GroupedRow, GroupedSection } from "../../ui/Grouped.tsx";
import { alert } from "../../ui/uikit.ts";
import { ActionRow, ChoiceMenuRow, SettingsPage, TextBlock, ToggleRow } from "./controls.tsx";
import { ProblemRow } from "./ProblemRow.tsx";

const QUIET = { reportFailure: false } as const;

function report(result: AtomCommandResult<unknown, unknown>, title: string) {
  if (result._tag === "Success" || isAtomCommandInterrupted(result)) return;
  alert(title, atomCommandFailureMessage(result, mNow));
}

/** How one machine's thread backups stand. Turning them on and restoring need a computer. */
export function ThreadBackupsScreen() {
  const { environmentId } = useRoute().params as SettingsRoutes["ThreadBackups"];
  const m = useMessages();
  const settings = useAtomValue(serverEnvironment.configValueAtom(environmentId))?.settings
    .threadBackups;
  const result = useThreadBackupStatus(environmentId);
  const status = AsyncResult.getOrElse(result, () => null);
  const canStart = useAtomValue(threadBackupEnvironment.start.permissionAtom(environmentId));
  const canWrite = useAtomValue(serverEnvironment.updateSettings.permissionAtom(environmentId));
  const restore = useCurrentRestore(environmentId);
  const [starting, setStarting] = useState(false);
  const [catchingUp, setCatchingUp] = useState(false);

  const save = (patch: Partial<ThreadBackupSettings>) =>
    void runAtomCommand(
      appAtomRegistry,
      serverEnvironment.updateSettings,
      { environmentId, input: { patch: { threadBackups: patch } } },
      QUIET,
    ).then((saved) => report(saved, mNow(msg("Could not change the backup settings"))));
  const backUp = async () => {
    setStarting(true);
    const notice = await requestThreadBackupJob("backup", environmentId, {});
    setStarting(false);
    if (notice?.type === "error") alert(notice.title, notice.detail ?? "");
  };
  const catchUp = async () => {
    setCatchingUp(true);
    const caughtUp = await runAtomCommand(
      appAtomRegistry,
      threadBackupEnvironment.catchUp,
      { environmentId, input: {} },
      QUIET,
    );
    setCatchingUp(false);
    report(caughtUp, mNow(msg("Could not catch up")));
  };
  const days = (count: number) =>
    m(msg`${plural({ count }, { one: part`${{ count }} day`, other: part`${{ count }} days` })}`);

  if (status === null || settings === undefined) {
    return (
      <SettingsPage>
        <GroupedSection>
          {result._tag === "Failure" ? (
            <ProblemRow
              title={m(msg("Could not load backups"))}
              reason={atomCommandFailureMessage(result, m)}
            />
          ) : (
            <GroupedRow title={m(msg("Loading backups…"))} disabled />
          )}
        </GroupedSection>
      </SettingsPage>
    );
  }
  const summary = threadBackupSummary(status, m);
  const ready = status.state === "ready";
  const running = isThreadBackupRunning(status);
  return (
    <SettingsPage>
      <GroupedSection
        key="status"
        separated
        footer={
          ready
            ? m(msg("Find and restore saved threads in Settings on desktop or web."))
            : m(msg("Set up backups in Settings on desktop or web."))
        }
      >
        <TextBlock
          key="summary"
          title={summary.title}
          lines={[summary.detail, summary.problem]}
          {...(summary.problem === null ? {} : { tone: "danger" as const })}
        />
        {ready && status.device !== null ? (
          <GroupedRow key="device" title={m(msg("Storage device"))} detail={status.device.label} />
        ) : null}
        {!ready || !canStart ? null : running ? (
          <ActionRow
            key="stop"
            icon="stop.fill"
            title={m(msg("Stop"))}
            onPress={() =>
              void runAtomCommand(appAtomRegistry, threadBackupEnvironment.cancel, {
                environmentId,
                input: {},
              })
            }
          />
        ) : (
          <ActionRow
            key="start"
            icon="arrow.clockwise"
            title={m(msg("Back up now"))}
            busy={starting}
            spinner
            onPress={() => void backUp()}
          />
        )}
      </GroupedSection>
      {ready ? (
        <GroupedSection
          key="automatic"
          footer={m(
            msg(
              "Backs up what changed, once a day. When off, only threads whose backup behavior is Enabled are backed up every day.",
            ),
          )}
        >
          <ToggleRow
            title={m(msg("Back up automatically"))}
            value={settings.automatic}
            disabled={!canWrite}
            onChange={(automatic) => save({ automatic })}
          />
        </GroupedSection>
      ) : null}
      {ready ? (
        <GroupedSection key="kept" separated>
          <ChoiceMenuRow
            key="versions"
            label={m(msg("Versions to keep"))}
            options={threadBackupChoices(THREAD_BACKUP_VERSION_CHOICES, settings.keepVersions).map(
              (count) => ({ id: String(count), title: String(count) }),
            )}
            selected={String(settings.keepVersions)}
            disabled={!canWrite}
            onSelect={(id) => save({ keepVersions: Number(id) })}
          />
          <ChoiceMenuRow
            key="deleted"
            label={m(msg("Keep deleted threads for"))}
            options={threadBackupChoices(THREAD_BACKUP_DAY_CHOICES, settings.keepDeletedDays).map(
              (count) => ({ id: String(count), title: days(count) }),
            )}
            selected={String(settings.keepDeletedDays)}
            disabled={!canWrite}
            onSelect={(id) => save({ keepDeletedDays: Number(id) })}
          />
        </GroupedSection>
      ) : null}
      {ready ? (
        <GroupedSection
          key="catch-up"
          separated
          footer={m(
            msg(
              "Adds what other machines did to threads that are on this one too, after each backup. Threads carried on in both places are left alone.",
            ),
          )}
        >
          <ToggleRow
            key="automatic"
            title={m(msg("Catch up from other machines"))}
            value={settings.catchUp}
            disabled={!canWrite}
            onChange={(next) => save({ catchUp: next })}
          />
          {restore === null ? null : (
            <TextBlock
              key="restore"
              title={historyTransferTitle(restore, m)}
              lines={[historyTransferSummary(restore, m)]}
              {...(restore.status === "failed" ? { tone: "danger" as const } : {})}
            />
          )}
          {restore?.status === "running" ? (
            <ActionRow
              key="stop"
              icon="stop.fill"
              title={m(msg("Stop"))}
              onPress={() =>
                void runAtomCommand(appAtomRegistry, historyTransferEnvironment.cancel, {
                  environmentId,
                  input: {},
                })
              }
            />
          ) : canStart ? (
            <ActionRow
              key="now"
              icon="arrow.down.circle"
              title={m(msg("Catch up now"))}
              busy={catchingUp}
              spinner
              disabled={running}
              onPress={() => void catchUp()}
            />
          ) : null}
        </GroupedSection>
      ) : null}
    </SettingsPage>
  );
}
