import type { Msg } from "gt-react-native";
import {
  resolveProviderSkillSourceKind,
  type ProviderSkillSourceKind,
} from "@t3tools/client-runtime/providerSkills";
import type { AgentFleetEntry } from "@t3tools/client-runtime/state/agent-fleet";
import { resolveProviderInstanceDisplayName } from "@t3tools/client-runtime/state/provider-instance-display";
import {
  formatSubagentModelLabel,
  formatSubagentTokenCount,
  isActiveSubagentStatus,
} from "@t3tools/client-runtime/state/subagentRuntime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { EnvironmentMachineKind, ScopedThreadRef } from "@t3tools/contracts/environment";
import type { PullRequestContextMetadata } from "@t3tools/contracts/composerContext";
import type {
  ServerProvider,
  ServerProviderSkill,
  ServerProviderSlashCommand,
} from "@t3tools/contracts/server";
import type { ComposerTriggerKind } from "@t3tools/shared/composerTrigger";
import { formatProviderSkillDisplayName } from "@t3tools/shared/inlineSkills";
import { LegendList } from "@legendapp/list/react-native";
import { deriveSubagentElapsedMs, formatDuration } from "@t3tools/shared/orchestrationTiming";
import { type M, msg, useGT, useMessages } from "gt-react-native";
import { memo, useEffect, useState } from "react";
import { Pressable, ScrollView, StyleSheet, View, type ViewStyle } from "react-native";

import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { ENVIRONMENT_MACHINE_SYMBOLS } from "../../components/EnvironmentMachineSymbol";
import { GlassSurface } from "../../components/ui/GlassSurface";
import { usePreventHeaderMinimization } from "../../components/ui/useBarInset";
import { PierreEntryIcon } from "../../components/PierreEntryIcon";
import { ProviderIcon } from "../../components/ProviderIcon";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import type { MessageResolver } from "../../i18n/messages";
import { cn } from "../../lib/cn";
import { SUBAGENT_TONE_TEXT_CLASS, SubagentStatusDot } from "./SubagentStatusDot";
import { subagentStatusLabel, subagentStatusTone } from "./threadAgentsPresentation";

/** The `@` menu's tabs. Agents shows only when the thread has agents to reference. */
export type ComposerPathTab = "files" | "chats" | "agents";

import type { ModelOption } from "../../lib/modelOptions";
import { pullRequestStatus } from "../pull-requests/pullRequestStatus";

const MAX_LIST_HEIGHT = 180;
// Mounting every row only gets slow well past this; below it, plain rows cost less than a list.
const MAX_PLAIN_ROWS = 50;
const ESTIMATED_ROW_HEIGHT = 42;

export type ComposerCommandItem =
  | {
      readonly id: string;
      readonly type: "google-file";
      readonly url: string;
      readonly label: string;
      readonly description: string;
    }
  | {
      readonly id: string;
      readonly type: "pull-request";
      readonly pullRequest: PullRequestContextMetadata;
      readonly label: string;
      readonly description: string;
    }
  | {
      readonly id: string;
      readonly type: "path";
      readonly path: string;
      readonly kind: "file" | "directory";
      readonly label: string;
      readonly description: string;
    }
  | {
      readonly id: string;
      readonly type: "thread";
      readonly thread: ScopedThreadRef;
      readonly label: string;
      readonly description: string;
    }
  | {
      readonly id: string;
      readonly type: "subagent";
      readonly label: string;
      readonly description: string;
      readonly entry: AgentFleetEntry;
      readonly provider: ServerProvider | undefined;
    }
  | {
      readonly type: "environment";
      readonly id: string;
      readonly environmentId: EnvironmentId;
      readonly machine: EnvironmentMachineKind;
      readonly label: string;
      readonly description: string;
    }
  | {
      readonly id: string;
      readonly type: "slash-command";
      readonly command: string;
      readonly label: string;
      readonly description: string;
    }
  | {
      readonly id: string;
      readonly type: "provider-slash-command";
      readonly command: ServerProviderSlashCommand;
      readonly label: string;
      readonly description: string;
    }
  | {
      readonly id: string;
      readonly type: "skill";
      readonly skill: ServerProviderSkill;
      readonly label: string;
      readonly description: string;
    }
  | {
      readonly id: string;
      readonly type: "model";
      readonly option: ModelOption;
      readonly label: string;
      readonly description: string;
      readonly modelSearchText: string;
    };

