import { RegistryContext, useAtomValue } from "@effect/atom-react";
import {
  publicCertificateChangeText,
  publicCertificateDetail,
  publicCertificateOptions,
  type PublicCertificateOption,
  publicCertificateTitle,
  sharingCertificateText,
} from "@t3tools/client-runtime/state/desktopUpdateSetup";
import {
  atomCommandFailureMessage,
  isAtomCommandInterrupted,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useGT, useMessages } from "gt-react-native";
import { useContext, useState } from "react";

import * as Dialog from "../../components/ui/Dialog";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { desktopUpdateSetupEnvironment } from "../../state/desktopUpdateSetup";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSection } from "./components/SettingsSection";

/** Shows which certificate signs releases on GitHub, and changes it on every Mac. */
export function PublicCertificateSection({
  macs,
}: {
  readonly macs: ReadonlyArray<{ readonly environmentId: EnvironmentId; readonly label: string }>;
}) {
  const gt = useGT();
  const m = useMessages();
  const registry = useContext(RegistryContext);
  const { isPending, known } = useAtomValue(
    desktopUpdateSetupEnvironment.publicCertificatesOf(
      macs.map(({ environmentId }) => environmentId as string).join(" "),
    ),
  );
  const change = useAtomCommand(desktopUpdateSetupEnvironment.setPublicCertificate, {
    label: "change public certificate",
    reportFailure: false,
  });
  const [changing, setChanging] = useState<PublicCertificateOption | null>(null);
  const options = publicCertificateOptions(
    macs.flatMap(({ environmentId, label }) => {
      const result = known.find((mac) => mac.environmentId === environmentId)?.result;
      return result === undefined ? [] : [{ environmentId, label, result }];
    }),
  );
  const titleOf = (option: PublicCertificateOption) =>
    publicCertificateTitle(
      option,
      option.madeAt === null
        ? ""
        : new Date(option.madeAt).toLocaleDateString(undefined, { dateStyle: "medium" }),
      m,
    );
  const apply = async (option: PublicCertificateOption) => {
    setChanging(option);
    const result = await change({
      environmentId: option.environmentId,
      input: { fingerprint: option.fingerprint },
    });
    setChanging(null);
    if (result._tag !== "Success") {
      if (isAtomCommandInterrupted(result)) return;
      Dialog.alert(gt`Could not change the certificate`, atomCommandFailureMessage(result, m));
      return;
    }
    for (const { environmentId } of macs) {
      registry.refresh(desktopUpdateSetupEnvironment.status({ environmentId, input: {} }));
    }
  };
  const pick = (option: PublicCertificateOption) => {
    if (option.inUse) return;
    void Dialog.confirm({
      title: titleOf(option),
      message: publicCertificateChangeText(option, m),
      confirmText: gt`Use this one`,
      destructive: option.leavesPeopleBehind,
      onConfirm: () => void apply(option),
    });
  };
  return (
    <SettingsSection
      separated
      title={gt`Certificate for public releases`}
      footer={
        changing === null
          ? gt`Signs the releases you publish on GitHub. Your own Macs use another one, so they keep updating whichever you choose here.`
          : sharingCertificateText(changing.machine, m)
      }
    >
      {isPending ? (
        <ListActionRow label={gt`Asking your Macs…`} loading onPress={() => undefined} />
      ) : (
        options.map((option) => {
          const detail = publicCertificateDetail(option, m);
          return (
            <ListActionRow
              key={option.key}
              icon={
                option.fingerprint === null ? "plus" : option.inUse ? "checkmark.circle" : "circle"
              }
              label={titleOf(option)}
              {...(detail === null ? {} : { description: detail })}
              loading={changing?.key === option.key}
              disabled={changing !== null}
              onPress={() => pick(option)}
            />
          );
        })
      )}
    </SettingsSection>
  );
}
