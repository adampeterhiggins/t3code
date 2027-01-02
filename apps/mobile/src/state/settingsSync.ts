import { useAtomValue } from "@effect/atom-react";
import {
  atomCommandFailureMessage,
  isAtomCommandInterrupted,
} from "@t3tools/client-runtime/state/runtime";
import { createSettingsSyncEnvironmentAtoms } from "@t3tools/client-runtime/state/settingsSync";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { SettingsSyncUpdateInput } from "@t3tools/contracts/settingsSync";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";

import * as Dialog from "../components/ui/Dialog";
import { connectionAtomRuntime } from "../connection/runtime";
import { useAtomCommand } from "./use-atom-command";

export const settingsSyncEnvironment = createSettingsSyncEnvironmentAtoms(connectionAtomRuntime);

/** Makes changes one after the other, and says so when one fails. */
export function useUpdateSettingsSync(environmentId: EnvironmentId) {
  const gt = useGT();
  const m = useMessages();
  const update = useAtomCommand(settingsSyncEnvironment.update, {
    label: "update settings sync",
    reportFailure: false,
  });
  const canUpdate = useAtomValue(settingsSyncEnvironment.update.permissionAtom(environmentId));
  const [busy, setBusy] = useState(false);
  const run = async (...inputs: ReadonlyArray<SettingsSyncUpdateInput>) => {
    setBusy(true);
    for (const input of inputs) {
      const result = await update({ environmentId, input });
      if (result._tag === "Success") continue;
      if (!isAtomCommandInterrupted(result)) {
        Dialog.alert(gt`Could not change settings sync`, atomCommandFailureMessage(result, m));
      }
      break;
    }
    setBusy(false);
  };
  return { run, busy, canUpdate };
}
