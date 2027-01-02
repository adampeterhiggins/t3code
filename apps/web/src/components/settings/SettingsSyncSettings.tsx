import {
  syncExceptions,
  syncMachineRows,
  syncProblems,
} from "@t3tools/client-runtime/settings-sync-view";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { SettingsSyncOverview } from "@t3tools/contracts/settingsSync";
import { T, useGT, useMessages } from "gt-react";
import { useState } from "react";

import { requestConfirmDialog } from "~/confirmDialog";
import {
  useSettingsSyncHosts,
  useSettingsSyncOverview,
  useUpdateSettingsSync,
} from "~/state/settingsSync";
import { ConnectionStatusDot } from "../ConnectionStatusDot";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { ITEM_ROW_CLASSNAME, ITEM_ROW_INNER_CLASSNAME } from "./itemRows";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { SettingsSyncDialog } from "./SettingsSyncDialog";

const TONE_DOTS = {
  fine: "bg-success",
  attention: "bg-warning",
  quiet: "bg-muted-foreground/30",
} as const;

/** Every linked machine answers the same, so the first one that can is asked for all of them. */
export function SettingsSyncSettings() {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const host = useSettingsSyncHosts()[0]?.environmentId ?? null;
  const overview = useSettingsSyncOverview(host);
  if (host === null) return null;
  return (
    <SettingsSection {...searchableSetting("settings-sync")}>
      {overview === null ? (
        <SettingsRow title={gt`Loading settings sync…`} role="status" />
      ) : (
        <SettingsSyncRows key={host} environmentId={host} overview={overview} />
      )}
    </SettingsSection>
  );
}

function SettingsSyncRows({
  environmentId,
  overview,
}: {
  readonly environmentId: EnvironmentId;
  readonly overview: SettingsSyncOverview;
}) {
  const gt = useGT();
  const m = useMessages();
  const { run, busy, canUpdate } = useUpdateSettingsSync(environmentId);
  // The machines the dialog adds, or every one when it turns sync on.
  const [adding, setAdding] = useState<ReadonlyArray<EnvironmentId> | null>(null);
  const machines = syncMachineRows(overview, m);
  const problems = overview.on ? syncProblems(overview, m) : [];
  const exceptions = overview.on ? syncExceptions(overview, m) : [];
  const alone = machines.length < 2;
  const turnOff = async () => {
    const confirmed = await (requestConfirmDialog(
      gt`Turn off settings sync? Every machine keeps the settings it has now.`,
    ) ?? Promise.resolve(false));
    if (confirmed) await run({ type: "turn_off" });
  };
  const remove = async (machine: EnvironmentId, label: string) => {
    const confirmed = await (requestConfirmDialog(
      gt`Stop syncing settings with ${{ label }}? It keeps the settings it has now.`,
    ) ?? Promise.resolve(false));
    if (confirmed) await run({ type: "remove_machine", environmentId: machine });
  };
  return (
    <>
      <SettingsRow
        title={gt`Keep settings the same on every machine`}
        description={gt`Change a setting on one machine and the others follow. What belongs to one machine stays there, such as its folders, network access and sign-ins.`}
        status={alone && !overview.on ? gt`Link another machine first.` : null}
        control={
          <Switch
            checked={overview.on}
            disabled={busy || !canUpdate || (alone && !overview.on)}
            aria-label={gt`Keep settings the same on every machine`}
            onCheckedChange={(on) => {
              if (!on) void turnOff();
              else {
                setAdding(
                  overview.machines.filter(({ here }) => !here).map((one) => one.environmentId),
                );
              }
            }}
          />
        }
      />
      {overview.on
        ? machines.map((machine) => (
            <div key={machine.environmentId} className={ITEM_ROW_CLASSNAME}>
              <div className={ITEM_ROW_INNER_CLASSNAME}>
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex min-h-5 items-center gap-1.5">
                    <ConnectionStatusDot
                      tooltipText={machine.status}
                      dotClassName={TONE_DOTS[machine.tone]}
                      pingClassName={null}
                    />
                    <h3 className="text-sm font-medium text-foreground" dir="auto">
                      {machine.label}
                    </h3>
                  </div>
                  <p className="text-xs text-muted-foreground">{machine.status}</p>
                </div>
                {!canUpdate || machine.here ? null : machine.member ? (
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={busy}
                    onClick={() => void remove(machine.environmentId, machine.label)}
                  >
                    {gt`Stop syncing`}
                  </Button>
                ) : (
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={busy}
                    onClick={() => setAdding([machine.environmentId])}
                  >
                    {gt`Add`}
                  </Button>
                )}
              </div>
            </div>
          ))
        : null}
      {problems.map((problem) => (
        <div key={problem.key} className={ITEM_ROW_CLASSNAME}>
          <div className={ITEM_ROW_INNER_CLASSNAME}>
            <div className="min-w-0 flex-1 space-y-1">
              <h3 className="text-sm font-medium text-foreground">{problem.name}</h3>
              <p className="text-xs text-warning-foreground">
                <span dir="auto">{problem.machine}</span> · {problem.reason}
              </p>
            </div>
            {problem.shareable && canUpdate ? (
              <Button
                size="xs"
                variant="outline"
                disabled={busy}
                onClick={() => void run({ type: "share", setting: problem.setting })}
              >
                {gt({ context: "verb, sends a setting to the other machines" })`Share`}
              </Button>
            ) : null}
          </div>
        </div>
      ))}
      {overview.on ? (
        <div className={ITEM_ROW_CLASSNAME}>
          <h3 className="text-sm font-medium text-foreground">
            <T>Exceptions</T>
          </h3>
          {exceptions.length === 0 ? (
            <p className="pt-1 text-xs text-muted-foreground">
              <T>Everything syncs. To keep a setting apart, use the layers icon beside it.</T>
            </p>
          ) : (
            <ul role="list" className="pt-1">
              {exceptions.map((exception) => (
                <li
                  key={exception.setting}
                  className="flex items-center justify-between gap-3 py-1.5"
                >
                  <div className="min-w-0">
                    <p className="text-sm text-foreground">{exception.name}</p>
                    <p className="text-xs text-muted-foreground" dir="auto">
                      {exception.everyMachine
                        ? gt`Each machine keeps its own`
                        : `${gt`Keeps its own value`} · ${exception.machines.join(", ")}`}
                    </p>
                  </div>
                  {canUpdate ? (
                    <Button
                      size="xs"
                      variant="ghost"
                      disabled={busy}
                      onClick={() => void run(...exception.undo)}
                    >
                      {gt`Sync again`}
                    </Button>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}
      {adding === null ? null : (
        <SettingsSyncDialog
          environmentId={environmentId}
          overview={overview}
          adding={adding}
          onClose={() => setAdding(null)}
        />
      )}
    </>
  );
}
