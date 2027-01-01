import { useAtomValue } from "@effect/atom-react";
import {
  canReplaceMacApp,
  certificateExpiryNotice,
  certificateSharingNotices,
  certificateSharingText,
  connectedUpdatingMacs,
  macAskingPasswordText,
  macBuildingText,
  macInstallCommand,
  macInstallCommandHint,
  macPublicCertificateStanding,
  macUpdatesText,
  noMacInstallAddressText,
  replaceMacAppPrompt,
  replacingMacAppText,
} from "@t3tools/client-runtime/state/desktopUpdateSetup";
import {
  atomCommandFailureMessage,
  isAtomCommandInterrupted,
  runAtomCommand,
} from "@t3tools/client-runtime/state/runtime";
import { AuthAccessWriteScope } from "@t3tools/contracts/auth";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg } from "gt-i18n";
import { useRoute } from "nitro-ui-navigation";
import { useEffect, useState } from "react";

import { m as mNow, useMessages } from "../../i18n/messages.ts";
import { useAppForeground, useIsFocused } from "../../lib/screenState.ts";
import type { SettingsRoutes } from "../../routes.ts";
import { desktopUpdateSetupEnvironment } from "../../state/desktopUpdateSetup.ts";
import { environmentPresentations } from "../../state/environments.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment, useEnvironmentsWithScope } from "../../state/server.ts";
import { GroupedRow, GroupedSection } from "../../ui/Grouped.tsx";
import { alert, confirm, copyText } from "../../ui/uikit.ts";
import { ActionRow, SettingsPage, TextBlock, ToggleRow } from "./controls.tsx";
import { ProblemRow } from "./ProblemRow.tsx";
import { PublicCertificateSection } from "./PublicCertificateSection.tsx";