interface ComposerCommandPopoverProps {
  readonly items: ReadonlyArray<ComposerCommandItem>;
  readonly triggerKind: ComposerTriggerKind | null;
  readonly isLoading: boolean;
  readonly error?: string | null;
  /** Files/Chats/Agents tabs for the `@` menu. */
  readonly pathTab?: {
    readonly active: ComposerPathTab;
    readonly showAgents: boolean;
    readonly onChange: (tab: ComposerPathTab) => void;
  } | null;
  readonly onSelect: (item: ComposerCommandItem) => void;
}

const PATH_TAB_OPTIONS = [
  { value: "files", label: msg({ context: "composer @ menu tab" })`Files` },
  { value: "chats", label: msg({ context: "composer @ menu tab" })`Chats` },
  { value: "agents", label: msg({ context: "composer @ menu tab" })`Agents` },
] as const satisfies ReadonlyArray<{ value: ComposerPathTab; label: string | Msg }>;
const PATH_TAB_OPTIONS_WITHOUT_AGENTS = PATH_TAB_OPTIONS.filter(
  (option) => option.value !== "agents",
);

function PopoverSurface(props: { readonly children: React.ReactNode; readonly style?: ViewStyle }) {
  const baseStyle: ViewStyle = {
    flexShrink: 1,
    borderRadius: 16,
    overflow: "hidden",
    ...props.style,
  };

  return (
    <GlassSurface
      glassEffectStyle="clear"
      tintColorClassName="accent-glass-surface"
      style={baseStyle}
    >
      {props.children}
    </GlassSurface>
  );
}

const SKILL_SOURCE_SYMBOL_BY_KIND: Record<ProviderSkillSourceKind, AppSymbolName> = {
  app: "square.grid.2x2",
  repo: "folder",
  project: "folder",
  personal: "person.crop.circle",
  system: "gearshape",
  other: "cube",
};

function itemIcon(item: ComposerCommandItem, m: M): AppSymbolName | null {
  switch (item.type) {
    case "google-file":
      return "doc.text";
    case "pull-request":
      return pullRequestStatus(item.pullRequest, m).icon;
    case "slash-command":
    case "provider-slash-command":
      return "terminal";
    case "skill":
      return SKILL_SOURCE_SYMBOL_BY_KIND[resolveProviderSkillSourceKind(item.skill)];
    case "path":
    case "model":
      return null;
    case "thread":
      return "text.bubble";
    case "subagent":
      return null;
    case "environment":
      return ENVIRONMENT_MACHINE_SYMBOLS[item.machine];
  }
}

function groupLabel(
  triggerKind: ComposerTriggerKind | null,
  items: ReadonlyArray<ComposerCommandItem>,
  resolve: MessageResolver,
): string | null {
  switch (triggerKind) {
    case "pull-request":
      return resolve(msg({ context: "composer # menu heading" })`References`);
    case "slash-command":
      return resolve(msg("Commands"));
    case "skill":
      return resolve(msg("Skills"));
    case "path":
      return items.every((item) => item.type === "path")
        ? resolve(msg("Files"))
        : resolve(msg("Mentions"));
    default:
      return null;
  }
}

function emptyText(
  triggerKind: ComposerTriggerKind | null,
  isLoading: boolean,
  pathTab: ComposerPathTab | null,
  resolve: MessageResolver,
): string {
  if (pathTab === "agents") return resolve(msg("No matching agents."));
  if (pathTab === "chats") return resolve(msg("No matching chats."));
  if (isLoading) {
    return triggerKind === "path" ? resolve(msg("Searching files…")) : resolve(msg("Loading…"));
  }
  switch (triggerKind) {
    case "pull-request":
      return resolve(msg("No matching pull requests."));
    case "path":
      return resolve(msg("No matching mentions."));
    case "skill":
      return resolve(msg("No skills found."));
    case "slash-command":
      return resolve(msg("No matching commands."));
    default:
      return resolve(msg("No results."));
  }
}

