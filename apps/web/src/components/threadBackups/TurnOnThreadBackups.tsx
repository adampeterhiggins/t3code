import {
  addedCertificatesText,
  macDesktopApp,
} from "@t3tools/client-runtime/state/desktopUpdateSetup";
import {
  atomCommandFailureMessage,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ThreadBackupError } from "@t3tools/contracts/threadBackup";
import { Link } from "@tanstack/react-router";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import { T, useGT, useMessages } from "gt-react";
import { HardDriveIcon } from "lucide-react";
import { useId, useState } from "react";

import { desktopUpdateSetupEnvironment } from "~/state/desktopUpdateSetup";
import { useEnvironment } from "~/state/environments";
import { useEnvironmentQuery } from "~/state/query";
import { storageDeviceEnvironment } from "~/state/storageDevices";
import { threadBackupEnvironment } from "~/state/threadBackups";
import { useAtomCommand } from "~/state/use-atom-command";
import { Button } from "../ui/button";
import {
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Radio, RadioGroup } from "../ui/radio-group";
import { Spinner } from "../ui/spinner";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { RecoveryCodeBody, RecoveryCodeHint } from "./RecoveryCode";
import { runThreadBackupJob } from "./threadBackupActions";

const isThreadBackupError = Schema.is(ThreadBackupError);

/**
 * Chooses where a machine's threads are backed up. The machine works out by itself whether it
 * already has the recovery code, so it is asked for only once that turns out to be needed.
 */
