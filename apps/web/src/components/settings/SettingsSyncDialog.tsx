import {
  type SyncChoice,
  syncChangeLines,
  syncChoiceExcept,
  syncChoiceFrom,
  syncChoiceWith,
  syncedSettingName,
  syncHeldText,
  syncMachineRows,
  syncPreviewRows,
  syncRiskText,
} from "@t3tools/client-runtime/settings-sync-view";
import {
  atomCommandFailureMessage,
  isAtomCommandInterrupted,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { SettingsSyncOverview, SettingsSyncPreview } from "@t3tools/contracts/settingsSync";
import { getMessages, T, useGT, useMessages } from "gt-react";
import { useEffect, useEffectEvent, useId, useRef, useState } from "react";

import { settingsSyncEnvironment } from "~/state/settingsSync";
import { useAtomCommand } from "~/state/use-atom-command";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";

/** Shows what turning sync on, or adding machines to it, changes on each one before it does. */
export function SettingsSyncDialog({
  environmentId,
  overview,
  adding,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly overview: SettingsSyncOverview;
  readonly adding: ReadonlyArray<EnvironmentId>;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const id = useId();
  const loadPreview = useAtomCommand(settingsSyncEnvironment.preview, {
    label: "preview settings sync",
    reportFailure: false,
  });
  const update = useAtomCommand(settingsSyncEnvironment.update, {
    label: "turn on settings sync",
    reportFailure: false,
  });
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
    return loadPreview({ environmentId, input: next }).then(async (result) => {
      if (turn !== asked.current) return;
      setLoading(false);
      if (result._tag === "Success") setPreview(result.value);
      else if (!isAtomCommandInterrupted(result)) {
        setPreview(null);
        setError(atomCommandFailureMessage(result, await getMessages()));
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
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks the server for the first preview once the dialog shows
  useEffect(() => askFirst(), []);
  const turnOn = async () => {
    if (preview === null) return;
    setSaving(true);
    const result = await update({
      environmentId,
      input: { type: "turn_on", ...choice, previewId: preview.id },
    });
    setSaving(false);
    if (result._tag === "Success") return onClose();
    if (isAtomCommandInterrupted(result)) return;
    const message = atomCommandFailureMessage(result, await getMessages());
    // Something moved since the preview, so show what it would do now.
    await load(choice);
    setError(message);
  };
  const machines = syncMachineRows(overview, m);
  // Members already have the shared values, so a machine that joins can only start from those.
  const sources = overview.on ? [] : machines;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) onClose();
      }}
    >
      <DialogPopup className="max-w-xl">
        <DialogHeader>
          <DialogTitle>
            {overview.on ? gt`Add to settings sync` : gt`Turn on settings sync`}
          </DialogTitle>
          <DialogDescription>
            <T>This is what changes on each machine. Nothing changes until you confirm.</T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="space-y-4">
            {sources.length > 1 ? (
              <div className="flex items-center justify-between gap-3">
                <span id={`${id}-from`} className="text-sm font-medium text-foreground">
                  <T>Start from the settings of</T>
                </span>
                <Select
                  value={choice.startFrom}
                  disabled={saving}
                  onValueChange={(next) => {
                    if (next === null) return;
                    void load(syncChoiceFrom(choice, next as EnvironmentId));
                  }}
                >
                  <SelectTrigger className="w-auto min-w-40" aria-labelledby={`${id}-from`}>
                    <SelectValue>
                      {(selected: string | null) => (
                        <span dir="auto">
                          {machines.find((machine) => machine.environmentId === selected)?.label}
                        </span>
                      )}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup align="end" alignItemWithTrigger={false}>
                    {sources.map((machine) => (
                      <SelectItem key={machine.environmentId} value={machine.environmentId}>
                        <span dir="auto">{machine.label}</span>
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </div>
            ) : null}
            {error === null ? null : (
              <p role="alert" className="text-sm text-destructive-foreground">
                {error}
              </p>
            )}
            {preview === null ? (
              error === null ? (
                <p role="status" className="text-sm text-muted-foreground">
                  <T>Comparing settings…</T>
                </p>
              ) : (
                <Button size="sm" variant="outline" onClick={() => void load(choice)}>
                  {gt`Try again`}
                </Button>
              )
            ) : (
              syncPreviewRows(overview, adding, choice, preview, m).map((row) => (
                <MachinePreview
                  key={row.environmentId}
                  row={row}
                  onInclude={(included) =>
                    void load(syncChoiceWith(choice, row.environmentId, included))
                  }
                  onKeep={(setting, kept) =>
                    void load(syncChoiceExcept(choice, setting, row.environmentId, kept))
                  }
                  disabled={saving || loading}
                />
              ))
            )}
          </div>
        </DialogPanel>
        <DialogFooter>
          <DialogClose render={<Button variant="outline" disabled={saving} />}>
            {gt`Cancel`}
          </DialogClose>
          <Button
            disabled={preview === null || loading || saving || choice.machines.length === 0}
            onClick={() => void turnOn()}
          >
            {overview.on
              ? gt`Add`
              : saving
                ? gt`Turning on…`
                : gt({ context: "verb, starts settings sync" })`Turn on`}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function MachinePreview({
  row: { label, included, optional, note, changes, kept },
  onInclude,
  onKeep,
  disabled,
}: {
  readonly row: ReturnType<typeof syncPreviewRows>[number];
  readonly onInclude: (included: boolean) => void;
  readonly onKeep: (setting: string, kept: boolean) => void;
  readonly disabled: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const id = useId();
  return (
    <section className="rounded-lg border border-border/60">
      <div className="flex items-center gap-2 px-3 py-2">
        {optional ? (
          <Checkbox
            id={id}
            checked={included}
            disabled={disabled}
            onCheckedChange={(checked) => onInclude(checked === true)}
          />
        ) : null}
        <label htmlFor={id} className="min-w-0 flex-1 truncate text-sm font-medium" dir="auto">
          {label}
        </label>
        <span className="text-xs text-muted-foreground">{note}</span>
      </div>
      {changes.length + kept.length > 0 ? (
        <ul role="list" className="divide-y divide-border/40 border-t border-border/60">
          {changes.map((change) => (
            <li
              key={`${change.setting}/${change.entry ?? ""}`}
              className="flex items-center justify-between gap-3 py-2 ps-3 pe-1.5"
            >
              <div className="min-w-0 space-y-0.5">
                <p className="text-sm text-foreground">{syncedSettingName(change, m)}</p>
                {syncChangeLines(change, m).map((line) => (
                  <p
                    key={line.part ?? ""}
                    className="text-xs break-words text-muted-foreground"
                    dir="ltr"
                  >
                    {line.part === null ? null : `${line.part}: `}
                    {line.before} → <span className="text-foreground">{line.after}</span>
                  </p>
                ))}
                {change.held === null ? null : (
                  <p className="text-xs text-muted-foreground">{syncHeldText(change.held, m)}</p>
                )}
                {change.risk === null ? null : (
                  <p className="text-xs text-warning-foreground">{syncRiskText(change.risk, m)}</p>
                )}
              </div>
              <Button
                size="xs"
                variant="ghost"
                className="shrink-0"
                disabled={disabled}
                onClick={() => onKeep(change.setting, true)}
              >
                {gt`Keep its own`}
              </Button>
            </li>
          ))}
          {kept.map(({ setting }) => (
            <li key={setting} className="flex items-center justify-between gap-3 py-2 ps-3 pe-1.5">
              <div className="min-w-0 space-y-0.5">
                <p className="text-sm text-muted-foreground">{syncedSettingName({ setting }, m)}</p>
                <p className="text-xs text-muted-foreground">
                  <T>Keeps its own value</T>
                </p>
              </div>
              <Button
                size="xs"
                variant="ghost"
                className="shrink-0"
                disabled={disabled}
                onClick={() => onKeep(setting, false)}
              >
                {gt({ context: "verb, syncs a setting" })`Sync`}
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