/** How one Mac's app takes part in updates from the user's own machines. */
export function DesktopUpdatesScreen() {
  const { environmentId } = useRoute().params as SettingsRoutes["DesktopUpdates"];
  const m = useMessages();
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const label = config?.environment.label ?? m(msg("this Mac"));
  const statusAtom = desktopUpdateSetupEnvironment.status({ environmentId, input: {} });
  const result = useAtomValue(statusAtom);
  const status = AsyncResult.getOrElse(result, () => null);
  const setup = status?.setup ?? null;
  const certificate = setup?.certificate ?? null;
  const canReplace = useAtomValue(
    desktopUpdateSetupEnvironment.replaceApp.permissionAtom(environmentId),
  );
  const canInstall = useAtomValue(
    desktopUpdateSetupEnvironment.createInstallLink.permissionAtom(environmentId),
  );
  const canShare = useAtomValue(
    desktopUpdateSetupEnvironment.setCertificateSharing.permissionAtom(environmentId),
  );
  const [now] = useState(() => Date.now());
  const [replacing, setReplacing] = useState(false);
  const [making, setMaking] = useState(false);
  const [turning, setTurning] = useState<boolean | null>(null);
  const [adding, setAdding] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const macs = connectedUpdatingMacs(useAtomValue(environmentPresentations.presentationsAtom));
  const setups = useAtomValue(
    desktopUpdateSetupEnvironment.setupsOf(
      macs.map((mac) => mac.environmentId as string).join(" "),
    ),
  );
  const administered = useEnvironmentsWithScope(macs, AuthAccessWriteScope);
  const known = macs.flatMap((mac) => {
    const its = setups.find(({ environmentId: id }) => id === mac.environmentId)?.setup;
    return its === undefined ? [] : [{ ...mac, setup: its }];
  });
  const fleet = known.map((mac) => mac.setup);
  const sharing = certificate?.sharing === "on";
  const standing = sharing && setup !== null ? macPublicCertificateStanding(setup, fleet, m) : null;
  const step = standing?.step ?? null;
  // This Mac first, as the one that would make a new certificate.
  const choosable = known
    .filter(
      (mac) => mac.setup.publicCertificate !== undefined && administered.has(mac.environmentId),
    )
    .sort(
      (a, b) =>
        Number(b.environmentId === environmentId) - Number(a.environmentId === environmentId),
    );
  const busy = turning !== null || adding;
  const problems = [
    setup === null ? null : certificateExpiryNotice(setup, now, m),
    ...(sharing ? certificateSharingNotices(fleet, m) : []),
  ].filter((text) => text !== null);
  const focused = useIsFocused();
  const foreground = useAppForeground();
  const shown = focused && foreground;
  // Builds and certificates change on the Macs without telling this client.
  useEffect(() => {
    if (shown && !appAtomRegistry.get(statusAtom).waiting) appAtomRegistry.refresh(statusAtom);
  }, [shown, statusAtom]);

  const replace = async (version: string) => {
    const { title, detail } = replaceMacAppPrompt(label, version, m);
    const confirmed = await confirm({
      title,
      message: detail,
      confirmText: m(msg({ context: "verb, installs an app" })`Install`),
      destructive: true,
    });
    if (!confirmed) return;
    setReplacing(true);
    const replaced = await runAtomCommand(
      appAtomRegistry,
      desktopUpdateSetupEnvironment.replaceApp,
      { environmentId, input: {} },
      { reportFailure: false },
    );
    setReplacing(false);
    if (replaced._tag === "Success") {
      alert(
        mNow(msg("Setting up updates")),
        replacingMacAppText(label, replaced.value.version, mNow),
      );
    } else if (!isAtomCommandInterrupted(replaced)) {
      alert(mNow(msg("Could not set up updates")), atomCommandFailureMessage(replaced, mNow));
    }
  };
  const share = async (enabled: boolean) => {
    setTurning(enabled);
    const shared = await runAtomCommand(
      appAtomRegistry,
      desktopUpdateSetupEnvironment.setCertificateSharing,
      { environmentId, input: { enabled } },
      { reportFailure: false },
    );
    setTurning(null);
    if (shared._tag !== "Success" && !isAtomCommandInterrupted(shared)) {
      alert(
        mNow(msg("Could not change certificate sharing")),
        atomCommandFailureMessage(shared, mNow),
      );
    }
  };
  const add = async () => {
    setAdding(true);
    const added = await runAtomCommand(
      appAtomRegistry,
      desktopUpdateSetupEnvironment.addCertificates,
      { environmentId, input: {} },
      { reportFailure: false },
    );
    setAdding(false);
    const problem =
      added._tag === "Success"
        ? (added.value.certificates?.problem ?? null)
        : isAtomCommandInterrupted(added)
          ? null
          : atomCommandFailureMessage(added, mNow);
    if (problem !== null) {
      alert(mNow(msg("Could not finish with the certificates")), problem);
    }
  };
  const copyCommand = async () => {
    setMaking(true);
    const made = await runAtomCommand(
      appAtomRegistry,
      desktopUpdateSetupEnvironment.createInstallLink,
      { environmentId, input: {} },
      { reportFailure: false },
    );
    setMaking(false);
    if (made._tag === "Success") {
      const command = macInstallCommand(made.value, config);
      if (command === null) {
        alert(mNow(msg("Could not make the command")), noMacInstallAddressText(label, mNow));
        return;
      }
      copyText(command);
      alert(mNow(msg("Command copied")), macInstallCommandHint(made.value.version, mNow));
    } else if (!isAtomCommandInterrupted(made)) {
      alert(mNow(msg("Could not make the command")), atomCommandFailureMessage(made, mNow));
    }
  };

  return (
    <SettingsPage>
      <GroupedSection key="status" separated>
        {result._tag === "Failure" ? (
          <ProblemRow
            key="problem"
            title={m(msg("Could not check for updates"))}
            reason={atomCommandFailureMessage(result, m)}
          />
        ) : status === null ? (
          <GroupedRow key="loading" title={m(msg("Checking for updates…"))} disabled />
        ) : setup === null ? (
          <GroupedRow key="development" title={m(msg("Runs a development build"))} disabled />
        ) : null}
        {setup === null ? null : (
          <TextBlock
            key="version"
            title={setup.version}
            lines={[macUpdatesText(setup, m)]}
            {...(setup.updates === "ready" ? {} : { tone: "danger" as const })}
          />
        )}
        {setup === null || setup.setUpProblem === null || setup.updates === "ready" ? null : (
          <ProblemRow
            key="set-up-problem"
            title={m(msg("Could not set up updates"))}
            reason={setup.setUpProblem}
          />
        )}
        {setup === null ? null : (
          <TextBlock
            key="building"
            title={m(msg("Building"))}
            lines={[macBuildingText(setup, m)]}
          />
        )}
        {setup !== null && canReplace && canReplaceMacApp(setup) ? (
          <ActionRow
            key="set-up"
            icon="arrow.down.circle"
            title={m(msg("Set up updates"))}
            busyTitle={m(msg("Setting up…"))}
            busy={replacing}
            spinner
            onPress={() => void replace(setup.newestVersion!)}
          />
        ) : null}
      </GroupedSection>
      {setup === null || certificate === null ? null : (
        <GroupedSection
          key="certificate"
          separated
          problem={problems.length === 0 ? undefined : problems.join(" ")}
          footer={
            turning === true || adding
              ? macAskingPasswordText(m)
              : certificateSharingText(certificate.sharing, m)
          }
        >
          <ToggleRow
            key="share"
            icon="key"
            title={m(msg("Share signing certificate with linked Macs"))}
            value={turning ?? certificate.sharing !== "off"}
            disabled={!canShare || busy}
            onChange={(enabled) => void share(enabled)}
          />
          {certificate.sharing === "outdated" && canShare ? (
            <ActionRow
              key="renew"
              icon="arrow.clockwise"
              title={m(msg("Share the new one"))}
              busy={turning !== null}
              onPress={() => void share(true)}
            />
          ) : null}
          {standing === null ? null : <TextBlock key="standing" lines={[standing.text]} />}
          {step !== null && administered.has(environmentId) ? (
            <ActionRow
              key="add"
              icon="plus"
              title={step === "share" ? m(msg("Share certificate")) : m(msg("Add certificate"))}
              busy={adding}
              disabled={busy}
              spinner
              onPress={() => void add()}
            />
          ) : null}
          {choosable.length > 0 && !choosing ? (
            <ActionRow
              key="public"
              icon="ellipsis"
              title={m(msg("Public releases…"))}
              disabled={busy}
              onPress={() => setChoosing(true)}
            />
          ) : null}
        </GroupedSection>
      )}
      {certificate !== null && choosing && choosable.length > 0 ? (
        <PublicCertificateSection key="public-certificate" macs={choosable} />
      ) : null}
      {setup !== null && canInstall ? (
        <GroupedSection
          key="install"
          footer={m(
            msg(
              "Your Macs install the newest build any of them has made. A new Mac needs the command once.",
            ),
          )}
        >
          <ActionRow
            icon="doc.on.doc"
            title={m(msg("Copy command for another Mac"))}
            busy={making}
            spinner
            onPress={() => void copyCommand()}
          />
        </GroupedSection>
      ) : null}
    </SettingsPage>
  );
}
