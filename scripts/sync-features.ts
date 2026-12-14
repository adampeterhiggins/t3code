import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

function feature(name: string, caller: string, anchor: string, test: string) {
  return { name, caller, anchor, test };
}

const web = "apps/web/src/components";
const chat = `${web}/chat`;
const mobile = "apps/mobile/src/features";
const nitro = "apps/mobile-nitro/src/features";
const server = "apps/server/src";

export const syncHotspots = new Set([
  `${web}/Sidebar.tsx`,
  `${web}/sidebar/SidebarThreadRow.tsx`,
  `${web}/ChatView.tsx`,
  `${chat}/ChatComposer.tsx`,
  `${web}/pullRequest/PullRequestDetailPanel.tsx`,
]);

// Track the consuming code, not the import: a surviving helper can still pass its own tests.
export const syncFeatures = [
  feature(
    "Reference attachments",
    `${chat}/ChatComposer.tsx`,
    "useComposerReferenceSelection(",
    `${chat}/useComposerReferenceSelection.browser.test.tsx`,
  ),
  feature(
    "Sidebar groups",
    `${web}/Sidebar.tsx`,
    "useSidebarOrganization(",
    `${web}/Sidebar.fork.logic.test.ts`,
  ),
  feature(
    "Sidebar drop reconciliation",
    `${web}/Sidebar.tsx`,
    "isOptimisticDropReleased(",
    `${web}/sidebar/partitionThreads.test.ts`,
  ),
  feature(
    "Sidebar tabs",
    `${web}/Sidebar.tsx`,
    "useSidebarTabs(",
    `${web}/sidebar/useSidebarTabs.browser.test.tsx`,
  ),
  feature(
    "Sidebar tab disclosure",
    `${web}/sidebar/SidebarThreadRow.tsx`,
    "useSidebarRowTabs(",
    `${web}/Sidebar.browser.test.tsx`,
  ),
  feature(
    "Thread actions",
    `${web}/CommandPaletteThreadActions.tsx`,
    "useThreadActionMenu(",
    `${web}/threadActionMenu.logic.test.ts`,
  ),
  feature(
    "Palette actions",
    `${web}/CommandPalette.tsx`,
    "useCommandPaletteThreadActions(",
    `${web}/CommandPalette.browser.test.tsx`,
  ),
  feature(
    "Palette shortcuts",
    "apps/web/src/appInit.tsx",
    "installCommandPaletteCommands(",
    "apps/web/src/shortcuts/commandPaletteCommands.browser.test.tsx",
  ),
  feature(
    "Composer triggers",
    `${chat}/ChatComposer.tsx`,
    "detectComposerTrigger(",
    "apps/web/src/composer-logic.test.ts",
  ),
  feature(
    "Message context",
    `${chat}/useThreadLifecycle.tsx`,
    "referencedForkMessageContext(",
    `${chat}/forkComposerContexts.test.ts`,
  ),
  feature(
    "Reference menu",
    `${chat}/ChatComposer.tsx`,
    "useComposerReferenceMenu(",
    `${chat}/composerReferenceMenu.logic.test.ts`,
  ),
  feature(
    "Account picker",
    `${chat}/ComposerControlsBar.tsx`,
    "account={providerAccountPicker}",
    `${chat}/providerAccountSelection.test.ts`,
  ),
  feature(
    "Account switch",
    `${chat}/useChatViewUsageRecovery.ts`,
    "resolveModelForAccountSwitch(",
    `${chat}/providerAccountSelection.test.ts`,
  ),
  feature(
    "Usage recovery banner",
    `${web}/ChatView.tsx`,
    "useChatViewUsageRecovery(",
    `${chat}/ComposerBannerStack.browser.test.tsx`,
  ),
  feature(
    "Mobile threads",
    `${mobile}/threads/useThreadListV2.ts`,
    "buildThreadListV2Items(",
    `${mobile}/threads/threadListV2.test.ts`,
  ),
  feature(
    "Mobile PR tasks",
    `${mobile}/pull-requests/usePullRequestAgentActions.ts`,
    "pullRequestAgentActions(",
    `${mobile}/pull-requests/pullRequestAgentTasks.test.ts`,
  ),
  feature(
    "Mobile palette",
    `${mobile}/keyboard/CommandPalette.tsx`,
    "filterCommandPaletteItems(",
    `${mobile}/keyboard/commandPaletteItems.test.ts`,
  ),
  feature(
    "Nitro palette",
    `${nitro}/keyboard/CommandPalette.tsx`,
    "filterCommandPaletteItems(",
    `${nitro}/keyboard/commandPaletteItems.test.ts`,
  ),
  feature(
    "Tab projection",
    `${server}/server.ts`,
    "ThreadTabSidebarRowReactor.layer",
    `${server}/threadTabs/sidebarRow.test.ts`,
  ),
  feature(
    "Subagent worktrees",
    `${server}/server.ts`,
    "SubagentWorktreeSetupLive.layerInstall",
    `${server}/project/SubagentWorktreeSetup.test.ts`,
  ),
  feature(
    "Usage recovery",
    `${server}/orchestration-v2/runtimeLayer.ts`,
    "UsageLimitRecoveryWorker.layer",
    `${server}/orchestration-v2/UsageLimitRecoveryWorker.test.ts`,
  ),
  feature(
    "PR watches",
    `${server}/mcp/McpHttpServer.ts`,
    "PullRequestWatchService.layer",
    `${server}/pullRequest/PullRequestWatchService.test.ts`,
  ),
];

export const syncRegressionTests = [...new Set(syncFeatures.map(({ test }) => test))];

export const checkFeatureLinks = Effect.fn("sync.checkFeatureLinks")(function* (root: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const missing = [];
  for (const test of syncRegressionTests) {
    if (!(yield* fs.exists(path.join(root, test))))
      missing.push(`Missing fork regression test: ${test}`);
  }
  const sources = new Map<string, string>();
  for (const { name, caller, anchor } of syncFeatures) {
    const file = path.join(root, caller);
    const source =
      sources.get(caller) ?? ((yield* fs.exists(file)) ? yield* fs.readFileString(file) : "");
    sources.set(caller, source);
    if (!source.includes(anchor)) missing.push(`${name}: missing ${anchor} in ${caller}`);
  }
  if (missing.length)
    return yield* Effect.fail(
      `Review fork wiring and update scripts/sync-features.ts after a move:\n${missing.join("\n")}`,
    );
});
