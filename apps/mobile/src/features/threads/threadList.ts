import type { Msg } from "gt-react-native";
import type { ProjectIconOverride } from "@t3tools/contracts/project";
import type { ThreadListPage } from "@t3tools/client-runtime/state/thread-list";
import {
  THREAD_LIST_SETTLED_PAGE_COUNT,
  type ThreadListRowItem as SharedThreadListRowItem,
  type ThreadListVariant,
} from "@t3tools/client-runtime/state/thread-list";
import {
  resolveSnoozePresets,
  type SnoozePreset,
} from "@t3tools/client-runtime/state/thread-settled";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { SnoozePresetSetting } from "@t3tools/contracts/settings";
import { mSource, msg, part as gtPart, plural } from "gt-react-native";

import type { MessageResolver } from "../../i18n/messages";
import type { PendingNewTask } from "../../state/use-pending-new-tasks";

export type ThreadListRowItem = SharedThreadListRowItem<PendingNewTask>;

export function isThreadListRowItem(value: { readonly type: string }): value is ThreadListRowItem {
  return (
    value.type === "list-thread" ||
    value.type === "list-group" ||
    value.type === "list-pending" ||
    value.type === "list-project-folder" ||
    value.type === "list-project-folder-more" ||
    value.type === "list-working-shelf" ||
    value.type === "list-snoozed-shelf" ||
    value.type === "list-group-section" ||
    value.type === "list-automations-section" ||
    value.type === "list-hidden-section" ||
    value.type === "list-settled-shelf"
  );
}

export function resolveThreadListSnoozePresetsByEnvironment(
  presetsByEnvironment: ReadonlyMap<EnvironmentId, ReadonlyArray<SnoozePresetSetting> | undefined>,
  now: string,
  resolve: MessageResolver,
  // Keep the memo keyed to the catalog even if its resolver retains its identity.
  _locale: string,
): ReadonlyMap<EnvironmentId, ReadonlyArray<SnoozePreset>> {
  // By content: each machine decodes its own copy of settings that are mostly the same.
  const bySettings = new Map<string, ReadonlyArray<SnoozePreset>>();
  const date = new Date(now);
  return new Map(
    Array.from(presetsByEnvironment, ([environmentId, settings]) => {
      const key = JSON.stringify(settings ?? null);
      let presets = bySettings.get(key);
      if (!presets) {
        presets = resolveSnoozePresets(date, settings ? { presets: settings } : {}, resolve);
        bySettings.set(key, presets);
      }
      return [environmentId, presets];
    }),
  );
}

export function threadListShowMoreAccessibilityLabel(
  hiddenCount: number,
  resolve: MessageResolver = mSource,
): string {
  return resolve(
    msg`${plural(
      { count: Math.min(hiddenCount, THREAD_LIST_SETTLED_PAGE_COUNT) },
      {
        one: gtPart`Show ${{ count: Math.min(hiddenCount, THREAD_LIST_SETTLED_PAGE_COUNT) }} more settled thread`,
        other: gtPart`Show ${{ count: Math.min(hiddenCount, THREAD_LIST_SETTLED_PAGE_COUNT) }} more settled threads`,
      },
    )}`,
  );
}

export function threadListRowAccessibilityLabel(
  input: {
    readonly title: string;
    readonly tabGroupName?: string | null;
    readonly draftCount?: number;
    readonly variant: ThreadListVariant;
    readonly woke: boolean;
    readonly statusLabel: string | undefined;
    readonly timeLabel: string;
    readonly snoozeWakeLabel: string | undefined;
    readonly providerNameLabel: string | null;
    readonly hasQueuedMessages: boolean;
    readonly regeneratingTitle: boolean;
  },
  resolve: MessageResolver = mSource,
): string {
  // Mirrors the row's meta line: a card shows Woke, else its status, else the time.
  const meta =
    input.variant === "slim"
      ? (input.snoozeWakeLabel ?? input.timeLabel)
      : input.woke
        ? resolve(msg({ context: "thread came back from snooze" })`Woke`)
        : (input.statusLabel ?? input.timeLabel);
  // Leaves out empty parts, such as a ready row's time label while its Done is hidden.
  return [
    input.tabGroupName ?? input.title,
    meta,
    input.providerNameLabel,
    input.hasQueuedMessages ? resolve(msg("messages queued to send")) : null,
    input.regeneratingTitle ? resolve(msg("regenerating title")) : null,
    input.draftCount
      ? resolve(
          msg`${plural({ count: input.draftCount }, { one: gtPart`${{ count: input.draftCount }} draft`, other: gtPart`${{ count: input.draftCount }} drafts` })}`,
        )
      : null,
  ]
    .filter(Boolean)
    .join(", ");
}

const BUILTIN_PAGE_LABEL: Record<string, string | Msg> = {
  threads: msg({ context: "thread list page" })`Threads`,
  automations: msg({ context: "thread list page" })`Automations`,
  snoozed: msg({ context: "thread list page" })`Snoozed`,
  hidden: msg({ context: "thread list page" })`Hidden`,
  settled: msg({ context: "thread list page" })`Settled`,
};

/** Menu title for a page. Native menus cannot draw a group's icon or accent,
    so an emoji icon is prefixed as text and other icons are left out. */
export function threadListPageLabel(
  page: ThreadListPage,
  groups?: Readonly<Record<string, { readonly icon?: ProjectIconOverride | null }>>,
  resolve: MessageResolver = mSource,
): string {
  if (!page.startsWith("group:")) return resolve(BUILTIN_PAGE_LABEL[page]!);
  const name = page.slice("group:".length);
  const icon = groups?.[name]?.icon;
  return icon?.kind === "emoji" ? `${icon.emoji} ${name}` : name;
}

export {
  availableThreadListPages,
  buildThreadListItems,
  buildThreadListRowItems,
  collectThreadGroupNames,
  DEFAULT_THREAD_LIST_PAGES,
  getThreadListOrderedSection,
  isDefaultThreadListPages,
  layoutThreadListRowMenuActions,
  resolveThreadListPages,
  resolveThreadListRowStatus,
  resolveThreadListStatus,
  resolveThreadListWokeAt,
  threadHasUnseenCompletion,
  threadListGroupPage,
  threadListMatchesSearch,
  threadListPages,
  threadListRowsAreEqual,
  toggleThreadListPage,
  threadListInboxReturns,
  THREAD_LIST_SETTLED_INITIAL_COUNT,
  THREAD_LIST_SETTLED_PAGE_COUNT,
  type ThreadListPage,
  type ThreadListItem,
} from "@t3tools/client-runtime/state/thread-list";
