import { useAtomValue } from "@effect/atom-react";
import {
  atomCommandFailureMessage,
  isAtomCommandInterrupted,
} from "@t3tools/client-runtime/state/runtime";
import {
  EMPTY_STORAGE_DEVICE_DRAFT,
  type StorageDeviceDraft,
  storageDeviceDraftProblem,
  storageDeviceInput,
  storageDevicePlace,
  storageDeviceRemovalNotice,
  storageDeviceStatusText,
} from "@t3tools/client-runtime/state/storageDevices";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { StorageDeviceSummary } from "@t3tools/contracts/storageDevice";
import { useNavigate } from "@tanstack/react-router";
import { PlusIcon } from "lucide-react";
import { getMessages, T, useGT, useMessages } from "gt-react";
import { type ReactNode, useId, useRef, useState } from "react";

import { requestConfirmDialog } from "~/confirmDialog";
import { useLiveRefresh } from "~/hooks/useLiveRefresh";
import { useEnvironmentQuery } from "~/state/query";
import { storageDeviceEnvironment, useStorageDeviceHosts } from "~/state/storageDevices";
import { readCanBackUpThreads, readOffersThreadBackups } from "~/state/threadBackups";
import { useAtomCommand } from "~/state/use-atom-command";
import { textDirection } from "../../textDirection";
import { ConnectionStatusDot } from "../ConnectionStatusDot";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  DialogTrigger,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { ITEM_ROW_CLASSNAME, ITEM_ROW_INNER_CLASSNAME } from "./itemRows";
import { SecretInput } from "./SecretInput";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

/**
 * Devices that keep thread backups, threads and desktop updates. Linked machines share theirs, so one machine's
 * list is usually the whole fleet's, and a picker reaches the others.
 */
export function StorageDevicesSettings() {
  const hosts = useStorageDeviceHosts();
  const [picked, setPicked] = useState<EnvironmentId | null>(null);
  const host = hosts.find(({ environmentId }) => environmentId === picked) ?? hosts[0];
  if (host === undefined) return null;
  return (
    <StorageDevicesSection
      key={host.environmentId}
      environmentId={host.environmentId}
      hostPicker={
        hosts.length > 1 ? (
          <HostPicker hosts={hosts} value={host.environmentId} onChange={setPicked} />
        ) : null
      }
    />
  );
}

