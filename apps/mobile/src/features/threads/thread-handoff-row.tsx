import * as Dialog from "../../components/ui/Dialog";
import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  resolveHandoffEndpoints,
  resolveModelSwitchChange,
  type HandoffEndpoints,
} from "@t3tools/client-runtime/handoff";
import { resolveModelShortName } from "@t3tools/client-runtime/provider-clients";
import {
  normalizeProviderAccentColor,
  shouldShowInstanceBadge,
  resolveProviderInstanceDisplayName,
} from "@t3tools/client-runtime/state/provider-instance-display";
import {
  forkAccountChangeLabel,
  forkSourceInstanceId,
  formatEndpointTraits,
  formatModelSelectionTraits,
  handoffInstancesDiffer,
  modelOptionDescriptors,
  modelSelectionChanged,
  providerAccountLabel,
} from "@t3tools/shared/modelChangeMarker";
import {
  isWorkspaceChangeNotice,
  WORKSPACE_CHANGED_NOTICE_TITLE,
} from "@t3tools/shared/workspaceChangeNotice";
import {
  resolveEnvironmentMachineKind,
  type ModelSelection,
  type OrchestrationV2ModelSwitch,
  ProviderInstanceId,
  type EnvironmentId,
  type OrchestrationV2ProjectedTurnItem,
  type ServerProvider,
} from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { useGT } from "gt-react-native";
import { useMemo } from "react";
import { Pressable, View, type ColorValue } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { ProviderIcon, ProviderInstanceIcon } from "../../components/ProviderIcon";
import { environmentThreadDetails } from "../../state/threads";
import { EnvironmentMachineSymbol } from "../../components/EnvironmentMachineSymbol";
import { useEnvironments } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { ThreadContextDivider } from "./thread-context-divider";

type HandoffProvider = ServerProvider & {
  readonly driverKind: ServerProvider["driver"];
  readonly acpRegistryAgentId: string | undefined;
};

function handoffEndpointsAtom(
  environmentId: EnvironmentId,
  { item, sourceThreadId }: OrchestrationV2ProjectedTurnItem,
) {
  let previous: ReturnType<typeof resolveHandoffEndpoints> | null = null;
  const ref = scopeThreadRef(environmentId, sourceThreadId);
  return Atom.make((get) => {
    if (item.type !== "handoff") return null;
    const projection = get(environmentThreadDetails.threadAtom(ref))?.projection;
    const next = resolveHandoffEndpoints(item, projection?.runs ?? []);
    // Run activity changes frequently; only endpoint changes affect this row.
    if (JSON.stringify(next) !== JSON.stringify(previous)) previous = next;
    return previous;
  });
}

/**
 * Where a thread that moved from another machine picks up; what is above it happened there.
 * Drawn as a context handoff is, with the two machines in place of the two models.
 */
export function ThreadMovedDivider(props: {
  fromEnvironmentId: EnvironmentId | undefined;
  toEnvironmentId: EnvironmentId;
  iconColor: ColorValue;
}) {
  const gt = useGT();
  const { environments } = useEnvironments();
  const find = (id: EnvironmentId | undefined) =>
    environments.find((environment) => environment.environmentId === id);
  const from = find(props.fromEnvironmentId);
  const to = find(props.toEnvironmentId);
  const endpoint = (environment: NonNullable<typeof from>) => (
    <View className="max-w-full flex-row items-center gap-1.5">
      <EnvironmentMachineSymbol
        kind={resolveEnvironmentMachineKind(environment.serverConfig)}
        size={12}
        tintColorClassName="accent-foreground-muted"
      />
      <Text numberOfLines={1} className="shrink font-t3-medium text-xs text-foreground-muted">
        {environment.label}
      </Text>
    </View>
  );
  const arrives = to !== undefined && to.environmentId !== from?.environmentId ? to : null;
  return (
    // Imported messages above have no footer row, so the divider brings its own space.
    <View className="mt-3">
      <ThreadContextDivider
        icon="arrow.up.right"
        iconColor={props.iconColor}
        label={
          from !== undefined && arrives === null ? gt("Thread moved from") : gt("Thread moved")
        }
      >
        <View className="flex-row flex-wrap items-center justify-center gap-1.5">
          {from === undefined ? (
            <Text className="text-xs text-foreground-muted">{gt("from another machine")}</Text>
          ) : (
            endpoint(from)
          )}
          {arrives !== null ? (
            <>
              <SymbolView name="arrow.right" size={12} tintColor={props.iconColor} />
              {endpoint(arrives)}
            </>
          ) : null}
        </View>
      </ThreadContextDivider>
    </View>
  );
}