export function TurnOnThreadBackups({
  environmentId,
  deviceId,
  changing,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  /** The device picked to begin with. */
  readonly deviceId?: string | undefined;
  /** Whether backups already go to that device, and this is to use another. */
  readonly changing: boolean;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const formId = useId();
  const devices = useEnvironmentQuery(
    storageDeviceEnvironment.list({ environmentId, input: {} }),
    messages,
  );
  const setUp = useAtomCommand(threadBackupEnvironment.setUp, {
    // The failure cause holds the request, and with it the code; keep it out of the console.
    reportFailure: false,
    reportDefect: false,
  });
  const [picked, setPicked] = useState(deviceId);
  const [needsCode, setNeedsCode] = useState(false);
  const [code, setCode] = useState("");
  const addCertificates = useAtomCommand(desktopUpdateSetupEnvironment.addCertificates, {
    label: "add signing certificates",
  });
  const isMac = macDesktopApp(useEnvironment(environmentId)?.serverConfig) === "can_set_up";
  const [newCode, setNewCode] = useState<{
    readonly code: string;
    readonly opensCertificates: boolean;
  } | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const options = devices.data?.devices ?? [];
  const chosen = options.find(({ id }) => id === picked) ?? options[0];

  if (newCode !== null) return <RecoveryCodeBody {...newCode} isNew />;

  const bringBackCertificates = async () => {
    const result = await addCertificates({ environmentId, input: {} });
    if (result._tag !== "Success") return;
    const added = addedCertificatesText(result.value, messages);
    if (added === null) return;
    toastManager.add(
      stackedThreadToast({
        type: added.complete ? "info" : "warning",
        title: gt`Signing certificates`,
        description: added.text,
      }),
    );
  };

  const submit = async () => {
    if (chosen === undefined || pending) return;
    setPending(true);
    setError(null);
    const result = await setUp({
      environmentId,
      input: {
        deviceId: chosen.id,
        ...(needsCode ? { recoveryCode: Redacted.make(code) } : {}),
      },
    });
    setPending(false);
    if (result._tag === "Success") {
      void runThreadBackupJob("backup", environmentId, {});
      const { newRecoveryCode, opensCertificates } = result.value;
      // The code just typed may be all that is left of the user's Macs.
      if (needsCode && isMac) void bringBackCertificates();
      if (newRecoveryCode === null) onClose();
      else setNewCode({ code: newRecoveryCode, opensCertificates: opensCertificates === true });
      return;
    }
    if (isAtomCommandInterrupted(result)) return;
    const failure = squashAtomCommandFailure(result);
    if (isThreadBackupError(failure) && failure.reason === "needs-code" && !needsCode) {
      setNeedsCode(true);
      return;
    }
    setError(atomCommandFailureMessage(result, messages));
  };

  return (
    <form
      id={formId}
      className="flex min-h-0 flex-col"
      autoComplete="off"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <DialogHeader>
        <DialogTitle>
          {changing ? <T>Change storage device</T> : <T>Back up threads</T>}
        </DialogTitle>
        <DialogDescription>
          {changing ? (
            <T>
              This machine backs up to the device you choose from now on, starting with every
              thread. What is on the current device stays there, and threads you moved to it can
              still be moved back.
            </T>
          ) : (
            <T>
              This machine keeps an encrypted copy of every thread on the storage device, and
              updates it once a day. You can also move threads to it, to free up space.
            </T>
          )}
        </DialogDescription>
      </DialogHeader>
      <DialogPanel>
        {devices.data === null && devices.error === null ? (
          <p className="flex items-center gap-2 text-muted-foreground text-sm">
            <Spinner size="sm" />
            <T>Looking for storage devices…</T>
          </p>
        ) : options.length === 0 ? (
          <p className="text-muted-foreground text-sm">
            {devices.error ?? gt`This machine has no storage device yet.`}{" "}
            <Link to="/settings/connections" className="underline" onClick={onClose}>
              {gt`Add one in Connections`}
            </Link>
          </p>
        ) : (
          <RadioGroup
            aria-label={gt`Storage device`}
            value={chosen?.id ?? ""}
            onValueChange={(value) => {
              setPicked(value as string);
              setNeedsCode(false);
              setError(null);
            }}
          >
            {options.map((device) => (
              <label key={device.id} className="flex items-start gap-2.5 text-sm">
                <Radio className="mt-0.5" value={device.id} disabled={pending} />
                <span className="flex min-w-0 flex-col gap-0.5">
                  <span className="flex min-w-0 items-center gap-1.5 font-medium">
                    <HardDriveIcon className="size-3.5 shrink-0" aria-hidden />
                    <span className="truncate" dir="auto">
                      {device.label}
                    </span>
                  </span>
                  {device.status === "unreachable" ? (
                    <span className="text-muted-foreground text-xs">
                      {device.message ?? gt`Not answering right now.`}
                    </span>
                  ) : changing && device.id === deviceId ? (
                    <span className="text-muted-foreground text-xs">
                      {gt({ context: "the storage device backups go to" })`In use`}
                    </span>
                  ) : device.hasThreadBackups === true ? (
                    <span className="text-muted-foreground text-xs">
                      {gt`Already has thread backups, which this machine can open too.`}
                    </span>
                  ) : null}
                </span>
              </label>
            ))}
          </RadioGroup>
        )}
        {changing && options.length === 1 ? (
          <p className="text-muted-foreground text-sm">
            <T>This is the only storage device.</T>{" "}
            <Link to="/settings/connections" className="underline" onClick={onClose}>
              {gt`Add another in Connections`}
            </Link>
          </p>
        ) : null}
        {needsCode && chosen !== undefined ? (
          <div className="space-y-1.5 text-sm">
            <label htmlFor={`${formId}-code`} className="font-medium">
              <T>Recovery code</T>
            </label>
            <Input
              id={`${formId}-code`}
              value={code}
              autoFocus
              disabled={pending}
              spellCheck={false}
              autoCapitalize="characters"
              onChange={(event) => {
                setCode(event.target.value);
                setError(null);
              }}
            />
            <p className="text-muted-foreground text-xs">
              <RecoveryCodeHint />
            </p>
            {isMac ? (
              <p className="text-muted-foreground text-xs">
                <T>
                  Your signing certificates come back too, if they are kept there. macOS may then
                  ask for the login password on that Mac's screen.
                </T>
              </p>
            ) : null}
          </div>
        ) : null}
        {error === null ? null : (
          <p role="alert" className="wrap-anywhere text-destructive-foreground text-sm">
            {error}
          </p>
        )}
      </DialogPanel>
      <DialogFooter>
        <DialogClose render={<Button variant="outline" />}>
          <T>Cancel</T>
        </DialogClose>
        <Button
          type="submit"
          disabled={
            pending ||
            chosen === undefined ||
            (changing && chosen.id === deviceId) ||
            (needsCode && code.trim() === "")
          }
        >
          {pending
            ? gt`Connecting…`
            : changing
              ? gt({ context: "button: back up to the chosen storage device" })`Use this one`
              : gt`Turn on`}
        </Button>
      </DialogFooter>
    </form>
  );
}
