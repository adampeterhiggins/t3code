import { useAtomValue } from "@effect/atom-react";
import {
  atomCommandFailureMessage,
  isAtomCommandInterrupted,
  runAtomCommand,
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
import { STORAGE_DEVICE_SYMBOL } from "@t3tools/client-runtime/machine-symbols";
import type { StorageDeviceSummary } from "@t3tools/contracts/storageDevice";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg } from "gt-i18n";
import { useNavigation, useRoute } from "nitro-ui-navigation";
import type { StackNavigationProp } from "nitro-ui-navigation";
import { View } from "nitro-ui-renderer";
import { useEffect, useRef, useState } from "react";

import { m as mNow, useMessages } from "../../i18n/messages.ts";
import { useAppForeground, useIsFocused } from "../../lib/screenState.ts";
import type { SettingsRoutes } from "../../routes.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { storageDeviceEnvironment } from "../../state/storageDevices.ts";
import { GroupedRow, GroupedSection } from "../../ui/Grouped.tsx";
import { NavigationBar } from "../../ui/NavigationBar.tsx";
import { useTheme } from "../../ui/theme.ts";
import { alert, confirm, dismissKeyboard, showAlert } from "../../ui/uikit.ts";
import { FieldRow, SettingsPage } from "./controls.tsx";
import { ProblemRow } from "./ProblemRow.tsx";

/** The devices that keep threads and desktop updates for an environment and those linked to it. */
export function StorageDevicesScreen() {
  const { environmentId } = useRoute().params as SettingsRoutes["StorageDevices"];
  const m = useMessages();
  const theme = useTheme();
  const navigation = useNavigation<StackNavigationProp<SettingsRoutes>>();
  const listAtom = storageDeviceEnvironment.list({ environmentId, input: {} });
  const result = useAtomValue(listAtom);
  const devices = AsyncResult.getOrElse(result, () => null)?.devices ?? null;
  const canAdd = useAtomValue(storageDeviceEnvironment.add.permissionAtom(environmentId));
  const canRemove = useAtomValue(storageDeviceEnvironment.remove.permissionAtom(environmentId));
  const [removing, setRemoving] = useState<ReadonlySet<string>>(new Set());
  const focused = useIsFocused();
  const foreground = useAppForeground();
  const shown = focused && foreground;
  // Linked machines share devices without telling this client, so showing the page asks again.
  useEffect(() => {
    if (shown && !appAtomRegistry.get(listAtom).waiting) appAtomRegistry.refresh(listAtom);
  }, [shown, listAtom]);

  const remove = async (device: StorageDeviceSummary) => {
    const confirmed = await confirm({
      title: m(msg`Remove ${{ label: device.label }}?`),
      message: m(
        msg("Your machines stop using it for backups and updates. What is saved there stays."),
      ),
      confirmText: m(msg("Remove")),
      destructive: true,
    });
    if (!confirmed) return;
    setRemoving((ids) => new Set(ids).add(device.id));
    const removed = await runAtomCommand(
      appAtomRegistry,
      storageDeviceEnvironment.remove,
      { environmentId, input: { id: device.id } },
      { reportFailure: false },
    );
    setRemoving((ids) => new Set([...ids].filter((id) => id !== device.id)));
    if (removed._tag === "Success") {
      const notice = storageDeviceRemovalNotice(device.label, removed.value, mNow);
      if (notice !== null) alert(notice.title, notice.detail);
    } else if (!isAtomCommandInterrupted(removed)) {
      alert(mNow(msg("Could not remove the device")), atomCommandFailureMessage(removed, mNow));
    }
  };
  const open = async (device: StorageDeviceSummary) => {
    const actions =
      canRemove && device.sharedBy === null
        ? [
            {
              title: m(msg("Remove")),
              style: "destructive" as const,
              run: () => void remove(device),
            },
          ]
        : [];
    const choice = await showAlert(
      device.label,
      [
        storageDeviceStatusText(device, m),
        storageDevicePlace(device),
        ...(device.sharedBy === null
          ? []
          : [m(msg`Added on ${{ environment: device.sharedBy.label }}`)]),
      ].join("\n"),
      [{ title: m(msg("Close")), style: "cancel" }, ...actions],
    );
    actions[choice - 1]?.run();
  };

  return (
    <SettingsPage>
      <GroupedSection
        separated
        footer={m(
          msg(
            "Always-on places for thread backups, threads you move there, and desktop updates. Agents never run there.",
          ),
        )}
      >
        {canAdd ? (
          <GroupedRow
            key="add"
            icon="plus"
            title={m(msg("Add a storage device"))}
            chevron
            onPress={() => navigation.push("StorageDeviceNew", { environmentId })}
          />
        ) : null}
        {result._tag === "Failure" ? (
          <ProblemRow
            key="problem"
            title={m(msg("Could not load storage devices"))}
            reason={atomCommandFailureMessage(result, m)}
          />
        ) : devices === null ? (
          <GroupedRow key="loading" title={m(msg("Loading storage devices…"))} disabled />
        ) : null}
        {(devices ?? []).map((device) => (
          <GroupedRow
            key={device.id}
            icon={STORAGE_DEVICE_SYMBOL}
            title={device.label}
            subtitle={storageDeviceStatusText(device, m)}
            subtitleLines={1}
            {...(device.status === "reachable" ? {} : { subtitleColor: theme.danger })}
            disabled={removing.has(device.id)}
            chevron
            onPress={() => void open(device)}
          />
        ))}
      </GroupedSection>
    </SettingsPage>
  );
}

