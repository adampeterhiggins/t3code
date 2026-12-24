import {
  createThreadTab,
  forkThreadTabFromRun,
  listThreadTabs,
  setThreadTabGroupName,
  subscribeThreadTabGroupNames,
  prepareThreadTabHandoff,
  type ThreadForkPoint,
} from "@t3tools/client-runtime/thread-tabs";
import {
  COMPOSER_CONTEXT_THREAD_TAB_SUMMARY_MAX_CHARS,
  type ComposerContextId,
  type ThreadTabContextRecord,
} from "@t3tools/contracts/composerContext";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { type EnvironmentId, type ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { type ModelSelection } from "@t3tools/contracts/modelSelection";
import { type ThreadTabGroup } from "@t3tools/contracts/threadTabs";
import {
  formatComposerContextReference,
  sanitizeComposerContextLabel,
} from "@t3tools/shared/composerContextReferences";
import * as Cause from "effect/Cause";
import * as Option from "effect/Option";
import { useEffect, useMemo, useState } from "react";
import { T, useGT } from "gt-react-native";
import { Pressable, ScrollView, Text, View } from "react-native";

import * as Dialog from "../../components/ui/Dialog";
import { SymbolView } from "../../components/ui/AppSymbol";
import { Menu } from "../../components/ui/Menu";
import { useGitHubIssuePicker } from "../../components/GitHubIssuePickerSheet";
import { useLinearIssuePicker } from "../../components/LinearIssuePickerSheet";
import { buildModelOptions, groupByProvider, type ModelOption } from "../../lib/modelOptions";
import { runtime } from "../../lib/runtime";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { uuidv4 } from "../../lib/uuid";
import { useEnvironmentServerConfig } from "../../state/entities";
import { useEnvironmentScope, usePreparedConnection } from "../../state/session";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  getComposerDraftSnapshot,
  insertComposerDraftContext,
  isComposerDraftEmpty,
} from "../../state/use-composer-drafts";
import { refreshArchivedThreadsForEnvironment } from "../archive/useArchivedThreadSnapshots";
import { ThreadGitHubIssueLinkChip, useThreadGitHubIssueLink } from "./ThreadGitHubIssueLink";
import { ThreadLinearLinkChip, useThreadLinearLink } from "./ThreadLinearLink";
import {
  handleSlackNotionMenuAction,
  ThreadSlackNotionLinkChips,
  useThreadSlackNotionLinks,
} from "./ThreadSlackNotionLinks";
import { ThreadStartedByChip } from "./ThreadStartedByChip";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";

const NEW_TAB_ACTION = "tab:new";
const CLOSE_TAB_ACTION = "tab:close";
const RESTART_SESSION_ACTION = "tab:restart-session";
const LINK_LINEAR_ACTION = "tab:link-linear";
const LINK_GITHUB_ACTION = "tab:link-github";
const HAND_OFF_PREFIX = "tab:hand-off:";
const CONTINUE_PREFIX = "tab:continue:";
const INCLUDE_PREFIX = "tab:include:";

const selectedSources = new Map<string, ReadonlyArray<ThreadId>>();

export function selectedThreadTabSources(threadId: ThreadId): ReadonlyArray<ThreadId> {
  return selectedSources.get(threadId) ?? [];
}

export function clearSelectedThreadTabSources(threadId: ThreadId): void {
  selectedSources.delete(threadId);
}

// Outside the component: React Compiler cannot lower try/finally. A null title rethrows.
async function runBusyTabAction(
  setBusy: (busy: boolean) => void,
  failureTitle: string | null,
  work: () => Promise<void>,
): Promise<void> {
  setBusy(true);
  try {
    await work();
  } catch (cause) {
    if (failureTitle === null) throw cause;
    Dialog.alert(failureTitle, cause instanceof Error ? cause.message : undefined);
  } finally {
    setBusy(false);
  }
}

/**
 * Switches, opens and closes a thread's chat tabs and restarts the open tab's session. Empty tabs
 * can include or continue a sibling; a started chat can hand off to another model in a new tab.
 */
