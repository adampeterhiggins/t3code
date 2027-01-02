import { useAtomValue } from "@effect/atom-react";
import { settingSyncView } from "@t3tools/client-runtime/settings-sync-view";
import {
  atomCommandFailureMessage,
  isAtomCommandInterrupted,
} from "@t3tools/client-runtime/state/runtime";
import {
  createSettingsSyncEnvironmentAtoms,
  offersSettingsSync,
} from "@t3tools/client-runtime/state/settingsSync";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { SettingsSyncUpdateInput } from "@t3tools/contracts/settingsSync";
import { settingSyncs } from "@t3tools/shared/settingsSync";
import { getMessages, useGT, useMessages } from "gt-react";
import { useState } from "react";

import { stackedThreadToast, toastManager } from "../components/ui/toast";
import { connectionAtomRuntime } from "../connection/runtime";
import { type EnvironmentPresentation, useEnvironments } from "./environments";
import { localEnvironmentIdAtom } from "./primaryEnvironment";
import { useEnvironmentQueryData } from "./query";
import { useAtomCommand } from "./use-atom-command";

export const settingsSyncEnvironment = createSettingsSyncEnvironmentAtoms(connectionAtomRuntime);

const isSettingsSyncHost = ({ connection, serverConfig }: EnvironmentPresentation) =>
  connection.phase === "connected" && offersSettingsSync(serverConfig);

/** Connected machines that can sync settings, the one this app runs on first. */
export function useSettingsSyncHosts() {
  const { environments } = useEnvironments();
  const local = useAtomValue(localEnvironmentIdAtom);
  return environments
    .filter(isSettingsSyncHost)
    .toSorted((a, b) => Number(b.environmentId === local) - Number(a.environmentId === local));
}

export const useSettingsSyncOverview = (environmentId: EnvironmentId | null) =>
  useEnvironmentQueryData(
    environmentId === null ? null : settingsSyncEnvironment.overview({ environmentId, input: {} }),
  );

/** How one setting of a page that shows `environments` stands, as one of them sees it. */
export function useSettingSync(
  environments: ReadonlyArray<EnvironmentPresentation>,
  settingKeys: ReadonlyArray<string>,
) {
  const m = useMessages();
  const shown = new Set(environments.map((environment) => environment.environmentId));
  const environmentId =
    useSettingsSyncHosts().find((host) => shown.has(host.environmentId))?.environmentId ?? null;
  const overview = useSettingsSyncOverview(settingKeys.length === 0 ? null : environmentId);
  const syncing = settingKeys.filter(settingSyncs);
  const view = settingSyncView(overview, syncing[0] ?? settingKeys[0] ?? "", m);
  return environmentId === null || view === undefined
    ? null
    : { environmentId, settings: syncing, view };
}
export type SettingSync = NonNullable<ReturnType<typeof useSettingSync>>;

/** Makes changes one after the other, and says so when one fails. Answers whether all were made. */
export function useUpdateSettingsSync(environmentId: EnvironmentId | null) {
  const gt = useGT();
  const update = useAtomCommand(settingsSyncEnvironment.update, { label: "update settings sync" });
  const allowed = useAtomValue(settingsSyncEnvironment.update.permissionAtom(environmentId));
  const [busy, setBusy] = useState(false);
  const run = async (...inputs: ReadonlyArray<SettingsSyncUpdateInput>): Promise<boolean> => {
    if (environmentId === null) return false;
    setBusy(true);
    let made = true;
    for (const input of inputs) {
      const result = await update({ environmentId, input });
      if (result._tag === "Success") continue;
      made = false;
      if (!isAtomCommandInterrupted(result)) {
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Could not change settings sync`,
            description: atomCommandFailureMessage(result, await getMessages()),
          }),
        );
      }
      break;
    }
    setBusy(false);
    return made;
  };
  return { run, busy, canUpdate: environmentId !== null && allowed };
}
