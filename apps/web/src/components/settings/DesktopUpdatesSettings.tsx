import { useAtomValue } from "@effect/atom-react";
import {
  canReplaceMacApp,
  certificateExpiryNotice,
  certificateSharingText,
  macBuildingText,
  macInstallCommand,
  macInstallCommandHint,
  macNeedsCommandText,
  macUpdatesText,
  noMacInstallAddressText,
  replaceMacAppPrompt,
  replacingMacAppText,
  sharingCertificateText,
} from "@t3tools/client-runtime/state/desktopUpdateSetup";
import {
  atomCommandFailureMessage,
  isAtomCommandInterrupted,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { DesktopInstallLink, DesktopUpdateSetup } from "@t3tools/contracts/desktopUpdateSetup";
import { getMessages, T, useGT, useMessages } from "gt-react";
import { type ReactNode, useState } from "react";

import { requestConfirmDialog } from "~/confirmDialog";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { useLiveRefresh } from "~/hooks/useLiveRefresh";
import { useNowMinute } from "~/hooks/useNowMinute";
import { desktopUpdateSetupEnvironment, useMacDesktopApps } from "~/state/desktopUpdateSetup";
import { useEnvironmentQuery } from "~/state/query";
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
} from "../ui/dialog";
import { Switch } from "../ui/switch";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { ITEM_ROW_CLASSNAME, ITEM_ROW_INNER_CLASSNAME } from "./itemRows";
import { SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

type Mac = ReturnType<typeof useMacDesktopApps>[number];

const failureToast = (title: string, description: string) =>
  toastManager.add(stackedThreadToast({ type: "error", title, description }));

/** Every connected Mac: whether it updates from the user's own machines, and can build for them. */
export function DesktopUpdatesSettings() {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const macs = useMacDesktopApps();
  const servers = macs.filter(({ app }) => app === "can_set_up");
  // A command is only any use from a Mac the others can reach.
  const server =
    servers.find(({ serverConfig }) => (serverConfig?.directEndpoints?.length ?? 0) > 0) ??
    servers[0];
  const canInstall = useAtomValue(
    desktopUpdateSetupEnvironment.createInstallLink.permissionAtom(server?.environmentId ?? null),
  );
  const install = useInstallCommand(server?.environmentId ?? null);
  if (server === undefined) return null;
  return (
    <SettingsSection
      {...searchableSetting("mac-updates")}
      description={gt`Your Macs install the newest build any of them has made.`}
      headerAction={
        canInstall ? (
          <Button size="xs" variant="outline" onClick={install.open}>
            {gt`Install on another Mac`}
          </Button>
        ) : null
      }
    >
      {macs.map((mac) =>
        mac.app === "can_set_up" ? (
          <MacRow key={mac.environmentId} mac={mac} />
        ) : (
          <MacWithOtherAppRow
            key={mac.environmentId}
            label={mac.label}
            onInstall={canInstall ? install.open : null}
          />
        ),
      )}
      <InstallOnMacDialog server={server} install={install} />
    </SettingsSection>
  );
}

function MacRowLayout({
  label,
  version,
  status,
  ready,
  action,
  children,
  setting,
}: {
  readonly label: string;
  readonly version?: string | undefined;
  readonly status: string;
  readonly ready: boolean;
  readonly action: ReactNode;
  readonly children?: ReactNode;
  /** A setting of this Mac, across the whole row. */
  readonly setting?: ReactNode;
}) {
  return (
    <div className={ITEM_ROW_CLASSNAME} tabIndex={-1}>
      <div className={ITEM_ROW_INNER_CLASSNAME}>
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex min-h-5 items-center gap-1.5">
            <ConnectionStatusDot
              tooltipText={status}
              dotClassName={ready ? "bg-success" : "bg-warning"}
              pingClassName={null}
            />
            <h3 className="text-sm font-medium text-foreground" dir={textDirection(label)}>
              {label}
            </h3>
            {version === undefined ? null : (
              <span className="truncate text-xs text-muted-foreground">{version}</span>
            )}
          </div>
          <p className="text-xs text-muted-foreground">{status}</p>
          {children}
        </div>
        {action === null ? null : (
          <div className="flex w-full shrink-0 items-center gap-2 sm:w-auto sm:justify-end">
            {action}
          </div>
        )}
      </div>
      {setting}
    </div>
  );
}

function MacWithOtherAppRow({
  label,
  onInstall,
}: {
  readonly label: string;
  readonly onInstall: (() => void) | null;
}) {
  const gt = useGT();
  return (
    <MacRowLayout
      label={label}
      status={macNeedsCommandText(useMessages())}
      ready={false}
      action={
        onInstall === null ? null : (
          <Button size="xs" variant="outline" onClick={onInstall}>
            {gt`Get the command`}
          </Button>
        )
      }
    />
  );
}

function MacRow({ mac: { environmentId, label } }: { readonly mac: Mac }) {
  const gt = useGT();
  const m = useMessages();
  const status = useEnvironmentQuery(
    desktopUpdateSetupEnvironment.status({ environmentId, input: {} }),
    m,
  );
  // Builds and certificates change on the Macs without telling this client.
  useLiveRefresh(
    () => {
      if (!status.isPending) status.refresh();
    },
    { key: `mac-updates:${environmentId}`, intervalMs: null, refreshOnShow: true },
  );
  const now = Date.parse(useNowMinute());
  const setup = status.data?.setup;
  if (setup === undefined || setup === null) {
    return (
      <MacRowLayout
        label={label}
        status={
          status.error ??
          (setup === null ? gt`Runs a development build` : gt`Checking for updates…`)
        }
        ready={false}
        action={null}
      />
    );
  }
  const expiry = certificateExpiryNotice(setup, now, m);
  return (
    <MacRowLayout
      label={label}
      version={setup.version}
      status={macUpdatesText(setup, m)}
      ready={setup.updates === "ready"}
      action={
        canReplaceMacApp(setup) ? (
          <ReplaceAppButton
            environmentId={environmentId}
            label={label}
            version={setup.newestVersion!}
          />
        ) : null
      }
      setting={
        setup.certificate === null ? null : (
          <ShareCertificate
            environmentId={environmentId}
            label={label}
            certificate={setup.certificate}
          />
        )
      }
    >
      {setup.setUpProblem === null || setup.updates === "ready" ? null : (
        <p className="text-xs text-destructive-foreground">{setup.setUpProblem}</p>
      )}
      <p className="text-xs text-muted-foreground">{macBuildingText(setup, m)}</p>
      {expiry === null ? null : <p className="text-xs text-warning-foreground">{expiry}</p>}
    </MacRowLayout>
  );
}

function ReplaceAppButton({
  environmentId,
  label,
  version,
}: {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly version: string;
}) {
  const gt = useGT();
  const m = useMessages();
  const allowed = useAtomValue(
    desktopUpdateSetupEnvironment.replaceApp.permissionAtom(environmentId),
  );
  const replaceApp = useAtomCommand(desktopUpdateSetupEnvironment.replaceApp, {
    label: "replace desktop app",
  });
  const [busy, setBusy] = useState(false);
  if (!allowed) return null;
  const replace = async () => {
    const { title, detail } = replaceMacAppPrompt(label, version, m);
    const confirmed = await (requestConfirmDialog(`${title}\n${detail}`, {
      variant: "destructive",
    }) ?? Promise.resolve(false));
    if (!confirmed) return;
    setBusy(true);
    const result = await replaceApp({ environmentId, input: {} });
    const messages = await getMessages();
    if (result._tag === "Success") {
      // Left busy: the connection is about to drop, and the row starts afresh when it is back.
      toastManager.add({
        type: "success",
        title: replacingMacAppText(label, result.value.version, messages),
      });
      return;
    }
    setBusy(false);
    if (!isAtomCommandInterrupted(result)) {
      failureToast(gt`Could not set up updates`, atomCommandFailureMessage(result, messages));
    }
  };
  return (
    <Button size="xs" disabled={busy} onClick={() => void replace()}>
      {busy ? gt`Setting up…` : gt`Set up updates`}
    </Button>
  );
}

function ShareCertificate({
  environmentId,
  label,
  certificate,
}: {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly certificate: NonNullable<DesktopUpdateSetup["certificate"]>;
}) {
  const gt = useGT();
  const m = useMessages();
  const allowed = useAtomValue(
    desktopUpdateSetupEnvironment.setCertificateSharing.permissionAtom(environmentId),
  );
  const setSharing = useAtomCommand(desktopUpdateSetupEnvironment.setCertificateSharing, {
    label: "share signing certificate",
  });
  const [turning, setTurning] = useState<"on" | "off" | null>(null);
  const share = async (enabled: boolean) => {
    setTurning(enabled ? "on" : "off");
    const result = await setSharing({ environmentId, input: { enabled } });
    setTurning(null);
    if (result._tag !== "Success" && !isAtomCommandInterrupted(result)) {
      failureToast(
        gt`Could not change certificate sharing`,
        atomCommandFailureMessage(result, await getMessages()),
      );
    }
  };
  return (
    <div className="mt-3 flex items-start justify-between gap-4 border-t border-border/60 pt-3">
      <div className="min-w-0 space-y-0.5">
        <p className="text-xs font-medium text-foreground">
          {gt`Share signing certificate with linked Macs`}
        </p>
        <p className="text-xs text-muted-foreground" role="status">
          {turning === "on"
            ? sharingCertificateText(label, m)
            : certificateSharingText(certificate, m)}
        </p>
        {certificate.sharing === "outdated" && allowed ? (
          <Button
            size="xs"
            variant="outline"
            className="mt-1"
            disabled={turning !== null}
            onClick={() => void share(true)}
          >
            {gt`Share the new one`}
          </Button>
        ) : null}
      </div>
      <Switch
        size="sm"
        checked={turning === null ? certificate.sharing !== "off" : turning === "on"}
        disabled={!allowed || turning !== null}
        onCheckedChange={(enabled) => void share(enabled)}
        aria-label={gt`Share signing certificate with linked Macs`}
      />
    </div>
  );
}

/** A command for a Mac that cannot be asked to install anything, made anew each time it opens. */
function useInstallCommand(environmentId: EnvironmentId | null) {
  const create = useAtomCommand(desktopUpdateSetupEnvironment.createInstallLink, {
    label: "create install command",
  });
  const [isOpen, setIsOpen] = useState(false);
  const [link, setLink] = useState<DesktopInstallLink | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const open = async () => {
    if (environmentId === null) return;
    setIsOpen(true);
    setLink(null);
    setProblem(null);
    const result = await create({ environmentId, input: {} });
    if (result._tag === "Success") setLink(result.value);
    else if (!isAtomCommandInterrupted(result)) {
      setProblem(atomCommandFailureMessage(result, await getMessages()));
    }
  };
  return { isOpen, link, problem, open: () => void open(), close: () => setIsOpen(false) };
}

function InstallOnMacDialog({
  server,
  install,
}: {
  readonly server: Mac;
  readonly install: ReturnType<typeof useInstallCommand>;
}) {
  const gt = useGT();
  const m = useMessages();
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  const { link } = install;
  const command = link === null ? null : macInstallCommand(link, server.serverConfig);
  const problem =
    install.problem ??
    (link !== null && command === null ? noMacInstallAddressText(server.label, m) : null);
  return (
    <Dialog open={install.isOpen} onOpenChange={(next) => (next ? undefined : install.close())}>
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            <T>Install on another Mac</T>
          </DialogTitle>
          <DialogDescription>
            {link === null || command === null
              ? gt`After that it updates on its own.`
              : macInstallCommandHint(link.version, m)}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          {problem !== null ? (
            <p role="alert" className="text-sm text-destructive-foreground">
              {problem}
            </p>
          ) : (
            <pre
              className="max-h-48 min-h-24 overflow-auto rounded-xl bg-muted/50 p-3 text-xs break-all whitespace-pre-wrap"
              dir="ltr"
            >
              {command ?? gt`Finding your newest build…`}
            </pre>
          )}
        </DialogPanel>
        <DialogFooter variant="bare">
          <DialogClose render={<Button variant="outline" type="button" />}>
            <T>Close</T>
          </DialogClose>
          <Button
            disabled={command === null}
            onClick={() => (command === null ? undefined : copyToClipboard(command))}
          >
            {isCopied ? gt`Copied` : gt`Copy command`}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
