import { useAtomValue } from "@effect/atom-react";
import { MACHINE_SYMBOLS, STORAGE_DEVICE_SYMBOL } from "@t3tools/client-runtime/machine-symbols";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import * as Cause from "effect/Cause";
import { resolveEnvironmentMachineKind } from "@t3tools/contracts/server";
import type { ThreadHandoffOption } from "@t3tools/contracts/rpc";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { msg } from "gt-i18n";
import { useState } from "react";
import { type StackNavigationProp, useNavigation, useRoute } from "nitro-ui-navigation";
import { Text, View } from "nitro-ui-renderer";

import { m as mNow, useMessages } from "../../i18n/messages.ts";
import type { DetailRoutes } from "../../routes.ts";
import { threadHandoffEnvironment, useCanMoveThreads } from "../../state/peerLinks.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import {
  requestThreadBackupJob,
  useCanBackUpThreads,
  useStoredThreadMachines,
  useThreadBackupStatus,
} from "../../state/threadBackups.ts";
import { environmentServerConfigsAtom } from "../../state/threadList.ts";
import { environmentThreadShells } from "../../state/threads.ts";
import { threadOutboxAtom } from "../../state/threadOutbox.ts";
import { Button } from "../../ui/Button.tsx";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { ScrollPage } from "../../ui/ScrollPage.tsx";
import { useTheme } from "../../ui/theme.ts";
import { alert, impactHaptic } from "../../ui/uikit.ts";
import { useHandoffProject } from "./useHandoffProject.tsx";

const STORAGE_DEVICE = "storage-device";

const NO_OPTIONS = Atom.make(
  AsyncResult.initial<{ readonly options: ReadonlyArray<ThreadHandoffOption> }>(),
);

function LocationRow(props: {
  readonly icon: string;
  readonly label: string;
  readonly detail: string | null;
  readonly busy: boolean;
  readonly disabled: boolean;
  readonly selected?: boolean;
  readonly onPress: () => void;
}) {
  const theme = useTheme();
  const m = useMessages();
  return (
    <Pressable
      onPress={() => {
        if (!props.disabled) props.onPress();
      }}
      layout={{
        flexDirection: "row",
        alignItems: "center",
        gap: 12,
        minHeight: 54,
        paddingLeft: 16,
        paddingRight: 16,
        paddingTop: 12,
        paddingBottom: 12,
      }}
      style={{ opacity: props.disabled ? 0.5 : 1 }}
    >
      <Icon name={props.icon} size={20} color={theme.iconMuted} />
      <View layout={{ flex: 1, gap: 2 }}>
        <Text fontSize={16} fontWeight="bold" color={theme.foreground}>
          {props.busy ? m(msg`Moving to ${{ machine: props.label }}…`) : props.label}
        </Text>
        {props.detail === null ? null : (
          <Text fontSize={12} color={theme.muted} numberOfLines={0}>
            {props.detail}
          </Text>
        )}
      </View>
      {props.selected === true ? <Icon name="checkmark" size={16} color={theme.primary} /> : null}
    </Pressable>
  );
}

/**
 * apps/mobile's ThreadHandoffSheet: where a thread can go, a linked machine or a storage device,
 * or from a device to a machine. A move to a linked machine closes the sheet; the thread's own
 * notice shows progress.
 */