/** A same-harness model or effort change. Shows only what changed. */
export function ThreadModelSwitchDivider(props: {
  environmentId: EnvironmentId;
  modelSwitch: OrchestrationV2ModelSwitch;
  iconColor: ColorValue;
}) {
  const providers = useAtomValue(serverEnvironment.providersValueAtom(props.environmentId)) ?? [];
  const change = resolveModelSwitchChange(props.modelSwitch, providers);
  if (change === null) return null;
  const describe = (selection: ModelSelection, effort: string | undefined) => {
    const provider = providers.find((candidate) => candidate.instanceId === selection.instanceId);
    const model = provider?.models.find((candidate) => candidate.slug === selection.model);
    const modelName =
      (model ? resolveModelShortName(model, provider?.driver) : undefined) ??
      model?.name ??
      selection.model;
    return [change.modelChanged ? modelName : null, effort].filter(Boolean).join(" ");
  };
  const { from, to } = props.modelSwitch;
  return (
    <ThreadContextDivider
      label={`${describe(from, change.effort?.from)} → ${describe(to, change.effort?.to)}`}
      iconColor={props.iconColor}
    />
  );
}

export function ThreadHandoffRow(props: {
  environmentId: EnvironmentId;
  projectedItem: OrchestrationV2ProjectedTurnItem;
  iconColor: ColorValue;
  surfaceColor: string;
}) {
  const gt = useGT();
  const { item } = props.projectedItem;
  const endpointsAtom = useMemo(
    () => handoffEndpointsAtom(props.environmentId, props.projectedItem),
    [props.environmentId, props.projectedItem],
  );
  const endpoints = useAtomValue(endpointsAtom);
  if (item.type !== "handoff" || endpoints === null) return null;
  const color = item.status === "failed" ? "#e11d48" : props.iconColor;
  return (
    <ThreadHandoffDivider
      environmentId={props.environmentId}
      endpoints={endpoints}
      iconColor={color}
      surfaceColor={props.surfaceColor}
      label={gt("Context handoff")}
      failed={item.status === "failed"}
    />
  );
}

export function ThreadHandoffDivider(props: {
  environmentId: EnvironmentId;
  endpoints: HandoffEndpoints;
  iconColor: ColorValue;
  surfaceColor: string;
  label: string;
  failed?: boolean;
}) {
  const config = useAtomValue(serverEnvironment.configValueAtom(props.environmentId));
  const { endpoints } = props;
  const providers = config?.providers ?? [];
  const showAccount = handoffInstancesDiffer(
    endpoints.from.map((endpoint) => endpoint.instanceId),
    endpoints.to.instanceId,
  );

  const endpointProps = {
    providers: (config?.providers ?? []).map((provider) => {
      const rawConfig = config?.settings.providerInstances[provider.instanceId]?.config;
      const instanceConfig =
        rawConfig !== null && typeof rawConfig === "object"
          ? (rawConfig as Readonly<Record<string, unknown>>)
          : null;
      const agentId = instanceConfig?.source === "local" ? undefined : instanceConfig?.agentId;
      return {
        ...provider,
        driverKind: provider.driver,
        accentColor: normalizeProviderAccentColor(provider.accentColor),
        acpRegistryAgentId: typeof agentId === "string" ? agentId.trim() || undefined : undefined,
      };
    }),
    surfaceColor: props.surfaceColor,
  };
  return (
    <ThreadContextDivider
      label={props.label}
      icon="arrow.left.arrow.right"
      iconColor={props.iconColor}
      failed={props.failed}
    >
      <View className="flex-row flex-wrap items-center justify-center gap-1.5">
        {endpoints.from.map((endpoint, index) => (
          <View
            key={`${endpoint.instanceId}:${endpoint.model ?? ""}`}
            className="max-w-full flex-row items-center"
          >
            <HandoffEndpoint
              instanceId={endpoint.instanceId}
              model={endpoint.model}
              {...endpointProps}
              traits={formatEndpointTraits(providers, endpoint)}
              account={showAccount ? providerAccountLabel(providers, endpoint.instanceId) : null}
            />
            {index < endpoints.from.length - 1 ? (
              <Text accessible={false} className="text-xs text-foreground-muted">
                ,
              </Text>
            ) : null}
          </View>
        ))}
        {endpoints.from.length > 0 ? (
          <SymbolView name="arrow.right" size={12} tintColor={props.iconColor} />
        ) : null}
        <HandoffEndpoint
          instanceId={endpoints.to.instanceId}
          model={endpoints.to.model}
          {...endpointProps}
          traits={formatEndpointTraits(providers, endpoints.to)}
          account={showAccount ? providerAccountLabel(providers, endpoints.to.instanceId) : null}
        />
      </View>
    </ThreadContextDivider>
  );
}