function HostPicker({
  hosts,
  value,
  onChange,
}: {
  readonly hosts: ReturnType<typeof useStorageDeviceHosts>;
  readonly value: EnvironmentId;
  readonly onChange: (value: EnvironmentId) => void;
}) {
  const gt = useGT();
  return (
    <Select
      value={value}
      onValueChange={(next) => {
        if (next !== null) onChange(next as EnvironmentId);
      }}
    >
      <SelectTrigger size="xs" className="w-auto" aria-label={gt`Show the devices of`}>
        <SelectValue>
          {(selected: string | null) => (
            <span dir="auto">
              {hosts.find(({ environmentId }) => environmentId === selected)?.label}
            </span>
          )}
        </SelectValue>
      </SelectTrigger>
      <SelectPopup align="end" alignItemWithTrigger={false}>
        {hosts.map(({ environmentId, label }) => (
          <SelectItem key={environmentId} value={environmentId} hideIndicator>
            <span dir="auto">{label}</span>
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

function StorageDevicesSection({
  environmentId,
  hostPicker,
}: {
  readonly environmentId: EnvironmentId;
  readonly hostPicker: ReactNode;
}) {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const devices = useEnvironmentQuery(
    storageDeviceEnvironment.list({ environmentId, input: {} }),
    useMessages(),
  );
  // Linked machines share devices without telling this client, so showing the panel asks again.
  useLiveRefresh(
    () => {
      if (!devices.isPending) devices.refresh();
    },
    { key: `storage-devices:${environmentId}`, intervalMs: null, refreshOnShow: true },
  );
  const canAdd = useAtomValue(storageDeviceEnvironment.add.permissionAtom(environmentId));
  return (
    <SettingsSection
      {...searchableSetting("storage-devices")}
      description={gt`Always-on places for thread backups, threads you move there, and desktop updates. Agents never run there.`}
      headerAction={
        <div className="flex items-center gap-2">
          {hostPicker}
          {canAdd ? <AddStorageDevice environmentId={environmentId} /> : null}
        </div>
      }
    >
      {devices.error ? (
        <SettingsRow title={gt`Could not load storage devices`} description={devices.error} />
      ) : !devices.data ? (
        <SettingsRow title={gt`Loading storage devices…`} role="status" />
      ) : devices.data.devices.length === 0 ? (
        <SettingsRow
          title={gt`No storage devices`}
          description={gt`Add a NAS or another always-on machine you can reach over SSH. Your machines can back up threads to it, move threads there, and update from it while the others sleep.`}
        />
      ) : (
        devices.data.devices.map((device) => (
          <StorageDeviceRow key={device.id} environmentId={environmentId} device={device} />
        ))
      )}
    </SettingsSection>
  );
}

function StorageDeviceRow({
  environmentId,
  device,
}: {
  readonly environmentId: EnvironmentId;
  readonly device: StorageDeviceSummary;
}) {
  const gt = useGT();
  const m = useMessages();
  const canRemove = useAtomValue(storageDeviceEnvironment.remove.permissionAtom(environmentId));
  const removeDevice = useAtomCommand(storageDeviceEnvironment.remove, {
    label: "remove storage device",
  });
  const [busy, setBusy] = useState(false);
  const status = storageDeviceStatusText(device, m);
  const remove = async () => {
    const confirmed = await (requestConfirmDialog(
      gt`Remove ${{ label: device.label }}? Your machines stop using it for backups and updates. What is saved there stays.`,
      { variant: "destructive" },
    ) ?? Promise.resolve(false));
    if (!confirmed) return;
    setBusy(true);
    const result = await removeDevice({ environmentId, input: { id: device.id } });
    setBusy(false);
    const messages = await getMessages();
    if (result._tag === "Success") {
      const notice = storageDeviceRemovalNotice(device.label, result.value, messages);
      if (notice !== null) {
        toastManager.add({ type: "warning", title: notice.title, description: notice.detail });
      }
    } else if (!isAtomCommandInterrupted(result)) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Could not remove the device`,
          description: atomCommandFailureMessage(result, messages),
        }),
      );
    }
  };
  return (
    <div className={ITEM_ROW_CLASSNAME} tabIndex={-1}>
      <div className={ITEM_ROW_INNER_CLASSNAME}>
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex min-h-5 items-center gap-1.5">
            <ConnectionStatusDot
              tooltipText={status}
              dotClassName={device.status === "reachable" ? "bg-success" : "bg-muted-foreground/30"}
              pingClassName={null}
            />
            <h3 className="text-sm font-medium text-foreground" dir={textDirection(device.label)}>
              {device.label}
            </h3>
          </div>
          <p className="text-xs text-muted-foreground">
            {status}
            {device.sharedBy === null
              ? null
              : ` · ${gt`Added on ${{ environment: device.sharedBy.label }}`}`}
          </p>
          <p className="truncate text-xs text-muted-foreground/80">{storageDevicePlace(device)}</p>
        </div>
        {canRemove && device.sharedBy === null ? (
          <div className="flex w-full shrink-0 items-center gap-2 sm:w-auto sm:justify-end">
            <Button
              size="xs"
              variant="destructive-outline"
              disabled={busy}
              onClick={() => void remove()}
            >
              {busy ? gt`Removing…` : gt`Remove`}
            </Button>
          </div>
        ) : null}
      </div>
    </div>
  );
}

function AddStorageDevice({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const m = useMessages();
  const formId = useId();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(EMPTY_STORAGE_DEVICE_DRAFT);
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Enter then a click can both run before a re-render; this guard is synchronous.
  const inFlight = useRef(false);
  const navigate = useNavigate();
  const add = useAtomCommand(storageDeviceEnvironment.add, {
    label: "add storage device",
    // The failure cause holds the request, and with it the password; keep it out of the console.
    reportFailure: false,
    reportDefect: false,
  });
  const input = storageDeviceInput(draft, password);
  const problem = error ?? storageDeviceDraftProblem(draft, m);
  const update = (patch: Partial<StorageDeviceDraft>) => {
    setDraft({ ...draft, ...patch });
    setError(null);
  };
  const changeOpen = (next: boolean) => {
    if (!next && busy) return;
    setOpen(next);
    if (next) return;
    setDraft(EMPTY_STORAGE_DEVICE_DRAFT);
    setPassword("");
    setError(null);
  };
  const submit = async () => {
    if (inFlight.current || input === null) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    const result = await add({ environmentId, input });
    inFlight.current = false;
    setBusy(false);
    if (result._tag === "Success") {
      // Most people add one to keep their threads safe, and that is switched on elsewhere.
      const offersBackups =
        readOffersThreadBackups(environmentId) && !readCanBackUpThreads(environmentId);
      const toast = toastManager.add({
        type: "success",
        title: gt`Added ${{ label: result.value.label }}`,
        ...(offersBackups
          ? {
              description: gt`You can back up this machine's threads there.`,
              actionProps: {
                children: gt`Set up backups`,
                onClick: () => {
                  toastManager.close(toast);
                  void navigate({
                    to: "/settings/maintenance",
                    search: { machine: environmentId },
                    hash: "thread-backups",
                  });
                },
              },
            }
          : {}),
      });
      setOpen(false);
      setDraft(EMPTY_STORAGE_DEVICE_DRAFT);
      setPassword("");
    } else if (!isAtomCommandInterrupted(result)) {
      setError(atomCommandFailureMessage(result, await getMessages()));
    }
  };
  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogTrigger
        render={
          <Button size="xs" variant="default">
            <PlusIcon className="size-3" />
            {gt`Add`}
          </Button>
        }
      />
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>
            <T>Add a storage device</T>
          </DialogTitle>
          <DialogDescription>
            <T>
              It needs SSH turned on. It can keep thread backups and desktop updates, and your
              linked machines use it too.
            </T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <form
            id={formId}
            className="space-y-4"
            autoComplete="off"
            onSubmit={(event) => {
              event.preventDefault();
              void submit();
            }}
          >
            <Field label={gt`Address`}>
              <Input
                value={draft.address}
                onChange={(event) => update({ address: event.target.value })}
                placeholder="nas.local"
                disabled={busy}
                autoFocus
                nativeInput
                spellCheck={false}
              />
            </Field>
            <Field label={gt({ context: "what to call a device" })`Name`}>
              <Input
                value={draft.label}
                onChange={(event) => update({ label: event.target.value })}
                placeholder={input === null ? gt`Optional` : input.label}
                disabled={busy}
                nativeInput
                spellCheck={false}
              />
            </Field>
            <Field label={gt`Username`}>
              <Input
                value={draft.username}
                onChange={(event) => update({ username: event.target.value })}
                disabled={busy}
                autoCapitalize="off"
                nativeInput
                spellCheck={false}
              />
            </Field>
            <Field
              label={gt`Password`}
              hint={gt`Used once, to let your machines in with their own keys. It is not saved.`}
            >
              <SecretInput
                data-broadcast-field
                value={password}
                onChange={(event) => {
                  setPassword(event.target.value);
                  setError(null);
                }}
                placeholder=""
                disabled={busy}
                nativeInput
              />
            </Field>
            <Field
              label={gt`Folder`}
              hint={gt`In that user's home folder, unless it starts with /.`}
            >
              <Input
                value={draft.folder}
                onChange={(event) => update({ folder: event.target.value })}
                disabled={busy}
                nativeInput
                spellCheck={false}
              />
            </Field>
            {problem === null ? null : (
              <p role="alert" className="text-xs text-destructive-foreground">
                {problem}
              </p>
            )}
          </form>
        </DialogPanel>
        <DialogFooter variant="bare">
          <DialogClose disabled={busy} render={<Button variant="outline" type="button" />}>
            <T>Cancel</T>
          </DialogClose>
          <Button form={formId} type="submit" disabled={busy || input === null}>
            {busy ? gt`Connecting…` : gt`Add`}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function Field({
  label,
  hint,
  children,
}: {
  readonly label: string;
  readonly hint?: string;
  readonly children: ReactNode;
}) {
  return (
    <label className="block space-y-1.5">
      <span className="block text-xs font-medium text-foreground">{label}</span>
      {children}
      {hint === undefined ? null : (
        <span className="block text-xs text-muted-foreground">{hint}</span>
      )}
    </label>
  );
}
