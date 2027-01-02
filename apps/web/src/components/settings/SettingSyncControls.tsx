import { syncedSettingName } from "@t3tools/client-runtime/settings-sync-view";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { T, useGT, useMessages } from "gt-react";
import { useId } from "react";

import { type SettingSync, useUpdateSettingsSync } from "~/state/settingsSync";
import { InlineButton } from "../ui/button";
import { Switch } from "../ui/switch";

/** In a setting's popover: whether it syncs, and which machines keep their own value. */
export function SettingSyncControls({
  sync: { environmentId, settings, view },
  partial,
}: {
  /** From the machine whose value the others get when the setting syncs again. */
  readonly sync: SettingSync;
  /** The row shows only part of the setting, which syncs as a whole. */
  readonly partial: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const id = useId();
  const { run, busy, canUpdate } = useUpdateSettingsSync(environmentId);
  if (view === "never") {
    return (
      <p className="px-5 py-2.5 text-xs text-muted-foreground">
        <T>Each machine keeps its own. This setting never syncs.</T>
      </p>
    );
  }
  const except = (machine: EnvironmentId | null, excepted: boolean) =>
    void run(
      ...settings.map(
        (setting) => ({ type: "except", setting, environmentId: machine, excepted }) as const,
      ),
    );
  return (
    <section className="px-5 py-2.5 text-sm">
      <div className="flex items-center justify-between gap-3">
        <label htmlFor={`${id}-all`} className="font-medium text-foreground">
          <T>Sync this setting</T>
        </label>
        <Switch
          id={`${id}-all`}
          checked={!view.off}
          disabled={busy || !canUpdate}
          onCheckedChange={(on) => except(null, !on)}
        />
      </div>
      {partial ? (
        <p className="pt-0.5 text-xs text-muted-foreground">
          {gt`Together with the rest of “${{ name: syncedSettingName(view, m) }}”`}
        </p>
      ) : null}
      {view.off ? (
        <p className="pt-1 text-xs text-muted-foreground">
          <T>Each machine keeps its own. Turn it on to give every machine this value.</T>
        </p>
      ) : (
        <ul role="list" className="pt-1.5">
          {view.machines.map((machine, index) => (
            <li
              key={machine.environmentId}
              className="flex items-center justify-between gap-3 py-1 text-muted-foreground"
            >
              <label htmlFor={`${id}-${index}`} className="min-w-0">
                <span dir="auto" className="block truncate">
                  {machine.label}
                </span>
                {machine.note === null ? null : (
                  <span className="block text-xs text-muted-foreground/80">{machine.note}</span>
                )}
              </label>
              <Switch
                id={`${id}-${index}`}
                checked={machine.follows}
                disabled={busy || !canUpdate}
                onCheckedChange={(follows) => except(machine.environmentId, !follows)}
              />
            </li>
          ))}
        </ul>
      )}
      {view.shareable && canUpdate ? (
        <InlineButton
          className="mt-1"
          disabled={busy}
          onClick={() =>
            void run(...settings.map((setting) => ({ type: "share", setting }) as const))
          }
        >
          {gt`Share this value with the other machines`}
        </InlineButton>
      ) : null}
    </section>
  );
}
