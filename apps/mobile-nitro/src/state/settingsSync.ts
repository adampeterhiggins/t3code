import { useAtomValue } from "@effect/atom-react";
import {
  atomCommandFailureMessage,
  isAtomCommandInterrupted,
  runAtomCommand,
} from "@t3tools/client-runtime/state/runtime";
import { createSettingsSyncEnvironmentAtoms } from "@t3tools/client-runtime/state/settingsSync";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { SettingsSyncUpdateInput } from "@t3tools/contracts/settingsSync";
import { msg } from "gt-i18n";
import { useState } from "react";

import { connectionAtomRuntime } from "../connection/runtime.ts";
import { m as mNow } from "../i18n/messages.ts";
import { alert } from "../ui/uikit.ts";
import { appAtomRegistry } from "./registry.ts";

export const settingsSyncEnvironment = createSettingsSyncEnvironmentAtoms(connectionAtomRuntime);

/** Makes a change, and says so when it fails. */
export function useUpdateSettingsSync(environmentId: EnvironmentId) {
  const canUpdate = useAtomValue(settingsSyncEnvironment.update.permissionAtom(environmentId));
  const [busy, setBusy] = useState(false);
  const run = async (input: SettingsSyncUpdateInput) => {
    setBusy(true);
    const result = await runAtomCommand(
      appAtomRegistry,
      settingsSyncEnvironment.update,
      { environmentId, input },
      { reportFailure: false },
    );
    setBusy(false);
    if (result._tag === "Success" || isAtomCommandInterrupted(result)) return;
    alert(mNow(msg("Could not change settings sync")), atomCommandFailureMessage(result, mNow));
  };
  return { run, busy, canUpdate };
}
