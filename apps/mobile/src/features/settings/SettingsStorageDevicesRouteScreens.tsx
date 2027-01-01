import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { useFocusEffect, useNavigation, type StaticScreenProps } from "@react-navigation/native";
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
import { STORAGE_DEVICE_SYMBOL } from "@t3tools/client-runtime/machine-symbols";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { StorageDeviceSummary } from "@t3tools/contracts/storageDevice";
import { useGT, useMessages } from "gt-react-native";
import { type ReactNode, useCallback, useContext, useRef, useState } from "react";
import { Keyboard } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import * as Dialog from "../../components/ui/Dialog";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListInputRow } from "../../components/ui/ListInputRow";
import { ListRow } from "../../components/ui/ListRow";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { useEnvironmentQuery } from "../../state/query";
import { storageDeviceEnvironment } from "../../state/storageDevices";
import { useAtomCommand } from "../../state/use-atom-command";
import { ProblemRow } from "./components/ProblemRow";
import { SettingsScreen } from "./components/SettingsScreen";
import { SettingsSection } from "./components/SettingsSection";

type EnvironmentProps = StaticScreenProps<{ readonly environmentId: EnvironmentId }>;

function PageBody(props: { readonly children: ReactNode }) {
  const insets = useSafeAreaInsets();
  return (
    <ScreenScrollView
      contentInsetAdjustmentBehavior="automatic"
      automaticallyAdjustKeyboardInsets
      keyboardShouldPersistTaps="handled"
      showsVerticalScrollIndicator={false}
      className="flex-1"
      contentContainerClassName="gap-6 px-5 pt-4"
      contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
    >
      {props.children}
    </ScreenScrollView>
  );
}

/** The devices that keep threads and desktop updates for an environment and those linked to it. */
export function SettingsStorageDevicesRouteScreen({ route }: EnvironmentProps) {
  const { environmentId } = route.params;
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const registry = useContext(RegistryContext);
  const listAtom = storageDeviceEnvironment.list({ environmentId, input: {} });
  const list = useEnvironmentQuery(listAtom);
  // Linked machines share devices without telling this client, so showing the page asks again.
  useFocusEffect(
    useCallback(() => {
      if (!registry.get(listAtom).waiting) registry.refresh(listAtom);
    }, [listAtom, registry]),
  );
  const canAdd = useAtomValue(storageDeviceEnvironment.add.permissionAtom(environmentId));
  const canRemove = useAtomValue(storageDeviceEnvironment.remove.permissionAtom(environmentId));
  const removeDevice = useAtomCommand(storageDeviceEnvironment.remove, {
    label: "remove storage device",
    reportFailure: false,
  });
  const [removing, setRemoving] = useState<ReadonlySet<string>>(new Set());

  const remove = async (device: StorageDeviceSummary) => {
    setRemoving((ids) => new Set(ids).add(device.id));
    const result = await removeDevice({ environmentId, input: { id: device.id } });
    setRemoving((ids) => new Set([...ids].filter((id) => id !== device.id)));
    if (result._tag === "Success") {
      const notice = storageDeviceRemovalNotice(device.label, result.value, m);
      if (notice !== null) Dialog.alert(notice.title, notice.detail);
    } else if (!isAtomCommandInterrupted(result)) {
      Dialog.alert(gt`Could not remove the device`, atomCommandFailureMessage(result, m));
    }
  };
  const confirmRemove = (device: StorageDeviceSummary) =>
    void Dialog.confirm({
      title: gt`Remove ${{ label: device.label }}?`,
      message: gt`Your machines stop using it for backups and updates. What is saved there stays.`,
      confirmText: gt`Remove`,
      destructive: true,
      onConfirm: () => void remove(device),
    });
  const open = (device: StorageDeviceSummary) =>
    Dialog.alert(
      device.label,
      [
        storageDeviceStatusText(device, m),
        storageDevicePlace(device),
        ...(device.sharedBy === null
          ? []
          : [gt`Added on ${{ environment: device.sharedBy.label }}`]),
      ].join("\n"),
      [
        { text: gt`Close`, style: "cancel" },
        ...(canRemove && device.sharedBy === null
          ? [
              {
                text: gt`Remove`,
                style: "destructive" as const,
                onPress: () => confirmRemove(device),
              },
            ]
          : []),
      ],
    );

  return (
    <SettingsScreen title={gt`Storage devices`}>
      <PageBody>
        <SettingsSection
          separated
          footer={gt`Always-on places for thread backups, threads you move there, and desktop updates. Agents never run there.`}
        >
          {canAdd ? (
            <ListRow
              icon="plus"
              label={gt`Add a storage device`}
              onPress={() => navigation.navigate("SettingsStorageDeviceNew", { environmentId })}
            />
          ) : null}
          {list.error ? (
            <ProblemRow title={gt`Could not load storage devices`} reason={list.error} />
          ) : list.data === null ? (
            <ListActionRow label={gt`Loading storage devices…`} loading onPress={() => undefined} />
          ) : (
            list.data.devices.map((device) => {
              const status = storageDeviceStatusText(device, m);
              return (
                <ListRow
                  key={device.id}
                  icon={STORAGE_DEVICE_SYMBOL}
                  label={device.label}
                  oneLine
                  disabled={removing.has(device.id)}
                  {...(device.status === "reachable"
                    ? { description: status }
                    : { problem: status })}
                  onPress={() => open(device)}
                />
              );
            })
          )}
        </SettingsSection>
      </PageBody>
    </SettingsScreen>
  );
}