export function ThreadHandoffSheet() {
  const theme = useTheme();
  const m = useMessages();
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  const params = useRoute().params as DetailRoutes["ThreadHandoff"];
  const { environmentId, threadId } = params;
  const thread = useAtomValue(environmentThreadShells.threadShellAtom(params));
  const storedOn = thread?.storedOn ?? null;
  const canMove = useCanMoveThreads(environmentId) && storedOn === null;
  const canStore = useCanBackUpThreads(environmentId) && storedOn === null;
  const backups = AsyncResult.getOrElse(
    useThreadBackupStatus(canStore ? environmentId : null),
    () => null,
  );
  const device = backups?.state === "ready" ? backups.device : null;
  const machines = useStoredThreadMachines(thread);
  const configs = useAtomValue(environmentServerConfigsAtom);
  const [moving, setMoving] = useState<string | null>(null);
  const targets = useAtomValue(
    canMove ? threadHandoffEnvironment.options({ environmentId, input: { threadId } }) : NO_OPTIONS,
  );
  const targetsData = AsyncResult.getOrElse(targets, () => null);
  const targetsError =
    targets._tag === "Failure"
      ? (errorDisplayMessage(Cause.squash(targets.cause), m) ??
        m(msg("Could not load linked machines.")))
      : null;
  const [picked, setPicked] = useState<EnvironmentId>();
  const [starting, setStarting] = useState<EnvironmentId | null>(null);
  const [error, setError] = useState<string | null>(null);
  const outboxWaiting = useAtomValue(threadOutboxAtom, (entries) =>
    entries.some((entry) => entry.environmentId === environmentId && entry.threadId === threadId),
  );

  const choose = async (target: EnvironmentId, projectId?: ProjectId) => {
    impactHaptic();
    setStarting(target);
    setError(null);
    const result = await runAtomCommand(
      appAtomRegistry,
      threadHandoffEnvironment.start,
      {
        environmentId,
        input: {
          threadId,
          environmentId: target,
          ...(projectId === undefined ? {} : { projectId }),
        },
      },
      { reportFailure: false },
    );
    setStarting(null);
    if (result._tag === "Success") {
      if (navigation.isFocused()) navigation.goBack();
      return;
    }
    if (isAtomCommandInterrupted(result)) return;
    const failure = squashAtomCommandFailure(result);
    setError(failure instanceof Error ? failure.message : mNow(msg("Could not move the thread.")));
  };

  /** To the storage device, or from it to a machine. */
  const moveStored = async (kind: "store" | "bring-back", target: EnvironmentId) => {
    impactHaptic();
    setMoving(kind === "store" ? STORAGE_DEVICE : target);
    setError(null);
    const notice = await requestThreadBackupJob(kind, target, { threadIds: [threadId] });
    setMoving(null);
    if (notice?.type === "error") {
      if (navigation.isFocused()) setError(notice.detail ?? notice.title);
      else alert(notice.title, notice.detail ?? "");
    } else if (notice !== null && navigation.isFocused()) {
      if (target === environmentId) navigation.goBack();
      else {
        navigation.replace("Thread", {
          environmentId: target,
          threadId,
          title: thread?.title ?? "",
          subtitle: "",
        });
      }
    }
  };
  const symbolOf = (id: EnvironmentId) =>
    MACHINE_SYMBOLS[resolveEnvironmentMachineKind(configs.get(id) ?? null)];
  const busy = starting !== null || moving !== null;

  const options = targetsData?.options ?? [];
  const chosen = options.find((option) => option.environmentId === picked);
  const needsProject = chosen?.projectSelectionRequired === true;
  const project = useHandoffProject(
    { environmentId, threadId },
    picked,
    needsProject,
    busy || outboxWaiting,
    chosen?.projectChoices,
  );

  return (
    <ScrollPage
      gap={16}
      paddingTop={16}
      paddingBottom={24}
      paddingHorizontal={20}
      background={theme.sheet}
    >
      <Text fontSize={14} lineHeight={20} color={theme.secondary}>
        {storedOn === null
          ? m(
              msg(
                "A thread lives in one place at a time. You can still read it here once it moves.",
              ),
            )
          : m(
              msg`This thread is on ${{ device: storedOn.label }}. Move it to a machine to carry on.`,
            )}
      </Text>
      {outboxWaiting ? (
        <Text fontSize={14} color={theme.danger}>
          {m(msg("A message is still waiting to send from this device. Send or discard it first."))}
        </Text>
      ) : null}
      {canMove && targetsData === null ? (
        <Text fontSize={14} color={theme.muted}>
          {targetsError ?? m(msg("Asking linked machines…"))}
        </Text>
      ) : options.length === 0 && device === null && machines.length === 0 ? (
        <Text fontSize={14} color={theme.muted}>
          {storedOn === null
            ? m(msg("This machine has no linked machines or storage device to move it to."))
            : m(msg("None of your machines can take it right now."))}
        </Text>
      ) : null}
      {options.length === 0 && device === null && machines.length === 0 ? null : (
        <GroupedSection>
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
                m(
                  msg(
                    "Takes its code along, with commits you have not pushed and uncommitted changes.",
                  ),
                )
              }
              busy={starting === option.environmentId}
              disabled={
                (option.reason !== null && !option.projectSelectionRequired) ||
                busy ||
                outboxWaiting
              }
              selected={picked === option.environmentId}
              onPress={() => {
                if (option.projectSelectionRequired) setPicked(option.environmentId);
                else void choose(option.environmentId);
              }}
            />
          ))}
          {device === null ? null : (
            <LocationRow
              key="storage-device"
              icon={STORAGE_DEVICE_SYMBOL}
              label={device.label}
              detail={m(
                msg`Frees its space on ${{ machine: configs.get(environmentId)?.environment.label ?? "" }}. Its code stays where it is, and you can move it back any time.`,
              )}
              busy={moving === STORAGE_DEVICE}
              disabled={busy || outboxWaiting}
              onPress={() => void moveStored("store", environmentId)}
            />
          )}
        </GroupedSection>
      )}
      {project.picker}
      {needsProject && picked !== undefined && (project.clone || project.projectId) ? (
        <Button
          label={project.clone ? m(msg("Add project and move")) : m(msg("Move"))}
          tone="primary"
          fullWidth
          disabled={busy || outboxWaiting}
          onPress={() => {
            if (project.clone) project.clone();
            else void choose(picked, project.projectId);
          }}
        />
      ) : null}
      {error === null ? null : (
        <Text fontSize={14} color={theme.danger}>
          {error}
        </Text>
      )}
    </ScrollPage>
  );
}
