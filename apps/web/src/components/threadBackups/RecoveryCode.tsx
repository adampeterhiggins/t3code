import { recoveryCodeOpensCertificatesText } from "@t3tools/client-runtime/state/desktopUpdateSetup";
import { atomCommandFailureMessage } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import { useState } from "react";

import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { threadBackupEnvironment } from "~/state/threadBackups";
import { useAtomCommand } from "~/state/use-atom-command";
import { Button } from "../ui/button";
import { Dialog, DialogFooter, DialogHeader, DialogPanel, DialogPopup } from "../ui/dialog";
import { DialogClose, DialogDescription, DialogTitle } from "../ui/dialog";
import { stackedThreadToast, toastManager } from "../ui/toast";

/** The code itself, with what it is for. Losing it with every machine loses the backups. */
export function RecoveryCodeBody({
  code,
  isNew,
  opensCertificates,
}: {
  readonly code: string;
  readonly isNew: boolean;
  readonly opensCertificates: boolean;
}) {
  const gt = useGT();
  const messages = useMessages();
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    target: {
      target: "recovery code",
      unavailableMessage: msg("Clipboard API is unavailable while copying the code."),
      failureMessage: msg("Failed to copy the code to the clipboard."),
    },
  });
  return (
    <>
      <DialogHeader>
        <DialogTitle>{isNew ? <T>Save your recovery code</T> : <T>Recovery code</T>}</DialogTitle>
        <DialogDescription>
          <T>
            Keep it in your password manager. Your backups are encrypted, and if you lose every
            machine, this code is the only way to open them. It is the same for all your machines.
          </T>
        </DialogDescription>
      </DialogHeader>
      <DialogPanel>
        <div className="flex items-center gap-2 rounded-lg border bg-muted/40 px-3 py-2.5">
          <code className="min-w-0 flex-1 select-all break-words font-mono text-sm">{code}</code>
          <Button variant="outline" size="sm" onClick={() => copyToClipboard(code, undefined)}>
            {isCopied ? gt`Copied` : gt`Copy`}
          </Button>
        </div>
        {opensCertificates ? (
          <p className="text-muted-foreground text-sm">
            {recoveryCodeOpensCertificatesText(messages)}
          </p>
        ) : null}
      </DialogPanel>
      <DialogFooter>
        <DialogClose render={<Button />}>
          {isNew ? <T>I have saved it</T> : <T>Done</T>}
        </DialogClose>
      </DialogFooter>
    </>
  );
}

/** Shows the code of a machine that already has one. */
export function ShowRecoveryCode({
  environmentId,
  machine,
  disabled,
}: {
  readonly environmentId: EnvironmentId;
  readonly machine: string;
  readonly disabled: boolean;
}) {
  const gt = useGT();
  const messages = useMessages();
  const [code, setCode] = useState<{
    readonly recoveryCode: string;
    readonly opensCertificates?: boolean;
  } | null>(null);
  const read = useAtomCommand(threadBackupEnvironment.recoveryCode, {
    reportFailure: false,
    reportDefect: false,
  });
  const show = async () => {
    const result = await read({ environmentId, input: {} });
    if (result._tag === "Success") return setCode(result.value);
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: gt`Could not read the recovery code`,
        description: atomCommandFailureMessage(result, messages),
      }),
    );
  };
  return (
    <>
      <Button
        variant="outline"
        size="sm"
        disabled={disabled}
        aria-label={gt`Show the recovery code of ${{ machine }}`}
        onClick={() => void show()}
      >
        <T>Show…</T>
      </Button>
      <Dialog open={code !== null} onOpenChange={(open) => !open && setCode(null)}>
        <DialogPopup className="max-w-md">
          {code === null ? null : (
            <RecoveryCodeBody
              code={code.recoveryCode}
              isNew={false}
              opensCertificates={code.opensCertificates === true}
            />
          )}
        </DialogPopup>
      </Dialog>
    </>
  );
}

export const RecoveryCodeHint = ({ device }: { readonly device: string }) => (
  <T>
    Another machine already keeps its backups on <Var>{device}</Var>. Enter the recovery code you
    saved then. It is also on that machine, under Recovery code in these settings.
  </T>
);