/** Ticks once a second while the agent works, so a settled row never repaints. */
function useAgentClock(live: boolean): number {
  const [nowMs, setNowMs] = useState(() => Date.now());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- updates the visible agent duration while its row is live
  useEffect(() => {
    if (!live) return;
    const intervalId = setInterval(() => setNowMs(Date.now()), 1_000);
    return () => clearInterval(intervalId);
  }, [live]);
  return nowMs;
}

/** An agent in the `@` menu: enough to tell apart agents with similar titles. */
const AgentCommandRow = memo(function AgentCommandRow(props: {
  readonly entry: AgentFleetEntry;
  readonly provider: ServerProvider | undefined;
  readonly onPress: () => void;
  readonly isLast: boolean;
}) {
  const { entry, provider } = props;
  const { agent } = entry;
  const gt = useGT();
  const m = useMessages();
  const tone = subagentStatusTone(agent.status);
  const statusLabel = subagentStatusLabel(agent.status, m);
  const nowMs = useAgentClock(isActiveSubagentStatus(agent.status));
  const elapsedMs = deriveSubagentElapsedMs(agent, nowMs);
  const details = [
    provider ? resolveProviderInstanceDisplayName(provider) : null,
    formatSubagentModelLabel(agent.model, agent.effort),
    elapsedMs ? formatDuration(elapsedMs) : null,
    agent.usage ? gt`${{ count: formatSubagentTokenCount(agent.usage.totalTokens) }} tokens` : null,
  ].filter((part) => part !== null);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`@${entry.handle}, ${entry.title}, ${statusLabel}`}
      onPress={props.onPress}
      className="flex-row gap-2.5 border-border px-3.5 py-2.5 active:opacity-60"
      style={{ borderBottomWidth: props.isLast ? 0 : StyleSheet.hairlineWidth }}
    >
      <View className="h-5 justify-center">
        <SubagentStatusDot tone={tone} placement="sheet" />
      </View>
      <View className="min-w-0 flex-1 gap-0.5">
        <View className="min-w-0 flex-row items-baseline gap-1.5">
          <Text className="shrink-0 font-mono text-sm text-foreground" numberOfLines={1}>
            @{entry.handle}
          </Text>
          <Text className={cn("shrink-0 text-xs font-t3-medium", SUBAGENT_TONE_TEXT_CLASS[tone])}>
            {statusLabel}
          </Text>
        </View>
        <Text className="text-xs text-foreground" numberOfLines={1}>
          {entry.title}
        </Text>
        {details.length > 0 ? (
          <View className="min-w-0 flex-row items-center gap-1.5">
            <ProviderIcon
              provider={provider?.driver ?? entry.subagent?.driver ?? ""}
              iconUrl={provider?.iconUrl}
              size={11}
            />
            <Text className="min-w-0 shrink text-xs text-foreground-muted" numberOfLines={1}>
              {details.join(" · ")}
            </Text>
          </View>
        ) : null}
      </View>
    </Pressable>
  );
});