/** Adds a device over SSH. The password lives only in this page's state and is sent once. */
export function SettingsStorageDeviceNewRouteScreen({ route }: EnvironmentProps) {
  const { environmentId } = route.params;
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const canAdd = useAtomValue(storageDeviceEnvironment.add.permissionAtom(environmentId));
  const add = useAtomCommand(storageDeviceEnvironment.add, {
    label: "add storage device",
    // The failure cause holds the request, and with it the password; keep it out of the console.
    reportFailure: false,
    reportDefect: false,
  });
  const [draft, setDraft] = useState(EMPTY_STORAGE_DEVICE_DRAFT);
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const input = storageDeviceInput(draft, password);
  const ready = canAdd && input !== null;
  const update = (patch: Partial<StorageDeviceDraft>) => {
    setDraft((current) => ({ ...current, ...patch }));
    setError(null);
  };
  const submit = async () => {
    if (inFlight.current || !canAdd || input === null) return;
    Keyboard.dismiss();
    inFlight.current = true;
    setBusy(true);
    setError(null);
    const result = await add({ environmentId, input });
    inFlight.current = false;
    setBusy(false);
    if (result._tag === "Success") {
      setPassword("");
      if (navigation.isFocused()) navigation.goBack();
    } else {
      setError(
        isAtomCommandInterrupted(result)
          ? gt`The connection dropped before this finished.`
          : atomCommandFailureMessage(result, m),
      );
    }
  };
  return (
    <SettingsScreen
      title={gt`Add a storage device`}
      confirm={{
        label: gt`Add`,
        disabled: !ready,
        loading: busy,
        onPress: () => void submit(),
      }}
    >
      <PageBody>
        <SettingsSection
          separated
          problem={error ?? storageDeviceDraftProblem(draft, m) ?? undefined}
          footer={gt`It needs SSH turned on. It can keep thread backups and desktop updates, and your linked machines use it too.`}
        >
          <ListInputRow
            label={gt`Address`}
            keyboard="url"
            value={draft.address}
            onChangeText={(address) => update({ address })}
            placeholder="nas.local"
            disabled={busy}
          />
          <ListInputRow
            label={gt({ context: "what to call a device" })`Name`}
            value={draft.label}
            onChangeText={(label) => update({ label })}
            placeholder={input === null ? gt`Optional` : input.label}
            disabled={busy}
          />
        </SettingsSection>
        <SettingsSection
          separated
          footer={gt`Used once, to let your machines in with their own keys. It is not saved.`}
        >
          <ListInputRow
            label={gt`Username`}
            keyboard="verbatim"
            value={draft.username}
            onChangeText={(username) => update({ username })}
            disabled={busy}
          />
          <ListInputRow
            label={gt`Password`}
            keyboard="verbatim"
            secret
            saving={busy}
            value={password}
            onChangeText={(next) => {
              setPassword(next);
              setError(null);
            }}
            disabled={busy}
          />
        </SettingsSection>
        <SettingsSection footer={gt`In that user's home folder, unless it starts with /.`}>
          <ListInputRow
            label={gt`Folder`}
            keyboard="verbatim"
            value={draft.folder}
            onChangeText={(folder) => update({ folder })}
            disabled={busy}
          />
        </SettingsSection>
      </PageBody>
    </SettingsScreen>
  );
}
