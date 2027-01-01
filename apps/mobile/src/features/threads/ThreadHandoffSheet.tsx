import { useAtomValue } from "@effect/atom-react";
import { StackActions, useNavigation, type StaticScreenProps } from "@react-navigation/native";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { STORAGE_DEVICE_SYMBOL } from "@t3tools/client-runtime/machine-symbols";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { resolveEnvironmentMachineKind } from "@t3tools/contracts/server";
import * as Haptics from "expo-haptics";
import { msg, T, useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Platform, Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { ENVIRONMENT_MACHINE_SYMBOLS } from "../../components/environmentMachineIcons";
import { type AppSymbolName, SymbolView } from "../../components/ui/AppSymbol";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { useHandoffProject } from "./useHandoffProject";
import { AppBar } from "../../components/ui/AppBar";
import { AppText as Text } from "../../components/ui/AppText";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { NativeStackScreenOptions } from "../../native/StackHeader";
import { useThreadShell } from "../../state/entities";
import { useEnvironments } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { environmentServerConfigsAtom } from "../../state/server";
import {
  requestThreadBackupJob,
  useCanBackUpThreads,
  useStoredThreadMachines,
  useThreadBackupStatus,
} from "../../state/threadBackups";
import { threadHandoffEnvironment, useCanMoveThreads } from "../../state/threadHandoff";
import { useAtomCommand } from "../../state/use-atom-command";
import { useQueuedThreadKeys } from "../../state/use-thread-outbox";

const TITLE = msg("Move to location");

const STORAGE_DEVICE = "storage-device";

type HandoffTarget = { readonly environmentId: EnvironmentId; readonly threadId: ThreadId };

function LocationRow(props: {
  readonly icon: AppSymbolName;
  readonly label: string;
  readonly detail: string | null;
  readonly busy: boolean;
  readonly disabled: boolean;
  readonly onPress: () => void;
}) {
  const gt = useGT();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: props.disabled, busy: props.busy }}
      disabled={props.disabled}
      onPress={props.onPress}
      className="flex-row items-center gap-3 border-b border-border py-3.5 active:opacity-70 disabled:opacity-50"
    >
      <SymbolView
        name={props.icon}
        size={20}
        tintColorClassName="accent-icon-muted"
        type="monochrome"
      />
      <View className="flex-1">
        <Text className="text-base font-t3-bold text-foreground">
          {props.busy ? gt`Moving to ${{ machine: props.label }}…` : props.label}
        </Text>
        {props.detail === null ? null : (
          <Text className="text-xs text-foreground-muted">{props.detail}</Text>
        )}
      </View>
    </Pressable>
  );
}

/**
 * Where a thread can go: a linked machine or a storage device, or from a device to a machine.
 * A move to a linked machine closes the sheet, and the thread's own notice shows how it goes.
 */