const CommandRow = memo(function CommandRow(props: {
  readonly item: ComposerCommandItem;
  readonly onPress: () => void;
  readonly isLast: boolean;
  readonly isSlashSkill: boolean;
}) {
  const m = useMessages();
  const iconName = itemIcon(props.item, m);

  return (
    <Pressable
      accessibilityRole="button"
      onPress={props.onPress}
      className="flex-row items-center gap-2.5 border-border px-3.5 py-2.5 active:opacity-60"
      style={{ borderBottomWidth: props.isLast ? 0 : StyleSheet.hairlineWidth }}
    >
      {props.item.type === "path" ? (
        <PierreEntryIcon path={props.item.path} kind={props.item.kind} size={16} />
      ) : props.item.type === "model" ? (
        <ProviderIcon
          iconUrl={props.item.option.providerIconUrl}
          provider={props.item.option.providerDriver}
          size={16}
        />
      ) : iconName ? (
        <SymbolView
          name={iconName}
          size={14}
          tintColorClassName={
            props.item.type === "pull-request"
              ? pullRequestStatus(props.item.pullRequest, m).tint
              : "accent-icon-subtle"
          }
          type="monochrome"
        />
      ) : null}
      <Text
        className={cn(
          "shrink-0 text-base font-t3-medium text-foreground",
          props.item.type === "thread" && "max-w-[45%]",
        )}
        numberOfLines={1}
      >
        {props.isSlashSkill && props.item.type === "skill" ? (
          <>
            <Text className="text-foreground-muted">skill:</Text>
            {formatProviderSkillDisplayName(props.item.skill)}
          </>
        ) : (
          props.item.label
        )}
      </Text>
      {props.item.description ? (
        <Text className="min-w-0 flex-1 text-xs text-foreground-muted" numberOfLines={1}>
          {props.item.description}
        </Text>
      ) : null}
    </Pressable>
  );
});

export const ComposerCommandPopover = memo(function ComposerCommandPopover(
  props: ComposerCommandPopoverProps,
) {
  const m = useMessages();
  // UIKit can treat the results as the screen's main scroll view and resize the menu mid-swipe.
  usePreventHeaderMinimization();
  const label = groupLabel(props.triggerKind, props.items, m);
  const pathTab = props.triggerKind === "path" ? (props.pathTab ?? null) : null;
  const renderRow = ({ item, index }: { item: ComposerCommandItem; index: number }) =>
    item.type === "subagent" ? (
      <AgentCommandRow
        key={item.id}
        entry={item.entry}
        provider={item.provider}
        onPress={() => props.onSelect(item)}
        isLast={index === props.items.length - 1}
      />
    ) : (
      <CommandRow
        key={item.id}
        item={item}
        onPress={() => props.onSelect(item)}
        isLast={index === props.items.length - 1}
        isSlashSkill={props.triggerKind === "slash-command" && item.type === "skill"}
      />
    );

  return (
    <PopoverSurface>
      {pathTab ? (
        <View className="px-2.5 pt-2.5 pb-1">
          <SegmentedControl
            size="compact"
            role="tab"
            options={(pathTab.showAgents ? PATH_TAB_OPTIONS : PATH_TAB_OPTIONS_WITHOUT_AGENTS).map(
              (option) => ({ ...option, label: m(option.label) }),
            )}
            selected={pathTab.active}
            onSelect={pathTab.onChange}
          />
        </View>
      ) : label ? (
        <View className="px-3.5 pt-2.5 pb-1">
          <Text className="text-3xs font-t3-bold tracking-[0.8px] text-foreground-muted">
            {label.toUpperCase()}
          </Text>
        </View>
      ) : null}
      {props.items.length > MAX_PLAIN_ROWS ? (
        // oxlint-disable-next-line t3code/require-registered-list-scroll -- Floats above the composer, outside the screen's own scroll view.
        <LegendList
          data={props.items}
          keyExtractor={(item) => item.id}
          renderItem={renderRow}
          extraData={renderRow}
          estimatedItemSize={ESTIMATED_ROW_HEIGHT}
          estimatedListSize={{ height: MAX_LIST_HEIGHT, width: 0 }}
          showImmediately
          recycleItems={false}
          keyboardShouldPersistTaps="always"
          showsVerticalScrollIndicator={false}
          style={{ height: MAX_LIST_HEIGHT, flexGrow: 0, flexShrink: 1 }}
        />
      ) : props.items.length > 0 ? (
        <ScrollView
          style={{ maxHeight: MAX_LIST_HEIGHT }}
          keyboardShouldPersistTaps="always"
          showsVerticalScrollIndicator={false}
        >
          {props.items.map((item, index) => renderRow({ item, index }))}
        </ScrollView>
      ) : (
        <View className="px-3.5 py-2.5">
          <Text className="text-xs text-foreground-tertiary">
            {props.error ??
              emptyText(props.triggerKind, props.isLoading, pathTab?.active ?? null, m)}
          </Text>
        </View>
      )}
    </PopoverSurface>
  );
});
