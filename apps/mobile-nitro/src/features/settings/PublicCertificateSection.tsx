import { useAtomValue } from "@effect/atom-react";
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
  runAtomCommand,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { msg } from "gt-i18n";
import { useState } from "react";

import { m as mNow, useMessages } from "../../i18n/messages.ts";
import { desktopUpdateSetupEnvironment } from "../../state/desktopUpdateSetup.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { GroupedRow, GroupedSection } from "../../ui/Grouped.tsx";
import { alert, confirm } from "../../ui/uikit.ts";
import { ActionRow, ChoiceRow } from "./controls.tsx";

const madeOn = ({ madeAt }: PublicCertificateOption) =>
  madeAt === null ? "" : new Date(madeAt).toLocaleDateString(undefined, { dateStyle: "medium" });

/** Shows which certificate signs releases on GitHub, and changes it on every Mac. */
export function PublicCertificateSection({
  macs,
}: {
  readonly macs: ReadonlyArray<{ readonly environmentId: EnvironmentId; readonly label: string }>;
}) {
  const m = useMessages();
  const { isPending, known } = useAtomValue(
    desktopUpdateSetupEnvironment.publicCertificatesOf(
      macs.map(({ environmentId }) => environmentId as string).join(" "),
    ),
  );
  const [changing, setChanging] = useState<PublicCertificateOption | null>(null);
  const options = publicCertificateOptions(
    macs.flatMap(({ environmentId, label }) => {
      const result = known.find((mac) => mac.environmentId === environmentId)?.result;
      return result === undefined ? [] : [{ environmentId, label, result }];
    }),
  );
  const pick = async (option: PublicCertificateOption) => {
    if (option.inUse) return;
    const confirmed = await confirm({
      title: publicCertificateTitle(option, madeOn(option), mNow),
      message: publicCertificateChangeText(option, mNow),
      confirmText: mNow(msg("Use this one")),
      destructive: option.leavesPeopleBehind,
    });
    if (!confirmed) return;
    setChanging(option);
    const result = await runAtomCommand(
      appAtomRegistry,
      desktopUpdateSetupEnvironment.setPublicCertificate,
      { environmentId: option.environmentId, input: { fingerprint: option.fingerprint } },
      { reportFailure: false },
    );
    setChanging(null);
    if (result._tag !== "Success") {
      if (isAtomCommandInterrupted(result)) return;
      alert(mNow(msg("Could not change the certificate")), atomCommandFailureMessage(result, mNow));
      return;
    }
    for (const { environmentId } of macs) {
      appAtomRegistry.refresh(desktopUpdateSetupEnvironment.status({ environmentId, input: {} }));
    }
  };
  return (
    <GroupedSection
      separated
      title={m(msg("Certificate for public releases"))}
      footer={
        changing === null
          ? m(
              msg(
                "Signs the releases you publish on GitHub. Your own Macs use another one, so they keep updating whichever you choose here.",
              ),
            )
          : sharingCertificateText(changing.machine, m)
      }
    >
      {isPending ? (
        <GroupedRow key="pending" title={m(msg("Asking your Macs…"))} disabled />
      ) : (
        options.map((option) => {
          const title = publicCertificateTitle(option, madeOn(option), m);
          const detail = publicCertificateDetail(option, m);
          return option.fingerprint === null ? (
            <ActionRow
              key={option.key}
              icon="plus"
              title={title}
              busy={changing?.key === option.key}
              disabled={changing !== null}
              spinner
              onPress={() => void pick(option)}
            />
          ) : (
            <ChoiceRow
              key={option.key}
              title={title}
              {...(detail === null ? {} : { description: detail })}
              selected={option.inUse}
              disabled={changing !== null}
              onPress={() => void pick(option)}
            />
          );
        })
      )}
    </GroupedSection>
  );
}
