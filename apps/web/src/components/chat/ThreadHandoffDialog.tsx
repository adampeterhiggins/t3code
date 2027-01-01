import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { defaultHandoffTarget } from "@t3tools/client-runtime/state/peerLinks";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { storedThreadMachines } from "@t3tools/client-runtime/state/thread-backups";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { Link, useNavigate } from "@tanstack/react-router";
import { T, useGT, Var } from "gt-react";
import { HardDriveIcon } from "lucide-react";
import { useState } from "react";

import { useOwnerWindow } from "~/lib/ownerWindow";
import { useQuietThreadShell } from "~/state/entities";
import { useConnectedEnvironmentIds, useEnvironmentMachines } from "~/state/environments";
import { useEnvironmentQuery } from "~/state/query";
import { environmentServerConfigsAtom } from "~/state/server";
import {
  canBackUpThreadsAtom,
  readCanBackUpThreads,
  useThreadBackupStatus,
} from "~/state/threadBackups";
import {
  canMoveThreadsAtom,
  threadHandoffDialog,
  threadHandoffEnvironment,
} from "~/state/threadHandoff";
import { useAtomCommand } from "~/state/use-atom-command";
import { buildThreadRouteParams } from "../../threadRoutes";
import { DialogWindow } from "../DialogWindow";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import { runThreadBackupJob } from "../threadBackups/threadBackupActions";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Radio, RadioGroup } from "../ui/radio-group";
import { Spinner } from "../ui/spinner";
import { useHandoffProject } from "./useHandoffProject";
import { stackedThreadToast, toastManager } from "../ui/toast";

const STORAGE_DEVICE = "storage-device";

export function ThreadHandoffDialogHost() {
  const request = useAtomValue(threadHandoffDialog.atom);
  if (request === null) return null;
  const close = () => threadHandoffDialog.close(request);
  return (
    <DialogWindow key={request.id} onWindowClosed={close}>
      <ThreadLocationDialog threadRef={request.threadRef} onClose={close} />
    </DialogWindow>
  );
}

/** Where a thread goes: to a linked machine, to a storage device, or from one to a machine. */
function ThreadLocationDialog(props: {
  readonly threadRef: ScopedThreadRef;
  readonly onClose: () => void;
}) {
  const storedOn = useQuietThreadShell(props.threadRef)?.storedOn ?? null;
  return storedOn === null ? (
    <ThreadHandoffDialog {...props} />
  ) : (
    <StoredThreadDialog {...props} storedOn={storedOn} />
  );
}

