import {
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
  offersThreadBackups,
  THREAD_BACKUP_DAY_CHOICES,
  THREAD_BACKUP_VERSION_CHOICES,
  threadBackupChoices,
  threadBackupSummary,
} from "@t3tools/client-runtime/state/thread-backups";
import { AuthEnvironmentMaintainScope, AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ThreadBackupSettings as Settings } from "@t3tools/contracts/threadBackup";
import { T, part, plural, useGT, useMessages } from "gt-react";
import { HardDriveIcon } from "lucide-react";
import { useState } from "react";

import { requestConfirmDialog } from "../../confirmDialog";
import type { EnvironmentPresentation } from "../../state/environments";
import { historyCancel, historyTransferStatus } from "../../state/historyTransfer";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { threadBackupEnvironment, useThreadBackupStatus } from "../../state/threadBackups";
import { useAtomCommand } from "../../state/use-atom-command";
import { ShowRecoveryCode } from "../threadBackups/RecoveryCode";
import { SavedThreadsDialog } from "../threadBackups/SavedThreadsDialog";
import { runThreadBackupJob } from "../threadBackups/threadBackupActions";
import { TurnOnThreadBackups } from "../threadBackups/TurnOnThreadBackups";
import { Button } from "../ui/button";
import { Dialog, DialogPopup } from "../ui/dialog";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { ImportForm } from "./HistoryTransferSettings";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { useSettingsScope } from "./SettingsScopeContext";
import { SettingsScopeNotice } from "./SettingsScopeNotice";
import { useSearchableSetting } from "./settingsSearch";

/** Copies of a machine's threads on a storage device, and the threads that live there. */
export function ThreadBackupSettings() {
  const gt = useGT();
  const searchable = useSearchableSetting();
  const { scope, connectedEnvironments } = useSettingsScope();
  const supported = connectedEnvironments.filter(({ serverConfig }) =>
    offersThreadBackups(serverConfig),
  );
  if (scope.kind === "project" || scope.kind === "checkout" || supported.length === 0) return null;
  const [environment] = supported;
  return (
    <SettingsSection {...searchable("thread-backups")}>
      {connectedEnvironments.length === 1 && environment ? (
        <BackupRows key={environment.environmentId} environment={environment} />
      ) : (
        <SettingsScopeNotice
          inline
          target="environment"
          eligibleEnvironmentIds={supported.map(({ environmentId }) => environmentId)}
          renderEnvironmentDetail={(environmentId) => (
            <BackupStanding environmentId={environmentId} />
          )}
        >
          {gt`Each machine backs up its own threads.`}
        </SettingsScopeNotice>
      )}
    </SettingsSection>
  );
}

