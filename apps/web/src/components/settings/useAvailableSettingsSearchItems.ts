import type { SettingsScopeSearch } from "./settingsScope";
import { useMessages } from "gt-react";
import { hiddenSettingsVisible } from "@t3tools/client-runtime/hidden-settings";
import { phoneAlertHoldTargets } from "@t3tools/client-runtime/phone-alert-hold";
import { hasFeatureFlag } from "@t3tools/client-runtime/state/server";
import { offersThreadBackups } from "@t3tools/client-runtime/state/thread-backups";
import { AuthEnvironmentMaintainScope } from "@t3tools/contracts/auth";

import { usePrimaryCloudLinkState } from "~/cloud/cloudLinkState";
import { hasCloudPublicConfig } from "~/cloud/publicConfig";
import { isElectron } from "~/env";
import { isLocalEnvironmentDisabled } from "~/localEnvironment";
import { desktopWslStateAtom } from "~/state/desktopWslState";
import { useEnvironments, usePrimaryEnvironmentId } from "~/state/environments";
import { usePeerLinkHosts } from "~/state/peerLinks";
import { useMacDesktopApps } from "~/state/desktopUpdateSetup";
import { useSettingsSyncHosts } from "~/state/settingsSync";
import { useStorageDeviceHosts } from "~/state/storageDevices";
import { useEnvironmentQuery } from "~/state/query";
import { useEnvironmentScope } from "~/state/session";
import { useHiddenSettingsState } from "./useHiddenSettings";
import { isWslSettingsRowVisible } from "./ConnectionsSettings.logic";
import { isProviderSettingsEnvironmentAvailable } from "@t3tools/client-runtime/provider-instance-settings";
import {
  filterAvailableSettingsSearchItems,
  getThreadAutoSettlementSearchAvailability,
} from "./settingsSearch";

/** Any environment whose server enables secret providers; gates the Secrets page, nav and search. */
export function useHasSecretProvidersEnvironment() {
  const { environments } = useEnvironments();
  return environments.some((environment) =>
    hasFeatureFlag(environment.serverConfig, "secretProviders"),
  );
}

export function useAvailableSettingsSearchItems(scopeSearch: SettingsScopeSearch = {}) {
  const { environments } = useEnvironments();
  // Explicit booleans keep flags out of the filter cache so environment updates do not rebuild the list.
  const hasEnvironment =
    environments.some((environment) => environment.serverConfig !== null) === true;
  const hasProviderSettingsEnvironment =
    environments.some((environment) =>
      isProviderSettingsEnvironmentAvailable({
        connectionPhase: environment.connection.phase,
        hasServerConfig: environment.serverConfig !== null,
      }),
    ) === true;
  // Any machine that offers it; the row then shows for a settings scope where all selected ones do.
  const hasFastWorktreeCheckoutEnvironment =
    environments.some(
      (environment) =>
        environment.connection.phase === "connected" &&
        environment.serverConfig?.environment.capabilities.fastWorktreeCheckout === true,
    ) === true;
  const hasDeleteOldToolCallsEnvironment =
    environments.some(
      (environment) =>
        environment.connection.phase === "connected" &&
        environment.serverConfig?.environment.capabilities.deleteOldToolCalls === true,
    ) === true;
  const hasAgentFeedbackEnvironment =
    environments.some(
      (environment) =>
        environment.connection.phase === "connected" &&
        environment.serverConfig?.environment.capabilities.agentFeedback === true,
    ) === true;
  const hasTextGeneratorsEnvironment =
    environments.some(
      (environment) =>
        environment.serverConfig !== null &&
        environment.serverConfig.managedPolicy?.limits?.providers?.allowedDrivers === undefined,
    ) === true;
  const hasMacProviderSettingsEnvironment = environments.some(
    (environment) =>
      (scopeSearch.machine === undefined || environment.environmentId === scopeSearch.machine) &&
      environment.serverConfig?.environment.platform.os === "darwin" &&
      isProviderSettingsEnvironmentAvailable({
        connectionPhase: environment.connection.phase,
        hasServerConfig: true,
      }),
  );
  const hasSecretProvidersEnvironment = useHasSecretProvidersEnvironment();
  const showsHiddenSettings = hiddenSettingsVisible(useHiddenSettingsState());
  const hasThreadAutoSettlement =
    getThreadAutoSettlementSearchAvailability(environments).eligibleEnvironmentIds.length > 0;
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const canMaintain = useEnvironmentScope(primaryEnvironmentId, AuthEnvironmentMaintainScope);
  const hasPeerLinkHost = usePeerLinkHosts().length > 0;
  const hasMacUpdatesHost = useMacDesktopApps().some(({ app }) => app === "can_set_up");
  const hasSettingsSyncHost = useSettingsSyncHosts().length > 0;
  const hasStorageDeviceHost = useStorageDeviceHosts().length > 0;
  const hasThreadBackupsEnvironment =
    environments.some(
      (environment) =>
        environment.connection.phase === "connected" &&
        offersThreadBackups(environment.serverConfig),
    ) === true;
  const cloudLinkState = usePrimaryCloudLinkState().data;
  const hasPhoneAlertHoldEnvironment =
    phoneAlertHoldTargets(
      environments,
      () => true,
      cloudLinkState?.publishAgentActivity === true ? primaryEnvironmentId : null,
    ).length > 0;
  // Same fallback as the Connections row: older servers imply a tunnel from `linked`.
  const managedTunnelActive =
    cloudLinkState?.linkRevoked !== true &&
    (cloudLinkState?.managedTunnelActive ?? cloudLinkState?.linked ?? false) === true;
  const localEnvironmentDisabled = isLocalEnvironmentDisabled() === true;
  const canManageLocalBackend = !localEnvironmentDisabled && canMaintain;
  const desktopWsl = useEnvironmentQuery(
    isElectron && canManageLocalBackend ? desktopWslStateAtom : null,
    useMessages(),
  );
  const cloudPublicConfig = hasCloudPublicConfig() === true;
  const wslSettingsRowVisible =
    isWslSettingsRowVisible({ state: desktopWsl.data, error: desktopWsl.error }) === true;

  return filterAvailableSettingsSearchItems({
    localEnvironmentDisabled,
    hasCloudPublicConfig: cloudPublicConfig,
    hasEnvironment,
    hasProviderSettingsEnvironment,
    hasMacProviderSettingsEnvironment,
    canManageLocalBackend,
    isWslSettingsRowVisible: wslSettingsRowVisible,
    hasThreadAutoSettlement,
    managedTunnelActive,
    hasPeerLinkHost,
    hasMacUpdatesHost,
    hasSettingsSyncHost,
    hasStorageDeviceHost,
    hasThreadBackupsEnvironment,
    hasFastWorktreeCheckoutEnvironment,
    hasDeleteOldToolCallsEnvironment,
    hasPhoneAlertHoldEnvironment,
    hiddenSettingsVisible: showsHiddenSettings,
    hasAgentFeedbackEnvironment,
    hasTextGeneratorsEnvironment,
    hasPrimaryEnvironment: primaryEnvironmentId !== null,
    hasSecretProvidersEnvironment,
  });
}