export function ThreadModelChangeRow(props: {
  environmentId: EnvironmentId;
  projectedItem: OrchestrationV2ProjectedTurnItem;
  iconColor: ColorValue;
  surfaceColor: string;
}) {
  const gt = useGT();
  const { item } = props.projectedItem;
  const config = useAtomValue(serverEnvironment.configValueAtom(props.environmentId));
  if (item.type !== "model_change") return null;
  const providers = config?.providers ?? [];
  const endpointProps = {
    providers: (config?.providers ?? []).map((provider) => {
      const rawConfig = config?.settings.providerInstances[provider.instanceId]?.config;
      const instanceConfig =
        rawConfig !== null && typeof rawConfig === "object"
          ? (rawConfig as Readonly<Record<string, unknown>>)
          : null;
      const agentId = instanceConfig?.source === "local" ? undefined : instanceConfig?.agentId;
      return {
        ...provider,
        driverKind: provider.driver,
        accentColor: normalizeProviderAccentColor(provider.accentColor),
        acpRegistryAgentId: typeof agentId === "string" ? agentId.trim() || undefined : undefined,
      };
    }),
    surfaceColor: props.surfaceColor,
  };
  const descriptors = modelOptionDescriptors(providers, item.from);
  // Explicitly picking an option's default records a change that is not one.
  if (!modelSelectionChanged(item.from, item.to, descriptors)) {
    return null;
  }
  const showAccount = item.from.instanceId !== item.to.instanceId;
  return (
    <ThreadContextDivider
      label={item.title ?? gt("Model changed")}
      icon="arrow.left.arrow.right"
      iconColor={props.iconColor}
    >
      <View className="flex-row flex-wrap items-center justify-center gap-1.5">
        <HandoffEndpoint
          instanceId={item.from.instanceId}
          model={item.from.model}
          traits={formatModelSelectionTraits(providers, item.from)}
          {...endpointProps}
          account={showAccount ? providerAccountLabel(providers, item.from.instanceId) : null}
        />
        <SymbolView name="arrow.right" size={12} tintColor={props.iconColor} />
        <HandoffEndpoint
          instanceId={item.to.instanceId}
          model={item.to.model}
          traits={formatModelSelectionTraits(providers, item.to)}
          {...endpointProps}
          account={showAccount ? providerAccountLabel(providers, item.to.instanceId) : null}
        />
      </View>
    </ThreadContextDivider>
  );
}

export function ThreadWorkspaceChangeRow(props: {
  projectedItem: OrchestrationV2ProjectedTurnItem;
  iconColor: ColorValue;
}) {
  const { item } = props.projectedItem;
  if (!isWorkspaceChangeNotice(item)) return null;
  return (
    <ThreadContextDivider
      label={WORKSPACE_CHANGED_NOTICE_TITLE}
      icon="folder.fill"
      iconColor={props.iconColor}
    >
      <Text
        className="shrink text-xs text-foreground-muted"
        numberOfLines={1}
        ellipsizeMode="middle"
      >
        {item.message}
      </Text>
    </ThreadContextDivider>
  );
}