/** One machine's backups in a line, to see all of them at once. */
function BackupStanding({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const messages = useMessages();
  const status = useThreadBackupStatus(environmentId).data;
  if (status === null) return null;
  if (status.state === "off") return gt`Not backed up`;
  const { tone, title, detail } = threadBackupSummary(status, messages);
  if (tone === "busy") return `${title} · ${detail}`;
  if (tone === "ok") return detail;
  return (
    <span className="text-warning-foreground">{status.state === "ready" ? detail : title}</span>
  );
}

type OpenDialog =
  | { readonly kind: "turn-on" | "browse" }
  | { readonly kind: "restore"; readonly from: EnvironmentId | undefined };

function BackupRows({ environment }: { readonly environment: EnvironmentPresentation }) {
  const gt = useGT();
  const messages = useMessages();
  const { environmentId, label } = environment;
  const settings = environment.serverConfig?.settings.threadBackups;
  const canMaintain = useEnvironmentScope(environmentId, AuthEnvironmentMaintainScope);
  const canWrite = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const status = useThreadBackupStatus(environmentId).data;
  const update = useAtomCommand(serverEnvironment.updateSettings, { reportFailure: false });
  const cancel = useAtomCommand(threadBackupEnvironment.cancel);
  const catchUp = useAtomCommand(threadBackupEnvironment.catchUp, { reportFailure: false });
  const transfer = useEnvironmentQuery(
    canMaintain ? historyTransferStatus({ environmentId, input: {} }) : null,
  ).data?.job;
  const stopTransfer = useAtomCommand(historyCancel);
  const [dialog, setDialog] = useState<OpenDialog | null>(null);
  if (settings === undefined || status === null) {
    return <SettingsRow title={gt`Loading backups…`} role="status" />;
  }

  const report = (result: AtomCommandResult<unknown, unknown>, title: string) => {
    if (result._tag === "Success" || isAtomCommandInterrupted(result)) return;
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title,
        description: atomCommandFailureMessage(result, messages),
      }),
    );
  };
  const save = (patch: Partial<Settings>) =>
    void update({ environmentId, input: { patch: { threadBackups: patch } } }).then((result) =>
      report(result, gt`Could not change the backup settings`),
    );
  const summary = threadBackupSummary(status, messages);
  const running = isThreadBackupRunning(status);
  const ready = status.state === "ready";
  const turnOff = async () => {
    const question = [
      gt`Stop backing up ${{ machine: label }}? What is already saved stays on the storage device.`,
      ...(status.storedThreads > 0
        ? [
            gt`${plural(
              { count: status.storedThreads },
              {
                one: part`${{ count: status.storedThreads }} thread lives there. It opens again once backups are back on.`,
                other: part`${{ count: status.storedThreads }} threads live there. They open again once backups are back on.`,
              },
            )}`,
          ]
        : []),
    ].join(" ");
    if (await (requestConfirmDialog(question) ?? Promise.resolve(false))) save({ deviceId: null });
  };

  return (
    <>
      <SettingsRow
        title={summary.title}
        description={
          <span className={summary.tone === "busy" ? "tabular-nums" : undefined}>
            {summary.detail}
          </span>
        }
        status={
          summary.problem === null ? (
            canMaintain ? undefined : (
              gt`This connection is not allowed to maintain the machine.`
            )
          ) : (
            <span className="text-warning-foreground">{summary.problem}</span>
          )
        }
        control={
          running ? (
            <Button
              variant="outline"
              size="sm"
              disabled={!canMaintain}
              onClick={() => void cancel({ environmentId, input: {} })}
            >
              <T>Stop</T>
            </Button>
          ) : ready ? (
            <Button
              variant="outline"
              size="sm"
              disabled={!canMaintain}
              onClick={() => void runThreadBackupJob("backup", environmentId, {})}
            >
              <T>Back up now</T>
            </Button>
          ) : (
            <Button
              size="sm"
              variant={status.state === "off" ? "outline" : "default"}
              disabled={!canMaintain}
              onClick={() => setDialog({ kind: "turn-on" })}
            >
              {status.state === "off"
                ? gt`Turn on…`
                : status.state === "needs-code"
                  ? gt`Enter code…`
                  : gt`Choose a device…`}
            </Button>
          )
        }
      />
      {ready && status.device !== null ? (
        <SettingsRow
          title={gt`Storage device`}
          description={gt`Where this machine's backups go, and the threads you move off it.`}
          control={
            <div className="flex min-w-0 items-center gap-3">
              <span className="flex min-w-0 items-center gap-1.5 text-sm">
                <HardDriveIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                <span className="truncate" dir="auto">
                  {status.device.label}
                </span>
              </span>
              <Button
                variant="outline"
                size="sm"
                disabled={!canMaintain || running}
                onClick={() => setDialog({ kind: "turn-on" })}
              >
                <T>Change…</T>
              </Button>
            </div>
          }
        />
      ) : null}
      {ready ? (
        <>
          <SettingsRow
            title={gt`Back up automatically`}
            description={gt`Backs up what changed, once a day. When off, only threads whose backup behavior is Enabled are backed up every day.`}
            control={
              <Switch
                checked={settings.automatic}
                disabled={!canWrite}
                onCheckedChange={(automatic) => save({ automatic })}
                aria-label={gt`Back up automatically`}
              />
            }
          />
          <SettingsRow
            title={gt`Versions to keep`}
            description={gt`How many earlier versions of each thread stay, to go back to.`}
            control={
              <NumberSelect
                label={gt`Versions to keep`}
                value={settings.keepVersions}
                choices={THREAD_BACKUP_VERSION_CHOICES}
                text={String}
                disabled={!canWrite}
                onChange={(keepVersions) => save({ keepVersions })}
              />
            }
          />
          <SettingsRow
            title={gt`Keep deleted threads for`}
            description={gt`How long a thread can still be restored after you delete it here.`}
            control={
              <NumberSelect
                label={gt`Keep deleted threads for`}
                value={settings.keepDeletedDays}
                choices={THREAD_BACKUP_DAY_CHOICES}
                text={(days) =>
                  gt`${plural(
                    { count: days },
                    { one: part`${{ count: days }} day`, other: part`${{ count: days }} days` },
                  )}`
                }
                disabled={!canWrite}
                onChange={(keepDeletedDays) => save({ keepDeletedDays })}
              />
            }
          />
          <SettingsRow
            title={gt`Saved threads`}
            description={gt`Find a thread from any of your machines, restore it, or go back to an earlier version.`}
            control={
              <Button
                variant="outline"
                size="sm"
                disabled={!canMaintain}
                onClick={() => setDialog({ kind: "browse" })}
              >
                <T>Browse…</T>
              </Button>
            }
          />
          <SettingsRow
            title={gt`Catch up from other machines`}
            description={gt`Adds what other machines did to threads that are on this one too, after each backup. Threads carried on in both places are left alone.`}
            status={
              transfer?.purpose === "catch-up" && transfer.status !== "completed" ? (
                <span className="tabular-nums">
                  {`${historyTransferTitle(transfer, messages)} · ${historyTransferSummary(transfer, messages)}`}
                </span>
              ) : status.behindThreads > 0 ? (
                gt`${plural(
                  { count: status.behindThreads },
                  {
                    one: part`${{ count: status.behindThreads }} thread went on elsewhere.`,
                    other: part`${{ count: status.behindThreads }} threads went on elsewhere.`,
                  },
                )}`
              ) : undefined
            }
            control={
              <div className="flex items-center gap-3">
                {transfer?.purpose === "catch-up" && transfer.status === "running" ? (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => void stopTransfer({ environmentId, input: {} })}
                  >
                    <T>Stop</T>
                  </Button>
                ) : (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={!canMaintain || running || transfer?.status === "running"}
                    onClick={() =>
                      void catchUp({ environmentId, input: {} }).then((result) =>
                        report(result, gt`Could not catch up`),
                      )
                    }
                  >
                    <T>Catch up now</T>
                  </Button>
                )}
                <Switch
                  checked={settings.catchUp}
                  disabled={!canWrite}
                  onCheckedChange={(next) => save({ catchUp: next })}
                  aria-label={gt`Catch up from other machines automatically`}
                />
              </div>
            }
          />
          <SettingsRow
            title={gt`Recovery code`}
            description={gt`Opens the backups on a machine that has never used them. It is the same for all your machines.`}
            control={
              <ShowRecoveryCode
                environmentId={environmentId}
                machine={label}
                disabled={!canMaintain}
              />
            }
          />
        </>
      ) : null}
      {status.state === "off" ? null : (
        <SettingsRow
          title={gt`Turn off backups`}
          description={gt`What is already saved stays on the storage device until you delete it.`}
          control={
            <Button
              variant="outline"
              size="sm"
              disabled={!canWrite || running}
              onClick={() => void turnOff()}
            >
              <T>Turn off…</T>
            </Button>
          }
        />
      )}
      <Dialog open={dialog !== null} onOpenChange={(open) => !open && setDialog(null)}>
        <DialogPopup className={dialog?.kind === "browse" ? "max-w-2xl" : undefined}>
          {dialog?.kind === "turn-on" ? (
            <TurnOnThreadBackups
              environmentId={environmentId}
              deviceId={status.device?.id}
              changing={ready}
              onClose={() => setDialog(null)}
            />
          ) : dialog?.kind === "browse" ? (
            <SavedThreadsDialog
              environmentId={environmentId}
              onRestoreAll={(from) => setDialog({ kind: "restore", from })}
            />
          ) : dialog?.kind === "restore" ? (
            <ImportForm
              environment={environment}
              device={status.device?.label ?? gt`Storage device`}
              initialPlace="device"
              from={dialog.from}
              onStarted={() => setDialog(null)}
            />
          ) : null}
        </DialogPopup>
      </Dialog>
    </>
  );
}

function NumberSelect({
  label,
  value,
  choices,
  text,
  disabled,
  onChange,
}: {
  readonly label: string;
  readonly value: number;
  readonly choices: ReadonlyArray<number>;
  readonly text: (value: number) => string;
  readonly disabled: boolean;
  readonly onChange: (value: number) => void;
}) {
  return (
    <Select
      value={String(value)}
      disabled={disabled}
      onValueChange={(next) => next !== null && onChange(Number(next))}
    >
      <SelectTrigger size="sm" className="w-auto" aria-label={label}>
        <SelectValue>{text(value)}</SelectValue>
      </SelectTrigger>
      <SelectPopup align="end" alignItemWithTrigger={false}>
        {threadBackupChoices(choices, value).map((choice) => (
          <SelectItem key={choice} value={String(choice)}>
            {text(choice)}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}
