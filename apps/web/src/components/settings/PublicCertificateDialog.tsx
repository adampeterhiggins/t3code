import { useAtomValue } from "@effect/atom-react";
import {
  publicCertificateChangeText,
  publicCertificateDetail,
  publicCertificateOptions,
  publicCertificateTitle,
  sharingCertificateText,
} from "@t3tools/client-runtime/state/desktopUpdateSetup";
import {
  atomCommandFailureMessage,
  isAtomCommandInterrupted,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { T, useGT, useMessages } from "gt-react";
import { useState } from "react";

import { desktopUpdateSetupEnvironment } from "~/state/desktopUpdateSetup";
import { useAtomCommand } from "~/state/use-atom-command";
import { formatDateLabel } from "~/timestampFormat";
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
} from "../ui/dialog";
import { Radio, RadioGroup } from "../ui/radio-group";
import { Spinner } from "../ui/spinner";
import { stackedThreadToast, toastManager } from "../ui/toast";

interface Props {
  /** The Mac to ask first, when several can do it, comes first. */
  readonly macs: ReadonlyArray<{ readonly environmentId: EnvironmentId; readonly label: string }>;
  readonly onClose: () => void;
  readonly onChanged: () => void;
}

/** Shows which certificate signs releases on GitHub, and changes it on every Mac. */
export function PublicCertificateDialog({ open, ...props }: Props & { readonly open: boolean }) {
  return (
    <Dialog open={open} onOpenChange={(next) => (next ? undefined : props.onClose())}>
      <DialogPopup className="max-w-lg">{open ? <Choices {...props} /> : null}</DialogPopup>
    </Dialog>
  );
}

function Choices({ macs, onClose, onChanged }: Props) {
  const gt = useGT();
  const m = useMessages();
  const { isPending, known } = useAtomValue(
    desktopUpdateSetupEnvironment.publicCertificatesOf(
      macs.map(({ environmentId }) => environmentId).join(" "),
    ),
  );
  const change = useAtomCommand(desktopUpdateSetupEnvironment.setPublicCertificate, {
    label: "change public certificate",
    reportFailure: false,
  });
  const [picked, setPicked] = useState<string | null>(null);
  const [changing, setChanging] = useState(false);
  const options = publicCertificateOptions(
    macs.flatMap(({ environmentId, label }) => {
      const result = known.find((mac) => mac.environmentId === environmentId)?.result;
      return result === undefined ? [] : [{ environmentId, label, result }];
    }),
  );
  const inUse = options.find((option) => option.inUse);
  const option = options.find(({ key }) => key === picked) ?? inUse;
  const isChange = option !== undefined && !option.inUse;
  const submit = async () => {
    if (!isChange || changing) return;
    setChanging(true);
    const result = await change({
      environmentId: option.environmentId,
      input: { fingerprint: option.fingerprint },
    });
    setChanging(false);
    if (result._tag === "Success") {
      onChanged();
      onClose();
    } else if (!isAtomCommandInterrupted(result)) {
      // A toast, because this can take as long as someone needs to reach that Mac.
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Could not change the certificate`,
          description: atomCommandFailureMessage(result, m),
        }),
      );
    }
  };
  return (
    <>
      <DialogHeader>
        <DialogTitle>
          <T>Certificate for public releases</T>
        </DialogTitle>
        <DialogDescription>
          <T>
            Signs the releases you publish on GitHub. Your own Macs use another one, so they keep
            updating whichever you choose here.
          </T>
        </DialogDescription>
      </DialogHeader>
      <DialogPanel>
        {isPending ? (
          <p className="flex items-center gap-2 text-muted-foreground text-sm">
            <Spinner size="sm" />
            <T>Asking your Macs…</T>
          </p>
        ) : (
          <RadioGroup
            aria-label={gt`Certificate for public releases`}
            value={option?.key ?? ""}
            onValueChange={(value) => setPicked(value as string)}
          >
            {options.map((candidate) => (
              <label key={candidate.key} className="flex items-start gap-2.5 text-sm">
                <Radio className="mt-0.5" value={candidate.key} disabled={changing} />
                <span className="flex min-w-0 flex-col gap-0.5">
                  <span className="font-medium">
                    {publicCertificateTitle(
                      candidate,
                      candidate.madeAt === null ? "" : formatDateLabel(candidate.madeAt),
                      m,
                    )}
                  </span>
                  {candidate.fingerprint === null ? null : (
                    <span className="text-muted-foreground text-xs">
                      {publicCertificateDetail(candidate, m)}{" "}
                      <span className="font-mono opacity-70" dir="ltr">
                        {candidate.fingerprint.slice(0, 8)}
                      </span>
                    </span>
                  )}
                </span>
              </label>
            ))}
          </RadioGroup>
        )}
        {isChange ? (
          <p className="text-muted-foreground text-sm" role="status">
            {changing
              ? sharingCertificateText(option.machine, m)
              : publicCertificateChangeText(option, m)}
          </p>
        ) : null}
      </DialogPanel>
      <DialogFooter>
        <DialogClose render={<Button variant="outline" type="button" />}>
          <T>Close</T>
        </DialogClose>
        <Button disabled={!isChange || changing} onClick={() => void submit()}>
          {changing ? gt`Changing…` : gt`Use this one`}
        </Button>
      </DialogFooter>
    </>
  );
}