export function ThreadForkRow(props: {
  environmentId: EnvironmentId;
  projectedItem: OrchestrationV2ProjectedTurnItem;
  iconColor: ColorValue;
}) {
  const gt = useGT();
  const { item } = props.projectedItem;
  const config = useAtomValue(serverEnvironment.configValueAtom(props.environmentId));
  // Instance ids only: the thread projection updates on every streamed event.
  const endpointKey = useAtomValue(
    environmentThreadDetails.threadAtom(
      scopeThreadRef(props.environmentId, props.projectedItem.item.threadId),
    ),
    (thread) => {
      if (item.type !== "fork" || item.source.type !== "run") return null;
      const source = forkSourceInstanceId(thread?.projection.contextTransfers ?? [], item) ?? "";
      const target = thread?.projection.thread.modelSelection.instanceId ?? "";
      return `${source}\0${target}`;
    },
  );
  if (item.type !== "fork") return null;
  const [sourceInstanceId, targetInstanceId] = endpointKey?.split("\0") ?? [];
  const accountLabel = forkAccountChangeLabel({
    sourceInstanceId: sourceInstanceId ? ProviderInstanceId.make(sourceInstanceId) : null,
    targetInstanceId: targetInstanceId ? ProviderInstanceId.make(targetInstanceId) : null,
    providers: config?.providers ?? [],
  });
  return (
    <ThreadContextDivider
      label={
        accountLabel ??
        (item.source.type === "run" ? gt("Forked from conversation") : gt("Conversation fork"))
      }
      icon="arrow.triangle.branch"
      iconColor={props.iconColor}
    />
  );
}

function HandoffEndpoint(props: {
  instanceId: ProviderInstanceId;
  model?: string | undefined;
  /** Parameters the model ran with, such as "Max Fast". */
  traits?: string | null;
  /** Account name, shown when this handoff or switch moved between accounts. */
  account?: string | null;
  providers: ReadonlyArray<HandoffProvider>;
  surfaceColor: string;
}) {
  const gt = useGT();
  const provider = props.providers.find((candidate) => candidate.instanceId === props.instanceId);
  const model = provider?.models.find((candidate) => candidate.slug === props.model);
  const label =
    (model ? resolveModelShortName(model, provider?.driver) : undefined) ??
    model?.name ??
    props.model ??
    (provider ? resolveProviderInstanceDisplayName(provider) : props.instanceId);
  const account = props.account?.trim();
  const showAccount = account !== undefined && account.length > 0 && account !== label;
  const visible = `${showAccount ? `${account} · ` : ""}${label}${props.traits ? ` ${props.traits}` : ""}`;
  const showBadge = provider !== undefined && shouldShowInstanceBadge(provider, props.providers);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={visible}
      accessibilityHint={gt("Show provider account")}
      className="min-h-6 max-w-full flex-row items-center justify-center gap-1.5"
      hitSlop={{ top: 8, bottom: 8 }}
      onPress={() =>
        Dialog.alert(
          label,
          provider ? resolveProviderInstanceDisplayName(provider) : props.instanceId,
        )
      }
    >
      {showBadge && provider !== undefined ? (
        <ProviderInstanceIcon
          provider={provider.driver}
          iconUrl={provider.iconUrl}
          size={14}
          displayName={resolveProviderInstanceDisplayName(provider)}
          accentColor={provider.accentColor}
          showBadge
          surfaceColor={props.surfaceColor}
        />
      ) : (
        <ProviderIcon
          provider={provider?.driver ?? props.instanceId}
          iconUrl={provider?.iconUrl}
          size={12}
        />
      )}
      <Text numberOfLines={1} className="shrink text-xs text-foreground-muted">
        {visible}
      </Text>
    </Pressable>
  );
}