export function ThreadTabs({
  environmentId,
  threadId,
  projectId,
  title,
  modelSelection,
  forkPoint,
  empty,
  working,
  gitHubIssueCwd,
}: {
  environmentId: EnvironmentId;
  threadId: ThreadId;
  /** Hand-off models skip providers turned off for this project. */
  projectId: ProjectId;
  title: string;
  modelSelection: ModelSelection;
  /** The checkout GitHub issues are listed from; null when the project is not on GitHub. */
  gitHubIssueCwd: string | null;
  /** The chat's latest finished response, which a hand-off forks from natively. */
  forkPoint: ThreadForkPoint | null;
  empty: boolean;
  working: boolean;
}) {
  const gt = useGT();
  const prepared = usePreparedConnection(environmentId);
  const selectDetail = useSelectWorkspaceDetail();
  const canNameGroup = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const archive = useAtomCommand(threadEnvironment.archive, { reportFailure: false });
  const stopSession = useAtomCommand(threadEnvironment.stopSession, { reportFailure: false });
  const [nameRevision, setNameRevision] = useState(0);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Subscribes to group renames made elsewhere.
  useEffect(() => subscribeThreadTabGroupNames(() => setNameRevision((value) => value + 1)), []);
  const [group, setGroup] = useState<ThreadTabGroup | null>(null);
  const [selected, setSelected] = useState<ReadonlyArray<ThreadId>>(() =>
    selectedThreadTabSources(threadId),
  );
  const [busy, setBusy] = useState(false);
  const linear = useThreadLinearLink(environmentId, threadId);
  const linearPicker = useLinearIssuePicker({ mode: "link", environmentId, threadId });
  const gitHub = useThreadGitHubIssueLink(environmentId, threadId);
  const gitHubIssueLink = gitHub.link;
  const slackNotion = useThreadSlackNotionLinks(environmentId, threadId);
  const gitHubIssuePicker = useGitHubIssuePicker(
    gitHubIssueCwd !== null ? { mode: "link", environmentId, threadId, cwd: gitHubIssueCwd } : null,
  );
  const canLinkGitHubIssue = gitHubIssueCwd !== null && gitHub.canLink;
  const linkActions = [
    ...(linear.canLink
      ? [{ id: LINK_LINEAR_ACTION, title: gt`Link Linear issue`, image: "link" }]
      : []),
    ...(canLinkGitHubIssue
      ? [{ id: LINK_GITHUB_ACTION, title: gt`Link GitHub issue`, image: "link" }]
      : []),
    ...slackNotion.menuActions,
  ];
  const serverConfig = useEnvironmentServerConfig(environmentId);
  const handOffModels = useMemo(
    () =>
      groupByProvider(
        buildModelOptions(serverConfig, modelSelection, undefined, projectId).filter(
          (option) => !option.isLegacy && !option.isUnavailable,
        ),
      ),
    [modelSelection, projectId, serverConfig],
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Loads the tab group over RPC when the thread or a group name changes.
  useEffect(() => {
    if (Option.isNone(prepared)) return;
    let active = true;
    void runtime.runPromise(listThreadTabs(prepared.value, threadId)).then(
      (next) => {
        if (active) setGroup(next);
      },
      () => {
        if (active) setGroup(null);
      },
    );
    return () => {
      active = false;
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- nameRevision refetches after a rename.
  }, [prepared, threadId, nameRevision]);

  if (!group || Option.isNone(prepared)) return null;

  const navigateTo = (target: ThreadId) => {
    selectDetail({
      name: "Thread",
      params: { environmentId: String(environmentId), threadId: String(target) },
    });
  };
  const create = async () => {
    await runBusyTabAction(setBusy, gt`Could not create tab`, async () => {
      const next = ThreadId.make(uuidv4());
      await runtime.runPromise(
        createThreadTab(prepared.value, threadId, {
          threadId: next,
          creationSource: "mobile",
          modelSelection,
        }),
      );
      navigateTo(next);
    });
  };
  const handOff = async (option: ModelOption) => {
    await runBusyTabAction(setBusy, gt`Could not hand off`, async () => {
      const next = ThreadId.make(uuidv4());
      // A native fork carries the conversation itself; with no finished response to fork
      // from, the new tab starts with a summary of this one.
      await runtime.runPromise(
        forkPoint
          ? forkThreadTabFromRun(prepared.value, threadId, {
              threadId: next,
              ...forkPoint,
              title: `${title} fork`,
              creationSource: "mobile",
              modelSelection: option.selection,
            })
          : createThreadTab(prepared.value, threadId, {
              threadId: next,
              creationSource: "mobile",
              modelSelection: option.selection,
            }),
      );
      const handoff = forkPoint
        ? { text: "" }
        : await runtime.runPromise(
            prepareThreadTabHandoff(prepared.value, next, { sourceThreadIds: [threadId] }),
          );
      const summary = handoff.text.slice(0, COMPOSER_CONTEXT_THREAD_TAB_SUMMARY_MAX_CHARS);
      const record: ThreadTabContextRecord | null = summary
        ? {
            version: 1,
            kind: "thread-tab",
            // Thread ids are UUIDs, which already fit the context id pattern.
            contextId: `thread-tab_${threadId}` as ComposerContextId,
            label: sanitizeComposerContextLabel(title, "thread-tab"),
            threadId,
            title: title.slice(0, 2_048),
            summary,
          }
        : null;
      // The unsent draft follows the summary; its attachments are shared, not moved.
      const source = getComposerDraftSnapshot(scopedThreadKey(environmentId, threadId));
      const records = [...(record ? [record] : []), ...(source.context?.records ?? [])];
      const text = [record ? formatComposerContextReference(record) : "", source.text]
        .filter((part) => part.trim().length > 0)
        .join("\n\n");
      if (text.length > 0) {
        insertComposerDraftContext(scopedThreadKey(environmentId, next), {
          text,
          context: { version: 1, records },
          attachments: source.attachments,
        });
      }
      navigateTo(next);
    });
  };
  // From an empty tab: a sibling's conversation continues in a native fork that takes this tab's
  // place, on the sibling's own model and with this tab's draft. This tab is archived, so it can
  // be reopened.
  const continueFrom = async (sourceThreadId: ThreadId, sourceTitle: string) => {
    await runBusyTabAction(setBusy, gt`Could not continue that chat`, async () => {
      const next = ThreadId.make(uuidv4());
      await runtime.runPromise(
        forkThreadTabFromRun(prepared.value, threadId, {
          threadId: next,
          sourceThreadId,
          title: `${sourceTitle} fork`,
          creationSource: "mobile",
        }),
      );
      const source = getComposerDraftSnapshot(scopedThreadKey(environmentId, threadId));
      if (!isComposerDraftEmpty(source)) {
        insertComposerDraftContext(scopedThreadKey(environmentId, next), {
          text: source.text,
          context: { version: 1, records: source.context?.records ?? [] },
          attachments: source.attachments,
        });
      }
      const archived = await archive({ environmentId, input: { threadId } });
      if (archived._tag === "Success") refreshArchivedThreadsForEnvironment(environmentId);
      navigateTo(next);
    });
  };
  // Closing archives the tab's thread, so the archived-threads list can reopen it.
  const close = async () => {
    const index = group.tabs.findIndex((tab) => tab.threadId === threadId);
    const next = group.tabs[index + 1] ?? group.tabs[index - 1];
    if (!next) return;
    if (working) {
      Dialog.alert(
        gt`Could not close tab`,
        gt`This tab is working. Interrupt it first, then try again.`,
      );
      return;
    }
    await runBusyTabAction(setBusy, null, async () => {
      const result = await archive({ environmentId, input: { threadId } });
      if (result._tag === "Failure") {
        const error = Cause.squash(result.cause);
        Dialog.alert(gt`Could not close tab`, error instanceof Error ? error.message : undefined);
        return;
      }
      refreshArchivedThreadsForEnvironment(environmentId);
      navigateTo(next.threadId);
    });
  };
  // Stopping the provider process keeps the conversation; the next message resumes it in a fresh
  // one that reloads skills, plugins, and MCP servers.
  const restartSession = async () => {
    await runBusyTabAction(setBusy, null, async () => {
      const result = await stopSession({ environmentId, input: { threadId } });
      if (result._tag === "Failure") {
        const error = Cause.squash(result.cause);
        Dialog.alert(
          gt`Could not restart agent session`,
          error instanceof Error ? error.message : undefined,
        );
        return;
      }
      Dialog.alert(gt`Agent session will restart`, gt`Your next message starts a fresh session.`);
    });
  };
  const onMenuAction = (id: string) => {
    if (id === NEW_TAB_ACTION) void create();
    else if (id === "tab:name-group" && canNameGroup)
      Dialog.prompt({
        title: gt`Name thread group (blank uses tab title)`,
        initialValue: group.name ?? "",
        confirmText: gt({ context: "verb" })`Save`,
        onConfirm: (value) => {
          void runBusyTabAction(setBusy, gt`Could not name thread group`, async () => {
            setGroup(
              await runtime.runPromise(
                setThreadTabGroupName(prepared.value, threadId, value.trim() || null),
              ),
            );
          });
        },
      });
    else if (id === CLOSE_TAB_ACTION) void close();
    else if (id === RESTART_SESSION_ACTION) void restartSession();
    else if (id === LINK_LINEAR_ACTION) linearPicker.open();
    else if (handleSlackNotionMenuAction(slackNotion, id)) return;
    else if (id === LINK_GITHUB_ACTION) gitHubIssuePicker.open();
    else if (id.startsWith(HAND_OFF_PREFIX)) {
      const key = id.slice(HAND_OFF_PREFIX.length);
      const option = handOffModels
        .flatMap((group) => group.models)
        .find((model) => model.key === key);
      if (option) void handOff(option);
    } else if (id.startsWith(CONTINUE_PREFIX)) {
      const source = group.tabs.find((tab) => tab.threadId === id.slice(CONTINUE_PREFIX.length));
      if (source) void continueFrom(source.threadId, source.title);
    } else if (id.startsWith(INCLUDE_PREFIX)) {
      toggle(ThreadId.make(id.slice(INCLUDE_PREFIX.length)));
    } else if (id !== threadId) navigateTo(ThreadId.make(id));
  };
  const toggle = (sourceId: ThreadId) => {
    if (!selected.includes(sourceId) && selected.length >= 8) {
      Dialog.alert(gt`Select up to eight chats for context.`);
      return;
    }
    const next = selected.includes(sourceId)
      ? selected.filter((id) => id !== sourceId)
      : [...selected, sourceId];
    setSelected(next);
    selectedSources.set(threadId, next);
  };

  return (
    <View className="border-b border-border px-3 py-1.5">
      <View className="flex-row items-center gap-2">
        {group.tabs.length <= 1 && !group.name ? (
          // A lone tab would repeat the thread title, so the switcher is just a "new tab" action.
          <Pressable
            accessibilityLabel={gt`New tab`}
            accessibilityRole="button"
            disabled={busy}
            onPress={() => void create()}
            className="flex-row items-center gap-1.5 self-start rounded-full bg-subtle px-3 py-1.5 active:opacity-70 disabled:opacity-50"
          >
            <SymbolView name="plus" size={13} tintColorClassName="accent-foreground" />
            <Text className="text-sm font-medium text-foreground">
              <T>New tab</T>
            </Text>
          </Pressable>
        ) : (
          <Menu
            accessible
            accessibilityRole="button"
            accessibilityLabel={gt`Chat tab: ${{ title: group.name ?? title }}`}
            title={gt`Tabs`}
            // Long titles shrink so the linked issue beside the switcher stays visible.
            style={{ flexShrink: 1, minWidth: 0 }}
            actions={[
              ...group.tabs.map((tab) => ({
                id: tab.threadId,
                title: tab.threadId === threadId ? title : tab.title,
                state: tab.threadId === threadId ? ("on" as const) : ("off" as const),
              })),
              { id: NEW_TAB_ACTION, title: gt`New tab`, image: "plus" },
              ...(canNameGroup
                ? [{ id: "tab:name-group", title: gt`Name thread group…`, image: "pencil" }]
                : []),
              { id: CLOSE_TAB_ACTION, title: gt`Close tab`, image: "xmark" },
              {
                id: RESTART_SESSION_ACTION,
                title: gt`Restart agent session`,
                image: "arrow.clockwise",
              },
              ...(linkActions.length > 0
                ? [
                    {
                      id: "tab:link",
                      title: gt({ context: "verb, links an issue or message" })`Link`,
                      image: "link",
                      subactions: linkActions,
                    },
                  ]
                : []),
            ]}
            onPressAction={({ nativeEvent }) => onMenuAction(nativeEvent.event)}
          >
            <Pressable
              accessibilityLabel={gt`Chat tab: ${{ title: group.name ?? title }}`}
              accessibilityRole="button"
              disabled={busy}
              className="min-w-0 shrink flex-row items-center gap-1.5 self-start rounded-full bg-subtle px-3 py-1.5 active:opacity-70 disabled:opacity-50"
            >
              <Text numberOfLines={1} className="shrink text-sm font-medium text-foreground">
                {group.name ?? title}
              </Text>
              <Text className="text-sm text-muted-foreground">{group.tabs.length}</Text>
              <SymbolView name="chevron.down" size={11} tintColorClassName="accent-foreground" />
            </Pressable>
          </Menu>
        )}
        {!empty && handOffModels.length > 0 ? (
          <Menu
            accessible
            accessibilityRole="button"
            accessibilityLabel={gt`Hand off to another model`}
            title={gt`Continue in a new tab with`}
            actions={handOffModels.map((group) => ({
              id: `tab:hand-off-provider:${group.providerKey}`,
              title: group.providerLabel,
              subactions: group.models.map((model) => ({
                id: `${HAND_OFF_PREFIX}${model.key}`,
                title: model.label,
                state:
                  model.selection.instanceId === modelSelection.instanceId &&
                  model.selection.model === modelSelection.model
                    ? ("on" as const)
                    : ("off" as const),
              })),
            }))}
            onPressAction={({ nativeEvent }) => onMenuAction(nativeEvent.event)}
          >
            <Pressable
              accessibilityLabel={gt`Hand off to another model`}
              accessibilityRole="button"
              disabled={busy}
              className="shrink-0 flex-row items-center gap-1.5 self-start rounded-full bg-subtle px-3 py-1.5 active:opacity-70 disabled:opacity-50"
            >
              <SymbolView
                name="arrow.triangle.branch"
                size={13}
                tintColorClassName="accent-foreground"
              />
              <Text className="text-sm font-medium text-foreground">
                <T>Hand off</T>
              </Text>
            </Pressable>
          </Menu>
        ) : null}
        {linear.link ? (
          <ThreadLinearLinkChip
            environmentId={environmentId}
            threadId={threadId}
            link={linear.link}
            {...(linear.canChange ? { onChange: linearPicker.open } : {})}
          />
        ) : null}
        {linkActions.length > 0 && group.tabs.length <= 1 && !group.name ? (
          <Menu
            accessible
            accessibilityRole="button"
            accessibilityLabel={gt({ context: "verb, links an issue or message" })`Link`}
            title={gt({ context: "verb, links an issue or message" })`Link`}
            actions={linkActions}
            onPressAction={({ nativeEvent }) => onMenuAction(nativeEvent.event)}
          >
            <Pressable
              accessibilityLabel={gt({ context: "verb, links an issue or message" })`Link`}
              accessibilityRole="button"
              disabled={busy}
              className="shrink-0 flex-row items-center gap-1.5 rounded-full bg-subtle px-3 py-1.5 active:opacity-70 disabled:opacity-50"
            >
              <SymbolView name="link" size={13} tintColorClassName="accent-foreground" />
              <Text className="text-sm font-medium text-foreground">
                <T context="verb, links an issue or message">Link</T>
              </Text>
            </Pressable>
          </Menu>
        ) : null}
        <ThreadStartedByChip environmentId={environmentId} threadId={threadId} />
        {gitHubIssueLink ? (
          <ThreadGitHubIssueLinkChip
            environmentId={environmentId}
            threadId={threadId}
            link={gitHubIssueLink}
            {...(gitHubIssueCwd !== null && gitHub.canEdit
              ? { onChange: gitHubIssuePicker.open }
              : {})}
          />
        ) : null}
        <ThreadSlackNotionLinkChips links={slackNotion} />
      </View>
      {linearPicker.sheet}
      {slackNotion.sheets}
      {gitHubIssuePicker.sheet}
      {empty && group.tabs.length > 1 ? (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerClassName="items-center gap-2 pt-2"
        >
          <Text className="text-xs text-muted-foreground">
            <T>Include context from:</T>
          </Text>
          {group.tabs
            .filter((tab) => tab.threadId !== threadId)
            .map((tab) => (
              <Menu
                key={tab.threadId}
                accessible
                accessibilityRole="button"
                accessibilityLabel={gt`Context from ${{ title: tab.title }}`}
                title={tab.title}
                actions={[
                  {
                    id: `${CONTINUE_PREFIX}${tab.threadId}`,
                    title: gt`Continue this conversation`,
                    image: "arrow.triangle.branch",
                  },
                  {
                    id: `${INCLUDE_PREFIX}${tab.threadId}`,
                    title: gt`Include summary`,
                    image: "paperclip",
                    state: selected.includes(tab.threadId) ? ("on" as const) : ("off" as const),
                  },
                ]}
                onPressAction={({ nativeEvent }) => onMenuAction(nativeEvent.event)}
              >
                <Pressable
                  accessibilityRole="button"
                  accessibilityState={{ selected: selected.includes(tab.threadId) }}
                  disabled={busy}
                >
                  <Text
                    className={
                      selected.includes(tab.threadId)
                        ? "font-semibold text-foreground"
                        : "text-muted-foreground"
                    }
                  >
                    {tab.title}
                  </Text>
                </Pressable>
              </Menu>
            ))}
        </ScrollView>
      ) : null}
    </View>
  );
}