/** Adds a device over SSH. The password stays out of state and logs, and is sent once. */
export function StorageDeviceNewScreen() {
  const { environmentId } = useRoute().params as SettingsRoutes["StorageDeviceNew"];
  const m = useMessages();
  const navigation = useNavigation();
  const canAdd = useAtomValue(storageDeviceEnvironment.add.permissionAtom(environmentId));
  const [draft, setDraft] = useState(EMPTY_STORAGE_DEVICE_DRAFT);
  const password = useRef("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const preview = storageDeviceInput(draft, "");
  const ready = canAdd && preview !== null;
  const update = (patch: Partial<StorageDeviceDraft>) => {
    setDraft((current) => ({ ...current, ...patch }));
    setError(null);
  };
  const submit = async () => {
    const input = storageDeviceInput(draft, password.current);
    if (inFlight.current || !canAdd || input === null) return;
    dismissKeyboard();
    inFlight.current = true;
    setBusy(true);
    setError(null);
    const result = await runAtomCommand(
      appAtomRegistry,
      storageDeviceEnvironment.add,
      { environmentId, input },
      // The failure cause holds the request, and with it the password; keep it out of the console.
      { reportFailure: false, reportDefect: false },
    );
    inFlight.current = false;
    setBusy(false);
    if (result._tag === "Success") {
      if (navigation.isFocused()) navigation.goBack();
    } else {
      setError(
        isAtomCommandInterrupted(result)
          ? mNow(msg("The connection dropped before this finished."))
          : atomCommandFailureMessage(result, mNow),
      );
    }
  };
  return (
    <View layout={{ flex: 1 }}>
      <NavigationBar
        itemStyle="standard"
        title={{ text: m(msg("Add a storage device")) }}
        confirm={{
          label: m(msg("Add")),
          disabled: !ready,
          busyLabel: busy ? m(msg("Connecting…")) : undefined,
          onPress: () => void submit(),
        }}
      />
      <SettingsPage>
        <GroupedSection
          key="device"
          separated
          problem={error ?? storageDeviceDraftProblem(draft, m) ?? undefined}
          footer={m(
            msg(
              "It needs SSH turned on. It can keep thread backups and desktop updates, and your linked machines use it too.",
            ),
          )}
        >
          <FieldRow
            key="address"
            label={m(msg("Address"))}
            placeholder="nas.local"
            defaultValue={draft.address}
            verbatim
            disabled={busy}
            onChange={(address) => update({ address })}
          />
          <FieldRow
            key="name"
            label={m(msg({ context: "what to call a device" })`Name`)}
            placeholder={preview === null ? m(msg("Optional")) : preview.label}
            defaultValue={draft.label}
            disabled={busy}
            onChange={(label) => update({ label })}
          />
        </GroupedSection>
        <GroupedSection
          key="login"
          separated
          footer={m(
            msg("Used once, to let your machines in with their own keys. It is not saved."),
          )}
        >
          <FieldRow
            key="username"
            label={m(msg("Username"))}
            defaultValue={draft.username}
            verbatim
            disabled={busy}
            onChange={(username) => update({ username })}
          />
          <FieldRow
            key="password"
            label={m(msg("Password"))}
            defaultValue=""
            secret
            disabled={busy}
            onChange={(next) => {
              password.current = next;
              setError(null);
            }}
          />
        </GroupedSection>
        <GroupedSection
          key="folder"
          footer={m(msg("In that user's home folder, unless it starts with /."))}
        >
          <FieldRow
            label={m(msg("Folder"))}
            defaultValue={draft.folder}
            verbatim
            disabled={busy}
            onChange={(folder) => update({ folder })}
          />
        </GroupedSection>
      </SettingsPage>
    </View>
  );
}
