import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { useFocusEffect, type StaticScreenProps } from "@react-navigation/native";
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
} from "@t3tools/client-runtime/state/runtime";
import { AuthAccessWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { DesktopUpdateSetup } from "@t3tools/contracts/desktopUpdateSetup";
import { useGT, useMessages } from "gt-react-native";
import { useCallback, useContext, useState } from "react";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import * as Dialog from "../../components/ui/Dialog";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { copyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import { desktopUpdateSetupEnvironment } from "../../state/desktopUpdateSetup";
import { useEnvironmentServerConfig } from "../../state/entities";
import { environmentPresentations } from "../../state/presentation";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentsWithScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { PublicCertificateSection } from "./PublicCertificateSection";
import { ProblemRow } from "./components/ProblemRow";
import { SettingsScreen } from "./components/SettingsScreen";
import { SettingsSection } from "./components/SettingsSection";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";

/** How one Mac's app takes part in updates from the user's own machines. */
export function SettingsDesktopUpdatesRouteScreen({
  route,
}: StaticScreenProps<{ readonly environmentId: EnvironmentId }>) {
  const { environmentId } = route.params;
  const gt = useGT();
  const m = useMessages();
  const insets = useSafeAreaInsets();
  const registry = useContext(RegistryContext);
  const config = useEnvironmentServerConfig(environmentId);
  const label = config?.environment.label ?? gt`this Mac`;
  const statusAtom = desktopUpdateSetupEnvironment.status({ environmentId, input: {} });
  const status = useEnvironmentQuery(statusAtom);
  // Builds and certificates change on the Macs without telling this client.
  useFocusEffect(
    useCallback(() => {
      if (!registry.get(statusAtom).waiting) registry.refresh(statusAtom);
    }, [statusAtom, registry]),
  );
  const canReplace = useAtomValue(
    desktopUpdateSetupEnvironment.replaceApp.permissionAtom(environmentId),
  );
  const canInstall = useAtomValue(
    desktopUpdateSetupEnvironment.createInstallLink.permissionAtom(environmentId),
  );
  const replaceApp = useAtomCommand(desktopUpdateSetupEnvironment.replaceApp, {
    label: "replace desktop app",
    reportFailure: false,
  });
  const createInstallLink = useAtomCommand(desktopUpdateSetupEnvironment.createInstallLink, {
    label: "create install command",
    reportFailure: false,
  });
  const [replacing, setReplacing] = useState(false);
  const [making, setMaking] = useState(false);
  const setup = status.data?.setup ?? null;

  const replace = async () => {
    setReplacing(true);
    const result = await replaceApp({ environmentId, input: {} });
    setReplacing(false);
    if (result._tag === "Success") {
      Dialog.alert(gt`Setting up updates`, replacingMacAppText(label, result.value.version, m));
    } else if (!isAtomCommandInterrupted(result)) {
      Dialog.alert(gt`Could not set up updates`, atomCommandFailureMessage(result, m));
    }
  };
  const confirmReplace = (version: string) => {
    const { title, detail } = replaceMacAppPrompt(label, version, m);
    void Dialog.confirm({
      title,
      message: detail,
      confirmText: gt({ context: "verb, installs an app" })`Install`,
      destructive: true,
      onConfirm: () => void replace(),
    });
  };
  const copyCommand = async () => {
    setMaking(true);
    const result = await createInstallLink({ environmentId, input: {} });
    setMaking(false);
    if (result._tag === "Success") {
      const command = macInstallCommand(result.value, config);
      if (command === null) {
        Dialog.alert(gt`Could not make the command`, noMacInstallAddressText(label, m));
        return;
      }
      copyTextWithHaptic(command, { target: "mac-install-command" });
      Dialog.alert(gt`Command copied`, macInstallCommandHint(result.value.version, m));
    } else if (!isAtomCommandInterrupted(result)) {
      Dialog.alert(gt`Could not make the command`, atomCommandFailureMessage(result, m));
    }
  };

  return (
    <SettingsScreen title={gt`Desktop updates`}>
      <ScreenScrollView
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerClassName="gap-6 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        <SettingsSection separated>
          {status.error ? (
            <ProblemRow title={gt`Could not check for updates`} reason={status.error} />
          ) : status.data === null ? (
            <ListActionRow label={gt`Checking for updates…`} loading onPress={() => undefined} />
          ) : setup === null ? (
            <ListRowLayout label={gt`Runs a development build`} />
          ) : (
            <SetupRows setup={setup} />
          )}
          {setup !== null && canReplace && canReplaceMacApp(setup) ? (
            <ListActionRow
              icon="arrow.down.circle"
              label={gt`Set up updates`}
              loading={replacing}
              onPress={() => confirmReplace(setup.newestVersion!)}
            />
          ) : null}
        </SettingsSection>
        {setup?.certificate ? (
          <CertificateSection
            environmentId={environmentId}
            setup={setup}
            certificate={setup.certificate}
          />
        ) : null}
        {setup !== null && canInstall ? (
          <SettingsSection
            footer={gt`Your Macs install the newest build any of them has made. A new Mac needs the command once.`}
          >
            <ListActionRow
              icon="doc.on.doc"
              label={gt`Copy command for another Mac`}
              loading={making}
              onPress={() => void copyCommand()}
            />
          </SettingsSection>
        ) : null}
      </ScreenScrollView>
    </SettingsScreen>
  );
}

function SetupRows({ setup }: { readonly setup: DesktopUpdateSetup }) {
  const gt = useGT();
  const m = useMessages();
  const text = macUpdatesText(setup, m);
  return (
    <>
      <ListRowLayout
        label={setup.version}
        {...(setup.updates === "ready" ? { description: text } : { problem: text })}
      />
      {setup.setUpProblem === null || setup.updates === "ready" ? null : (
        <ProblemRow title={gt`Could not set up updates`} reason={setup.setUpProblem} />
      )}
      <ListRowLayout label={gt`Building`} description={macBuildingText(setup, m)} />
    </>
  );
}

function CertificateSection({
  environmentId,
  setup,
  certificate,
}: {
  readonly environmentId: EnvironmentId;
  readonly setup: DesktopUpdateSetup;
  readonly certificate: NonNullable<DesktopUpdateSetup["certificate"]>;
}) {
  const gt = useGT();
  const m = useMessages();
  const allowed = useAtomValue(
    desktopUpdateSetupEnvironment.setCertificateSharing.permissionAtom(environmentId),
  );
  const setSharing = useAtomCommand(desktopUpdateSetupEnvironment.setCertificateSharing, {
    label: "share signing certificate",
    reportFailure: false,
  });
  const addCertificates = useAtomCommand(desktopUpdateSetupEnvironment.addCertificates, {
    label: "add signing certificates",
    reportFailure: false,
  });
  const macs = useAtomValue(environmentPresentations.presentationsAtom, connectedUpdatingMacs);
  const setups = useAtomValue(
    desktopUpdateSetupEnvironment.setupsOf(
      macs.map((mac) => mac.environmentId as string).join(" "),
    ),
  );
  const administered = useEnvironmentsWithScope(macs, AuthAccessWriteScope);
  const [now] = useState(() => Date.now());
  const [turning, setTurning] = useState<boolean | null>(null);
  const [adding, setAdding] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const share = async (enabled: boolean) => {
    setTurning(enabled);
    const result = await setSharing({ environmentId, input: { enabled } });
    setTurning(null);
    if (result._tag !== "Success" && !isAtomCommandInterrupted(result)) {
      Dialog.alert(gt`Could not change certificate sharing`, atomCommandFailureMessage(result, m));
    }
  };
  const known = macs.flatMap((mac) => {
    const its = setups.find(({ environmentId: id }) => id === mac.environmentId)?.setup;
    return its === undefined ? [] : [{ ...mac, setup: its }];
  });
  const fleet = known.map((mac) => mac.setup);
  const sharing = certificate.sharing === "on";
  const standing = sharing ? macPublicCertificateStanding(setup, fleet, m) : null;
  const step = standing?.step ?? null;
  const add = async () => {
    setAdding(true);
    const result = await addCertificates({ environmentId, input: {} });
    setAdding(false);
    const problem =
      result._tag === "Success"
        ? (result.value.certificates?.problem ?? null)
        : isAtomCommandInterrupted(result)
          ? null
          : atomCommandFailureMessage(result, m);
    if (problem !== null) Dialog.alert(gt`Could not finish with the certificates`, problem);
  };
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
    certificateExpiryNotice(setup, now, m),
    ...(sharing ? certificateSharingNotices(fleet, m) : []),
  ].filter((text) => text !== null);
  const section = (
    <SettingsSection
      separated
      problem={problems.length === 0 ? undefined : problems.join(" ")}
      footer={
        turning === true || adding
          ? macAskingPasswordText(m)
          : certificateSharingText(certificate.sharing, m)
      }
    >
      <SettingsSwitchRow
        icon="key"
        label={gt`Share signing certificate with linked Macs`}
        value={turning ?? certificate.sharing !== "off"}
        disabled={!allowed || busy}
        onValueChange={(enabled) => void share(enabled)}
      />
      {certificate.sharing === "outdated" && allowed ? (
        <ListActionRow
          icon="arrow.clockwise"
          label={gt`Share the new one`}
          loading={turning !== null}
          onPress={() => void share(true)}
        />
      ) : null}
      {standing === null ? null : <ListRowLayout label={standing.text} />}
      {step !== null && administered.has(environmentId) ? (
        <ListActionRow
          icon="plus"
          label={step === "share" ? gt`Share certificate` : gt`Add certificate`}
          loading={adding}
          disabled={busy}
          onPress={() => void add()}
        />
      ) : null}
      {choosable.length > 0 && !choosing ? (
        <ListActionRow
          icon="ellipsis"
          label={gt`Public releases…`}
          disabled={busy}
          onPress={() => setChoosing(true)}
        />
      ) : null}
    </SettingsSection>
  );
  return (
    <>
      {section}
      {choosing && choosable.length > 0 ? <PublicCertificateSection macs={choosable} /> : null}
    </>
  );
}