export function ThreadHandoffSheet({ route }: StaticScreenProps<HandoffTarget>) {
  const { environmentId, threadId } = route.params;
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const { presentationById } = useEnvironments();
  const thread = useThreadShell({ environmentId, threadId });
  const storedOn = thread?.storedOn ?? null;
  const canMove = useCanMoveThreads(environmentId) && storedOn === null;
  const canStore = useCanBackUpThreads(environmentId) && storedOn === null;
  const backups = useThreadBackupStatus(canStore ? environmentId : null).data;
  const device = backups?.state === "ready" ? backups.device : null;
  const machines = useStoredThreadMachines(thread);
  const here = useAtomValue(
    environmentServerConfigsAtom,
    (configs) => configs.get(environmentId)?.environment.label ?? "",
  );
  const [moving, setMoving] = useState<string | null>(null);
  const targets = useEnvironmentQuery(
    canMove ? threadHandoffEnvironment.options({ environmentId, input: { threadId } }) : null,
  );
  const start = useAtomCommand(threadHandoffEnvironment.start, { reportFailure: false });
  const [picked, setPicked] = useState<EnvironmentId>();
  const [starting, setStarting] = useState<EnvironmentId | null>(null);
  const [error, setError] = useState<string | null>(null);
  // A message in the outbox exists only on this device, and a moved thread refuses it.
  const outboxWaiting = useQueuedThreadKeys().has(scopedThreadKey(environmentId, threadId));
  const close = () => navigation.goBack();

  const choose = async (target: EnvironmentId, projectId?: ProjectId) => {
    void Haptics.selectionAsync();
    setStarting(target);
    setError(null);
    const result = await start({
      environmentId,
      input: { threadId, environmentId: target, ...(projectId === undefined ? {} : { projectId }) },
    });
    setStarting(null);
    if (result._tag === "Success") {
      // Dismissed meanwhile, a plain goBack would pop the screen underneath instead.
      if (navigation.isFocused()) close();
      return;
    }
    if (isAtomCommandInterrupted(result)) return;
    const failure = squashAtomCommandFailure(result);
    setError(failure instanceof Error ? failure.message : gt`Could not move the thread.`);
  };

  /** To the storage device, or from it to a machine. */
  const moveStored = async (kind: "store" | "bring-back", target: EnvironmentId) => {
    void Haptics.selectionAsync();
    setMoving(kind === "store" ? STORAGE_DEVICE : target);
    setError(null);
    const notice = await requestThreadBackupJob(kind, target, { threadIds: [threadId] });
    setMoving(null);
    if (notice?.type === "error") {
      if (navigation.isFocused()) setError(notice.detail ?? notice.title);
      else Dialog.alert(notice.title, notice.detail);
    } else if (notice !== null && navigation.isFocused()) {
      if (target === environmentId) close();
      else navigation.dispatch(StackActions.replace("Thread", { environmentId: target, threadId }));
    }
  };
  const symbolOf = (id: EnvironmentId) =>
    ENVIRONMENT_MACHINE_SYMBOLS[
      resolveEnvironmentMachineKind(presentationById.get(id)?.serverConfig ?? null)
    ];
  const busy = starting !== null || moving !== null;

  const options = targets.data?.options ?? [];
  const chosen = options.find((option) => option.environmentId === picked);
  const needsProject = chosen?.projectSelectionRequired === true;
  const project = useHandoffProject(
    { environmentId, threadId },
    picked,
    needsProject,
    busy || outboxWaiting,
    chosen?.projectChoices,
  );
  const content = (
    <ScrollView
      className="flex-1"
      contentInsetAdjustmentBehavior={Platform.OS === "ios" ? "automatic" : "never"}
      contentContainerClassName="px-5 pt-4"
      contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 16) + 8 }}
    >
      <Text className="pb-2 text-sm leading-normal text-foreground-secondary">
        {storedOn === null
          ? gt`A thread lives in one place at a time. You can still read it here once it moves.`
          : gt`This thread is on ${{ device: storedOn.label }}. Move it to a machine to carry on.`}
      </Text>
      {outboxWaiting ? (
        <Text accessibilityRole="alert" className="pt-2 text-sm text-danger-foreground">
          <T>A message is still waiting to send from this device. Send or discard it first.</T>
        </Text>
      ) : null}
      {canMove && targets.data === null && targets.error === null ? (
        <Text className="pt-4 text-sm text-foreground-muted">{gt`Asking linked machines…`}</Text>
      ) : targets.error !== null ? (
        <Text className="pt-4 text-sm text-foreground-muted">{targets.error}</Text>
      ) : options.length === 0 && device === null && machines.length === 0 ? (
        <Text className="pt-4 text-sm text-foreground-muted">
          {storedOn === null
            ? gt`This machine has no linked machines or storage device to move it to.`
            : gt`None of your machines can take it right now.`}
        </Text>
      ) : null}
      {machines.map((machine) => (
        <LocationRow
          key={machine.environmentId}
          icon={symbolOf(machine.environmentId)}
          label={machine.label}
          detail={null}
          busy={moving === machine.environmentId}
          disabled={busy}
          onPress={() => void moveStored("bring-back", machine.environmentId)}
        />
      ))}
      {options.map((option) => (
        <LocationRow
          key={option.environmentId}
          icon={symbolOf(option.environmentId)}
          label={option.label}
          detail={
            option.reason ??
            gt`Takes its code along, with commits you have not pushed and uncommitted changes.`
          }
          busy={starting === option.environmentId}
          disabled={
            (option.reason !== null && !option.projectSelectionRequired) || busy || outboxWaiting
          }
          onPress={() => {
            if (option.projectSelectionRequired) setPicked(option.environmentId);
            else void choose(option.environmentId);
          }}
        />
      ))}
      {device === null ? null : (
        <LocationRow
          icon={STORAGE_DEVICE_SYMBOL}
          label={device.label}
          detail={gt`Frees its space on ${{ machine: here }}. Its code stays where it is, and you can move it back any time.`}
          busy={moving === STORAGE_DEVICE}
          disabled={busy || outboxWaiting}
          onPress={() => void moveStored("store", environmentId)}
        />
      )}
      {project.picker}
      {needsProject && picked !== undefined && (project.clone || project.projectId) ? (
        <Button
          label={project.clone ? gt`Add project and move` : gt`Move`}
          tone="primary"
          disabled={busy || outboxWaiting}
          onPress={() => {
            if (project.clone) project.clone();
            else void choose(picked, project.projectId);
          }}
        />
      ) : null}
      {error === null ? null : (
        <Text accessibilityRole="alert" className="pt-3 text-sm text-danger-foreground">
          {error}
        </Text>
      )}
    </ScrollView>
  );

  if (Platform.OS === "ios") {
    return (
      <View collapsable={false} className="flex-1 bg-sheet">
        <SheetHeader presentation="native" title={m(TITLE)} onClose={close} />
        {content}
      </View>
    );
  }

  return (
    <View collapsable={false} className="flex-1 bg-header">
      <NativeStackScreenOptions options={{ sheetCornerRadius: 28 }} />
      <AppBar sheet title={m(TITLE)} hideBottomBorder onBack={close} />
      <ScreenContent>{content}</ScreenContent>
    </View>
  );
}