/** Takes a thread on a storage device to any machine this client reaches that uses it too. */
function StoredThreadDialog({
  threadRef,
  storedOn,
  onClose,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly storedOn: NonNullable<EnvironmentThreadShell["storedOn"]>;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const machines = useEnvironmentMachines();
  const configs = useAtomValue(environmentServerConfigsAtom);
  const connected = useConnectedEnvironmentIds();
  const options = storedThreadMachines({
    thread: { environmentId: threadRef.environmentId, storedOn },
    environmentIds: connected,
    configs,
    canBackUp: readCanBackUpThreads,
  });
  const [picked, setPicked] = useState(threadRef.environmentId);
  const chosen = options.find(({ environmentId }) => environmentId === picked);
  const move = async (environmentId: EnvironmentId) => {
    onClose();
    const moved = await runThreadBackupJob("bring-back", environmentId, [threadRef.threadId]);
    if (!moved || environmentId === threadRef.environmentId) return;
    await navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(scopeThreadRef(environmentId, threadRef.threadId)),
    });
  };
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            <T>Move to location</T>
          </DialogTitle>
          <DialogDescription>
            {gt`This thread is on ${{ device: storedOn.label }}. Move it to a machine to carry on.`}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <RadioGroup
            aria-label={gt`Where the thread should live`}
            value={chosen?.environmentId ?? ""}
            onValueChange={(value) => setPicked(value as EnvironmentId)}
          >
            {options.map(({ environmentId, label }) => (
              <label key={environmentId} className="flex items-center gap-2.5 text-sm">
                <Radio value={environmentId} />
                <span className="flex min-w-0 items-center gap-1.5 font-medium">
                  <EnvironmentMachineIcon
                    kind={machines.get(environmentId) ?? "server"}
                    className="size-3.5 shrink-0"
                  />
                  <span className="truncate">
                    <Var>{label}</Var>
                  </span>
                </span>
              </label>
            ))}
          </RadioGroup>
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" size="sm" onClick={onClose}>
            <T>Cancel</T>
          </Button>
          <Button
            size="sm"
            disabled={chosen === undefined}
            onClick={() => {
              if (chosen) void move(chosen.environmentId);
            }}
          >
            {chosen ? gt`Move to ${{ machine: chosen.label }}` : gt`Move thread`}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function ThreadHandoffDialog({
  threadRef,
  onClose,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const view = useOwnerWindow();
  const machines = useEnvironmentMachines();
  const { environmentId, threadId } = threadRef;
  const canMove = useAtomValue(canMoveThreadsAtom(environmentId));
  const canStore = useAtomValue(canBackUpThreadsAtom(environmentId));
  const here = useAtomValue(
    environmentServerConfigsAtom,
    (configs) => configs.get(environmentId)?.environment.label ?? "",
  );
  const backups = useThreadBackupStatus(canStore ? environmentId : null).data;
  const device = backups?.state === "ready" ? backups.device : null;
  const targets = useEnvironmentQuery(
    canMove ? threadHandoffEnvironment.options({ environmentId, input: { threadId } }) : null,
  );
  const start = useAtomCommand(threadHandoffEnvironment.start, { reportFailure: false });
  const [picked, setPicked] = useState<string | null>(null);
  const options = targets.data?.options ?? [];
  const storing = device !== null && picked === STORAGE_DEVICE;
  // With a device to choose as well, nothing is the only choice.
  const chosen = storing
    ? undefined
    : device !== null && picked === null
      ? undefined
      : defaultHandoffTarget(options, picked as EnvironmentId | null);
  const loading = canMove && targets.data === null && targets.error === null;
  const needsProject = chosen?.projectSelectionRequired === true;
  const project = useHandoffProject(
    threadRef,
    chosen?.environmentId,
    needsProject,
    false,
    chosen?.projectChoices,
  );

  // The move outlasts the dialog: the thread's own notice shows how it goes.
  const move = (projectId?: ProjectId) => {
    if (chosen === undefined) return;
    onClose();
    void start({
      environmentId: threadRef.environmentId,
      input: {
        threadId: threadRef.threadId,
        environmentId: chosen.environmentId,
        ...(projectId === undefined ? {} : { projectId }),
      },
    }).then((result) => {
      if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
      const error = squashAtomCommandFailure(result);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Could not move the thread to ${{ machine: chosen.label }}`,
          ...(error instanceof Error ? { description: error.message } : {}),
        }),
      );
    });
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            <T>Move to location</T>
          </DialogTitle>
          <DialogDescription>
            <T>A thread lives in one place at a time. You can still read it here once it moves.</T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          {loading ? (
            <p className="flex items-center gap-2 text-muted-foreground text-sm">
              <Spinner size="sm" />
              <T>Asking linked machines…</T>
            </p>
          ) : targets.error !== null && device === null ? (
            <p role="alert" className="text-destructive text-sm">
              {targets.error}
            </p>
          ) : options.length === 0 && device === null ? (
            <p className="text-muted-foreground text-sm">
              {gt`This machine has no linked machines or storage device to move it to.`}{" "}
              <Link
                to="/settings/connections"
                className="underline"
                onClick={() => {
                  if (view !== window) void window.desktopBridge?.revealWindow();
                  onClose();
                }}
              >
                {gt`Add one in Settings`}
              </Link>
            </p>
          ) : (
            <RadioGroup
              aria-label={gt`Where the thread should live`}
              value={storing ? STORAGE_DEVICE : (chosen?.environmentId ?? "")}
              onValueChange={(value) => setPicked(value as string)}
            >
              {options.map((option) => (
                <label
                  key={option.environmentId}
                  className="flex items-start gap-2.5 text-sm has-data-disabled:text-muted-foreground"
                >
                  <Radio
                    className="mt-0.5"
                    value={option.environmentId}
                    disabled={option.reason !== null && !option.projectSelectionRequired}
                  />
                  <span className="flex min-w-0 flex-col gap-0.5">
                    <span className="flex min-w-0 items-center gap-1.5 font-medium">
                      <EnvironmentMachineIcon
                        kind={machines.get(option.environmentId) ?? "server"}
                        className="size-3.5 shrink-0"
                      />
                      <span className="truncate">
                        <Var>{option.label}</Var>
                      </span>
                    </span>
                    <span className="text-muted-foreground text-xs">
                      {option.reason ??
                        gt`Takes its code along, with commits you have not pushed and uncommitted changes.`}
                    </span>
                  </span>
                </label>
              ))}
              {device === null ? null : (
                <label className="flex items-start gap-2.5 text-sm">
                  <Radio className="mt-0.5" value={STORAGE_DEVICE} />
                  <span className="flex min-w-0 flex-col gap-0.5">
                    <span className="flex min-w-0 items-center gap-1.5 font-medium">
                      <HardDriveIcon className="size-3.5 shrink-0" aria-hidden />
                      <span className="truncate">
                        <Var>{device.label}</Var>
                      </span>
                    </span>
                    <span className="text-muted-foreground text-xs">
                      {gt`Frees its space on ${{ machine: here }}. Its code stays where it is, and you can move it back any time.`}
                    </span>
                  </span>
                </label>
              )}
            </RadioGroup>
          )}
          {project.picker}
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" size="sm" onClick={onClose}>
            <T>Cancel</T>
          </Button>
          <Button
            size="sm"
            onClick={() => {
              if (storing) {
                onClose();
                void runThreadBackupJob("store", environmentId, [threadId]);
              } else if (project.clone) project.clone(move);
              else move(project.projectId);
            }}
            disabled={
              !storing &&
              (chosen === undefined || (needsProject && !project.projectId && !project.clone))
            }
          >
            {storing
              ? gt`Move to ${{ machine: device.label }}`
              : project.clone
                ? gt`Add project and move`
                : chosen === undefined
                  ? gt`Move thread`
                  : gt`Move to ${{ machine: chosen.label }}`}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
