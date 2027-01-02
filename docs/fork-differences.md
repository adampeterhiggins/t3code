# Fork differences

This repository is a fork of [pingdotgg/t3code](https://github.com/pingdotgg/t3code). This page
lists what the fork adds or changes, so each difference can be found, kept working across upstream
syncs, or offered back upstream. Everything not listed here matches upstream.

Remotes: `origin` is this fork, `upstream` is `pingdotgg/t3code`. Upstream is merged in periodically
(`t3code/sync-upstream-*` branches). To see the fork-only commits:

```bash
git fetch upstream
git log --oneline --no-merges upstream/main..HEAD
```

Agents update this page in the same change that adds, changes, or removes a difference. The rule
is in [AGENTS.md](../AGENTS.md#fork-differences).

## Checkout references

A local working copy can be referenced in a message or linked to a thread. Type `#` and pick the
**Checkouts** tab, or choose **Checkout** from the paperclip menu (the **+** menu on mobile).
Linked checkouts are listed in Thread Details and included in later turns. Claude is given the
folder; other providers receive the path.

See [the user guide](user/composer.md#reference-a-checkout).
Code: [checkouts.ts](../packages/contracts/src/checkouts.ts),
[CheckoutAttachPicker.tsx](../apps/web/src/components/chat/CheckoutAttachPicker.tsx), and
[CheckoutInspect.ts](../apps/server/src/checkouts/CheckoutInspect.ts).

## Desktop Paste as Text menu

**Edit → Paste as Text** also works in Quick Message. The menu sends the paste to the focused
trusted app window without opening or raising the main window.

Code: [DesktopApplicationMenu.ts](../apps/desktop/src/window/DesktopApplicationMenu.ts).

## Browser automation survives request timeouts

The server's built-in browser stays available when an individual automation request times out,
preserving other sessions and their tabs. Expired or cancelled queued actions cannot execute
later. Snapshot and evaluation reads have bounded deadlines, and `preview_snapshot` with
`includeImage: false` skips capture unless `save: true` needs a screenshot file.

Upstream bounds queued-action deadlines; the fork additionally protects the shared in-process
browser host and cancels retired work. External browser hosts keep upstream's
disconnect-on-timeout behavior.

Code: [PreviewAutomationBroker.ts](../apps/server/src/mcp/PreviewAutomationBroker.ts),
[ServerBrowser.ts](../apps/server/src/preview/ServerBrowser.ts), and
[ServerBrowserPage.ts](../apps/server/src/preview/ServerBrowserPage.ts).

## Pause threads on update

Updating the desktop app or a connected server pauses running threads before
the process restarts. After T3 Code is back, each paused thread offers Resume.
**Continue threads after restarts** still resumes threads after a crash or
machine restart, and does not auto-start a thread an update already paused.

Code: [`UpdateThreadPause.ts`](../apps/server/src/orchestration-v2/UpdateThreadPause.ts).
User guide: [updating.md](./user/updating.md).

## Custom file applications

Settings → Browser → Open in can add, edit, and remove applications for one environment,
choose a default for chat file links, and override it by file extension. Each custom application
can use an application logo or a general icon in the workspace Open button and picker. Custom applications
appear in the workspace Open in picker and file Open with menus, and can run through the user's
interactive login shell so shell functions and aliases work. The workspace Open button can be
pinned to any application instead of following the last-used pick. Commands run on the
environment hosting the file. Remote workspace menus offer custom applications on that host
alongside editors that support SSH links.

See [the user guide](user/composer.md#opening-file-links),
[settings](../apps/web/src/components/settings/OpenInSettings.tsx), and
[launcher](../apps/server/src/process/externalLauncher.ts).

## Devin provider

Adds a dedicated `devin` provider driven through the local `devin` CLI's ACP server
(`devin acp`). Upstream can also run Devin as a generic ACP Registry agent; the dedicated driver
uses the same shared ACP adapter and Devin protocol handling (subagent markers, message grouping,
client-owned terminals) and adds the rest.

- Each instance has its own binary path and, when added, a private `XDG_DATA_HOME` (see
  [Provider sign-in methods](#provider-sign-in-methods)). T3 runtime modes map onto Devin's
  `--permission-mode` at spawn and onto its session modes; plan turns switch to Devin's Plan mode.
- Models come from `devin models list`. Devin encodes effort, speed, and context in each model id,
  so the catalog groups variants into one picker row per model with effort/speed/context options,
  and the session is switched to the matching variant. Fusion is one row: lead and sidekick are
  chosen by model family, lead effort is the one Devin advertises for that lead, and sidekick
  effort is selectable. The context meter uses the catalog's window when Devin does not report one.
- T3's MCP tools reach Devin through the shared ACP stdio bridge. `devin skills list` feeds the
  skill picker, and `$skill` mentions are sent as Devin's `@skills:name`.
- The usage page covers Devin from the CLI's `sessions.db`, which includes sessions run outside
  T3, priced from the provider snapshot. The page can export the current window as CSV. A
  `cog_...` service key with `ViewOrgConsumption` and `DEVIN_ORG_ID` can show organization ACUs
  in a separate section; those are not mixed into token-cost estimates. Conversation rewind is
  not supported.
- Devin also generates commit messages, PR content, branch names, and thread titles, updates
  through `devin update`, and signs in by browser, saved login, or a pasted API key.
- The Welcome page lists Devin with a **Turn on** action. It can open the CLI installer in a terminal when Devin uses its default binary path.

Code: [`DevinDriver.ts`](../apps/server/src/provider/Drivers/DevinDriver.ts),
[`DevinAdapter.ts`](../apps/server/src/orchestration-v2/Adapters/DevinAdapter.ts),
[`DevinAcpSupport.ts`](../apps/server/src/provider/acp/DevinAcpSupport.ts),
`apps/server/src/provider/**/Devin*`, `apps/server/src/provider/devinModelCatalog.ts`,
`apps/server/src/textGeneration/DevinTextGeneration.ts`, `apps/server/src/usage/devinAccountUsage.ts`,
`apps/server/src/provider/Drivers/devinUsageReader.ts`, `apps/web/src/components/usage/usageExport.ts`, and
`DevinSettings` in `packages/contracts/src/settings.ts`. User guides:
[providers-devin.md](./user/providers-devin.md) and [usage.md](./user/usage.md).

## Custom ACP provider

**Settings → Providers → Add provider → Custom ACP** runs any stdio Agent Client Protocol agent
from an executable and arguments, with credentials in the instance's environment variables. Each
added instance is one agent; there is no default instance.

- The health check opens a short ACP session and lists what the agent advertises: its models
  (the `model` config option, else session models), its other config options as model options,
  and the plan toggle only when it has a `plan` or `architect` mode. Slash commands come from its
  session updates, per workspace.
- Turns run over the shared ACP adapter, so T3's MCP tools (stdio bridge), approvals with the
  agent's own option ids, form elicitations as questions, and fresh-session recovery when a
  session cannot be resumed work as for upstream's ACP agents. The selected model is applied
  through the `model` config option or `session/set_model`, and T3 runtime modes map onto the
  agent's matching session modes.
- No sign-in flow, updates, text generation, rewind, or usage accounting.

Code: [`CustomAcpDriver.ts`](../apps/server/src/provider/Drivers/CustomAcpDriver.ts),
[`CustomAcpAdapter.ts`](../apps/server/src/orchestration-v2/Adapters/CustomAcpAdapter.ts),
`apps/server/src/provider/**/CustomAcp*`, `apps/server/src/provider/acp/AcpCommandCatalog.ts`,
and `CustomAcpSettings` in `packages/contracts/src/settings.ts`. User guide:
[providers-custom-acp.md](./user/providers-custom-acp.md).

## Grok Build ACP

The fork keeps the Grok CLI adapter alongside the SDK-backed Grok Build provider. In Settings, use
**Grok Build ACP** to continue an existing CLI session or start a new one. Grok Build uses the
existing Cursor SDK configuration and provider ID. See the [Grok Build guide](user/providers-grok.md)
and [ACP driver](../packages/provider-grok/src/server/driver.ts).

## Provider sign-in methods

Each provider's **Settings > Providers** card gets a sign-in section with a method picker: the
provider's CLI login flow, saved credentials, or a pasted key. The chosen method is persisted.
Codex defaults to the browser flow. Cursor's picker offers the SDK browser sign-in (the login that
runs agents), `cursor-agent login` into that instance's home, a saved login, and a pasted
`CURSOR_API_KEY`.

An added instance with a blank home gets a private directory under T3's data (`provider-homes`),
so a second login does not replace the default. The default instance keeps the CLI's normal home.
Grok uses `GROK_HOME`; Devin and OpenCode use `XDG_DATA_HOME`. Cursor's CLI login ignores
`CURSOR_CONFIG_DIR` and reads `auth.json` from the home directory, so an added instance gets a
shadow home: `.cursor` and `.config/cursor` stay private, and every other home entry is linked
back to the real one. The Cursor SDK still stores its own sign-in per instance. Code:
[`CursorHome.ts`](../packages/provider-cursor/src/server/CursorHome.ts).

Like upstream, Cursor usage follows each instance's SDK sign-in or `CURSOR_API_KEY`. The fork also
reads CLI logins, including the macOS Keychain login after opt-in. Only the default instance may
fall back to the shared CLI login for limits; added instances use their private homes. The usage page reads every instance's account as well as the
CLI login, and one account counts once. Code:
[`usageLimits.ts`](../packages/provider-cursor/src/server/usageLimits.ts),
`readCursorSdkCredential` in
[`credentialStore.ts`](../packages/provider-cursor/src/server/credentialStore.ts), and the Cursor
account scan in [`CursorUsageAccounts.ts`](../packages/provider-cursor/src/server/CursorUsageAccounts.ts). User guide:
[usage.md](./user/usage.md).

Cursor turns record their token usage and context fill as upstream does. The fork also reports the
counts while a run is working, updating the turn's totals as each model call ends, so turn analytics
and delegated tasks run on Cursor show live usage. Interrupted or failed runs keep the counts
already reported, marked partial. Code: the `turn-ended` case in
[`adapter.ts`](../packages/provider-cursor/src/server/adapter.ts).

Native Grok turns also record the CLI's prompt-wide input, output, cache, and reasoning usage,
feeding turn analytics and app-owned delegated task totals. Counts cover the prompt's model calls,
with incomplete reports marked partial; older builds and interrupted prompts that report no counts
remain unavailable. The context meter stays separate. See
[`turnTokenUsage.ts`](../packages/provider-grok/src/server/turnTokenUsage.ts).

Code: `apps/web/src/components/settings/ProviderAuthSection.tsx`,
`apps/server/src/provider/ProviderAuthService.ts`,
`packages/provider-core/src/server/cliAuth.ts`,
`packages/provider-core/src/server/instanceEnvironment.ts`, and
`packages/contracts/src/providerSetup.ts`. User guides:
[providers-devin.md](./user/providers-devin.md) and
[providers-opencode.md](./user/providers-opencode.md).

## Thread usage and context notices

Web, desktop, and mobile show processed thread tokens separately from context occupancy. Main
turn counts exclude provider threads owned by subagents; reported subagent totals appear separately.
Missing or partial main-turn counts mark the token total as a lower bound. Providers that report
session costs also show a cost subtotal, grouped by currency. Sessions without cost reports are
excluded; no model-price estimate or subscription charge is inferred.

At 80% of a reported context window, the composer suggests reducing context. Web and desktop offer
the existing Compact action when the provider advertises it and Continue in new tab when tabs are
available. Mobile can insert `/compact` into an empty composer when supported. Web and desktop remember dismissal until the provider reports real usage below 80%; mobile
hides it for the current thread view, also rearming below 80%. Providers without context occupancy reports,
such as native Cursor and Grok, show token totals without a context notice.

Code: [`threadUsage.ts`](../packages/client-runtime/src/threadUsage.ts),
[`ContextWindowMeter.tsx`](../apps/web/src/components/chat/ContextWindowMeter.tsx), and
[`ThreadUsageNotice.tsx`](../apps/mobile/src/features/threads/ThreadUsageNotice.tsx).
User guide: [composer.md](./user/composer.md).

## Model change marker

Changing the model, its parameters (effort, fast mode, context window, and so on), or the provider
account in an existing thread leaves a divider in the transcript, the same kind of marker a fork
leaves in the new thread. It names the model and parameters the conversation was on and the ones
the next message uses, labelled as in the composer, and it appears as soon as the composer
selection differs, before that message is sent. An account switch uses that same **Model changed**
divider and names the account on each side, beside the model and its parameters. A switch that
needs a context handoff uses one divider for both: **Context handoff pending** until the message
is sent, then **Context handoff**, with the same model, parameter, and account detail. Choosing
another account that opens a new tab names both accounts on that tab's fork
row (**Forked from Work to Personal**). A removed account falls back to its instance id.
Explicitly picking a parameter's default does not count as a change.

Code: [`modelChangeMarker.ts`](../packages/shared/src/modelChangeMarker.ts),
[`V2LifecycleRow.tsx`](../apps/web/src/components/chat/V2LifecycleRow.tsx), and
[`thread-handoff-row.tsx`](../apps/mobile/src/features/threads/thread-handoff-row.tsx).

## Provider account picker

When more than one enabled instance of a provider can serve the thread, the model picker's footer
has an account picker beside the speed control. The model list stays one row per provider and
model, without account badges; the composer's model trigger badges its provider icon with the
active account instead. Codex only switches in place between instances that share the thread's home. After the
first message on a server thread, other accounts stay listed and are marked **New tab**; choosing
one forks the chat into a new tab on that account (see [Chat tabs](#chat-tabs)). Where forking is
unavailable, an account that can no longer be switched stays visible as a label. This is web and
desktop.

Code: `apps/web/src/components/chat/ProviderAccountPicker.tsx` and
`apps/web/src/components/chat/providerAccountSelection.ts`. User guide:
[providers-codex.md](./user/providers-codex.md#switch-accounts-in-an-existing-thread).

## Cursor turns send the picker's defaults

Cursor gets every model option the picker shows, not only the ones the user changed. Cursor treats
an omitted option as the model's standard tier, so upstream runs an untouched composer, a delegated
task, a launched thread, or a scheduled task at about 300K while the picker shows 1M (500K for
Grok 4.7). Fast is the exception: it stays off unless chosen, as in the composer. The SDK runs these long-context defaults in Max Mode.

Fixes upstream [#16149](https://github.com/pingdotgg/t3code/issues/16149); remove this section when
upstream fixes it. Code: `withCursorDefaultParameters` in
`packages/provider-cursor/src/server/sdkModel.ts`, applied in
`packages/provider-cursor/src/server/driver.ts`, and `resolveTarget` in
`apps/server/src/mcp/OrchestratorMcpService.ts`.

## Side chat recovery after reconnecting

If the connection drops while a side chat starts, the [shared client](../packages/client-runtime/src/operations/commands.ts)
checks whether the server accepted the original message. A confirmed message opens in the side chat
without restoring the prompt or sending it twice.

## Follow-ups steer a turn waiting on subagents

With **Follow-up behavior** set to Queue, a follow-up still steers the running turn when the
agent's newest work is subagents it is waiting on, so the message reaches the agent without
**Send now**. A message already queued when the agent starts waiting is sent the same way, once
per wait, by any client that has the thread open. A Claude steer moves those subagents to the
background first. Turn it off with
**Steer while waiting on subagents** under Settings → Chat (web and desktop) or Settings → Chat
(mobile). Upstream queues the message until the turn ends.

Code: `deriveActiveRunSubagentWaitKey` in
[`threadExecution.ts`](../packages/client-runtime/src/state/threadExecution.ts) and
`deriveSubagentWaitSteer` in
[`threadWorkflows.ts`](../packages/client-runtime/src/state/threadWorkflows.ts).

## Subagents panel drilldowns

The fork extends upstream's **Subagents** panel into a full view of a thread's agents, with
per-agent detail in place and as tabs. Fork code adds to the panel from
[`SubagentsPanelExtras.tsx`](../apps/web/src/components/chat/SubagentsPanelExtras.tsx); upstream's
rows, avatars, workflow phases, remote rows and stop button stay as they are.

- **Subagents panel.** Upstream's rows gain the agent's token total beside its elapsed time, and a
  working agent's second line shows its latest tool call (a static `…` while it runs, a `waiting`
  badge when the agent waits on the user) instead of its progress text. The toolbar's details
  toggle hides these second lines, remembered per device. Hover previews show status, provider,
  the model as the provider's catalog names it with the effort and speed it was started with,
  `run N`, the branch or worktree when it differs from its owner's, prompt, result or error, the
  latest five tool calls, and usage. Results appear as plain text without completion placeholders. The same preview is every agent's hover: conversation agent
  rows, Lineage rows and workflow members, and `@agent` chips all draw it through the context
  presentation registry. Clicking a tool call in a preview opens the agent on that call, expanded
  and scrolled into view (`agentDrillStore.ts` `focusToolCall`). A row still opens its thread on
  click as upstream; the fork adds **Show details** to the row's hover buttons, which opens the
  agent's detail in the panel (a row with no thread yet opens its detail on click). Alt-click attaches the agent to the chat and
  right-click opens the agent menu. Rows are ordered and filtered by the view shared with Lineage
  (`arrangeAgentTree` in [`agentFleet.ts`](../packages/client-runtime/src/state/agentFleet.ts)),
  so they sit in spawn order by default rather than upstream's working-first order; a filter keeps
  a non-matching agent, dimmed, as context when one below it matches. Spawn order is the child
  thread's creation, so a resumed agent never moves (`subagentSpawnedAt`). The footer keeps
  upstream's status summary and adds the usage the listed agents reported. Rows page in 50 at a
  time. A saved Agents tab from earlier fork builds restores as the Subagents panel. The panel
  opens from the launcher, **+** menu and command palette as upstream, the Lineage header, an
  agent tab, **Details** or the bot button on an agent row in the conversation, or **Show in
  Subagents panel** in an agent's right-click menu, and its toolbar links back to Lineage.
- **Lineage.** With two or more subagents, Lineage gets the same search, status filter, and sorting
  by spawn order (the default, so rows never jump while they work), status, tokens, or duration,
  and the same compact rows. Lineage and the Subagents panel share one filter and sort, kept per device
  (`agentListViewStore.ts`), so switching between them shows the same list.
- **Conversation rows.** Upstream's agent rows open the agent's thread. The fork adds **Details**,
  which opens the Subagents panel on that agent, and a bot button that opens the list
  ([`V2LifecycleRow.tsx`](../apps/web/src/components/chat/V2LifecycleRow.tsx)).
- **Record fields.** `OrchestrationV2Subagent` gains optional fork fields kept in the record's
  payload JSON (no migration): `usage` (for a Claude subagent, the
  input, cached, and output tokens summed over its own calls, since the SDK's `total_tokens` is
  only the latest call, with the SDK's tool calls and time added up across resumed runs; the
  running token total of a Codex child thread; and, for app-owned tasks such as `delegate_task`
  children on any provider, the sum of their own thread's provider-turn usage plus its tool calls,
  written when the task finishes; `subagentUsageFromChildTurns` in
  [`subagentProjection.ts`](../packages/provider-core/src/server/subagentProjection.ts)),
  `outputFile` (Claude's task output file), and `sessionUrl` (the http(s) remote session link a
  Claude Workflow tool result names for its task). Every agent view (detail footer, rows, hover
  cards, fleet footer) reads this one field. A running delegated task shows usage once it finishes;
  until then its footer says usage is not reported yet. Tasks that finished before this existed
  show none. Other native subagents leave these empty.
  A Claude workflow member's usage is the tokens, tool calls and duration from its progress entry,
  because those agents never appear on the event stream (`claudeWorkflowMemberUsage` in
  [`ClaudeAdapter.ts`](../apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts)).
- **Per model call.** Each Claude tool call carries `modelCallId`, the Anthropic message id of
  the response that produced it. The lowest-ordinal tool call of that response also carries
  `modelCallUsage`: input with cache included, cached input, and output once the CLI has
  finalized it. A delegated Claude thread (the main agent of its own thread) takes output from
  `message_delta`, including when that delta arrives after the tool result. A native subagent's
  snapshots repeat the opening output count and never receive that delta, so those items leave
  `outputTokens` off. Code: [`ClaudeAdapter.ts`](../apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts).
- **Agent detail.** Clicking an agent in the Subagents panel inspects it in place, with **Back** to
  the list. The header has the agent's status, compact model with effort (from its child thread's
  model selection), `run N` past its first run, elapsed time, the prompt clamped to four lines
  with **Show all**, the result or error, **Artifacts** (output file, **Open remote session**), and
  agents it started (click one to drill a level further; Back returns one level). Below it is the
  agent's activity from its child thread: its **Tools** (the default), with status and kind
  filters and sorting, or a live **Transcript** of its messages, reasoning summaries, tool calls,
  and notices in order, each with its time. Tool calls a provider attributes to one model call
  sit under a numbered step with that call's input and output tokens while the list is in time
  order, newest or oldest (`groupSubagentToolCallSteps` and `isChronologicalSubagentToolCallSort`
  in [`agentListView.ts`](../packages/client-runtime/src/state/agentListView.ts)). Any other sort
  lists the calls flat. The header toggle hides the steps; the choice is a client setting, on by
  default, and the toggle is disabled while the sort is not by time. Calls with no model call,
  such as Cursor's, stay a flat list and the toggle is not shown. Both views can be
  searched, and a narrowed view says **Showing N of M**. Paths in both read relative to the
  checkout the agent works in: a Claude
  `.claude/worktrees/agent-<id>` worktree or a sibling checkout its calls use
  (`subagentWorkspaceRoot`). An empty Tools view says whether the agent made no calls or its
  provider records none, showing progress while it works (`subagentEmptyToolCallsText`). The usage
  breakdown adds **Runs** and **Attempt** from the child thread's runs and run attempts
  (`subagentRunStats`). The transcript reuses the chat's timeline derivation
  (`deriveTimelineEntriesFromVisibleTurnItemsWithState`), work-log rows, and `V2ItemInspector` for
  expanded calls (output, diffs). It is virtualized and follows new activity only while scrolled
  to the end. **Stop agent** appears when the agent's own thread has an interruptible run. It is
  the same interrupt that thread offers in chat; native Claude subagents have none. The drill-in
  is per thread and session-only (`agentDrillStore.ts`). **Show in Subagents panel** opens the panel
  on the agent. The child thread is read only while its detail is shown.
- **Agent tab.** **Open in new tab** in the detail view, or right-click an agent in the panel, in
  Lineage, or in the conversation, keeps it in a thread-scoped right-panel tab beside the fleet,
  with the same detail view. Agent tabs close like other tabs, reopen the same way, and are
  restored when the app restarts.
- **Attach to chat** (right-click or the agent detail) puts the agent's `@handle` chip in the
  composer; the chip carries its task and result (see Attach agents to chat by handle).
- **Continue in chat** (right-click or the agent detail) opens a new chat tab of the thread whose
  draft carries the agent's task, result or error, and latest tool calls as a chat-summary chip;
  `subagentContinuationContext` builds the text. It starts a fresh conversation rather than
  resuming the agent's provider session.

Tool previews include bounded unified edit diffs and line counts, read ranges, search arguments,
and exit codes when the provider supplies them, in the agent detail and in chat tool expansions on
web, desktop, and mobile. Timelines carry an edit without its diff, so an expanded edit or its hover card fetches the
stored item for its preview (`fileChangePreviewText`); the fork's `projectTurnItemForDetail` returns
an edit's stored diff, bounded, where upstream withholds it there too. Claude's Edit results are only a
success message, so the fork builds a Claude edit's diff and line counts from the tool's input
(`claudeFileChangeDiff`), where upstream stores the message as the diff. Codex sends a new or deleted
file as raw contents and an update as bare hunks; the fork stores every change in the item as one
unified patch with line counts (`codexFileChangeDiff`). Large edits keep their line counts when
the patch exceeds the preview limit. A file read shows the file itself, syntax-highlighted on web and desktop and numbered from
the line the read started at, instead of the JSON, wrapper tags or line-number prefixes each
provider reports it in (`turnItemReadFile`, [`ReadFileView.tsx`](../apps/web/src/components/chat/ReadFileView.tsx)),
and an image read shows the image in its hover card as well as its expanded row;
the agent views fetch a read's stored output when its call is hovered or expanded. In the agent views a tool's preview also
carries what it reported back, such as an `Error:` line, when its output came with the timeline;
v2 command items record no working directory, so none is shown. On web and desktop, collapsed tool calls in
the main chat, agent transcript, Tools tab, and fleet previews share the same tool detail renderer
([`ToolCallDetail.tsx`](../apps/web/src/components/chat/ToolCallDetail.tsx)); hovering previews a call
and clicking its row expands it or opens the agent. In the main chat, hovering a collapsed run of
tool calls previews the list it expands to, headed by its elapsed time and time range, counts by
kind, failures, and edit line totals when the provider reported them. Rows in that card show how
long each call took, and a running call shines with a live timer. Each call opens its own hover
card on top ([`TimelineWorkGroupRows.tsx`](../apps/web/src/components/chat/TimelineWorkGroupRows.tsx)). The card shows the tool
heading and the workspace-relative command or full label. Command hover cards show syntax-highlighted command
text and status, with output behind **View output**; opening that disclosure loads the output.
The exit code and time stay visible beside the disclosure, including failed exits. Other tool
cards show the same details the row expands to, with time and status in a compact footer.
On web and desktop, preview actions such as **Open thread**, **Open diff**, and **Go to source**
use muted text in the card’s corner, matching external links. Hover cards show each action once
in the header; expanded tool details keep their own action.
See [PreviewCornerAction.tsx](../apps/web/src/components/chat/PreviewCornerAction.tsx) and
[AssistantCitationChip.tsx](../apps/web/src/components/chat/AssistantCitationChip.tsx).
Syntax highlighting for tool arguments is limited to hover previews; expanded chat rows show
plain text. Thoughts in the main chat and agent transcript preview the same way: the card renders
the whole thought as markdown and follows it while it streams. Hovering a grouped thought
opens a list whose individual thoughts each preview their full text
([`ThoughtPreviewContent.tsx`](../apps/web/src/components/chat/ThoughtPreviewContent.tsx)).
Answered questions do not preview
([`MessagesTimeline.tsx`](../apps/web/src/components/chat/MessagesTimeline.tsx),
[`toolCallPreview.ts`](../apps/web/src/lib/toolCallPreview.ts)).
A tool call's expanded row, and its hover card on web and desktop, show common tools as what
they did rather than their arguments and JSON result, with the raw call one click away on web: T3
thread and task tools as the thread's title, status, model and latest items, or as what the call
did to the thread (interrupted, forked, renamed, reconfigured, organized), with a link to the
thread; thread search as matches by thread title; pull request tools as PR rows, with the
title, state and branch from the thread's linked-PR snapshot when the result omits them; scheduled
task tools as each task's title and schedule; browser preview actions as their target, page, and
evaluated code and value; browser snapshots with a clickable saved screenshot and expandable captured
page text (explicit `includeImage: false` still skips capture unless `save: true`); Slack thread reads
and searches as messages; thread links (`link_*_issue`, `list_thread_links`) as the items they
open, including under their pre-rename name `list_thread_issues`; Claude's ToolSearch, AskUserQuestion, SendMessage, Skill, Monitor, ScheduleWakeup,
PushNotification (including when it was not delivered) and Workflow launches; Cursor's `await`,
`getMcpTools` and `updateTodos`; a Claude subagent result whose call was never seen (named
`tool`) by its output; and HTML pages by what they carry. A result Claude Code saved to a
file for being too large says so and names the file
(`resolveToolPreview`, [`ToolPreviewCard.tsx`](../apps/web/src/components/chat/ToolPreviewCard.tsx),
[mobile](../apps/mobile/src/features/threads/ToolPreviewCard.tsx)). Third-party MCP tools get
cards too: Notion page edits from what the call changed, fetched pages and queries; Datadog logs,
aggregates and monitors with a link to Datadog; Calendar events and calendars; Slack sends, drafts,
scheduled messages, new canvases, channel reads in either format, searches, profiles, channel and
member lists, reactions and emojis; Granola meetings, including an empty range; Linear issues, lists, status updates and
notifications; Drive files; the T3 history
server's threads, turns, messages, activities, plans and usage; Forge questionnaires, projects,
orders, respondents, quotas and weights; PostHog SQL and feature flags; LangSmith runs; Gmail
threads with a link to each; and Codex's GitHub app, with its other connectors (`codex_apps.<app>.<tool>`) shown like
the matching MCP server's. T3's own utility tools (capabilities, worktrees, queues, projects,
devices, environment) have cards as well. Any other server's JSON result shows as records or
properties picked from its title, status, time and link fields, and a result that is only an empty
list shows as no results
([`integrationToolPreview.ts`](../packages/client-runtime/src/work-log/integrationToolPreview.ts)).
On web, results no card describes show as a collapsible JSON tree with long IDs shortened, and
markdown results rendered. On every
client, server metadata such as an MCP `_meta` block or a browser row's `toolIcon` is left out of a
tool's output, and a Cursor MCP call shows its own arguments rather than Cursor's envelope.

Code: [`agentListView.ts`](../packages/client-runtime/src/state/agentListView.ts),
[`agentFleet.ts`](../packages/client-runtime/src/state/agentFleet.ts),
[`SubagentsPanelExtras.tsx`](../apps/web/src/components/chat/SubagentsPanelExtras.tsx),
[`ThreadRelationshipsControl.tsx`](../apps/web/src/components/chat/ThreadRelationshipsControl.tsx),
[`AgentDetailPanel.tsx`](../apps/web/src/components/chat/AgentDetailPanel.tsx),
[`agentTranscript.ts`](../apps/web/src/components/chat/agentTranscript.ts),
[`agentDrillStore.ts`](../apps/web/src/agentDrillStore.ts),
[`agentChatActions.ts`](../apps/web/src/components/chat/agentChatActions.ts), the `agent`
surface in [`rightPanelStore.ts`](../apps/web/src/rightPanelStore.ts), the record
field mapping in `ClaudeAdapter.ts` and `CodexAdapter.ts`, and `finalizeAppOwnedSubagent` in
[`Orchestrator.ts`](../apps/server/src/orchestration-v2/Orchestrator.ts). User guide:
[thread-sidebar.md](./user/thread-sidebar.md#inspect-agent-work).

## Attach agents to chat by handle

Every subagent has an `@handle`: its title as a slug, numbered `-2`, `-3` in spawn order when
agents started by the same thread slug alike
([`subagentHandles.ts`](../packages/client-runtime/src/state/subagentHandles.ts)). Every client
derives it from thread shells, so nothing is stored. Subagents panel previews, the agent detail header,
conversation agent rows, agent hover cards (Lineage's included) and the **Subagent of** divider on
an agent's own thread show it.

- **Composer.** When the thread has agents, or a query matches another thread's, the `@` menu adds an **Agents** tab next to **Files**
  and **Chats**. Once a query is typed, it also lists the newest matching agents other threads
  started (`deriveOtherThreadAgents`, web and desktop only), each marked with the thread it came
  from. A query that starts an agent's handle opens on Agents. Rows show status, provider, title, handle,
  model, tokens, elapsed time and a working agent's latest tool call, and hover to preview the
  agent like a Subagents panel row.
- **Chip.** Picking an agent inserts a `subagent` context chip (`SubagentContextRecord`) that shows
  the handle and the agent's live status and previews the agent on hover. What the provider receives
  depends on how the agent can be reached: a T3 delegated task carries `task_status` and
  `t3_thread_send` instructions, a Claude subagent its `SendMessage` agent id, and other native
  subagents are marked as unable to take messages. Each also carries its task and its outcome at
  the time it was attached (`formatSubagentPayload` in
  [`composerContextIntegrationPayloads.ts`](../packages/shared/src/composerContextIntegrationPayloads.ts)). An agent
  whose record the client has not loaded (an older run's) is attached by its child thread alone.
  Chip payloads live in memory like issue chips, so a reloaded draft shows them as unavailable.
- **Other ways in.** **Attach to chat** and **Copy @handle** in the agent right-click menu,
  Alt-click on a Subagents panel row, the `@` button on the detail header and on conversation agent
  rows, and **Attach to parent chat** on an agent's own thread, which puts the chip in the parent's
  draft and opens the parent. On mobile, the Agents sheet rows show the handle and offer the same
  actions on long-press. The mobile composer's `@` menu has the same tabs.

## Name a model in a message

A `model` context chip (`ModelContextRecord` in
[`composerContext.ts`](../packages/contracts/src/composerContext.ts)) records a provider instance,
model and the trait options the user chose, with their labels and the time it was written. It is
a record of what was asked: a sent chip is never updated. See the
[composer guide](user/composer.md#context-in-your-message).

- **Composer.** The `@` menu has a **Models** tab after **Files**, **Chats** and **Agents**, listing
  what the model picker offers in columns (model, provider instance, context size, trait glyphs,
  favourite) with a provider filter. A query that starts a word of a model's name opens on Models
  ([`composerModelItems.ts`](../apps/web/src/components/chat/composerModelItems.ts)). The attach
  menu's **Model** item, in a thread and in the desktop quick message panel, opens the model
  picker panel to insert a chip instead of switching models. A pick in the quick message panel is
  applied to the new draft when the message is sent. Clicking a composer chip opens the traits
  menu for it.
- **Chip and hover.** The chip shows effort, fast mode and context as glyphs. The hover is the same
  card in the composer and in sent messages: the options as written and when.
- **Agent payload.** The provider receives the choice as a `delegate_task` target
  (`formatModelPayload` in
  [`composerContextIntegrationPayloads.ts`](../packages/shared/src/composerContextIntegrationPayloads.ts)).
- **Mobile.** Sent chips render with their details sheet. The mobile composer has no Models tab;
  like upstream, its Files menu can insert a plain model mention without trait options.

## Monochrome activity icons

Tool calls, grouped activity summaries, and inline message links draw the provider's own brand
mark as a monochrome SVG in the text colour, instead of a website favicon, connector logo, or
native application badge. The mark is chosen from the connector logo's or page's domain (Linear,
GitHub, Slack, PostHog, Google Calendar, Figma, and so on) or the app Codex computer use drives
(Chrome, Safari, Edge, Finder, VS Code, and so on). Local development pages get a monitor mark.
Anything without a known mark shows the symbol for its action, or a globe for links. Screenshot setup uses matching monochrome permission symbols.

See [shared brand marks](../packages/shared/src/brandMarks.ts),
[web activity icons](../apps/web/src/components/chat/TimelineToolActivityIcon.tsx), and
[mobile activity icons](../apps/mobile/src/features/threads/thread-work-log.tsx).

## Click inline code to copy it

In chat Markdown (messages, plans, agent results), clicking an inline `` `code` `` span copies its
text and marks it copied for a moment. A click that ends a text selection does not copy, and inline
code that is a file path still opens the file (`CopyableInlineCode` in
[`ChatMarkdown.tsx`](../apps/web/src/components/ChatMarkdown.tsx)).

## Chat tabs

A thread can have several chat tabs that share one workspace (same checkout and worktree). Each tab
is its own conversation and provider. A group can have an optional name, set from the chat-tab
menu with **Name thread group**. Leave it blank to use the most recently opened tab’s title.
Group names appear in the sidebar and match sidebar search; tab titles remain independently
editable. Names are stored by the [ThreadTabs service](../apps/server/src/threadTabs/ThreadTabs.ts).

- **Storage.** Every tab is a normal thread. Tab membership lives in the fork-owned
  `fork_thread_tabs` table, created by `ensureThreadTabsSchema` in
  `apps/server/src/threadTabs/schema.ts`. It is versioned in a separate `fork_schema_migrations`
  table so upstream's numbered migrations are never touched.
- **Server.** The `ThreadTabs` service (`apps/server/src/threadTabs/ThreadTabs.ts`) lists a group
  and all memberships, creates a tab, forks a response into a tab, and summarizes other chats;
  `http.ts` serves it as the `threadTabs` HTTP group. A new tab is an orchestration `thread.create`
  on the source's branch and worktree. Each tab keeps its own checkpoints in the shared worktree.
  Orchestration v2 does not follow a worktree's checked-out branch for any thread, so tabs keep
  the branch they were created with.
- **Settlement.** The group shows as one sidebar row, so it settles as a unit while upstream's
  settle commands and auto-settle policy stay per thread. `settlement.ts` follows the stored
  orchestration events and mirrors them: a new run or unsettle in any tab wakes the group, and a
  settle in any tab settles the rest. A settle is undone while another tab is working, waiting on
  you, or holding background work, or, for an automatic settle, while another tab has an open pull
  request. Hiding and sidebar groups work the same way: `sidebarRow.ts` mirrors a hide, unhide,
  or **Move to group** across the group's live tabs, so the row moves whichever tab the menu was
  opened on, and a new tab starts in the row's sidebar group. A thread handed off to another
  machine keeps its sidebar group there, and a settled one arrives settled without starting its
  agent (`ThreadHandoff.ts`).
  Snoozing any tab parks all live tabs until the same wake time; waking a tab (including Undo
  or sending a message), pinning it, or a fresh completion, failure, or pending request returns
  the group. A sibling waiting on you or holding a queued turn prevents group snooze
  (`apps/server/src/threadTabs/settlement.ts`).
- **Sidebars.** By default child tabs are hidden from the web sidebar, including its project-folder view,
  and both mobile thread lists (`useHiddenTabThreads`). The group's row stays highlighted while any
  of its tabs is open. Opening it from another thread returns to the tab last left open; clicking
  it while one of its tabs is already open leaves that tab selected
  (`threadTabGroupHeaderTarget` in `packages/client-runtime/src/threadTabs.ts`,
  `apps/web/src/threadTabRecencyStore.ts`). With tabs hidden on web and desktop, the row shows
  that tab’s title, model, and details (`apps/web/src/components/sidebar/SidebarThreadRow.tsx`). On web and desktop, **Settings → General → Tabs in
  sidebar**, the sidebar header's tabs button (click to toggle, right-click for a menu;
  `sidebar/SidebarTabsMenu.tsx`), the command palette,
  and `Cmd+Option+T` on macOS or `Ctrl+Alt+T` on Windows and Linux list each tab under that row:
  all of them, or up to a chosen number with the rest behind a **more** row that keeps the open tab
  listed. Hovering the collapsed row lists those tabs, and clicking one opens it. **Sort tabs by**
  orders them by latest response (a tab with no response counts from its creation), creation, or
  last opened, either way, or manually by dragging, which switches to Manual. Manual order is client-local, because the
  server's tab positions also pick the group's row. The row's tab count opens or folds just that
  group; those choices stay in the browser and reset when the setting changes. While folded,
  hovering the count lists the group's tabs in that order, and clicking one opens it. The row's hover
  actions add a **+** that opens a new tab, and each listed tab has a hover **×** that closes it
  ([tab rows and previews](../apps/web/src/components/sidebar/SidebarTabRows.tsx),
  [tab preferences and ordering](../apps/web/src/components/sidebar/useSidebarTabs.ts),
  [group disclosure](../apps/web/src/components/sidebar/SidebarTabDisclosure.tsx)).
- **Menus.** The sidebar thread right-click menu and the header's thread menu offer
  **New tab**. Link actions sit under one **Link** submenu in the sidebar, the header,
  and the mobile tab menu, with only the available integrations listed
  ([menu builder](../apps/web/src/components/threadActionMenu.logic.ts),
  [sidebar link actions](../apps/web/src/components/sidebar/integrationLinks.ts)). The sidebar's menu also offers **Close tab** on a thread that has a sibling tab.
  Closing archives the tab's thread and lands on its neighbour (`useThreadTabActions` in
  `apps/web/src/components/chat/ThreadTabs.tsx`). Upstream restarts an agent session only from
  the command palette, for the open chat; the tab crumb's menu and the sidebar's right-click
  menus add **Restart agent session** for a tab (a row standing for a tab group restarts the tab
  it opens). The header's thread menu leaves it out because it acts on the group's original
  thread (`apps/web/src/hooks/useRestartAgentSession.ts`).
- **Web header.** The breadcrumb reads `project / thread / tab / +`. The thread crumb keeps the
  thread action menu and acts on the original thread. **+** opens a new tab, and right-clicking it
  opens the tab menu, which switches, creates, and closes tabs. A chat with one tab shows only
  **+** instead of repeating the title. A tab can also be closed from the hover control on its
  menu row (`apps/web/src/components/chat/ThreadTabs.tsx`,
  `ChatHeader.tsx`).
- **Right panel.** Each tab keeps its own right-panel surfaces, but the panel stays open or closed
  as you move between tabs, including new, forked, and closed-into tabs
  (`useRightPanelFollowsTabSwitch` in `ThreadTabs.tsx`).
- **Context from other chats.** Type `@` in the composer and pick a sibling tab from the
  **Chats** tab, which a query with chat matches but no file matches opens on, or, before the
  first message, pick one under **Include context from** (hovering one previews its summary).
  Those pills follow the sidebar's tab order and limit and show each tab's provider, status, and
  time, with the rest behind a **more** pill that lists them on hover
  (`apps/web/src/components/sidebar/SidebarTabSummary.tsx`). A pill's menu attaches the summary
  or continues the conversation: a native fork from the sibling's latest finished response,
  resolved by the server when the tab fork omits `runId`, replaces the empty tab and takes its
  draft (`onContinueFromTab` in
  [`useChatViewTabForks.ts`](../apps/web/src/components/chat/useChatViewTabForks.ts), `continueFrom` in
  `apps/mobile/src/features/threads/ThreadTabs.tsx`).
  The **Chats** tab shows recent threads before you type and ranks title matches as you search.
  Results include eligible threads on linked environments and used side chats belonging to the
  current thread. Regular results show the project, branch, and machine where available
  ([`composerThreadItems.ts`](../packages/client-runtime/src/composerThreadItems.ts)). This also
  works in a new draft thread. On web and desktop, **Attach → Thread** and **Attach thread** in the command palette open
  a searchable picker of those threads. A thread's tabs sit together behind a side rule, and
  searching a thread title finds its tabs too. Rows show the project, provider, status, and
  last activity as the sidebar does. It has project and provider filters, each choice counting
  the threads it would show under the search and the other filter, with **Only** and a removable
  pill per pick, and sorting by updated time, creation time, or title. Hovering a row previews how the chat
  started, the latest exchange, and changed files; attaching reuses that snapshot
  ([`ThreadAttachPicker.tsx`](../apps/web/src/components/chat/ThreadAttachPicker.tsx)). These paths insert a `thread-tab`
  context chip at the caret, which can be moved like any other chip. The kind is listed in
  `packages/contracts/src/composerContextIntegrations.ts`, its schema is in
  `packages/contracts/src/composerContext.ts`, and it is formatted for providers in
  `packages/shared/src/composerContextIntegrationPayloads.ts`. The summary covers the recent conversation,
  tools, reasoning, errors, changed files, and the latest plan (`apps/server/src/threadTabs/summary.ts`).
  It is captured when chosen (or when first previewed), so later changes in that chat do not
  change it.
- **Forking.** On web and desktop, a started chat can fork into a new tab. Every fork uses
  upstream's native `thread.fork` from a completed response (`forkResponseIntoTab` in
  `ThreadTabs.tsx`, the `fork` endpoint), so the tab carries the conversation itself. The fork
  point comes from `latestThreadForkPoint` and `threadForkPointBeforeMessage` in
  `packages/client-runtime/src/threadTabs.ts`. When there is no finished response to fork from,
  the tab falls back to a `thread-tab` summary chip in its draft (`forkThreadTab`).
  - A user message's hover actions include **Fork into new tab**. The fork stops at the response
    before that message, and the message's text and attachments wait in the new tab's composer.
  - A completed agent response's **Fork from this response** forks at that response. Against a
    server without tabs it forks a separate thread, as upstream does.
  - Each model picker row has a hover fork button. The new tab forks at the latest finished
    response and runs that model: the fork request's `modelSelection` switches it before its first
    message, so upstream's fork hands the conversation to the new provider on that send. The
    current draft (text, attachments, and context chips) is copied into it.
    Other providers, and models the provider cannot switch to mid-chat, stay listed instead of
    being hidden. Their rows show a not-allowed cursor and a tooltip, and only the fork button
    opens them, so a stray click never forks (`matchesModelPickerLock` in `ModelPickerContent.tsx`).
  - The account picker forks the same way when the chosen account cannot take over the tab.
- **Agents.** Over MCP, `t3_thread_tabs` lists a thread's group, here or on a machine linked with
  full access, and `t3_thread_tab_open` opens a tab in one here: empty, or a native fork of a tab's latest (or chosen) response, on any model, with an
  optional first message. One service call, `ThreadTabs.open`, does what **New tab** or a
  model-picker fork does, then sends the message. The tab inherits its group's modes, so its group
  (and fork source) must sit within the caller's, and it records `startedBy` like a launched thread
  ([`toolkits/thread/handlers.ts`](../apps/server/src/mcp/toolkits/thread/handlers.ts)).
- **Mobile.** A switcher menu switches, creates, and closes tabs, and restarts the open tab's
  agent session (`apps/mobile/src/features/threads/ThreadTabs.tsx`). An empty tab can attach sibling context when
  sending. A started chat's **Hand off** menu forks it into a new tab on any provider's model, the
  same way as the web model picker's fork button. Mobile does not have the header crumb, the `@`
  chip, forking from a message, or the sidebar tab list.

User guide: [thread-sidebar.md](./user/thread-sidebar.md#continue-in-another-tab).

## Split view

On web and desktop, two chats can be shown side by side. Each pane is a full `ChatView` with its
own timeline, composer, right panel, and terminal.

- **State.** `apps/web/src/splitViewStore.ts` holds the pair of thread keys, in memory only. The
  split shows while the routed thread is one of the pair, and the routed thread is the focused
  pane, so the header, sidebar, command palette, and global shortcuts follow focus unchanged.
  Focusing a pane replaces the route. Panes are keyed by thread, so moving focus never remounts
  a timeline.
- **Focus.** Window-level shortcuts, paste-to-composer, digit answers, right-panel launcher
  letters, and composer focus grabs skip the unfocused pane (`useSplitPaneFocus` in
  `apps/web/src/components/chat/splitPane.ts`). Each pane uses CSS layout containment so its
  fixed title-bar controls stay inside it (`SplitChatPanes.tsx`).
- **Entry points.** The tab crumb menu's per-tab split button, **Open in split view** / **Close
  split view** in the sidebar's thread menus, the command palette, `splitView.toggle`
  (`mod+\`), and `splitView.focusOther` (`mod+alt+\`). Each pane header has a close button. In
  a sidebar tab list, dragging a tab onto the near half of another and holding it there for half
  a second pairs them, iOS home-screen style: the list holds still while aiming, the target row
  lights up, and releasing opens the split (`resolveSidebarTabPairTarget` in `Sidebar.logic.ts`).
- **Swap and resize.** Dragging the handle at the top of a pane onto the other pane swaps their
  sides, and each keeps its width. Panes keep a fixed DOM order and are placed with CSS `order`,
  so a swap never moves a scrolled timeline. Dragging the divider resizes the panes (at least
  320px each); double-clicking it evens them out. The width ratio lives in the split store and
  resets when the split closes.
- **Sidebar.** Both chats' rows carry a side-by-side icon, and the one beside the routed chat gets
  a lighter version of the active highlight. A tab list's **more** fold keeps both listed
  (`limitSidebarTabs` in `Sidebar.logic.ts`).
- **Mobile.** Not supported. Windows at or below the right-panel sheet breakpoint also show one
  chat.

User guide: [thread-sidebar.md](./user/thread-sidebar.md#view-two-chats-side-by-side).

## Open the thread's pull request in the browser

On web and desktop, **Settings → Diffs & pull requests → Open pull requests in** chooses where the thread's own
pull request opens: the thread details panel's pull request rows, the composer's pull request badge,
and the **View PR** button on the toast after a pull request is created. **Side panel** (the
default) is upstream's behaviour, where Cmd/Ctrl-click opens the browser. **Browser** swaps them: a
click opens the browser that **Open links in** picks (see below), and Cmd/Ctrl-click opens the side
panel. Other pull request links are unaffected.

Code: `usePreferredOpenPrLink` in
[`openPullRequestLink.ts`](../apps/web/src/lib/openPullRequestLink.ts),
[`BranchToolbarBranchSelector.tsx`](../apps/web/src/components/BranchToolbarBranchSelector.tsx), and
`pullRequestOpenTarget` in `packages/contracts/src/settings.ts`.

## Pull request host links follow Open links in

The pull request panel also applies **Settings → Browser → Open links in** to pull request and
repository links in its header and to review attachments. Links configured to open in the system
browser keep normal anchor behavior, including Cmd/Ctrl-click. Links from the standalone pull
requests page open in the system browser.

Code: `useLinkClickHandler` in [useOpenLink.ts](../apps/web/src/browser/useOpenLink.ts) and
[PullRequestMarkdownContext.ts](../apps/web/src/components/pullRequest/PullRequestMarkdownContext.ts).

## Send a pull request comment straight to the agent

Upstream's comment form on selected pull request lines (Code tab and review guide) has **Add to
agent**, which leaves a pull request chip, a lines chip and the comment as prompt text in the
composer. The fork replaces it with a split button: **Send to agent** sends straight away, and
**Add to composer** inserts the selection and leaves it to send later. The button shows whichever
the reader used last. Cmd/Ctrl+Shift+Enter does the same. Either way the lines, the comment and the
pull request travel as one chip, which previews like a review comment with the pull request on
top. Remarks stack rather than replacing each other. If the composer already holds a draft,
**Send to agent** adds the chip without sending, so the draft is not sent with it.

Code: `AgentActionButton` in
[`DiffCommentAnnotation.tsx`](../apps/web/src/components/diffs/DiffCommentAnnotation.tsx),
`buildAddSelectionToAgentHandoff` in
[`pullRequestDetail.logic.ts`](../apps/web/src/components/pullRequest/pullRequestDetail.logic.ts),
and [`composerSubmitRequestStore.ts`](../apps/web/src/composerSubmitRequestStore.ts).

## Pull request check hover previews

Hovering a check in the pull request checks popover, or a check row on the Summary tab, opens a
preview of that check: its full name, status, whether it is required, how long it took or has been
running, the app and workflow that ran it, its output title and summary, and its first few
annotations with their file and line. In the popover the preview is anchored to the name, which
truncates to the column. Only GitHub reports the timing, output and annotations; other hosts show
the name, status and description.

Code: [`PullRequestCheckHover`](../apps/web/src/components/pullRequest/pullRequestPresentation.tsx),
[`pullRequestCheckHover.logic.ts`](../apps/web/src/components/pullRequest/pullRequestCheckHover.logic.ts),
and the check run read in
[`pullRequestReads.graphql`](../packages/source-control-github/src/server/pullRequestReads.graphql).

## Cite pull request descriptions and comments

Selecting text in a pull request's description or comments, on the Summary or Timeline tab, shows
the same **Cite** button as an assistant response. It puts one chip at the composer's caret that
holds the quote under its author, with the pull request it came from. Nothing is sent. With no
thread beside the panel, it opens one holding the chip.

Code: [`PullRequestQuoteToolbar.tsx`](../apps/web/src/components/pullRequest/PullRequestQuoteToolbar.tsx)
and `buildPullRequestQuoteContext` in
[`pullRequestDetail.logic.ts`](../apps/web/src/components/pullRequest/pullRequestDetail.logic.ts).

## Worktree cleanup ignored names

With **Keep worktrees with local changes** set to **Any local files**, upstream keeps a worktree
for any ignored file except `node_modules`. In the fork, regenerable caches such as virtualenvs and
`__pycache__` don't keep it either, and **Settings → Worktrees → Ignored names that do not block
cleanup** adds more file and directory names, applied to every project on that machine. **Suggest from projects** asks the selected model,
or the environment's text-generation model when that control is off, to propose ignored directories
that appear in more than one project. Credential paths such as `.env` and `.ssh` stay blocking.

Code: `apps/server/src/storageCleanup.ts` and
`apps/web/src/components/settings/StorageSettings.tsx`. User guide:
[project-settings.md](./user/project-settings.md#storage-cleanup).

## Worktree branch named before setup

Upstream now generates branch names during worktree creation. In the fork, setup starts
on the final branch when naming finishes in time. If generation takes longer than
the bounded wait, setup and the agent can start on the temporary branch, and T3 Code
renames the affected checkouts when the name arrives. Retries reuse the generated name.
A static prefix the model repeats in its answer is not doubled. The earlier global and
per-project **Branch prefix** setting moves into the static prefix when the server loads
the settings.

Code: `prepareInBackground` in `apps/server/src/orchestration-v2/ThreadLaunchService.ts`,
`formatGeneratedBranchName` in `packages/shared/src/git.ts`, and `foldLegacyWorktreeBranchPrefix`
in `apps/server/src/serverSettings.ts`. User guide:
[project-settings.md](./user/project-settings.md#defaults-and-inheritance).

## Drag to resize the chat

On web and desktop, dragging either edge of the chat column resizes it around its centre, so it
grows and shrinks on both sides. Double-clicking an edge goes back to the **Settings → Appearance
→ Chat width** preset, which then reads "Custom" while a dragged width is set; picking a preset or
resetting the setting also clears it. Upstream offers only the presets. The dragged width is a
client setting, `chatCustomWidth`, saved once on release.

Code: `apps/web/src/components/chat/ChatWidthResizeHandles.tsx`.

## Sidebar resource pill

The sidebar titlebar shows how much memory T3 uses on the primary environment's machine. That
covers the server, provider and terminal processes, and on desktop the Electron processes. Clicking
the pill opens a process tree with per-process CPU and memory, plus a link to Settings >
Diagnostics. The pill is hidden when the resource monitor has no sample and when the sidebar is
narrow. This is web and desktop.

The pill polls `server.getResourceUsage`, which reads the monitor's history. An idle monitor samples
only on request, so when that history has nothing recent the read takes one on-demand sample. An
always-visible pill therefore never turns on timed sampling. The popover holds the live
resource-telemetry stream only while it is open.

Code: `apps/web/src/components/sidebar/SidebarResourcePill.tsx` and `readUsage` in
`apps/server/src/resourceTelemetry/ResourceTelemetry.ts`.

## Sidebar back and forward buttons

The sidebar titlebar keeps back and forward buttons after the resource pill on both web and
desktop. Upstream shows these buttons only on desktop. They share the app navigation history
with the `navigation.back` and `navigation.forward` shortcuts (`Mod+[` and `Mod+]` by default)
and desktop trackpad gestures. Mobile uses its own navigation.

Code: `HistoryNavigationButton` in `apps/web/src/components/sidebar/SidebarChrome.tsx` and
`apps/web/src/navigationHistory.ts`.

## Sidebar thread views

On web and desktop, **Settings → General → Thread groups** lists the built-in pages above the
user's own groups and chooses detailed cards or compact rows independently for active, pinned,
working, automation, hidden, snoozed, and settled threads. **Grouped threads** under Sidebar sets
the rows for user groups left on Default.
Hidden threads default to detailed cards; snoozed and settled threads default to compact rows.
These client preferences also apply when several categories share the sidebar and when chat
tabs are expanded.

Code: [`Sidebar.tsx`](../apps/web/src/components/Sidebar.tsx),
[`ThreadGroupSettings.tsx`](../apps/web/src/components/settings/ThreadGroupSettings.tsx), and
[`settings.ts`](../packages/contracts/src/settings.ts). User guide:
[thread-sidebar.md](./user/thread-sidebar.md#hide-a-thread).

## Sidebar filter menu

On web and desktop, one filter button in the sidebar header replaces upstream's project picker,
its environment checkboxes, and its active-project chip. An upstream sync must not bring them back beside it;
**Add project**, which upstream keeps in that picker, is at the foot of **Projects**.
Each row opens a multi-select submenu, like the pull request filters: **Show** picks which of
Threads, your thread groups, Automations, Snoozed, Hidden, and Settled the list holds. **Machines** filters by the environment hosting each thread, even when one project groups checkouts on several machines. **Organisations** scopes
it to repository owners, read per checkout from `repositoryIdentity` (a fork counts under its own
remote), with **No organisation** for checkouts without a remote owner, also on mobile; and **Projects** scopes it to some projects. Project rows offer pin and unpin; pinned projects come first, and archived projects leave the picker. Each choice shows how many threads picking it
would leave under the other filters, and Organisations and Projects offer only the choices the
other one leaves (an organisation that owns a picked project, a project in a picked organisation);
a pick the others exclude stays listed at 0 so it can be unticked, and a picked organisation with
no checkout left keeps narrowing the list until it is dropped. **Only**, on the highlighted row,
picks just that one and closes the menu; **Exclude** beside it leaves that one out instead,
keeping everything else, including groups, machines, organisations and projects added later. Exclusions are
struck through in the submenu and pilled dashed with a minus badge (a dimension holds picks or exclusions, never
both, saved per client in
[`useSidebarOrganization.ts`](../apps/web/src/components/sidebar/useSidebarOrganization.ts) and
[`useSidebarProjectScope.ts`](../apps/web/src/components/sidebar/useSidebarProjectScope.ts)).
Threads and Automations are the
default; other picks list as titled sections below live threads, so snoozed and settled threads no longer sit in shelves under
live work, and the drag targets for settling and waking are gone. On web and desktop, clicking a
section's title collapses it to a count, remembered per client; the open thread stays listed under a
collapsed title. Dragging to pin or reorder
works while only Threads, or Threads and Automations, are shown. The button shows a count of narrowings off their default,
and hovering it lists the selected pages, machines, organisations, and projects. Under the header, each
of those selections shows as a pill with an × that drops it, plus **Clear all** once there are
several. Selecting a sidebar search result keeps the search applied as a removable pill;
clicking the search field edits it, and **Clear all** removes it with the other filters.
**Set as default**, at the foot of the menu, saves the current filters (not the search) as this client's baseline, and **Remove saved
default** drops it. The button's count, its preview, the pills and **Clear all** then work against that
baseline: a default choice turned off shows as an excluded pill, a default exclusion turned back on as
a plain one, and × restores either
([`filterDefaults.logic.ts`](../apps/web/src/components/sidebar/filterDefaults.logic.ts)).
Opening a thread through history, the command palette, or a link clears machine, project and organisation
filters when they hide that thread, then scrolls its row into view.
**Settings → Organisations** gives an organisation a display name and an icon (github.com organisations show their GitHub avatar until given one), saved as the
shared `organisations` server setting so every environment and mobile's filter use them. A thread's **Filter by
project** menu item still narrows the list to that one project. Mobile's
thread list filter menus have the same **Show** submenu, and each of their Environment, Project,
Organisations, and Show choices carries the same kind of count after its name, also following
the search; mobile has no **Only**.

Code: [`SidebarFilterMenu.tsx`](../apps/web/src/components/sidebar/SidebarFilterMenu.tsx),
[`OrganisationsSettings.tsx`](../apps/web/src/components/settings/OrganisationsSettings.tsx),
`sidebarPages` in [`Sidebar.tsx`](../apps/web/src/components/Sidebar.tsx),
`sidebarProjectScopeKeys` in [`uiStateStore.ts`](../apps/web/src/uiStateStore.ts), and mobile's
[`home-list-filter-menu.ts`](../apps/mobile/src/features/home/home-list-filter-menu.ts) and
[`thread-list-filter-facets.ts`](../apps/mobile/src/features/home/thread-list-filter-facets.ts);
the web counts come from `buildSidebarFilterFacets` in
[`organization.logic.ts`](../apps/web/src/components/sidebar/organization.logic.ts). User
guide: [thread-sidebar.md](./user/thread-sidebar.md#pin-and-reorder-threads).

## Automation threads

A thread records the scheduled task that started it or posts into it (`scheduledTaskId` on the
thread and its shell; servers omit it otherwise). A run that starts a new thread sets it on
`thread.create`, which also skips the project's default group; saving a task bound to a thread
files that thread through the internal `thread.scheduled-task.set` command, and rebinding or
deleting the task releases it. Each bound run files its thread again, so tasks saved before this
change catch up on their next run. Threads a task's runs started keep the id after the task is
deleted, and a fork does not inherit it. The web sidebar and mobile thread list show these threads
under a built-in **Automations** page, picked by default, which ranks below Hidden and user groups
and above snooze, settlement, and pins. Automations rows have their own thread view and cannot be
dragged. The shared server setting `automationsShowSettled` (default on) set to false sends that
environment's settled automation threads to Settled instead; web and desktop set it from
Automations' menu under **Settings → General → Thread groups**, mobile beside its groups' settled
switches.

Code: `thread.scheduled-task.set` in
[`Orchestrator.ts`](../apps/server/src/orchestration-v2/Orchestrator.ts), `fileThread` in
[`ScheduledTaskService.ts`](../apps/server/src/scheduledTasks/ScheduledTaskService.ts),
`resolveSidebarThreadSection` in [`organization.logic.ts`](../apps/web/src/components/sidebar/organization.logic.ts),
and mobile's [`threadList.ts`](../apps/mobile/src/features/threads/threadList.ts). User guide:
[thread-sidebar.md](./user/thread-sidebar.md#automation-threads).

## Auto project

The project picker on a new thread and in the quick message composer offers **Auto** when the
machine can start threads without a project. The thread starts with no project, and its first
message carries instructions after the user's text: read the request, pick a project from
`t3_project_list`, and `t3_thread_move` there, or ask when unsure. The instructions are visible in
the transcript. Mobile has no Auto option.

Code: [`autoProjectDraftStore.ts`](../apps/web/src/autoProjectDraftStore.ts),
[`DraftHeroHeadline.tsx`](../apps/web/src/components/chat/DraftHeroHeadline.tsx) and
`messageTextForSend` in [`useComposerSend.ts`](../apps/web/src/components/chat/useComposerSend.ts).

## Projects settings sidebar entry

Web and desktop always show **Projects** in the settings sidebar, including when no project
is selected. Open it and choose a project to manage its name, icon, checkouts and actions.

Code: [`SettingsSidebarNav.tsx`](../apps/web/src/components/settings/SettingsSidebarNav.tsx) and
[`ProjectsSettings.tsx`](../apps/web/src/components/settings/ProjectsSettings.tsx).

## Diagnostics from failed turns

Failed-turn callouts offer
**View diagnostics**, selecting the thread's environment so its process information, recent logs,
and **Open logs folder** action are reachable from the error. This is web and desktop; mobile's
Diagnostics screen reports native app startup crashes rather than environment logs.

Code: `SETTINGS_SECTION_LABELS` in `apps/web/src/components/settings/settingsSearch.ts` and
`SETTINGS_SECTION_ICONS` in `apps/web/src/components/settings/SettingsSidebarNav.tsx`, and
`WorkEntryLogRow` in [MessagesTimeline.tsx](../apps/web/src/components/chat/MessagesTimeline.tsx).

## Conductor workspace settings

New worktrees honor a repository's Conductor (`conductor.build`) settings from the project
checkout: gitignored Files to copy (`.worktreeinclude`, `file_include_globs`, default `.env*`),
`scripts.setup` as the setup script when the project has no setup action of its own, and
`scripts.archive` before a worktree is removed, by the user or by storage cleanup. Scripts get
Conductor's `CONDUCTOR_*` variables and `environment_variables`; `CONDUCTOR_PORT` is derived from
the worktree path. This runs on the server, so every client gets it.

Run scripts (`scripts.run`) show in the chat header's actions menu on web and desktop, where the
default one is the header's Run button when the project has no actions of its own, and in the
thread's terminal menu on mobile. Each runs in its own terminal and toggles to Stop while running;
`run_mode = "nonconcurrent"` applies within a thread. The project's **Conductor** settings section
(web, desktop, and mobile's project overview) edits the setup and archive scripts, Files to copy,
and environment variables in `settings.local.toml` or `settings.toml`.

Code: `packages/shared/src/conductorSettings.ts` and `conductorSettingsEditor.ts`,
`packages/client-runtime/src/conductorRunScripts.ts`, `apps/server/src/project/ConductorWorkspace.ts`
(called from `ProjectSetupScriptRunner.ts`, `GitWorkflowService.removeWorktree`, and
`storageCleanup.ts`), `apps/web/src/components/settings/ConductorSettings.tsx`, the run button in
`apps/web/src/components/ProjectScriptsControl.tsx`, and on mobile
`apps/mobile/src/features/settings/components/SettingsConductorSection.tsx` and the terminal menu in
`apps/mobile/src/features/threads/ThreadGitControls.tsx`. User guide:
[project-settings.md](./user/project-settings.md#repositories-set-up-for-conductor).

## Claude subagent worktrees get the project setup

When a Claude subagent starts in a worktree of its own (`isolation: "worktree"`), the server
prepares that worktree the way it prepares a thread's: Files to copy, then the project's setup
script (the T3 setup action or Conductor's `scripts.setup`) with the Conductor variables and
`environment_variables`, in a `subagent-setup-<agent>` terminal on the parent thread. A non-async
script holds the subagent until it exits. Claude Code still creates and removes the worktree itself,
so no archive script runs. Only the Claude adapter does this.

Code: `makeSubagentWorktreeSetupHooks` in
[`ClaudeAdapter.ts`](../apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts) and
[`SubagentWorktreeSetup.ts`](../apps/server/src/project/SubagentWorktreeSetup.ts). User guide:
[project-settings.md](./user/project-settings.md#repositories-set-up-for-conductor).

## Claude commands start in the thread's directory

Every Claude Bash command starts in the thread's working directory (a worktree subagent's in its own
worktree): a `cd` lasts for that one command only. Claude is told so, so it runs commands with
relative paths instead of prefixing them with `cd /full/path/to/worktree`. Claude Code's own tool
description still says the directory persists, so the prompt note is what changes the habit. Other
providers are unchanged; Codex already runs each command in a fresh shell.

Code: `CLAUDE_SHELL_ENVIRONMENT` and `CLAUDE_SHELL_INSTRUCTIONS` in
[`ClaudeAdapter.ts`](../apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts).

## Issue and pull request references in chat

Chat text links short references, so they read like a pasted link with its preview. Code and
existing links are left alone.

- A Linear identifier (`ENG-123`) links to the connected workspace. Only the workspace's team
  keys from `linear.getFilterOptions` match, in capitals, so `UTF-8` stays text
  ([`linearIssueReferences.ts`](../packages/shared/src/linearIssueReferences.ts)).
- `owner/repo#123` links to GitHub, and in the user's own messages `#123` links when the thread's
  project is a GitHub repository ([`githubIssueReferences.ts`](../packages/shared/src/githubIssueReferences.ts)).
  In a fork, that is the repository `gh repo set-default` chose (see
  [Remote delegation follows gh's default repository](#remote-delegation-follows-ghs-default-repository)).
  An agent's `#123` stays text, since a thread can work in several repositories and the number
  alone does not say which. The runtime instructions every provider gets tell agents to write the
  full URL or `owner/repo#123` instead
  ([`runtimeInstructions.ts`](../packages/provider-core/src/server/runtimeInstructions.ts)).
  Commit SHAs and mentions are not linked in chat.

Web applies these as remark plugins in `ChatMarkdown`; mobile rewrites message markdown in
[`referenceLinks.ts`](../apps/mobile/src/state/referenceLinks.ts). The orchestration
instructions also ask agents to link anything T3 Code can preview by its full URL.

## Remote delegation follows gh's default repository

Upstream and the fork both honor `gh repo set-default` for a project's repository.
The fork also uses that choice when matching a project on another machine by repository
group, so the same fork matches whichever remote each machine's gh prefers.

Code: [`RemoteDelegation.ts`](../apps/server/src/peer/RemoteDelegation.ts).

## Colour codes in chat

Hex colours (`#F2EDE5`, `#fff`, `#1f6feb80`) in user and agent messages render as chips tinted
by the colour, with a swatch thumbnail. Hovering one shows a larger swatch, its contrast against
white and black, and HEX/RGB/HSL values to copy. Inline code holding only a colour becomes a chip
too, in place of click-to-copy. The composer draws the same swatch over the text as it is typed
or pasted, with the same hover preview, but the prompt stays plain text.

Links and all-digit codes such as `#403` or `#333` are never colour chips, in prose, inline code
or the composer: an all-digit code is far more often an issue or pull request number, from any
repository. A code with a letter or a leading zero is always a colour. Web and desktop only:
mobile shows the plain text.
Code: [`colorCodes.ts`](../apps/web/src/lib/colorCodes.ts),
[`ColorCodeChip.tsx`](../apps/web/src/components/chat/ColorCodeChip.tsx), and
[`composerColorCodes.tsx`](../apps/web/src/components/composerColorCodes.tsx).

## Linear integration

**Settings > Integrations > Linear** connects a Linear account to the environment with OAuth
(PKCE, read-only scope, no client secret). The server holds the credential and refreshes it, so
every client of that environment can use it. The browser's redirect lands on a loopback listener
on fixed port 47831, which must match the redirect URI registered on the fork's Linear OAuth app.
When the browser is on another device, the user pastes the redirect URL back instead.
`T3CODE_LINEAR_CLIENT_ID` points a fork at its own Linear app.

Issues attach to messages as a `linear-issue` context chip: from the composer's attach menu (which
now asks between files, a Linear issue, and a pull request), the `#` menu beside pull requests, the command palette,
and the mobile attach menu. The web picker filters by assignee, team, project, milestone, status,
priority, and label, and sorts by the fields Linear's API offers. Team, project, and milestone
choices narrow to what the other picks allow, using each project's teams
([`linearIssueFilters.logic.ts`](../apps/web/src/components/chat/linearIssueFilters.logic.ts));
rows offer **Only**, and applied picks show as removable pills below the controls. Menus show no
counts, since issues are filtered by Linear and capped. The server renders the issue to
capped markdown when it is attached, and that snapshot is inlined into the prompt for every
provider. An **Open Linear links in** setting can send issue links to the Linear desktop app
(`linear://`), which the desktop shell's external-URL allowlist permits.

A pasted link to a Linear project, document, or initiative becomes a `linear-object` chip
([user guide](user/linear.md#projects-documents-and-initiatives)). The parser reads the 12-character slug id at the end of
the URL's name segment ([`composerObjectLinks.ts`](../packages/source-control-definitions/src/composerObjectLinks.ts)),
which Linear's API accepts in place of the UUID, and `linear.getObject` renders the object to
markdown ([`LinearApi.ts`](../apps/server/src/linear/LinearApi.ts)). Agents can attach the same
links through `contextLinks` and read them with `read_context_link`.

A thread's chat-tab group can also be linked to one issue, from the thread menu or the command
palette, and starting a thread from an issue links it. The link lives in the fork-owned
`fork_linear_thread_links` table, keyed by tab group, and streams to clients over
`linear.subscribeThreadLinks`. Only the issue's identity is stored; its row in the web thread details panel's
Links section (`apps/web/src/components/chat/ThreadLinks.tsx`) reads its status live, and offers
open, change, and unlink. The section's **+** menu links any kind the group does not have yet,
with the same permission and integration checks as the command palette. Mobile shows a chip beside the tab
switcher (`apps/mobile/src/features/threads/ThreadLinearLink.tsx`). Agents link and unlink it
through the thread MCP's `link_linear_issue` / `unlink_linear_issue` (or `link_thread_link` /
`unlink_thread_link`, which take any linkable kind), and read every link the thread's group has
(Linear, GitHub, Slack, Discord, Notion, Granola) with `list_thread_links`
([`toolkits/issueLinks/`](../apps/server/src/mcp/toolkits/issueLinks/)). Like the pull request
tools, they default to the caller's thread, need the `pull-requests` MCP capability, and write
through the same thread access checks. A link carries only the issue's identity, so agents read
Linear through the environment's connection with `read_linear_issue` (the linked issue by default,
rendered as the same markdown a composer chip sends), `search_linear_issues`, and
`list_linear_filter_options`. These work when the agent has no Linear MCP server of its own.

`linearAssignmentTriggers` in server settings (off when empty) holds rules that start a thread
when an issue is newly assigned to the connected account. The server polls the read-only API
every 2 minutes, since a webhook would need a public address. It launches like a scheduled task
(new worktree, rule's model and prompt) with the issue attached as context and linked to the
thread. Dedupe lives in fork-owned tables: an issue row means the issue never starts another
thread, and the command id is derived from the issue so a retry returns the same thread. A rule's
baseline is keyed by its id, filters, and the Linear account, so adding a rule, editing its
filters, or switching accounts records the issues already assigned instead of starting them.
Changing the rules needs the `orchestration:operate` scope. Mobile lists and removes rules but
cannot add them. Code: [`LinearAssignmentTriggers.ts`](../apps/server/src/linear/LinearAssignmentTriggers.ts),
[`LinearAssignmentTriggerSettings.tsx`](../apps/web/src/components/settings/LinearAssignmentTriggerSettings.tsx).

The attach menu's pull request option, also in the web command palette, opens a searchable picker
([`PullRequestAttachPicker.tsx`](../apps/web/src/components/chat/PullRequestAttachPicker.tsx)) and
inserts the same context chip as picking the pull request from the `#` menu. It is not a thread
link. Pull request chips include the repository and number, such as `owner/repository#271`
([web/desktop labels](../apps/web/src/lib/composerContextRecords.ts),
[mobile labels](../apps/mobile/src/lib/composerContext.ts)). Right-clicking a row offers
**Attach a comment…**, which lists that pull request's comments
(Backspace on an empty search goes back) and attaches the picked one as the same chip a pasted
comment link makes.

Code: `apps/server/src/linear/`, `packages/contracts/src/linear.ts`, `LinearIssueContextRecord` in
`packages/contracts/src/composerContext.ts`, `packages/client-runtime/src/state/linear.ts`,
`apps/web/src/components/settings/LinearSettings.tsx`,
`apps/web/src/components/chat/LinearIssuePicker.tsx`,
`apps/web/src/components/chat/composerIntegrationPickers.tsx`,
`apps/web/src/components/chat/useComposerLinearIssueItems.ts`,
`apps/web/src/components/chat/LinearIssueFilters.tsx`,
`apps/web/src/components/chat/LinearThreadLink.tsx`,
`apps/server/src/linear/LinearThreadLinks.ts`,
`apps/mobile/src/components/LinearIssuePickerSheet.tsx`, and
`apps/mobile/src/features/settings/SettingsLinearRouteScreen.tsx`. User guide:
[linear.md](./user/linear.md).

Linear, Slack, and Notion sign-in can return directly to the environment from another device using an explicitly registered HTTPS URL at `/oauth/<integration>/callback` and the corresponding `T3CODE_<INTEGRATION>_REDIRECT_URI` server setting. Local sign-in and paste-back remain available by default. Each provider must allow the exact URL on the user's OAuth app; Linear requires a custom client ID for custom URLs. This works with a reachable HTTPS server or tunnel forwarding the callback, rather than assuming the client's origin is the environment. Callback state is checked against the active login, and cancelled or completed flows cannot be reused.

Code: [redirect configuration](../apps/server/src/integrationOAuth.ts), [Linear auth](../apps/server/src/linear/LinearAuth.ts), [Slack auth](../apps/server/src/slack/SlackAuth.ts), and [Notion auth](../apps/server/src/notion/NotionAuth.ts). Setup: [Linear](./user/linear.md#approve-from-another-device), [Slack](./user/slack.md#approve-from-another-device), and [Notion](./user/notion.md#approve-from-another-device).

## Slack messages and threads

**Settings > Integrations > Slack** connects a Slack account to the environment with OAuth (PKCE,
read-only user scopes, no client secret). There is no built-in Slack app: Slack limits apps that
are distributed without Marketplace approval to one `conversations.replies` call a minute, 15
messages each. Each workspace makes its own app from a manifest the settings section copies
(`slackAppManifest` in `packages/contracts/src/slack.ts`), and the user enters its client ID. The
server keeps that client ID across disconnects, and `T3CODE_SLACK_CLIENT_ID` can supply one. The
redirect is `http://localhost:47832/callback`, since Slack only treats `localhost` as a desktop
redirect by default, with the same paste-back path as Linear for remote browsers. A registered
HTTPS callback set through `T3CODE_SLACK_REDIRECT_URI` receives approval on the environment directly.

A message or its whole thread attaches as a `slack-thread` context chip: from a pasted or typed
permalink (a channel link, or an `app.slack.com` channel, thread, or huddle view, attaches the
channel's newest top-level messages through `conversations.history`), the attach menu's picker (Slack search syntax, right-click for the message alone), a
`#` menu tab shown once Slack is connected, the command palette, and the mobile attach menu. The
server renders the thread to capped markdown when it is attached. That markdown always keeps the
first message and the linked one, fills the rest newest first, and resolves user and user group
mentions to names (groups through `usergroups.list`, which needs `usergroups:read`).
Slack mrkdwn is translated first (`*bold*` to bold, `~strike~` to strikethrough, ` ` ``` anywhere
in a line to a code block, `•` items to lists), so the hover card and the prompt show the same
formatting Slack does. The hover card also draws Slack's spacing, red inline code, and tinted
mentions; each message lists its mentions, since `@Ben Lobo` alone does not say where a name ends.
The snapshot is inlined into the prompt for every provider. The snapshot also carries the messages
that markdown kept, with each author's avatar, so the web and desktop hover card
([`ChatThreadDetails`](../apps/web/src/components/ChatThreadDetails.tsx)) draws the thread the way
Slack does: avatars, a reply count under the parent, gaps where messages were left out, and the
linked message highlighted. Chips captured before this show their markdown instead.

Canvas (`/docs/`), list (`/lists/`), file (`/files/`, `files.slack.com`), and profile (`/team/`)
links attach as a `slack-resource` chip through `slack.getResource`
([`SlackApi`](../apps/server/src/slack/SlackApi.ts)): canvases through `canvases.getContent`,
lists as a markdown table (column names come only from `slackLists.items.info`, so the first row
is read twice), text files downloaded up to 256 KB, and profiles from `users.info`. A file link
that names a canvas or list reads as one. A file link to an image the providers accept is fetched
first through `slack.getFileImage` and becomes an ordinary image attachment instead of a chip. These need `files:read`, `canvases:read`, and
`lists:read`; Slack refuses sign-in when the app lacks a requested scope, so older apps must add
them before reconnecting.

A thread's chat-tab group can also be linked to one Slack thread, from the thread menu, the web
command palette, or the mobile tab menu, which open the same picker in link mode. Picking a reply links its whole thread.
Before anything is typed, the picker shows the account's own recent threads and its most-used
channels and DM partners as one-tap search scopes, from one `from:me` search
(`slack.suggestions`, [`suggestionsFromOwnPosts`](../apps/server/src/slack/SlackApi.ts)). Scopes
search by id (`in:<#C…>`, `from:<@U…>`), since display names don't work as Slack search terms.
The link lives in the fork-owned `fork_slack_thread_links` table, keyed by tab group, and streams
over `slack.subscribeThreadLinks`. Slack threads have no status, so the channel, author, and the
picked message's first line are copied when linked. The web thread details panel's Links row shows the
message and channel and offers open, change, and unlink; mobile shows a chip beside the tab switcher. Linking and
unlinking are client-guarded RPCs that need the orchestration-operate grant. Unlinking stays
available with the integration turned off.

An off-by-default mention trigger in the same setting polls once a minute for explicit @mentions
of the connected account in selected channels, optionally including direct messages and requiring
a keyword. It starts threads in a selected project's root workspace with configured instructions,
a provider/model override or project defaults, the project's permission mode, and the same Slack
snapshot and link. Web and desktop configure it; all clients can use the resulting threads. It
requires both settings-write and orchestration-operate permissions. Older mentions are baselined
on enable or account change, processed mentions persist across restarts, and retried launches use
a stable command id. Polls read the latest 50 search results; Slack's visibility, indexing and rate
limits apply. Disabling the trigger or integration stops new launches. Code:
[`SlackMentionTrigger.ts`](../apps/server/src/slack/SlackMentionTrigger.ts).

A bare Slack message link left in any rendered message on web or desktop (an agent's reply, a
paste-as-text, a message sent from mobile) shows `#channel · Author` once `slack.getLinkPreview`
reads it, and hovering any Slack message link shows the card a Slack chip shows (see
[Links in messages preview like chips](#links-in-messages-preview-like-chips)). It shows its URL
while Slack is off, disconnected, or the read fails. The server keeps each preview as a file under the caches directory
(`slack-link-previews`), so a link is read from Slack once; it holds no reply count, since that
would go stale. Mobile shows the URL.

Turning off **Enable Slack integration** in that setting keeps pasted Slack links as links without
setup prompts and hides Slack attachment actions on web, desktop, and mobile for the environment.
The connected account and existing attachments are kept, so turning it back on needs no new login.

Code: `apps/server/src/slack/`, `packages/contracts/src/slack.ts`, `SlackThreadContextRecord` in
`packages/contracts/src/composerContext.ts`, `packages/client-runtime/src/state/slack.ts`,
`apps/web/src/components/settings/SlackSettings.tsx`,
`apps/web/src/components/chat/SlackMessagePicker.tsx`,
`apps/web/src/components/chat/SlackThreadLink.tsx`,
`apps/web/src/components/chat/useComposerSlackItems.ts`,
`apps/mobile/src/components/SlackMessagePickerSheet.tsx`, and
`apps/mobile/src/features/threads/ThreadSlackNotionLinks.tsx`. User guide: [slack.md](./user/slack.md).

## Discord messages and threads

**Settings > Integrations > Discord** connects the environment to a Discord bot the user creates.
Discord's user OAuth scopes cannot read messages, so there is no sign-in flow: the user pastes the
bot token, the server checks it against `/users/@me` and `/oauth2/applications/@me`, and keeps it
in the server secret store. The settings section links the bot's invite URL
(`discordBotInviteUrl` in `packages/contracts/src/discord.ts`), which asks only for View Channels
and Read Message History. The bot needs the Message Content intent to read content and search.
Discord sends no REST signal when a bot joins a server, so the settings list of the bot's servers
(`discord.listServers`) re-reads on window focus; **Remove** calls `discord.leaveServer`, a
client-guarded RPC that needs orchestration-operate.

Discord mirrors the Slack integration's entry points with a `discord-thread` context chip: pasted
or typed message links, the attach menu picker, a `#` menu tab, the command palette, the mobile
attach menu, MCP `contextLinks`, bare-link previews in rendered messages
(`discord.getLinkPreview`, cached under `discord-link-previews`), and a tab-group thread link in
the fork-owned `fork_discord_thread_links` table, streamed over `discord.subscribeThreadLinks`.
The web thread details panel's Links row shows the linked message and its channel, and offers open,
change, and unlink.
Search uses Discord's guild message search in every server the bot is in; a server still being
indexed is skipped. A message in or starting a Discord thread snapshots the thread (up to the newest
200 messages plus the starter message, which lives in the parent channel for threads started from
a message); a reply in a channel snapshots the message it answers. Rendering, including the
messages and avatars the hover card draws, is shared with Slack through
[`chatThreadMarkdown.ts`](../apps/server/src/chatThreadMarkdown.ts).

The opt-in mention trigger (`discordMentionTrigger`) polls guild search once a minute with
`mentions=<bot or chosen user>` and `min_id` from when it was enabled, filters by channel or
parent channel and keyword, and launches like Slack's trigger with a command id derived from the
message id. Changing it needs settings-write and orchestration-operate. Code:
[`DiscordMentionTrigger.ts`](../apps/server/src/discord/DiscordMentionTrigger.ts).

Code: `apps/server/src/discord/`, `packages/contracts/src/discord.ts`, `DiscordThreadContextRecord`
in `packages/contracts/src/composerContext.ts`, `packages/client-runtime/src/state/discord.ts`,
`apps/web/src/components/settings/DiscordSettings.tsx`,
`apps/web/src/components/chat/DiscordMessagePicker.tsx`,
`apps/web/src/components/chat/DiscordThreadLink.tsx`,
`apps/mobile/src/components/DiscordMessagePickerSheet.tsx`, and
`apps/mobile/src/features/threads/ThreadSlackNotionLinks.tsx`. User guide:
[discord.md](./user/discord.md).

## GitHub issue attachments and tab-group links

Upstream provides the cross-tracker Issues page and thread issue links. The fork additionally keeps
composer snapshots and issue links shared by a thread's chat-tab group, described here.

GitHub issues attach to messages as a `github-issue` context chip, the same way Linear issues do:
from the composer's attach menu, the `#` menu's **GitHub issues** tab, the web command palette, and
the mobile attach menu. They are offered for projects whose remote is on GitHub and read with the
environment's `gh` CLI, listing the repository the
project or worktree is checked out from; a number, `#123`, or issue URL is looked up directly. The
server renders the issue to capped markdown when it is attached: the description, then comments
newest first, dropping hidden (minimized), empty, "+1", and reaction-only comments and marking the
issue author's and maintainers' comments. That snapshot is inlined into the prompt for every
provider.

Starting a thread from a GitHub issue links it to the thread's chat-tab group, in the fork-owned
`fork_github_issue_thread_links` table, streamed over `githubIssues.subscribeThreadLinks`. A group
can hold one GitHub link beside its Linear link. The web thread details panel's Links section and the
mobile tab switcher show `#123` with its live open or closed state, and offer open, change, and unlink. An existing
thread links or changes its issue from the thread menu (web sidebar and chat header), the web
command palette (which also unlinks), or the mobile tab menu and **Link issue** pill, through the
same picker in link mode, listing issues from the thread's own checkout. Pickers mark a linked
issue **In use**; the web attach picker's hover preview lists those threads and opens one on click.
Agents link and unlink it with `link_github_issue` / `unlink_github_issue`, beside the Linear tools
in [`toolkits/issueLinks/`](../apps/server/src/mcp/toolkits/issueLinks/).

Code: `apps/server/src/githubIssues/`, `packages/contracts/src/githubIssues.ts`,
`GitHubIssueContextRecord` in `packages/contracts/src/composerContext.ts`,
`packages/client-runtime/src/state/githubIssues.ts`,
`apps/web/src/components/chat/GitHubIssuePicker.tsx`,
`apps/web/src/components/chat/GitHubIssueThreadLink.tsx`,
`apps/mobile/src/components/GitHubIssuePickerSheet.tsx`, and
`apps/mobile/src/features/threads/ThreadGitHubIssueLink.tsx`. User guide:
[source-control.md](./user/source-control.md#attach-a-github-issue).

## Start a thread from a pull request, branch, issue, or automation

On web and desktop, a new thread's composer has a **⋯** button in its top-right corner. It opens a
picker with PRs, Branches, Issues, Linear, and Automations tabs. The same picker opens from the command palette and from
`chat.startFrom` (`mod+alt+o`); both of those start a new thread first. The PRs tab filters and
sorts with the pull requests page's filter menu, the Issues tab lists the project's GitHub issues
by state, and the Linear tab uses the Linear attach picker's filter bar, whose view it shares.

- A pull request is checked out in a new worktree, or the worktree it is already checked out in,
  and the draft is pointed there. Upstream's checkout dialog, with its Local and Worktree choice,
  is skipped. A branch already checked out in the project's own checkout is refused.
- A branch is worked on where it is already checked out. Any other branch becomes the base of a new
  worktree.
- A GitHub or Linear issue is attached as a context chip and linked to the new thread (see
  [GitHub issues](#github-issue-attachments-and-tab-group-links) and [Linear integration](#linear-integration)).
- A scheduled task in the project runs as **Run now** does, with its saved project, model,
  workspace, and runtime, and the thread it ran in opens. The run-now result carries that
  `threadId`. Tasks are ordered most recently run (or edited) first, webhook tasks last and
  unpickable. `mod+Enter` opens the task's edit form in **Settings → Scheduled tasks**. A pinned
  **New automation from draft** row opens the new-task form prefilled with the composer's text,
  project, model, runtime, and workspace (a new worktree keeps its base branch, a checked-out
  worktree becomes a specific checkout); context chips become their labels and the form notes
  anything left out.

A pull request or branch that a live thread is already on, or an issue linked to a live thread,
is marked **In use**. Picking it asks whether to open that thread or start a second one. The
default branch never counts as in use. Hovering a row previews it: a pull request's description,
a branch's full name and where it would run (both listing threads already on it), the issue
snapshot an attached chip would carry, or a task's prompt, schedule, model, workspace, and last
run.

On mobile, a new thread's **⋯** button offers **Pull request**, **Linear issue**,
**GitHub issue**, and **Automation**, with the same
checkout, linking, **In use**, run-now, and new-from-draft rules; an automation's pencil button
edits it, and the existing branch picker covers branches. The pull
request's worktree is checked out before the thread exists, so mobile does not run the project's
setup script in it. The issue is linked once the draft sends.

Code: `apps/web/src/components/chat/StartFromPicker.tsx`, `StartFromPicker.logic.ts` and
`StartFromPreviews.tsx`, `packages/client-runtime/src/scheduledTaskPicker.ts`,
`apps/mobile/src/features/threads/StartFromPullRequestSheet.tsx` and
`StartFromAutomationSheet.tsx`, the
`startFrom` targets in `apps/mobile/src/components/LinearIssuePickerSheet.tsx` and
`GitHubIssuePickerSheet.tsx`, the button
in `apps/web/src/components/chat/ComposerStartFromButton.tsx`, and `chat.startFrom` in `packages/contracts/src/keybindings.ts`. User guide:
[source-control.md](./user/source-control.md#start-a-thread-from-a-pull-request-branch-or-issue).

## Open a GitHub pull request URL with the app scheme

Replacing `https://` with `t3code://` in a GitHub pull request URL
(`t3code://github.com/owner/name/pull/123`) opens it in the desktop or mobile app as the
upstream `pr` prompt link: the thread linked to that pull request, or a draft on its branch in a
new worktree. Trailing pages such as `/files` and anchors are ignored, and a `prompt` parameter
carries over.

Code: `githubPullRequestAppPath` in `packages/shared/src/promptLinks.ts`, and `appLinking` in
`apps/mobile/src/App.tsx`. User guide: [prompt-links.md](./user/prompt-links.md#open-a-link).

## Pull request filters count by the other filters

Upstream's pull request filters list the authors and labels of whatever is loaded, already narrowed
by every filter, so picking a label shrinks the label list itself. In the fork, every pull request
filter menu (the pull requests page, the start-from picker's PRs tab, the link and attach pickers,
and the mobile list) lists each choice with how many loaded pull requests it would show under the
_other_ applied filters and the search. A menu never narrows itself, and a picked value the other
filters exclude stays listed at 0 so it can be unpicked. State, involvement, draft, and review are
counted too; project, host, server, and checks are not, because the host narrows those itself.

The counts come from one broad page per server, read with the same project and search but none of
the menu's filters (on web, only while the menu is open), plus the rows the list has already read.
They cover those loaded rows, not the whole host, and the web menu says how many that is. On web
and desktop, label rows offer **Only**, and the applied filters show as removable pills below the
controls. Code: `collectPullRequestListFacets` in
[`pullRequestList.logic.ts`](../apps/web/src/components/pullRequest/pullRequestList.logic.ts),
`pullRequestListFacets` in
[mobile `pullRequestList.ts`](../apps/mobile/src/features/pull-requests/pullRequestList.ts), both
on [`filterFacets`](../packages/shared/src/filterFacets.ts).

## Link pull requests from a picker

**Link pull request**, from the linked pull requests panel or the command palette, opens a
multi-select picker instead of a URL field. It lists the project's pull requests with the start-from
picker's filters, puts the thread's branch first, and pins the thread's current links at the top
with their boxes checked. Pasting a URL or `#123` adds that pull request as a row. Nothing changes
until **Link** (or ⌘/Ctrl+Enter) applies every check and uncheck at once. An environment that holds
a single link keeps one row checked. See
[`LinkPullRequestDialog.tsx`](../apps/web/src/components/pullRequest/LinkPullRequestDialog.tsx) and
[Linked pull requests](user/source-control.md#linked-pull-requests).

## Watch a pull request

Upstream's pull request watch (`watch_pull_request`, or the row menu) wakes the agent with news.
The fork adds to it:

- The wake tells the agent what to do about failing checks, a merge conflict, and requested
  changes (fix and push, rebase, address the review), with how to inspect the pull request.
  A "changes requested" review decision is news of its own, raised once until it clears.
- With Devin Review connected, a Devin review that ends (completed, errored, cancelled or
  skipped) is news, since Devin can finish without posting to GitHub. Each pass reads Devin's
  cached status, and a change forces a pull request read even when GitHub's fingerprint has not
  moved. The first status read is recorded without a wake.
- Wakes that ask for a fix spend a budget of 3 follow-ups, alongside upstream's limit on
  comment-only wakes. When a fourth is needed the watch pauses instead. More failures on a commit
  whose failure notice is still queued update that notice and spend nothing extra.
- **Pause watching** and **Resume watching** sit beside **Stop watching**. A paused watch reads
  nothing; resuming restores the budget and reports what changed meanwhile.
- Settled threads stay watched, and a wake brings the thread back; upstream ends a watch when its
  thread settles. Archiving the thread or pressing Stop still ends it.
- Each watched row on web shows a status line ("Waiting for checks", "Checks failed", "Changes
  requested", ...) and the follow-ups used. Mobile's Git overview shows "Watching" or "Watch paused".
- On web, the `#123` in a watch's timeline notification ("#123: checks passed") opens the pull
  request and previews it on hover, like a pull request chip. The notification carries the URL
  (`pullRequestUrl` on its `monitor` source); older ones find it among the thread's links.

The state rides on upstream's `ThreadPullRequestWatch` (`changesRequested`, `followUps`, `paused`,
`devinReview`)
and `thread.pull-request.watch` takes `paused`, behind the `threadPullRequestWatchPause` capability.
Watches from the fork's old `fork_pull_request_watches` table move onto their links at startup,
without their follow-up counts. Code:
[`pullRequestWatch.ts`](../apps/server/src/orchestration-v2/pullRequestWatch.ts),
[`PullRequestWatchReactor.ts`](../apps/server/src/orchestration-v2/PullRequestWatchReactor.ts),
[`pullRequestWatch.ts`](../packages/shared/src/pullRequestWatch.ts) (status line), and
[`ThreadPullRequestsPanel.tsx`](../apps/web/src/components/pullRequest/ThreadPullRequestsPanel.tsx).
See [the user guide](user/source-control.md#watch-a-pull-request).

## Watch a linked item

Upstream only watches pull requests. The fork also wakes a thread's agent when one of its tab
group's links changes: a Slack or Discord thread (new or edited messages, by author and text), a
Linear issue (status, assignee, priority, title, or content) or GitHub issue (state, assignees,
labels, title, or content), or a Notion page or Granola note (its content). Agents call
`watch_thread_link` / `unwatch_thread_link`; users choose **Watch for changes** or **Stop
watching** from the link's menu on web and mobile, where an eye marks a watched link.
`list_thread_links` returns the thread's watches. Agents can also link and unlink any of these
kinds by URL with `link_thread_link` / `unlink_thread_link`; before, only Linear and GitHub issues
had MCP link tools.

The server reads each watched link on a schedule (Slack and Discord every minute, Linear and GitHub
every two, Notion and Granola every five) through the integration's own connection, and wakes the
thread only when something changed. Changes are held while the thread is running and arrive as
one wake when it finishes. A watch ends when its link is unlinked or replaced, the thread archives,
an issue closes, after 20 wakes, or after 8 failed reads in a row; the last three tell the agent.
A turned-off integration is not read and keeps its watches. On web, the item's name in a wake's
timeline notification ("Slack thread Plan: 1 new message") opens it and previews it on hover, like
its chip. The notification carries the URL (`linkUrl` on its `monitor` source).

Watches live in the fork's `fork_thread_link_watches` table rather than the projection, keyed by
thread and kind with the baseline the thread was last told, and stream to clients over
`threadLinkWatches.subscribe`. Unlike a pull request watch, a link watch does not show the thread as
waiting in the sidebar. The wake is the internal `thread.link-watch.wake` command, which refuses
archived and subagent threads. Code:
[`ThreadLinkWatches.ts`](../apps/server/src/threadLinkWatch/ThreadLinkWatches.ts),
[`ThreadLinkWatchReactor.ts`](../apps/server/src/threadLinkWatch/ThreadLinkWatchReactor.ts),
[`linkWatchSnapshot.ts`](../apps/server/src/threadLinkWatch/linkWatchSnapshot.ts), and
[`ThreadLinkRow.tsx`](../apps/web/src/components/chat/ThreadLinkRow.tsx). See the user guides for
[Slack](user/slack.md#wake-the-agent-when-it-changes),
[Discord](user/discord.md#wake-the-agent-when-it-changes),
[Linear](user/linear.md#wake-the-agent-when-it-changes),
[GitHub issues](user/source-control.md#attach-a-github-issue),
[Notion](user/notion.md#wake-the-agent-when-it-changes), and
[Granola](user/granola.md#wake-the-agent-when-it-changes).

## Create a thread before writing its first message

On web and desktop, a new thread's empty composer shows **Create worktree** (or **Create thread**
in Local mode) in place of the send arrow; Enter does the same. It launches the thread without a
message: the thread opens right away with an empty composer and the setup card while the worktree
is checked out and the setup script runs, and no turn starts. Sending waits until that setup is
done, and the server also holds a first message that arrives earlier, from any client. The first
real message starts the turn, names the thread, and renames the temporary `t3/<id>` branch.
Chat tabs already share a workspace, so they never offer it. A selection of several models, or a
server without the `deferredBootstrapTurn` capability, keeps the plain send arrow. Mobile does not
offer it.

Code: `bootstrap.deferTurn` in `packages/client-runtime/src/operations/commands.ts`;
`prepareMessageWorkspace` and `nameTemporaryBranch` in
`apps/server/src/orchestration-v2/ThreadLaunchService.ts`, called from `dispatchCommand` in
`apps/server/src/orchestration-v2/ThreadMessageIntake.ts`; `createThreadWithoutMessage` in
`apps/web/src/components/chat/useComposerSend.ts` and the pill in `ComposerPrimaryActions.tsx`. User guide:
[thread-sidebar.md](./user/thread-sidebar.md#start-a-thread).

## Export a transcript

On web and desktop, **Export transcript…** in a thread's menu (sidebar row, sidebar tab row, chat
header) or the command palette opens a dialog that previews the thread as Markdown. A thread with
several chat tabs gets a tab picker, starting on the tab it was opened from. **Concise** keeps
the prompts and replies; **Full** adds the work log (tool calls, commands, file edits) and proposed
plans in the order the thread's timeline shows them. Reasoning is always left out. **Header** adds front matter with the project,
branch, provider, model, and dates. **Save…** writes a `.md` file on the device running the client:
the native save dialog on desktop, the browser's save picker in Chromium, and a download elsewhere.
**Copy** puts the same Markdown on the clipboard. The dialog loads the whole thread projection over
HTTP (`loadFullThreadSnapshot`), so it works for threads that are not open. Mobile does not offer
it.

Code: [`threadTranscript.ts`](../apps/web/src/lib/threadTranscript.ts),
[`TranscriptExportDialog.tsx`](../apps/web/src/components/TranscriptExportDialog.tsx), and
`saveTextFile` in [`window.ts`](../apps/desktop/src/ipc/methods/window.ts). User guide:
[thread-sidebar.md](./user/thread-sidebar.md#export-a-transcript).

## Move thread history between machines

`t3 history export` writes every thread, or chosen projects or threads, to a folder, and
`t3 history import` merges that folder into a running server. It is lossless for threads: messages,
tool activity, plans, attachments, tabs, groups and drafts keep their ids. Import also reads a copy
of a `userdata` folder. A thread imported before gets what the source added since, in one transaction,
unless it was carried on or is running here, or was never imported; those are listed with the reason
(`catchUp.ts`). Threads already present also take the source's newer sidebar group and settled state,
and thread groups their settings, unless those were changed here since the last import; `--overwrite`
replaces them anyway (`organizationSync.ts`). Projects are matched by repository and then by folder, and scheduled tasks arrive switched off. `--map-home OLD=NEW` moves project,
worktree and checkpoint folders to another home folder and leaves chat text alone. Sign-ins,
secrets, other settings, live provider sessions, Home Screen widgets and checkpoint snapshots stay
behind.
**Settings → Maintenance → Thread history**
does the same on web and desktop with a preview and progress, and agents have `t3_history_export`,
`t3_history_import` and `t3_history_status`. All of them need the environment maintenance scope.
With thread backups on, export and import on web and desktop also take the storage device in place of a folder.
Mobile does not offer it, because it cannot reach the folders on the server's disk.

Every table that holds thread data must be classified in
[`tables.ts`](../apps/server/src/historyTransfer/tables.ts), and a test fails when an upstream sync
adds one that is not. A single thread can also [move with its history](#a-thread-that-moves-to-another-machine-stays-the-same-thread).

A result you read or settled after it came in does not notify, so catching threads up is quiet
([`ThreadNotificationCoordinator.logic.ts`](../apps/web/src/components/ThreadNotificationCoordinator.logic.ts)).

Code: [`historyTransfer/`](../apps/server/src/historyTransfer),
[`history.ts`](../apps/server/src/cli/history.ts), and
[`HistoryTransferSettings.tsx`](../apps/web/src/components/settings/HistoryTransferSettings.tsx).
User guide: [thread-migration.md](./user/thread-migration.md#move-threads-to-another-machine).

## Thread locations and backups

Upstream keeps a thread on one machine and can hand it to another. Here a thread has a **location**,
which can also be a storage device. The location takes the machine's place wherever a thread names
one, and **Move to location…** replaces **Continue on another machine** with one list of machines and
the device. A thread moved to the device settles and frees its rows here: its messages stay readable,
what the agent did between them moves, and one button brings it back to this or another machine. The
device never runs agents, so it is not offered where agents start work, and not in the sidebar's
**Machines** filter.

**Settings → Maintenance → Thread backups** keeps an encrypted backup of every thread on the device,
once a day and on request, with earlier versions, restore, and a warning after three days without one.
Each machine backs up to one device at a time, and **Change…** picks another. What is on the old one
stays, and threads that live there can still be moved back. A thread's **Backup behavior** follows
settings, or is always or never on. One recovery code opens the backups of all your machines;
full-access links pass it on with the device, and a new Mac needs only the device and the code. Each
thread is listed once, whichever machine saved it. Restore and catch-up go through history import, so
its rules on threads carried on here apply.

What a change here has to keep:

- **Only the device's own login is trusted to store, not to read.** Contents, titles and machine names
  are encrypted ([`sealedFile.ts`](../apps/server/src/threadBackups/sealedFile.ts)), and file names are
  keyed hashes.
- **A manifest is written last and replaced whole**, so a backup that is cut off leaves the previous
  one, and each machine writes only its own folder. Nothing outside `thread-backups/` is touched.
- **A thread's rows leave this machine only once its saved copy has been read back.**
- **The latest move wins** when two machines hold equal copies: `storedOn.at` and `movedHereAt`.

- **What loses data or trusts a new host is the user's to confirm.** An agent's call waits for T3 Code's
  own approval card in its thread ([`UserConfirmations.ts`](../apps/server/src/mcp/UserConfirmations.ts)),
  and a linked machine acts only on exactly what was approved.
- **Deleting backups warns about the only copy.** The approval card and Settings name threads that have
  no other copy in sight, and leave it to the user. What goes is exactly what was shown.
- **Agents pass recovery codes and device passwords only as a `secretRef`**
  ([`userSecrets.ts`](../apps/server/src/mcp/userSecrets.ts)). The machine where it was typed reads it
  and sends it over the link itself. No tool returns a code, and one is never saved to a file for
  an agent's commands, even when the agent asked for a file.

Agents and the command line (`t3 backup`, `t3 storage-devices`) can do what Settings does with backups
and storage devices, set a thread's **Backup behavior**, and move threads to the device and back,
here and on machines linked with full access. Showing the recovery code stays in Settings. On
mobile you can back up, see the status, set a thread's behavior, and move threads;
turning backups on, the recovery code, and restoring need web or desktop.

**Agents know storage devices by name and work with the files there.** `t3_environment_links` stays
upstream's and lists machines only. Its `notListed` text, the one line changed there, points to the
fork's `t3_storage_devices_read`. The `t3_storage_files_*` tools list, search, copy, move and delete
with T3 Code's own login ([`StorageFiles.ts`](../apps/server/src/storageDevices/StorageFiles.ts)), so
agents need no SSH setup or mounted drive. A copy lands whole or not at all, deleting waits for the
user's approval card, and T3 Code's own files and `.ssh` there are refused.

Code: [`threadBackups/`](../apps/server/src/threadBackups),
[`storageDevices/`](../apps/server/src/storageDevices), and
[`threadBackups.ts`](../packages/client-runtime/src/state/threadBackups.ts). User guide:
[thread-backups.md](./user/thread-backups.md).

## A thread that moves to another machine stays the same thread

Upstream continues a moved thread as a new one (`thread:import:…`) that starts with its messages, within
a size limit. Here it keeps its id and arrives with its full history, subagents and side chats. All its
[chat tabs](#chat-tabs) come with it, and moving it back reopens the original. A copy that is already there is brought up to date; one that was
carried on separately stops the move before anything changes on either side.

This needs a full-access link and the `wholeThreadMove` capability, which says the newest database
version the other machine reads. Anything else gets upstream's move, unchanged. So does a captain, because
the threads it runs count as its subagents and would be taken along, and a thread that a captain on another
machine took over, because that captain only knows this copy. Lists then also leave
out an older copy of the moved thread, which upstream would show beside it.

What a change here has to keep:

- **A limited link never names a thread to write to.** It gets upstream's move: the trimmed messages,
  a new id and a fenced thread ([`WholeThreadLanding.ts`](../apps/server/src/peer/handoff/WholeThreadLanding.ts)).
- **Everything lands in one transaction, or nothing does**, with a row that names the move. A repeated
  call finds that row, so a lost reply never lands a thread twice.
- **`thread_not_found` means it did not land.** Only then does the thread go on where it was. After any
  other failure it stays closed there until it knows, so there are never two live copies.
- **The thread moves as a whole or not at all.** Every tab lands in the same transaction. The tab the
  user started from runs the move: it departs first and ends last, and the others name it in
  `handoff.movedWith`, so a restart always finds the one to finish with. No tab opens while it moves.
- **Nothing starts on the machine the thread left.** That includes what runs without a user: link
  watches, usage-limit resumes and rewinds all go through `refuseMovedThread` in
  [`Orchestrator.ts`](../apps/server/src/orchestration-v2/Orchestrator.ts).
- **Only the moved thread reopens the one that left**, straight back or by way of other machines. An
  imported copy elsewhere would reopen a thread that is live on another machine. `movedHereAt` tells
  them apart: a move sets it, and imports and forks drop it.
- **Each upload of the history asks again whether the link has full access.**
- **The packed history holds the thread, not the machine**: no scheduled tasks, project scripts, guest
  links, drafts of the threads it was forked from, or other threads the export had to bring.
- **A side chat or subagent of a thread that moved takes no messages here**
  ([`movedWithParent.ts`](../apps/server/src/orchestration-v2/movedWithParent.ts)).

Code: [`WholeThreadMove.ts`](../apps/server/src/peer/handoff/WholeThreadMove.ts) sends,
`WholeThreadLanding.ts` receives, and [`landMove.ts`](../apps/server/src/historyTransfer/landMove.ts)
decides what happens to a copy that is there. User guide:
[remote-access.md](./user/remote-access.md#what-moves-with-a-thread).

## Copied threads show once

Moving thread history leaves the same thread id on two machines, and upstream lists both. Here the
web, desktop and mobile lists, search, the command palette, unread and filter counts show one row,
for the copy with the newest activity. A running copy, one waiting on you, or the open one takes the
row first, so work is never behind the other copy; when only a switched-off machine's copy claims the
row that way, the newest copy is listed beside it. Counts in the **Machines** filter still count every
copy, and a filter that leaves out the chosen copy's machine shows the other one. On web and desktop a
`+` on the row's location icon lists every location on hover and opens the copy you pick; mobile names
the other machine there. Settle, archive and delete name the machine they act on. It is display only:
nothing is written to either copy, and the shown copy's own pin, group, settled, snoozed and hidden
state applies. Notifications still come from each machine.

The client can only match threads it has loaded, so an older settled copy that is still unloaded is
not labelled.

Code: [`threadCopies.ts`](../packages/client-runtime/src/state/threadCopies.ts). User guide:
[thread-sidebar.md](./user/thread-sidebar.md#threads-copied-to-another-machine).

## Import a CLI conversation

Upstream imports recent Claude Code, Codex, Pi, and ACP native history in bulk from the Welcome page. The
fork adds a picker on web and desktop: **Import conversation…** in the command palette, which
lists every project, and in the legacy sidebar's project menu, which starts on that project. Its
**Filters** menu narrows the list to one project or one source. Search matches conversation titles,
prompts, and full or partial Claude Code and Codex conversation IDs. `agentSessions.list`
returns the project's conversations from the last 30 days (newest 50, with first prompt, message
count, and dates, and `truncated` when there are more). Each is marked with the thread already
holding it, so the picker opens that thread instead: an earlier import, found by upstream's
`import:<instance>:<session>` thread id, or any unarchived thread whose active provider thread
resumes that session, including threads T3 started itself. `agentSessions.import` takes an
optional `session` to import just one through upstream's importer, from a fresh scan, and returns
its thread in `threadIds`. The thread binds to the original session exactly like the Welcome page's
import, so the next turn resumes it. Upstream matches a conversation only to the project whose
root is its exact working directory; the fork gives one started in a subfolder to the nearest
project at or above it, for both the picker and the Welcome page's bulk import. The server advertises
the picker with the
`agentSessionPicker` capability. Cursor, Grok, OpenCode, Antigravity, Devin, and mobile have no
import.

Code: `listProjectAgentSessions` in
[`AgentSessionImporter.ts`](../apps/server/src/project/AgentSessionImporter.ts), the
`recentThreads` options in [`AgentSessionScanner.ts`](../apps/server/src/project/AgentSessionScanner.ts),
and [`ImportConversationDialog.tsx`](../apps/web/src/components/ImportConversationDialog.tsx).
User guide: [thread-sidebar.md](./user/thread-sidebar.md#import-a-cli-conversation).

## Import a Conductor workspace

The import picker also lists the project's active Conductor (`conductor.build`) workspaces: those
whose Conductor repository has the project's root or `origin` remote, whose worktree still exists,
and that have at least one sent prompt. Importing one turns each open tab into a thread on the
workspace's branch and worktree, grouped as [chat tabs](#chat-tabs), with the workspace's pin on
the first tab. The threads land active, as if un-settled, because the workspace is still in use.
History comes from Conductor's own database, read-only, so it matches what Conductor showed:
prompts and reply text, without tool activity. Images and files sent with a prompt are copied into
T3's attachment store from the workspace's `.context/attachments`; Conductor deletes some of those,
so a missing one is named in the message instead. Diff comments sent to the agent appear in their
prompt as quoted review comments. Claude Code and Codex tabs bind to their agent session and resume
it. Conductor keeps Cursor sessions in a private store, so a Cursor tab's history is handed to its
next turn instead. Thread ids are `conductor:<session>`, so the picker opens an earlier import.
Only macOS hosts have the database; mobile has no import.

**Import all Conductor** imports every listed active workspace. **Include archived** also imports
workspaces Conductor has archived (`workspaces.state = 'archived'`), even when the worktree
directory is gone. Those threads are settled at the workspace's last update, and they are not
pinned. The picker list itself stays limited to active workspaces; archived ids are returned beside
it for the bulk import. Running it again skips tabs that already have a thread, but rewrites their
imported messages where the importer now reads Conductor differently, matched by import message
id. Turns sent in T3 since the import are untouched, and Conductor prompts sent since are not added.

Some workspace state stays where it is. Notes (`.context/notes.md`, `todos.md`) are files in the
worktree the threads run in. Pull request review comments, which make up almost all of Conductor's
diff comments, come from the pull request T3 finds for the branch. Conductor encrypts terminal
scrollback, so terminal history is not imported, and neither are unsent diff comments.

Imported Claude sessions resume on their first turn because the provider thread records
`nativeMetadata.importedNativeId`; Claude rejects a new session under an id that already exists.

Code: [`ConductorImporter.ts`](../apps/server/src/conductor/ConductorImporter.ts),
[`conductorDatabase.ts`](../apps/server/src/conductor/conductorDatabase.ts), `adopt` in
[`ThreadTabs.ts`](../apps/server/src/threadTabs/ThreadTabs.ts), and
[`ImportConversationDialog.tsx`](../apps/web/src/components/ImportConversationDialog.tsx).
User guide: [thread-sidebar.md](./user/thread-sidebar.md#import-a-conductor-workspace).

## Attach repositories as context

The composer's attach menu (and **Attach repository** in the web command palette) picks other
repositories to clone into the workspace's context folder, `.context/` by default, the way the
`ctxclone` shell tool does. The picker lists the GitHub repositories (via `gh repo list`) of an
ordered list of owners, most recently attached first, then by owner order. A name more than one
owner has is labelled with its owner, like `api (acme)`. The server keeps each owner's list in
memory and serves it at once, refetching in the background once it is five minutes old. Typing
`org/` lists another owner, and a pasted
`owner/repo` or clone URL also works. Rows for repositories already cloned into the thread's
workspace show their branch, ahead/behind, and changed-file count.

On web and desktop the composer's `#` menu also has a **Repositories** tab over the same list:
`#name` searches the configured owners and `#owner/name` another one. `#owner/name`, and a
hyphenated name once an owner is configured, open that tab by default instead of pull requests.

Repository and integration chips, along with captured chat-tab summaries, keep their snapshots
when a web or desktop draft is reopened, copied to another composer, or restored from the prompt
stash.

A picked repository becomes a `repository` context chip. When the message sends, the server
clones what is missing before the turn starts. It leaves an existing clone of the same remote
alone (fetching only, so ahead/behind are current) and never overwrites a folder that belongs to
something else. On a new launch this runs as a step of the setup card, before the setup script,
and the outcomes reach the already recorded message as its run is released. Otherwise it runs
before the message is recorded, with a one-step setup card showing progress. Each record's clone
outcome and git status are written back onto the message. The chip shows them, and the agent's prompt includes them, so the
agent knows what is there. A failed clone is a warning and the agent still starts. The server adds
the folder to the repository's `info/exclude` so checkpoints and diffs ignore the clones. The
owners and the folder are server settings in **Settings > Threads**. Mobile's attach menu
has the same picker, without the recently attached ranking.

A project's **Settings > Worktrees** lists the clones in each of its checkouts' context folder, with
their remote and git status, and removes one after a confirmation that names any unpushed commits
or changed files it throws away. The server refuses a name that is not one folder, a folder that is
not a git repository, one that resolves outside the context folder through a symlink, and any
removal while a turn in that checkout is running or waiting on the user. A turn that starts during a
removal, or a removal that meets a clone in progress, waits for the other to finish. Removal needs the source control write grant and
is on web and desktop only; it is not an MCP tool.

Code: `apps/server/src/contextRepositories/ContextRepositories.ts`,
`packages/contracts/src/contextRepositories.ts`, `RepositoryContextRecord` in
`packages/contracts/src/composerContext.ts`,
`apps/server/src/contextRepositories/messageContextRepositories.ts` (called from
`apps/server/src/orchestration-v2/ThreadLaunchService.ts`), the `context` of `prepared-run.release`
in `packages/contracts/src/orchestrationV2.ts` and its message restatement in
`apps/server/src/orchestration-v2/Orchestrator.ts`,
`packages/client-runtime/src/contextRepositories.ts`,
`apps/web/src/components/chat/RepositoryAttachPicker.tsx`,
`apps/web/src/components/settings/ContextRepositoriesSettings.tsx`,
`apps/web/src/components/chat/useComposerRepositoryItems.ts`, and
`apps/mobile/src/components/RepositoryPickerSheet.tsx`. User guide:
[composer.md](./user/composer.md#attach-repositories).

## Pasted and typed links become chips

Pasting a Linear issue, GitHub issue, pull request, GitHub repository root, Slack message, Notion
page, or Granola note link into the web or desktop composer, or typing one followed by whitespace, turns it into the chip its attach picker
makes. A pull request link to one comment (`#issuecomment-…`, `#discussion_r…`, `#r…`) becomes a
chip for that comment instead, anchored to its line with the earlier replies when it is in a review
thread. A link to lines of one file (`#diff-<hash>L4-L14`) becomes a chip for those lines of the
diff. A T3 Code prompt link (`https://app.t3.codes/new?prompt=…`, or a
thread link carrying `?prompt=`) becomes a chip labelled with the start of its prompt; hovering it
shows the decoded prompt, and the agent receives the link with the prompt and any repository or pull
request it names. A github.com release (`/releases/tag/<tag>`), branch or tag (`/tree/<ref>`), or
commit (`/commit/<sha>`) link becomes a chip labelled `repo@<ref>` (`repo@<sha7>` for a commit),
with an icon for its kind; hovering it shows, and the agent receives, the release notes or the
commit message. A file link (`/blob/<ref>/<path>`, optionally `#L6` or `#L6-L9`) becomes a chip
labelled `repo: <file>:<lines>`; the agent receives the linked lines and the whole file at that
ref, read through `gh`. A `/tree/` link to a folder is not a ref and stays a link. The text goes in as
usual, but while its object loads the editor draws each link as a dashed chip labelled from the URL
alone (`owner/repo#162`, `ENG-123`), which sweeps twice and then rests
([`composerLoadingLinks.tsx`](../apps/web/src/components/composerLoadingLinks.tsx)); deleting into
it removes the link. The real chip replaces it once the object loads; sending, saving a draft,
stashing, and rewinding wait for it, and a link pasted before switching threads still converts in the draft it
was pasted into. A link that was tried and could not be read (not connected, not found, a comment
or lines the host did not return), or that took longer than 20 seconds
([`composerObjectLinkChip.ts`](../apps/web/src/components/chat/composerObjectLinkChip.ts)),
becomes a red broken-link chip (an `unread-link` record) whose hover card says why and offers
**Retry** and **Keep as text**; the agent receives the link. A link that was never tried (its
integration turned off, a pull request host no project is checked out from) or that was edited
away meanwhile stays as text. Paste-as-text (`Cmd+Shift+V`)
skips it, and typing never retries a link the draft already converted or tried, so undo and a
deleted chip stick. Mobile does not convert links.

Any other public `http(s)` link that is pasted (not typed) becomes a web page chip labelled with
the page's title. The server reads the page's `<head>` for its title, description, and site name,
following up to five redirects, and refuses private and local addresses, so a `localhost`, LAN,
or tailnet link stays text
([`WebPages.ts`](../apps/server/src/webPage/WebPages.ts)). Hovering the chip shows the title and
description; the agent receives the link with them, not the page. A paste with more than five such
links leaves them as text. Agents attach web pages the same way through `contextLinks` on
`t3_thread_send` and `t3_thread_launch` (at most five per message, and never a
private address); `read_context_link` refuses them, since an agent's own fetch reads more
([`McpContextLinks.ts`](../apps/server/src/mcp/McpContextLinks.ts)).

A bare link of one of those kinds that is still a link when the message renders, in any message on
web, desktop, or mobile, shows its short name instead of the URL: `owner/repo#162` for a pull
request or GitHub issue (with `L4-L14` appended for a link to lines), `ENG-123` for a Linear issue,
`owner/repo` for a repository, `owner/repo@<ref>` for a release, branch, tag, or commit (a
`/tree/` link whose ref has a slash keeps its URL, since it may be a folder), `owner/repo: <file>`
for a file (with `:6-9` appended for linked lines), and
`owner/repo run <id>` or `owner/repo job <id>` for a GitHub Actions run or job. It still opens,
previews, and copies as the full URL. Link text the writer chose is left alone. A bare Slack link
is not one of these: it names the message only when Slack is on and connected (see
[Slack messages and threads](#slack-messages-and-threads)).

Code: `packages/source-control-definitions/src/composerObjectLinks.ts`,
`apps/web/src/components/chat/useResolveComposerObjectLink.ts`, and `convertObjectLinks` in
`apps/web/src/components/chat/useComposerObjectLinks.ts`; GitHub refs are read in
`apps/server/src/githubIssues/gitHubRefs.ts`. User guide:
[composer.md](./user/composer.md#context-in-your-message).

## Markdown links in the composer

On web and desktop, `[text](url)` in the rich text composer is a link, as it is once sent: it shows
only its text, in the link colour, and like bold or italic its Markdown shows again while the cursor
is in it. Typing the closing `)` makes the link, and pasting or restoring a draft parses it.
`Cmd`-click (`Ctrl`-click elsewhere) opens a web or mail link. A file link labelled with its file
name stays a file chip, and a link's URL never becomes an object chip. The agent receives the
Markdown as typed. Mobile's composer is plain text.

Code: `parseInlineMarkdownPieces` in [`richText.ts`](../packages/client-runtime/src/composerEditor/richText.ts)
and `ComposerLinkExtension` in [`richTextDoc.ts`](../packages/client-runtime/src/composerEditor/richTextDoc.ts).
User guide: [composer.md](./user/composer.md#formatting).

## Links in messages preview like chips

On web and desktop, hovering a link in any message (an agent's reply included, whatever its link
text) to something a chip could hold shows the card that chip would show. That covers Linear and
GitHub issues, GitHub releases, branches, tags, commits, files, and Actions runs and jobs, repositories, Notion pages, Granola
notes, Slack and Discord messages, and T3 Code prompt links. The link is read when it is hovered,
through the same read and record a pasted copy of it would become, so an agent's link and your
chip for the same thing look alike. A link whose integration is turned off, or that can't be read,
shows its URL. Rows in the thread details panel's Links section preview the same way
([`ThreadLinkRow.tsx`](../apps/web/src/components/chat/ThreadLinkRow.tsx)). Pull request and
thread links keep their own previews. GitHub writes pull requests through `/issues/` too, so
an issue link, including every `#123` reference, previews as its pull request when it is one and
as the issue otherwise. Mobile has no hover.

The composer, sent-message chips, and these links take each kind's card from the context
preview registry ([`contextPreviewRegistry.tsx`](../apps/web/src/components/contextPreviewRegistry.tsx))
and its icon and label from
[`linkedObjectPresentation.tsx`](../apps/web/src/components/linkedObjectPresentation.tsx). Links
are read by
[`LinkedObjectLinkPreview.tsx`](../apps/web/src/components/chat/LinkedObjectLinkPreview.tsx).

## Numeric pull request references include linked repositories

Typing `#` followed by a pull request number searches the project's repository and repositories
attached to the thread as context or through a linked pull request. Web, desktop, and mobile
fetch the exact number even when it is outside the recent PR list. Suggestions include the
repository name, and identical numbers in different repositories remain separate choices.

Code: [repository scoping and matching](../packages/source-control-definitions/src/composerPullRequestMatches.ts),
[web composer](../apps/web/src/components/chat/useComposerPullRequestItems.ts), and
[mobile composer](../apps/mobile/src/state/queries.ts).

## The `#` menu predicts its tab and remembers inserts

On web and desktop the composer's `#` menu picks its starting tab from the query and your history:
issue identifiers and known Linear team keys open Linear, `owner/name` opens repositories, a query
that matches a recent insert or an already-loaded row opens that row's tab, and an empty `#` opens
the tab you insert from most. Recently inserted references are listed first on their tab and
filter locally. Every tab's first page loads when `#` opens, and while a search settles the
previous results stay visible, narrowed to the new query, instead of the list emptying. Mobile's
`#` pull request list keeps its rows while typing the same way.

Code: `apps/web/src/components/chat/composerReferenceMenu.logic.ts`,
`apps/web/src/components/chat/useComposerReferenceSearch.ts`, and
`apps/web/src/components/chat/composerReferenceRecents.ts`. User guide:
[composer.md](./user/composer.md#context-in-your-message).

## Pick several items from the `#` menu

On web and desktop, `Cmd`-click (`Ctrl`-click on Windows and Linux) a row in the composer's `#` menu
to check it instead of attaching it. While anything is checked, every row shows a checkbox and a
plain click toggles it too. Picks hold across the menu's tabs and searches, so pull requests, issues,
Notion pages, Slack messages, and repositories can go in together. `Enter` or **Attach** inserts
them all where the `#` was, and `Esc` drops the picks. Mobile has no `#` menu.

Code: `attachReferenceItems` in `apps/web/src/components/chat/ChatComposer.tsx` and
`apps/web/src/components/chat/ComposerCommandMenu.tsx`. User guide:
[composer.md](./user/composer.md#context-in-your-message).

## Pasted file paths become chips

Pasting text that is only file paths, one per line, into the web or desktop composer turns each
path into the same file chip the `@` picker makes. Absolute, `~/`, Windows drive, and `./` or
`../` paths count, as does a relative path whose last part has an extension; quoted paths and
shell-escaped spaces work. A paste with any other text in it, such as a sentence or a command that
mentions a path, stays as text, and so does a paste with `Cmd+Shift+V`. Mobile does not convert
paths.

Code: `pastedFilePathsAsComposerFileLinks` in `packages/shared/src/composerTrigger.ts`, called from
`apps/web/src/components/composerInlineTokenPaste.ts`.

## Attachment chips preview on hover

Thread mention chips in the composer and sent messages, and thread links an agent writes in its
reply, show the thread's title, project, model, status, and branch on web and desktop. The card
uses the connected environment's existing thread summary, so hovering does not fetch conversation
history; it previews the latest message only when that summary carries one. Unavailable
references have explicit fallback text. Clicking still opens the referenced thread. Mobile has no
hover.

Code: [`ThreadPreviewHoverCard`](../apps/web/src/components/ThreadHoverCard.tsx), the `thread`
preview in [`contextPreviewRegistry.tsx`](../apps/web/src/components/contextPreviewRegistry.tsx).

On web and desktop, hovering an image attachment chip in the composer or a sent message shows the
image above its name and size. Hovering a text file's chip in the composer previews its opening
contents by type, in the spirit of macOS Quick Look: Markdown renders, CSV and TSV show as a small
table, and other text shows as source highlighted for its language, with a whole minified JSON file
indented. Draft file contents are saved locally in IndexedDB and restored after a reload, including
files whose uploads were interrupted. Restored files can upload again when a server copy expires or
the draft moves to another environment. If local storage is unavailable or full, the draft keeps
its metadata and asks for reattachment when there is no server copy. Only the opening bytes the
draft holds are read. A file whose local contents are unavailable and any file in a sent message
show only their name and size, so hovering never fetches anything. Clicking a chip still opens the
full preview. Mobile has no hover.

Code: the `image` and `file` previews in `apps/web/src/components/contextPreviews.tsx` and
`AttachmentQuickLookPreview` in `apps/web/src/components/files/AttachmentQuickLook.tsx`.
Draft file persistence: `apps/web/src/composerDraftFilePersistence.ts` and
`apps/web/src/composerAttachmentBytes.ts`.

## Context chips preview the same everywhere

On web and desktop, a context chip shows the same hover preview wherever it appears: in the
composer, in a sent message, and, for skills, files, and threads, where the message text names
them. A `$skill` typed into a message, such as a scheduled task's prompt, previews the skill's
description and its instructions link exactly as the composer's skill chip does. Mobile has no
hover.

Code: [`contextPreviewRegistry.tsx`](../apps/web/src/components/contextPreviewRegistry.tsx)
and the preview bodies in [`contextPreviews.tsx`](../apps/web/src/components/contextPreviews.tsx).
Chips and preview bodies for kinds upstream does not have live in
[`integrationContextChips.tsx`](../apps/web/src/components/integrationContextChips.tsx) and
[`integrationContextDetails.tsx`](../apps/web/src/components/integrationContextDetails.tsx).

## Terminal excerpts keep their colors

Adding a terminal selection to chat saves its colors and styles alongside the plain text. Hovering
the chip, in the composer or a sent message, shows the excerpt drawn by the terminal's own renderer,
read-only: the terminal font, theme, and Nerd Font prompt glyphs, with lines kept at their captured
width so wide output scrolls sideways instead of rewrapping. Selecting and copying work as they do in
the terminal drawer. Agents still receive only the plain text, and excerpts added before this change
show plain text. Mobile has no hover preview.

Code: `styledText` on `TerminalContextRecord` in
[composerContext.ts](../packages/contracts/src/composerContext.ts), captured in
[ThreadTerminalDrawer.tsx](../apps/web/src/components/ThreadTerminalDrawer.tsx) and shown by
[TerminalContextPreview.tsx](../apps/web/src/components/chat/TerminalContextPreview.tsx).

## Typed bullets in replies show as lists

Agents drafting Slack messages often type `•` instead of a Markdown bullet. A line that starts with
`•`, `◦`, `▪` or `▫` in an assistant reply shows as a list item, inside quotes too, on web, desktop
and both mobile apps. Find in thread and read aloud follow the list. Code keeps the character, and
copying the message gives the text the agent wrote. Upstream runs the lines together.

Code: [markdownBullets.ts](../packages/shared/src/markdownBullets.ts).

## Citations keep their formatting

Citing assistant text saves the selection as Markdown alongside its plain text, so lists, code
blocks, headings and emphasis survive. Hovering a citation chip, in the composer as well as in a
sent message, previews the formatted quote and any comment. The mobile app shows the formatted
quote too, and the shared provider formatter gives agents the Markdown in place of the plain text.
The plain text still locates the quote in its source, and citations made before this change keep
showing plain text.

Code: `markdown` on `AssistantCitation` in
[assistantCitations.ts](../packages/contracts/src/assistantCitations.ts), captured by
[AssistantSelectionToolbar.tsx](../apps/web/src/components/chat/AssistantSelectionToolbar.tsx) and
shown by [AssistantCitationChip.tsx](../apps/web/src/components/chat/AssistantCitationChip.tsx).

## Cite a stretch of the transcript, tool calls included

Upstream citations quote text inside one assistant response or HTML preview. The fork also quotes a stretch of
the transcript: dragging a selection from one message to another cites everything between,
including user messages and the tool calls and thoughts the drag passes over, with only the
selected part of the first and last response. Text selected inside an expanded thought is quoted
the same way, alone or as either end of a longer selection. Shift-clicking a tool call or thought
picks it instead of expanding it, and grows a text selection to it. While picking,
shift-clicking more items moves the end of the excerpt, scrolling keeps the pick, and a **Cite**
button at the foot of the timeline inserts it. Picked items are tinted because tool rows cannot
hold a text selection.

The chip reads what the excerpt spans, such as "2 messages, 3 tool calls". Agents get the
excerpt as a short transcript, with each tool call's name, label, status and a trimmed detail,
and each thought's text under a "Thinking" heading, plus its segments naming each item's id.
Thoughts are `tool` segments, so clients that predate them still read the citation, and the chip
counts them as tool calls. Going to the source scrolls to the first cited item and tints the
rest. Entries hidden by a collapsed tool group or a folded turn are still quoted. See
[Quote an assistant response](user/composer.md#quote-an-assistant-response).

Code: `segments` on `AssistantCitation` in
[assistantCitations.ts](../packages/contracts/src/assistantCitations.ts), built by
[transcriptCitation.logic.ts](../apps/web/src/components/chat/transcriptCitation.logic.ts) and
captured by [AssistantSelectionToolbar.tsx](../apps/web/src/components/chat/AssistantSelectionToolbar.tsx).

## Send a citation comment straight away, or to another thread

Upstream's comment popover on an assistant-response citation only has **Save**, with Cmd/Ctrl+Enter
as a hidden way to save and send. The fork replaces **Save** with the same split button as the pull
request comment form: **Send** sends that quote and its comment on their own, following the usual
follow-up behaviour when a turn is running, and takes the quote out of the composer while leaving
everything else there untouched. If the send fails, the commented quote stays in the composer.
**Save** keeps it in the composer. When that
behaviour would queue the message, **Send** reads **Add to queue**, as the composer's own button
does. The button shows whichever the reader used last. Enter does what the button shows, and
Cmd/Ctrl+Enter does the other one.

The comment panel also has a destination picker, and its split button then acts on that
destination. The picker lists the environment's threads with their tabs nested under them, drawn
like the sidebar's rows: this thread first, open, then the rest. Every thread's tab count opens its
tabs and a **New tab** row; a one-tab thread is also picked with one click on its row. Searching
lists matching tabs flat, each after its thread's name. Picking a tab is picking that thread:
**Send** starts or queues a turn there with its own model and modes, **Save** adds the quote to its
composer, and **Save as draft** stores a message draft there. **New tab** adds a tab to that thread's
group, with this thread's model for this thread and the group's model elsewhere (changeable in the
picker's footer), then acts on it the same way; its button reads **Start tab**. For **New thread**,
the button reads **Start thread**, and **Save** opens a new thread with the quote in its composer.
Choosing **New thread** opens a second page of the menu with the environment's projects and the
composer's model picker, starting on this thread's project and model; a thread in another project
starts at that project's root. Environments that do not serve tabs list plain threads. A
quote shown outside the thread it came from names its source thread in its preview. See
[Quote an assistant response](user/composer.md#quote-an-assistant-response).

Code: `SubmitChoiceButton` in
[AssistantCitationCommentEditor.tsx](../apps/web/src/components/chat/AssistantCitationCommentEditor.tsx),
[CitationDestinationPicker.tsx](../apps/web/src/components/chat/CitationDestinationPicker.tsx), and
`sendCitationElsewhere` in
[useThreadLifecycle.tsx](../apps/web/src/components/chat/useThreadLifecycle.tsx).

## Citation comments take chips, links, menus, and attachments

Upstream edits a citation's comment in a plain text box. The fork edits it in the composer's own
editor, so the comment reads Markdown, inline context chips, file links, and pasted chips the way
the message does, and a pasted or typed link becomes a chip as described in
[Pasted and typed links become chips](#pasted-and-typed-links-become-chips) (a broken link chip in a
comment has no **Retry**). Typing `@` or `#` in a comment opens the composer's own menu above the
comment, and what it attaches, including chips that load later, lands in the comment. `$` and `/`
stay the prompt's, since skills and slash commands act on the message or composer. Pasting or
dropping files, images, or folders onto a comment attaches them to the message with their chips in
the comment, and a long paste folds into a file there too. A file-tree path or pull request dragged
onto a comment lands in it too.

The records and attachments behind a comment's chips travel with the quote. Saving it into the
composer keeps them with the message; sending it on its own or to another thread uploads the
attachments it names and carries its records, and saving it to another thread's composer moves
them there. Attachments that only the quote named then leave this composer. Hovering the quote
draws its comment's chips. The server expands citations before the agent reads the message, as the
composer's length check already assumed, so the agent gets each quote and comment as data with the
comment's chips listed alongside the message's own, rather than the raw `t3-citation://` link.

Code: `CitationCommentPromptInput` in
[ComposerPromptEditorTiptap.tsx](../apps/web/src/components/ComposerPromptEditorTiptap.tsx),
`ComposerTextTarget` in [composerTextTarget.ts](../apps/web/src/components/chat/composerTextTarget.ts),
`menuTextEdit`, `onCitationCommentPaste`, and `citationCommentDropHost` in
[ChatComposer.tsx](../apps/web/src/components/chat/ChatComposer.tsx),
`prepareTextMessage` in [forkComposerContexts.ts](../apps/web/src/components/chat/forkComposerContexts.ts),
`collectInlineContextIds` in
[inlineContextReferences.ts](../packages/client-runtime/src/composerEditor/inlineContextReferences.ts), and
`projectUserMessageForProvider` in
[assistantCitations.ts](../packages/shared/src/assistantCitations.ts).

## Message drafts and send button menus

A message can be saved in a thread as a draft and sent later. Drafts are stored by the server per
thread and streamed to every client, so they follow the user across web, desktop, and mobile;
agents reach them through `t3_draft_list`, `t3_draft_create`, `t3_draft_send`, and
`t3_draft_delete`, here and on machines linked with full access. Saving claims the draft's uploads into the thread so the pending-upload sweep
does not delete them. Opening a draft takes it off the server atomically, so two devices cannot
both open it.

Every send button gets a right-click menu (long-press on mobile) built from one resolver: the
composer, the collapsed mobile-web composer, plan follow-ups, citation comments, diff and pull
request comments, and queued messages. It lists the button's existing actions (queue, steer, send and
start a new thread) plus **Save as draft** and the thread's drafts. The pull request summary's Fix
buttons get **Save fix as draft** on right-click, and a `composer.saveDraft` keybinding (unbound by
default) and command palette action save the composer as a draft. Upstream has no drafts and no send
menus; its prompt stash (`Cmd/Ctrl+S`) is unchanged.

Code: [`messageDrafts/`](../apps/server/src/messageDrafts/),
[`messageDrafts.ts`](../packages/contracts/src/messageDrafts.ts),
[`sendMenu.ts`](../packages/client-runtime/src/state/sendMenu.ts),
[`useComposerDraftActions.ts`](../apps/web/src/components/chat/useComposerDraftActions.ts),
[`ThreadDraftsTray.tsx`](../apps/web/src/components/chat/ThreadDraftsTray.tsx) on web and
[its mobile counterpart](../apps/mobile/src/features/threads/ThreadDraftsTray.tsx).
User guide: [composer.md](user/composer.md#message-drafts).

## Desktop mock-update loop

A `Makefile` at the repository root drives a local auto-update test loop for the desktop app:
build signed mock-feed payloads, serve the feed, and install the first build into `/Applications`.
`T3CODE_DESKTOP_IDENTITY` makes `scripts/build-desktop-artifact.ts` sign with any keychain identity,
because the updater refuses to install ad hoc–signed builds. Run `make` targets from the repository
root. `make update-next` takes the upstream version from
[`apps/server/package.json`](../apps/server/package.json) and builds
`<version>-fork.<YYYYMMDD>.<n>`, using the local date. It increments `n` from the current feed
for another build of the same base and date, and starts at 1 when either changes. An older
`0.0.x` feed migrates to the new upstream base; a version that would downgrade the feed is refused.
The install and status targets follow the desktop package's product name, with `APP_NAME` and
`APP_PATH` overrides for another installation.

One build serves both your own machines and the public, signed differently for each:

- **Your machines** get the build signed with an Apple Development certificate, which is free. macOS
  then asks once for access to the app's saved encryption key. A self-signed app is asked about after
  every update, and does not finish starting until someone answers. `make update-cert` gets the
  certificates your Macs [share](#setting-up-macs-and-sharing-certificates), or sets up the first ones.
  Without sharing,
  `make update-cert-export` and `make update-cert-import` copy it, the self-signed one below, and the
  Apple certificate it depends on. Without it, `make update-next` stops.
- **The public** gets it from `make update-release`, which is only ever run by hand. An Apple
  Development certificate contains its owner's email address, so each build sets the app aside before
  signing it. This signs that copy with the self-signed certificate from `make update-cert`, points
  its updates at the fork's GitHub releases, and uploads it. It refuses a build whose commit is not on
  `main`, one that contains an email address of yours, or one signed with another certificate than the
  latest release, unless you [chose it](#the-certificate-for-public-releases). `DRY_RUN=1` stops before the upload. The
  copy stays on the Mac that built it, so release from there.

macOS lets an app update only to one signed with the same certificate, so changing it means setting up
each Mac again, below. macOS may also ask again for permissions such as screen recording.

Code: [`sign-macos-local.ts`](../scripts/sign-macos-local.ts),
[`release-desktop-build.ts`](../scripts/release-desktop-build.ts), and
[`exportSigningCertificates.raw.swift`](../apps/server/src/desktopBuilds/exportSigningCertificates.raw.swift).

These builds stop before compiling if any T3 Connect value from `.env.example` is missing, because
the app would build but sign-in could not load. A checkout without a `.env` gets a copy of
`.env.example`, and `FORCE=1` does not override the check. Ordinary source builds can still leave T3 Connect off.

### Updates from linked Macs and storage devices

A build made here looks for updates on your own machines instead of at one address. Each check, the
app asks its own server, which asks every [linked environment](user/remote-access.md#link-another-environment)
and every storage device for the newest build it holds, and offers the newest of all. The download
comes through the same link or device. A machine that is asleep is skipped after 12 seconds, so the
check still finishes. Each build's manifest says which certificate signed it, so a Mac is only
offered one that macOS will install. If a newer build is signed differently, the check says so.

A **storage device**, such as a NAS, is listed under **Settings → Environments → Storage devices**,
apart from linked environments, so nothing that picks where an agent works can offer one. It holds
copies of desktop builds, and [threads and their backups](#thread-locations-and-backups). Add it once, and linked machines with full access to each
other share it. A folder that is already there through a linked machine is not added a second time. Each machine signs in over SSH with a key made only for this; the password is used
once and not kept. Three things to know:

- The key gives a restricted login, with no terminal or port forwarding, but it can still run
  commands there as that user. Use a login that owns little else if that matters.
- The device's host key is trusted the first time and a different one is refused after that.
- Sharing lets each linked machine's own key in. Removing the device takes all of those keys out.

`make update-next` compares with the newest build on this machine, its storage devices, and what its
server last saw on linked machines, so two Macs do not reuse a version number. After a build,
`make update-publish` offers it and copies it to each storage device, which keeps the last three. Run
it again if a device was off. These downloads are always whole files.

Update checks count as use of a link, so a link between two Macs that are both on does not expire.

#### Setting up Macs and sharing certificates

**Settings → Environments → Updates on your Macs** shows, for each connected Mac, its version,
whether it gets updates from your machines, and what it still needs to build them: a certificate,
Apple's developer tools, or a project with this source. On mobile it is **Desktop updates** on the
machine's own page. From there:

- **Set up updates** replaces an app that cannot update on its own, because it was signed differently or
  looks for updates elsewhere. The server downloads the newest build, checks it, then quits, replaces and
  reopens the app. It refuses a build older than the app or its database, and puts the old app
  back if the new one cannot be written.
- **Install on another Mac** makes a Terminal command for a Mac with no T3 Code, or the regular one.
  It works for an hour and runs the installer only if it matches a hash in the command.
- **Share signing certificate with linked Macs**, off by default, is one setting for all your Macs. It
  gives the certificate for your own builds, and the one for public releases if you have one, with their
  private keys to every Mac linked with full access. Each Mac passes them on to Macs linked to it, so
  they reach them all even when they are not all linked to each other. They travel when a Mac looks for
  updates, over the link; on a plain `http://` address, that is only as private as the network. Turning
  it off on any Mac reaches the others the same way, and stops new Macs getting them; those that have
  them keep them. Unlinking does not take them back, and says so.

Each Mac's row says whether it can sign public releases, or what is left to do there, with a button to
do it. A Mac too old to say so is listed as not having said, never as having the certificate. Text in
settings does not name machines or devices: a name is a row's heading, a value you pick, or what a
confirmation acts on, so it reads the same however many there are. macOS may ask for the login password
once per certificate when a Mac first shares it, and once on each Mac that adds the one for public
releases, because that one has to be trusted. T3 Code only does either when you ask, never while it
looks for updates.

There is no main Mac. Each keeps a list, in its secret store, of which certificate signs what, by
fingerprint. The lists are merged, so Macs that hear things in a different order still agree.

- **Your own builds** use the certificate that was shared. A renewed one from the same Apple team takes
  over on its own once it is shared, and one from another team never does. Any other certificate a Mac has
  stays in its keychain, unused.
- **Public releases** use the one you chose last. Until you choose, it is the only one your Macs have, or
  the one that signed the latest release. If that does not settle it, your Macs say they differ and
  nothing is published until you choose.
- `make update-cert` asks your other Macs first. It makes a certificate for public releases only when it
  is known that there is none, and stops if a Mac or device it needs to ask does not answer.
- `IDENTITY=` and `PUBLIC_IDENTITY=` still win over the list. Without sharing, everything works as before.

**Storage devices keep a copy too**, so a Mac can get the certificates, or hear of a change, when no
other Mac is awake. The device cannot read it: a device that could would be able to sign a build your
Macs would install. There are two ways to open it:

- **Linked Macs** have a key that they give each other over full-access links.
- **Your [recovery code](#thread-locations-and-backups)** opens it when every Mac is gone, if threads are
  backed up there. Add the device on a new Mac and enter the code. The certificates come back with the
  threads, T3 Code says which, and macOS may ask for the login password. So while sharing is on, anyone
  with both the code and the device can sign apps as you. T3 Code says so where it shows the code, and
  warns under the switch while no device has a copy the code can open. Turning on backups never turns on
  sharing.

Turning sharing off removes the certificates from the device, and so does removing the device. Macs that
still run a version from before this keep working. They get only the certificate for your own builds, and
cannot undo a choice made on a newer Mac.

##### The certificate for public releases

**Public releases…**, below the switch, shows which certificate signs releases on GitHub: when it was
made, which Macs have it, and whether it signed the latest release. There you can use another one that
a Mac has or make a new one, for all your Macs at once. It needs sharing to be on, since that is how
the others hear of it.

- People who installed a release signed with another certificate cannot update, and have to download the
  app again once. T3 Code says so before you confirm, unless nothing was published or you pick the one
  that signed the latest release. The next release's notes start with it too. Your own Macs are not
  affected.
- The certificate has to sign something on that Mac before anything changes. If you cancel the password
  prompt, the old one stays in use.
- Nothing else changes the choice: not an older Mac, a storage device, or a restore. The old certificate
  is kept, so you can switch back.
- **Replacing it does not fix a leaked key.** A self-signed certificate cannot be revoked, so a copy of
  the app that is already installed keeps accepting updates signed with the old key until someone
  installs the app again.

None of this is offered to agents over MCP, because it hands out signing keys. Agents can only [start an
update](#updating-machines-from-an-agent-or-the-command-line).

Code: [`desktopBuilds/`](../apps/server/src/desktopBuilds/),
[`DesktopUpdates.ts`](../apps/desktop/src/updates/DesktopUpdates.ts),
[`DesktopUpdatesSettings.tsx`](../apps/web/src/components/settings/DesktopUpdatesSettings.tsx),
[`StorageDevicesSettings.tsx`](../apps/web/src/components/settings/StorageDevicesSettings.tsx) and its
mobile counterparts. User guide:
[updating.md](user/updating.md#update-the-desktop-app-from-your-own-machines).

`make update-next` ends by having the running server tell every linked machine to look now, so the
update button appears there without waiting for the hourly check. Nothing downloads or installs by
itself because of it. A machine that is asleep looks when it wakes.

There is no list of machines to maintain: link a Mac or add a storage device, and `make update-next`
includes it. It refuses a checkout that lacks commits the latest release was built with, which would
offer older code as a newer version; `FORCE=1` overrides it. Builds from before this looked for
updates only at `http://localhost:3000`, which nothing serves any more, so a Mac put back on one needs
a current build installed by hand once.

#### Confirming what can cut machines off

Updating a machine or removing its link asks the user first when an agent does it, in the chat, where
no agent can answer. The question names the machine, what can no longer reach it, and how to get back
in. In a terminal, `t3 environment update`, `t3 environment unlink`, `t3 app network-access on|off`,
`t3 connect unlink` and `t3 connect logout` ask the same, and refuse where nobody can answer, such as
in a script or an agent's shell. `t3 environment update --check` never asks.

Where other machines are linked to this one, these ask too: `t3 auth session revoke` of such a link,
`t3 service restart`, `t3 service uninstall`, `t3 service install` when it restarts a service that is
there, and `t3 up` when it turns a way in off. An agent's shell cannot run those, nor `t3 update`,
`t3 up` or `t3 uninstall` with `--yes` where they restart or stop T3 Code. Scripts of your own that
no agent starts still can.

Code: [`cutOffQuestions.ts`](../apps/server/src/peer/cutOffQuestions.ts) and
[`UserConfirmations.ts`](../apps/server/src/mcp/UserConfirmations.ts).

#### Updating machines from an agent or the command line

Agents can check for and start an update with `t3_environment_update_status` and
`t3_environment_update`, and `t3 environment update` does the same from a terminal. Both run the same
update as the button in the app, for a background service as well as the desktop app, and both reach
linked environments with full access. They refuse while threads, background work or terminal commands
run on that machine, and look again once the download is done, before anything restarts.

While a machine downloads an update, the status says how much is done. For a build from your own
machines it also names the machine or storage device it comes from and how long ago data last arrived,
so an agent can tell a slow download from a stuck one without looking on the machine. Updating a server
from web, desktop or mobile shows the percentage too. A background service does not report one, and a
machine on an older version shows only that it is downloading.

Code: [`MachineUpdates.ts`](../apps/server/src/desktopUpdate/MachineUpdates.ts) and
[`environmentUpdate.ts`](../apps/server/src/cli/environmentUpdate.ts). User guide:
[updating.md](user/updating.md#ask-an-agent-or-use-the-command-line).

## Personal iPhone updates

[`make phone`](../Makefile) builds and installs a self-contained Personal Team Release app onto a
connected iPhone. Device, team, and bundle ID settings live in a gitignored `.env.local`. The app
includes T3 Connect and disables upstream over-the-air updates, so updating the fork or renewing
provisioning uses the same command. See [setup and renewal](../apps/mobile/README.md#updating-a-personal-iphone-installation).
Code: [`update-phone.ts`](../scripts/update-phone.ts) and [`app.config.ts`](../apps/mobile/app.config.ts).

## Commands and file paths shown relative to the workspace

Tool calls in the web, desktop, and mobile timelines, and subagent tool calls in the web and
desktop agent tabs and agents list, show paths inside the thread's working directory as relative.
For commands, a leading `cd` to that directory is dropped. Rewriting a
command stops at the first `cd` somewhere else, because relative paths after it would point
somewhere else. File, image, and other tool labels (`Read: src/index.ts`) get the same path
treatment. A subagent working in a sibling checkout of that directory — another folder next to
the thread's worktree, which is where Cursor runs a task while still passing absolute file
paths — is shown relative to the sibling once more than one of its calls uses it. Claude Code's
private agent worktree (`.claude/worktrees/agent-<id>`) is recognized from the path even when
the agent never reports it. Cross-worktree file targets render as a plain wrapping path whose
worktree label has a dotted underline, with a full-path copy tooltip on web and desktop and a
tap-to-copy prompt on mobile. A label shortened to the checkout directory (`worktree/Dockerfile`)
keeps that name underlined too, including a branch that contains a slash. A file search's
result list drops that label when the file is already in the thread's workspace, so the checkout
name is not repeated on every hit; the full path stays on the tooltip, and a hit in another
checkout keeps its label. Roots are resolved from
that environment's thread records, with T3 and Claude private-worktree layouts as fallbacks;
unknown roots are labeled External. A repository linked to
a message and cloned into the default `.context/<name>` folder gets its own label named after the
clone. Shell command rows
and approval prompts still show the exact command, on one truncated line. The shared runtime
instructions also tell every provider that shell commands already start in that directory.

Code: `packages/client-runtime/src/work-log/commandDisplay.ts`, used by
`apps/web/src/components/chat/MessagesTimeline.logic.ts` and by `buildThreadFeed` and
`workEntryRowLabel` in `apps/mobile/src/lib/threadActivity.ts`;
[`agentListView.ts`](../packages/client-runtime/src/state/agentListView.ts);
[`toolPaths.ts`](../packages/client-runtime/src/work-log/toolPaths.ts);
[`ToolPathText.tsx`](../apps/web/src/components/chat/ToolPathText.tsx); and
`packages/provider-core/src/server/runtimeInstructions.ts`.

## Command line drives the running server

Upstream's `t3` CLI manages the server process, auth, projects, and themes, and `t3 thread` starts
and reads threads. The fork adds commands for its features so scripts reach them without a client:
`t3 thread` gains `answer`, `resume`, `search`, `export`, thread management, `--pr`, and `--link`;
`t3 draft`, `t3 schedule`, `t3 settings`, `t3 provider`, `t3 integration` (sign-in and sign-out
for Linear, Slack, Notion, Granola, and Discord), `t3 import`, `t3 worktree`, and
`t3 app network-access` are new.

Thread commands call MCP tools like upstream's `t3 thread`; `answer` and `delete` use
`/mcp/operate`, where the fork's approval and delete tools live, with a token revoked when the
command ends. The other groups call the same WebSocket RPCs the clients use, through a standard
client session the CLI issues and revokes around one command
([`liveRpc.ts`](../apps/server/src/cli/liveRpc.ts)). Fork thread subcommands live in
[`threadFork.ts`](../apps/server/src/cli/threadFork.ts) so upstream's `thread.ts` stays close to
upstream.

Network access is a desktop app setting, so `t3 app network-access` sends a `network-access`
request over the desktop control socket `t3 app` already uses, not over the server's RPC. That keeps
remote clients and agents from turning off the access they connect through, and lets the desktop
reply before it relaunches ([`DesktopAppActivation.ts`](../apps/desktop/src/app/DesktopAppActivation.ts)).
User guide: [command-line.md](user/command-line.md).

## Settings stay the same on linked machines

Upstream edits settings one environment at a time, or in bulk on the connected ones. The fork keeps
them in sync: turned on once, every setting that does not belong to one machine or hold a credential
follows on all linked machines, including those that were off, without a client open. Any setting can
be excepted on one machine or all. Turning it on previews what changes on each machine first. It is
set up under **Settings → Environments** on web, desktop and both mobile apps, and the layers icon
beside a setting's row excepts that setting.

Agents get `t3_settings_read`, `t3_settings_update` and `t3_settings_sync`, and `t3 settings` gains
`compare`, `sync` and `--machine`. T3 Code asks the user before a change that loosens permissions,
deletes data, costs money or opens a machine to others, once for all machines it reaches.

Code: [`settingsSync/`](../apps/server/src/settingsSync),
[`packages/shared/src/settingsSync.ts`](../packages/shared/src/settingsSync.ts) and
[`toolkits/settings`](../apps/server/src/mcp/toolkits/settings). What clients show:
[`settingsSyncView.ts`](../packages/client-runtime/src/settingsSyncView.ts). User guide:
[settings-sync.md](./user/settings-sync.md). Design: [19_settings-sync.md](./internals/19_settings-sync.md).

## Agent access over MCP

Two more MCP servers serve agents outside T3 Code. `/mcp/query` gives read-only access to the
environment's history: projects, threads, turns, messages, the work log, plans, turn diffs, linked
pull requests, and usage. Its tools page with cursors, take `since`/`until` bounds, and cap text.
It reads the orchestration v2 projections; threads imported from before v2 carry only their
messages. `/mcp/operate` adds upstream's orchestrator, thread, project, and environment tools,
acting as a client caller labelled with the token's name, plus `t3_approval_respond` for
answering a thread's approvals (upstream's `t3_pending_request_respond` answers questions but
refuses approvals) and `t3_thread_delete`, which sends the app's own `thread.delete` command. It acts as the user, in any permission mode, and
threads it starts with `t3_thread_launch` record the token's label.
Both authenticate with an environment bearer token, never a cookie: `/mcp/query` needs
`orchestration:read`, `/mcp/operate` also `orchestration:operate`.

Upstream's thread agents cannot delete threads. Here `/mcp` has its own `t3_thread_delete` for them,
on their machine and on ones linked with full access. The user confirms each one on T3 Code's card in
the agent's thread, where the question says what is lost and whether a copy is left, as far as the
storage device shows. A linked machine deletes only what was confirmed, and refuses once the thread,
its children or its copies changed. Nothing blocks deleting the only copy: it is the user's to decide.

Tokens come from **Settings → Sharing & access → Agent access** (`POST /api/auth/agent-access-tokens`,
`access: "read" | "operate"`) or `t3 auth session issue --read-only` / `--operate`. Each token is a
normal client session, so revoking it works like revoking any client. Web and desktop only.

Code: [`AgentAccessMcpServer.ts`](../apps/server/src/mcp/AgentAccessMcpServer.ts),
[`mcp/query/`](../apps/server/src/mcp/query/),
[`toolkits/approval/`](../apps/server/src/mcp/toolkits/approval/),
[`toolkits/threadDelete/`](../apps/server/src/mcp/toolkits/threadDelete/), the `agentAccessToken`
handler in [`auth/http.ts`](../apps/server/src/auth/http.ts), `AuthReadOnlyClientScopes` and
`AuthAgentOperateScopes` in [`contracts/src/auth.ts`](../packages/contracts/src/auth.ts), and
[`AgentAccessSettings.tsx`](../apps/web/src/components/settings/AgentAccessSettings.tsx).
User guide: [agent-access.md](./user/agent-access.md).

## Agents start and drive threads

Upstream gives every thread's agent its orchestration tools (`create_threads`, `delegate_task`,
`t3_thread_launch`, `t3_thread_send`, and the rest). The fork adds that `t3_thread_send`,
`t3_thread_wait`, and `t3_thread_interrupt` refuse the caller's own thread. Metadata tools such as `t3_thread_update` still default to the caller's
own thread, as upstream intends. A thread's agent never answers another thread's approvals and
never deletes a thread; it archives instead. `t3_thread_organize` also takes `mark_read`, the
reverse of upstream's `mark_unread`, which marks a thread read as opening it in the app does
([`thread/handlers.ts`](../apps/server/src/mcp/toolkits/thread/handlers.ts)).

The fork also adds `t3_thread_rollback`, which reverts another thread to the checkpoint after one of
its runs (`runOrdinal` from `t3_thread_read`'s `recentRuns`, 0 for before the first run), like the
app's revert: later runs are discarded and, unless `restoreFiles` is false, the files are restored.
It follows `t3_thread_interrupt`'s rules (never the caller's own thread, a live caller, the target
within the caller's modes) and also refuses a thread with a turn running. `/mcp/operate` tokens get
it too. The tool returns `rollback_requested` and a command ID when accepted; provider and
file restoration run afterward and can fail. `t3_thread_read` exposes the latest rollback
request ID and terminal failure.

A thread an agent starts with `create_threads`, `t3_thread_launch`, or `t3_thread_tab_open`
records `startedBy` (the starting thread, or the agent access token's label). The chat header on web, desktop, and mobile
names the starting thread (and opens it) or the token, and web sidebar rows mark the thread with a
bot icon. A client cannot set `startedBy`; only the server's MCP paths do.

Code: [`selfTarget.ts`](../apps/server/src/mcp/selfTarget.ts), its callers in
[`OrchestratorMcpService.ts`](../apps/server/src/mcp/OrchestratorMcpService.ts) (which also holds
`rollbackThread`) and
[`toolkits/project/handlers.ts`](../apps/server/src/mcp/toolkits/project/handlers.ts),
`OrchestrationV2ThreadStartedBy` in
[`orchestrationV2.ts`](../packages/contracts/src/orchestrationV2.ts),
[`state/startedBy.ts`](../packages/client-runtime/src/state/startedBy.ts),
[`StartedByChip.tsx`](../apps/web/src/components/chat/StartedByChip.tsx), and
[`ThreadStartedByChip.tsx`](../apps/mobile/src/features/threads/ThreadStartedByChip.tsx). User
guide: [agent-access.md](./user/agent-access.md#let-agents-start-threads).

## Agents attach integration context to messages

`t3_thread_send` and `t3_thread_launch` take `contextLinks`: Slack message permalinks, Discord
message links, Notion
pages, Granola notes, Linear issues, GitHub issues, and GitHub repository roots. The server reads each one through
the same integration the composer uses and attaches the same chip record, so the message reads as
if a user had pasted the links: a link already in the message text becomes its chip there, the rest
are appended. Repositories are cloned before the message lands. An unrecognized link, a pull
request link, a disconnected or turned-off integration, or an unreadable object fails the call with
the reason; nothing is sent. Links are read only once the caller is allowed to send, and a
`clientRequestId` retry of a message that already landed does not read them again.
`read_context_link` reads one of those links (not repositories) through the same integrations and
returns the text a chip would give the agent, without sending anything, so an agent can read a
linked Slack thread or Notion page with no MCP server of its own. `search_slack_messages` (Slack's
search syntax, newest 20) and `search_notion_pages` (pages shared with the connection) find links
to read, and refuse while the integration is turned off.

Code: [`McpContextLinks.ts`](../apps/server/src/mcp/McpContextLinks.ts), the link parser in
[`composerObjectLinks.ts`](../packages/source-control-definitions/src/composerObjectLinks.ts), and the chip records in
[`integrationContextRecords.ts`](../packages/source-control-definitions/src/integrationContextRecords.ts). User guide:
[agent-access.md](./user/agent-access.md#attach-links-as-context).

## Agents start threads from pull requests

`t3_thread_launch` takes `workspaceStrategy: {type:"pull_request", reference, mode?}`, where
`reference` is a PR URL or number. The server checks the pull request out the way the composer's
"start from PR" does, fork PRs included: a worktree that already has the PR branch is reused,
otherwise one is created, and `mode:"local"` checks it out in the project checkout instead. The
thread is created on that checkout and runs the project's setup script there. A PR that cannot be
checked out fails the call and creates no thread. A `worktree` launch whose `branch` already exists
is refused before any thread is created, and the error points to `existing_worktree` or
`pull_request`.

Code: `checkOutPullRequest` and `checkNewWorktree` in
[`ThreadLaunchService.ts`](../apps/server/src/orchestration-v2/ThreadLaunchService.ts),
`OrchestrationV2ThreadLaunchPullRequestWorkspaceStrategy` in
[`orchestrationV2.ts`](../packages/contracts/src/orchestrationV2.ts), and
[`toolkits/project/handlers.ts`](../apps/server/src/mcp/toolkits/project/handlers.ts).

## Delegated subagents in their own worktree

Upstream's `delegate_task` supports `isolation: "worktree"` to give a child a checkout based on the
parent's local commit, or on each repository's default branch in a non-Git project that tracks
multiple repositories, and `target.projectId` to run the child in another project. The fork also
supports an optional `workspaceStrategy` to choose `t3_thread_launch`'s `worktree` (from
`baseRef`, optional `branch` and `startFromOrigin`) and `existing_worktree` shapes; there is no
`root` option, and it cannot be combined with `isolation`. `existing_worktree` accepts a
git worktree of any T3 project, so one thread can fan work out across repositories; the child is
filed under the project that owns the worktree and prepared with that project's setup, and a path no
project owns is refused. A new `worktree` can also name another T3 project with its own `projectId`;
`baseRef` must resolve in that project, and a `target.projectId` that names a different project from
the workspace is refused. The child stays the caller's
subagent (Lineage, the Subagents panel, completion delivery, and usage are unchanged),
but its first run waits in preparing while the server prepares the workspace the way a launch does:
worktree creation, the branch named before setup, Files to copy and the setup script, and setup
progress on the child thread. The child thread is then bound to the worktree and its agent starts
there. A preparation failure fails the child run and reaches the caller as a failed task whose
summary carries the reason, and a worktree the child never recorded is removed. Like
`t3_thread_launch`, it requires a full-access/default calling thread.

Code: `delegateTask` in [`OrchestratorMcpService.ts`](../apps/server/src/mcp/OrchestratorMcpService.ts),
`dispatchDelegatedTaskRequest` in [`Orchestrator.ts`](../apps/server/src/orchestration-v2/Orchestrator.ts),
`prepareRun` in [`ThreadLaunchService.ts`](../apps/server/src/orchestration-v2/ThreadLaunchService.ts),
and `OrchestrationV2DelegatedTaskWorkspaceStrategy` in
[`orchestrationV2.ts`](../packages/contracts/src/orchestrationV2.ts). User guide:
[agent-access.md](./user/agent-access.md#let-agents-start-threads).

## Stop keeps delegated subagents running on request

Upstream's Stop always stops everything: the turn, every delegated task under the thread, their
completion wakes, and the thread's pull request watches. In the fork, Stop on a running turn that
has delegated subagents still working asks first. **Stop turn only** interrupts the turn and holds
the queue, but the subagents keep running, still report back when they finish, and pull request
watches stay on. **Stop everything** is upstream's Stop. Work the provider runs in its own process,
such as Claude's background shells and agents, ends with the turn either way. Once the turn has
stopped, the existing "Waiting on" strip lists the subagents and its Stop ends them. On mobile the
same choice is a native alert, and tapping the background-work pill offers to stop what is left.
On web and desktop, long background-work notices wrap and scroll beside the fixed Stop action, so
all child-thread links stay reachable ([ComposerBannerStack.tsx](../apps/web/src/components/chat/ComposerBannerStack.tsx)).

Code: `keepBackgroundWork` on `run.interrupt` in
[`orchestrationV2.ts`](../packages/contracts/src/orchestrationV2.ts), `dispatchRunInterrupt` and
`settleBackgroundWork` in [`Orchestrator.ts`](../apps/server/src/orchestration-v2/Orchestrator.ts),
`runningDelegatedTasks` in
[`orchestrationV2PendingBackgroundWork.ts`](../packages/shared/src/orchestrationV2PendingBackgroundWork.ts),
and the Stop handlers in [`ChatView.tsx`](../apps/web/src/components/ChatView.tsx) and
[`ThreadRouteScreen.tsx`](../apps/mobile/src/features/threads/ThreadRouteScreen.tsx).

## Fork-specific thread moves between projects

The fork extends same-machine workspace moves with worktree and pull request destinations, continuation prompts, and an agent tool. An existing conversation can move into another registered project on the same environment. Users
pick **Move to project** from a thread's menu in the sidebar, the chat header, or a mobile thread
row, and confirm; agents use `t3_thread_move`. The move keeps the thread, its history, and its
sidebar group, switches to the destination's main checkout, and clears the old project's branch
and pull request links. Files stay where they are. The tool's optional continuation resumes work
after the provider session closes, and a request ID makes retries idempotent. An agent can also land the
thread in one of the destination's worktrees, or on a pull request's branch: the pull request is
checked out first, as when starting from it, so a checkout that fails moves nothing, and a new
worktree gets the project's setup script.

Agents need full-access/default permissions to move a thread, and a full-access link to move one between
projects on a linked machine. Clients offer the menu only on
servers with the `threadProjectMove` capability, and disable it while the thread runs, since a move
ends the running turn. Threads with sibling chat tabs, bound schedules, pending requests, queued
messages, or active delegated work must resolve those first; archived threads and subagents cannot
move. The destination must allow the thread's provider.

Code: [thread tools](../apps/server/src/mcp/toolkits/thread/tools.ts),
[Orchestrator.ts](../apps/server/src/orchestration-v2/Orchestrator.ts),
[threadActionMenu.logic.ts](../apps/web/src/components/threadActionMenu.logic.ts),
[thread-list-items.tsx](../apps/mobile/src/features/threads/thread-list-items.tsx).
User guide: [Move a thread on the same machine](user/thread-sidebar.md#move-a-thread-on-the-same-machine).

## Agents move their thread between worktrees

These moves stay within one environment. Both versions support moving a thread to a linked environment.

Upstream's `t3_worktree_handoff` only moves a thread out of the project checkout into a new
worktree, and fails once the thread is in one. An agent whose work then belonged on another branch,
such as a PR into a different base, ran `git worktree add` and prefixed every command with `cd`,
so T3 neither started commands there nor tracked that checkout's diffs. In the fork the handoff
also moves a thread that is already in a worktree, and moves it into an existing worktree when
`branch` is checked out there and `path` names that checkout. Running the existing worktree's setup
script requires `runSetupScript` and Full access. A failed move preserves that checkout, and the
worktree the thread leaves stays on disk. A run the move interrupts leaves a **Workspace changed** divider
in the timeline naming the checkout it continues in. The agent instructions point at the handoff
instead of `git worktree add` or `cd`.

Code: `performHandoff` in [`WorktreeMcpService.ts`](../apps/server/src/mcp/WorktreeMcpService.ts),
the tool in [`toolkits/worktree/tools.ts`](../apps/server/src/mcp/toolkits/worktree/tools.ts), and
[`orchestrationInstructions.ts`](../packages/provider-core/src/server/orchestrationInstructions.ts).
The divider is matched by
[`workspaceChangeNotice.ts`](../packages/shared/src/workspaceChangeNotice.ts).

## Hide a thread

**Hide thread** in the thread menu takes a thread out of the thread list until **Unhide thread**;
**Hidden** in the filter menu's **Show** submenu lists hidden threads. Unlike settling, activity
does not bring a hidden thread back; unlike archiving, it stays live. The state is the
server-owned `hiddenAt` field, set by the `thread.hidden.set` command and gated on the
`threadHiding` capability. A chat-tab group hides as one sidebar row: hiding or unhiding any
tab mirrors across the group's other live tabs. Agents reach it through `t3_thread_organize`'s
`hide` and `unhide` actions.

Code: `thread.hidden.set` in [`Orchestrator.ts`](../apps/server/src/orchestration-v2/Orchestrator.ts),
[`sidebarRow.ts`](../apps/server/src/threadTabs/sidebarRow.ts),
the `hidden` section in [`organization.logic.ts`](../apps/web/src/components/sidebar/organization.logic.ts) and
mobile's [`threadList.ts`](../apps/mobile/src/features/threads/threadList.ts). User guide:
[thread-sidebar.md](./user/thread-sidebar.md#hide-a-thread).

## Named sidebar groups

Named sidebar groups organize the pages in the **Show** menu. The optional **Thread groups**
experiment in **Settings → Labs** groups related threads within the thread list. A thread can
belong to both.

**Move to group** in the thread menu (web, desktop, mobile) files a thread under a user-made
group, which takes it out of the live thread list; each group is an entry in the filter menu's
**Show** submenu, which can also create an empty group. Groups are the shared server setting
`threadGroups` (name to icon, accent, `showInThreads`, `showSettled` and `view`), written to every
environment, so they persist when empty and are removed only by **Delete group**, which returns their
threads to the live list. A group with `showInThreads` leaves its threads on their usual Threads,
Snoozed or Settled page and lists them on its own page too, skipping any already listed by another
picked page. `showSettled` defaults to on (the field is omitted). Set to false, that group's settled
threads stay on Settled instead of its page, including when the group would otherwise take them out
of Settled; they are not copied onto the group page. Snoozed threads stay on the group page.
Besides each group's dialog, **Settings → General** sets it per group, along with `view` on web and desktop
([web](../apps/web/src/components/settings/ThreadGroupSettings.tsx),
[mobile](../apps/mobile/src/features/settings/ThreadSettingsSections.tsx)).
A group's `view` picks Detailed or Compact rows on its page in the web and desktop sidebar,
overriding the **Grouped threads** view; mobile keeps its usual group rows.
Membership is the server-owned `groupName` field, set by `thread.group.set` and gated on the
`threadGroups` capability; a name a thread holds but the setting lacks (an agent can create one)
still lists. Renaming moves each thread and the setting's key. The project-scoped setting
`defaultThreadGroup` files a project's new threads: `ThreadManagementService.dispatch` fills
`groupName` on every `thread.create` that does not choose one; `groupName: null` chooses none,
and a fork inherits its source's group. A new thread's composer picks the group from a footer
chip on web and desktop, the quick message window included
([`DraftThreadGroupPicker.tsx`](../apps/web/src/components/chat/DraftThreadGroupPicker.tsx)); the
pick lives on the client-side draft and rides the send's `thread.create`. Agents choose it with
`groupName` on `t3_thread_launch` and `create_threads`, and `t3_thread_list` reports each thread's
`groupName`. A chat-tab group moves as one sidebar row: moving any tab mirrors across its other live
tabs, and a new tab starts in its source's group rather than the project default
([`sidebarRow.ts`](../apps/server/src/threadTabs/sidebarRow.ts)). Hiding outranks a group. Agents
reach membership through `t3_thread_organize`'s `move_to_group` and `remove_from_group`.

Code: `thread.group.set` in [`Orchestrator.ts`](../apps/server/src/orchestration-v2/Orchestrator.ts),
`resolveSidebarPages` in [`organization.logic.ts`](../apps/web/src/components/sidebar/organization.logic.ts), the
menu in [`threadActionMenu.logic.ts`](../apps/web/src/components/threadActionMenu.logic.ts),
[`useThreadGroups.ts`](../apps/web/src/hooks/useThreadGroups.ts), and
mobile's [`threadList.ts`](../apps/mobile/src/features/threads/threadList.ts). User guide:
[thread-sidebar.md](./user/thread-sidebar.md#group-threads).

## Attention inbox

On web and desktop, an inbox button appears in the sidebar header while any thread needs you, with
a count. Its popover lists those threads across every environment, project, and chat tab, one
entry per thread with its most urgent reason: an approval, a question for you, a failed turn, or
finished work you have not opened yet. Clicking an entry opens that exact tab, not the tab its
sidebar row would return to. Failures and completions leave the inbox once you open the thread or
mark them read; **Mark unread** in the thread menu brings a completion back. Approvals and
questions stay until answered. Archived threads are left out, and so are snoozed ones until they
wake or raise their hand. The same list is **Needs attention** in the command palette
(`mod+alt+shift+n`, `attentionInbox.open`).

The inbox is derived on the client from thread shells and the client's existing read markers, so
it adds no server state or payload. Mobile does not show it, because the mobile client does not
track which threads you have read.

Code: [`attentionInbox.ts`](../packages/client-runtime/src/state/attentionInbox.ts),
[`SidebarAttentionInbox.tsx`](../apps/web/src/components/sidebar/SidebarAttentionInbox.tsx), and
the `attention-inbox` view in [`CommandPalette.tsx`](../apps/web/src/components/CommandPalette.tsx).
User guide: [thread-sidebar.md](./user/thread-sidebar.md#see-what-needs-you).

## Per-event notification rules

The fork lets each device choose which events trigger notifications:

- Web and desktop: **Settings → General → Notify about** mutes individual events (approval,
  question, failed turn, usage limit, finished turn, pull request watch news), and a
  **Notifications** switch on each project's settings page mutes every checkout of that project.
  Both are client settings (`mutedNotificationEvents`, `mutedNotificationProjects`), stored as mutes
  so new events default on. When several events land at once, the most urgent unmuted one alerts.
  Pull request watch news is new to the fork: a newly failed check on the head commit, a requested
  change, or a merge conflict on a watched PR alerts even if the agent is mid-turn.
- Mobile: **Settings → Notifications → Notify me about** sends the relay's existing per-device
  `notifyOn*` flags. Upstream's option to notify only when needed also suppresses finished turns,
  even when the individual **Turn finished** switch is on. The relay classifies by turn phase, so
  usage limits count as failures and pull request wakes as completions. Mobile has no per-project
  mute.

Notifications carry no approve or reply actions on any surface; they open the thread.

Code: [`notificationRules.ts`](../packages/client-runtime/src/state/notificationRules.ts),
[`ThreadNotificationCoordinator.tsx`](../apps/web/src/components/ThreadNotificationCoordinator.tsx),
[`NotificationSettings.tsx`](../apps/web/src/components/settings/NotificationSettings.tsx), and
[`SettingsNotificationsRouteScreen.tsx`](../apps/mobile/src/features/settings/SettingsNotificationsRouteScreen.tsx).
User guides: [project-settings.md](./user/project-settings.md#choose-what-notifies-you) and
[mobile-notifications.md](./user/mobile-notifications.md#choose-what-notifies-you).

## Provider service status

**Usage → Limits** reads the public status page for Claude, Codex, Cursor, Devin, and Grok. A
page that is not fully operational shows its own wording, such as **Partially Degraded Service**,
on web, desktop, and mobile, and opens the status page. The same line appears in the composer's
usage-limits result for that provider. OpenCode, Antigravity, Muse, and Pi do not publish a
status feed this can read. Grok's page often refuses an automated read; a refused read shows
nothing rather than a false all-clear.

Code: [`providerServiceStatus.ts`](../apps/server/src/provider/providerServiceStatus.ts) and
`collectDegradedServices` in [`usageLimits.ts`](../packages/shared/src/usageLimits.ts). User
guide: [usage.md](./user/usage.md#track-subscription-limits).

## Usage footer

Web and desktop show a bar under the main column, between the sidebar and the right panel, with
each provider's busiest limit as a
percentage used and its time to reset. Hovering an entry previews that provider's or account's
windows; the arrow at the bar's left opens a popover listing each shown account on its own row,
with each account's windows coloured by how close each one is, and Claude's extra-usage spend as an amount of its cap. The
server keeps that spend's amounts on the window (`spend` on `ServerProviderUsageWindow`) instead
of only its percentage, and names it **Extra usage** rather than **Monthly spend**. At desktop
widths the footer toggle replaces the sidebar's Usage button, since the popover opens Usage;
toggle it from that button, `mod+alt+u` (`usage.toggleFooter`), the command palette, or
**Usage footer** in **Settings → Appearance**. A sliders menu in the popover, and matching rows under the switch in Settings → Appearance, pick the providers
and accounts shown in both the bar and that list, one bar entry per provider or per account, percent used or left, which limit windows each provider shows on the bar (busiest by default),
and whether reset times and provider names show (`usageFooterDisplay` in client settings).

Code: [`UsageFooter.tsx`](../apps/web/src/components/usage/UsageFooter.tsx) and
[`claudeUsageLimits.ts`](../apps/server/src/provider/claudeUsageLimits.ts). User guide:
[usage.md](./user/usage.md#track-subscription-limits).

## Stop threads at subscription limits

**Stop at subscription limit** stops Claude, Codex, and Cursor threads at their
subscription allowance instead of letting them continue on paid usage (Claude extra
usage, Codex credits, Cursor on-demand usage). **Settings > Threads** (mobile:
**Settings > Threads > Usage limits**) protects every such thread on the selected
environments, including delegated work, overrides a thread's Off option, and
rechecks running sessions when enabled. With it off, threads opt in through the
same-named model option, also in the thread's context menu on web, desktop, and
mobile; changing it applies to a running turn. Both default to off and live on
the server, so the guard holds when clients disconnect overnight.

Before a protected turn the adapter reads fresh usage and refuses the prompt when
an allowance is used up or usage cannot be read; the run fails as a usage limit, so
Limited recovery and resume-after-reset apply and resuming does not bypass the
guard. During a turn, Claude stops on streamed exhaustion or overage events (closing
its process and native background work), Codex on its rate-limit notifications, and
Cursor on a one-minute usage poll. Cursor checks only the pools the turn's model draws
from: Grok, Composer, and Auto fall back from the Cursor Models pool to the API pool,
so they stop once both are used up, and other models stop on the API pool. Agents use
`stopAtSubscriptionLimit` through model options; a guarded thread's `delegate_task`
children get it on any model that offers it, and the agent cannot opt them out. Other
providers do not advertise or enforce it, and provider reports can lag, so it is
not a hard billing cap.

Code: [shared policy](../packages/provider-core/src/server/SubscriptionLimitPolicy.ts),
[live thread guard](../apps/server/src/orchestration-v2/SubscriptionLimitGuardSync.ts),
[Claude adapter](../apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts),
[Codex adapter](../apps/server/src/orchestration-v2/Adapters/CodexAdapter.ts),
[Cursor adapter](../packages/provider-cursor/src/server/adapter.ts), and
[thread menu toggle](../packages/client-runtime/src/state/subscriptionLimitGuard.ts).
User guide: [Stop at subscription limits](./user/usage.md#stop-at-subscription-limits).

## Usage-limit recovery

When Codex or Claude ends a turn on a usage limit, the recovery banner offers **Resume at reset**,
**Cancel auto-resume**, and **Snooze until reset**. After the reset, an unarmed thread can also use
the banner's continuation action. The fork adds:

- **Resume now**, on web, desktop, and mobile, which sends the same "Continue where you left off."
  continuation at once, on the composer's model, so picking another provider first continues there
  instead of into the same limit. It is the `thread.usage-limit.resume-now` command, so
  the server owns the continuation. Servers advertise it
  with the `usageLimitResumeNow` capability. Clients use the server command when available and
  keep the post-reset continuation action for older servers.
- Agents see the stopped state as `usageLimit` (stopped run and reset time) in `t3_thread_read` and
  `t3_thread_wait`, and send the same command with `t3_thread_usage_limit_resume`, under the usual
  rules for writing to another thread. It continues on the thread's current model, so an agent
  switches models with `t3_thread_configure` first.
- **Continue in new tab** on web and desktop, which forks the chat onto another ready account or
  model through the [Chat tabs](#chat-tabs) fork, with the continuation as the new tab's prompt.
- A one-minute grace after the reported reset before an armed auto-resume is sent, since a request
  at the reset can still be refused.
- A notice in the stopped turn when auto-resume is scheduled or cancelled.
- Cursor stops count too. Cursor reports an exhausted allowance only as run error text ("You're out
  of usage…"), which upstream shows as a generic provider error; the fork recognizes it as a usage
  limit, so Cursor threads get the same banner. Cursor gives no reset time, so there is no
  auto-resume for them.

Code: `cursorRunFailure` in
[Cursor adapter](../packages/provider-cursor/src/server/adapter.ts), the `thread.usage-limit.resume-now` case and limit-recovery notice in
[Orchestrator](../apps/server/src/orchestration-v2/Orchestrator.ts), the grace in
[usageLimitRecovery](../apps/server/src/orchestration-v2/usageLimitRecovery.ts),
`resumeUsageLimitedThread` in [OrchestratorMcpService](../apps/server/src/mcp/OrchestratorMcpService.ts),
[UsageLimitRecoveryBanner](../apps/web/src/components/chat/UsageLimitRecoveryBanner.tsx), and
[UsageLimitRecoveryCard](../apps/mobile/src/features/threads/UsageLimitRecoveryCard.tsx). User guides:
[providers-codex.md](./user/providers-codex.md#codex-says-i-hit-a-usage-limit) and
[providers-claude.md](./user/providers-claude.md#usage-limits).

## Notion page context

Web and desktop support Notion OAuth sign-in in Integrations settings, where the user enters their own Notion connection's client ID and secret (kept on the server, with `T3CODE_NOTION_CLIENT_ID` and `T3CODE_NOTION_CLIENT_SECRET` as a fallback), page attachments from the paperclip picker and command palette, a Notion tab in the `#` menu, and conversion of pasted `notion.so`, `notion.com`, and `notion.site` page links to context chips. A pasted link to a page the connection cannot read becomes a broken-link chip, with a notice that opens the page in Notion and retries the conversion once the user shares it. Turning off **Enable Notion integration** in those settings keeps pasted Notion links as links without setup prompts and hides Notion attachment actions on web, desktop, and mobile for the environment, keeping the connected account. Mobile can pick pages using the environment's connection and inspect captured page contents. A link to a block or comment also captures that block's text and, for a comment link, its open comment thread; both show in the chip's card and in the hover preview of Notion links in messages. A database link that opens a row in a peek (`?p=`) captures that row. Database links are captured as the database's 100 most recently edited rows, so they work wherever a page link does. Pages are captured as bounded Markdown snapshots and sent through the shared context projection to every provider. Remote sign-in can use a registered HTTPS callback through `T3CODE_NOTION_REDIRECT_URI`, or paste the OAuth redirect URL back into settings.

A thread's chat-tab group can also be linked to one Notion page, from the thread menu, the web command palette, or the mobile tab menu, which open the page picker in link mode. The link lives in the fork-owned `fork_notion_thread_links` table, keyed by tab group, and streams over `notion.subscribeThreadLinks`; the page's title and URL are copied when linked. The web thread details panel's Links row shows the title and offers open, change, and unlink; mobile shows a chip beside the tab switcher. Linking and unlinking are client-guarded RPCs that need the orchestration-operate grant. Unlinking stays available with the integration turned off.

Code: [NotionAuth](../apps/server/src/notion/NotionAuth.ts), [NotionApi](../apps/server/src/notion/NotionApi.ts), [NotionPagePicker](../apps/web/src/components/chat/NotionPagePicker.tsx), [NotionThreadLinks](../apps/server/src/notion/NotionThreadLinks.ts), [NotionThreadLink](../apps/web/src/components/chat/NotionThreadLink.tsx), and [NotionPagePickerSheet](../apps/mobile/src/components/NotionPagePickerSheet.tsx). User guide: [Notion](./user/notion.md).

## Google Drive, Calendar and Gmail

An environment-owned, read-only Google connection supports Drive files and folders, Docs, Sheets, Slides, Calendar events and Gmail conversations alongside the other integrations. Web and desktop offer Google sign-in in Settings, pasted-link conversion, a Google tab in the `#` menu, a paperclip picker with Drive, Calendar and Gmail tabs, and command-palette actions. Mobile can attach files, events and Gmail conversations through the environment's connection and search Google from `#`. Source links retain document tabs and headings or spreadsheet tabs and ranges; inline citations preview those locations, with touch previews on mobile. Attached messages keep bounded snapshots.

Text files and Slides include bounded text; binary files include metadata and comments. Calendar events include times, attendees, location and status. Gmail conversations include bounded message text, headers, labels and attachment names, with native Gmail search syntax and read-only OAuth access. Existing connections reconnect to grant Gmail access. A chat-tab group can link a Google source and watch its content, comments, folder listing, event changes and Gmail replies every five minutes through the existing thread-link watcher. Open, change, unlink, watch and stop-watching actions are available across clients. Agents use the same read, link and watch services through MCP, including `search_google_files`, `list_google_calendars`, `search_google_people` and `read_context_link`.

Code: [GoogleApi](../apps/server/src/google/GoogleApi.ts), [GoogleAuth](../apps/server/src/google/GoogleAuth.ts), [GoogleFilePicker](../apps/web/src/components/chat/GoogleFilePicker.tsx), [GoogleThreadLink](../apps/web/src/components/chat/GoogleThreadLink.tsx), [GoogleFilePickerSheet](../apps/mobile/src/components/GoogleFilePickerSheet.tsx). User guide: [Google Drive, Calendar and Gmail](./user/google.md).

## Granola meeting notes

**Settings > Integrations > Granola** on web and desktop connects a Granola account to the
environment. Granola has no public API on every plan, so the server reads notes through Granola's
MCP server (`mcp.granola.ai`) as an MCP client, over plain JSON-RPC. Sign-in is the OAuth device
flow: the environment registers its own public client with Granola once (dynamic client
registration) and shows a code to confirm on any device, so no redirect has to reach the
environment and remote setups need no extra configuration.

Notes attach as a `granola-note` context chip from a pasted `notes.granola.ai` link, the
paperclip picker, a `#` menu tab shown once connected, the web command palette, and the mobile
attach menu. The picker and `#` tab filter the last 30 days of meetings by title and participants
from one listing the server caches for a minute; a pasted link reads any note directly. The web
picker lays meetings out in title, attendee, and date columns, filters by attendee, note taker, and
the last 7 or 30 days, sorts by date or title, and previews a row's summary on hover. The server
snapshots the title, date, participants, summary, and the user's notes to capped markdown when
attached (no transcript), and the chip's hover popover shows it. **Enable Granola integration**
turns the entry points and link conversion off without disconnecting. Agents attach notes with
`contextLinks`.

A thread's chat-tab group can also be linked to one note, from the thread menu, the web command
palette, or the mobile tab menu, which open the picker in link mode. The link lives in the
fork-owned `fork_granola_thread_links` table, keyed by tab group, and streams over
`granola.subscribeThreadLinks`; the note's title and URL are copied when linked. The web thread
details panel's Links section and mobile tab switcher show it with open, change, and unlink. Linking is a
client-guarded RPC that needs the orchestration-operate grant, and unlinking stays available with
the integration turned off.

A bare note link in a rendered message on web or desktop reads as the meeting's title once
`granola.getNoteSummary` reads it, and hovering it shows the note's chip card (see
[Links in messages preview like chips](#links-in-messages-preview-like-chips)). The server keeps each
summary it reads in memory, so a link is read from Granola once per server run. It reads
"Granola note" while Granola is off, disconnected, or the read fails.

Code: [GranolaAuth](../apps/server/src/granola/GranolaAuth.ts),
[GranolaApi](../apps/server/src/granola/GranolaApi.ts),
[granolaMcp](../apps/server/src/granola/granolaMcp.ts),
[GranolaThreadLinks](../apps/server/src/granola/GranolaThreadLinks.ts),
`packages/contracts/src/granola.ts`,
[GranolaThreadLink](../apps/web/src/components/chat/GranolaThreadLink.tsx),
[GranolaNotePicker](../apps/web/src/components/chat/GranolaNotePicker.tsx),
[GranolaSettings](../apps/web/src/components/settings/GranolaSettings.tsx), and
[GranolaNotePickerSheet](../apps/mobile/src/components/GranolaNotePickerSheet.tsx). User guide:
[Granola](./user/granola.md).

## Devin Review

Devin's public API can only start a review and report its status for a pull request URL. Without a
Devin login, findings come from GitHub: Devin Review posts them as review comments from
`devin-ai-integration[bot]`, each starting with a `<!-- devin-review-comment {…} -->` marker
(file, lines, kind) and a severity emoji. The server reads them through the `gh` session with one
GraphQL call per pull request, or one search for the list, so they work without a Devin key, but
miss findings Devin withholds from GitHub (an org setting can hold back security findings), and
the markdown says so.
**Settings > Integrations > Devin Review** signs in with the environment's `devin` CLI login: Devin
has no OAuth client registration for third parties, but its v3 API accepts the CLI's
`credentials.toml` token, and `/v3/self` names the user's organization. The server records only
the organization and rereads the token on each call, running Devin's ACP `devin-browser` sign-in
when there is none. A pasted `cog_…` service key and org ID is the fallback. Either is used for
status (`GET /v3/organizations/{org}/pr-reviews`, cached for a minute) and **Run review** (`POST`,
orchestration-operate); Devin's reply to **Run review** becomes the cached status at once. Devin has
no push API, so a Devin Review tab polls, only while it is the visible tab of a visible window, `devinReview.status` (Devin's status only, no GitHub
read; cached 10 s while a review is in flight, 60 s otherwise) every 15 s while a review runs and
every 60 s otherwise, and re-reads the findings when Devin's answer changes. Devin answers a bad
token with 403 `Unauthorized`, which is treated like a 401.
With the CLI login, findings come from Devin's undocumented web-app API instead
(`api.devin.ai/pr-review/jobs` and `/job-result/{job}/{version}`, the same token): bugs, analyses
and security findings, plus the walkthrough and review runs. GitHub still supplies each posted
finding's review thread id and resolved/outdated state, matched by thread or comment id, because
Devin's own record of a thread lags GitHub's and has no outdated flag. A finding Devin did not post
links to its Devin Review page and has no thread to resolve; a Devin thread missing from Devin's
data is kept as GitHub reads it. List and summary counts use the same findings. Finished results
are immutable, so the stripped result is cached per job version. Any failure falls back to
GitHub-only findings and never fails the read; service keys skip it.
While a review is queued or running, a visible Devin Review tab subscribes to
`devinReview.subscribeProgress`. The server polls `/pr-review/lifeguard-progress/{job}` every 2 s,
as Devin's own page does, for that subscription only, strips each tool call to one short line (the
raw response carries full arguments, including the findings), and pushes it when it changes. When
Devin reports the review ended, it drops the cached status and jobs so the tab's next read sees it.

A GitHub pull request's detail panel has a **Devin Review** tab, which attaches the review or a
finding (as its review thread) to the thread beside it. With a Devin login, the tab also shows
Devin's walkthrough, each finding's impact and Devin's own dismissed/resolved state, review runs,
and **Fix with agent**, which puts Devin's suggested fix prompt in the composer unsent. That data
comes from Devin's undocumented review API, and the tab falls back to GitHub-only findings without
it. **Devin Review** in the right panel's **+** menu opens the thread's pull request on that tab,
or offers a submenu of the linked GitHub pull requests when there are several, and the **Linked
pull requests** list badges each GitHub row with Devin's status and open findings from one
`devinReview.summaries` read. The web and desktop **Pull requests** page
links to a **Devin Reviews** subpage listing open
pull requests the GitHub account authored or was asked to review, with findings and actions. A
pasted `app.devin.ai/review/…` link becomes a `devin-review` chip on web and desktop; mobile shows
the chip but has no page or picker. Agents get `list_devin_reviews`, `get_devin_review`, and
`trigger_devin_review` (the `pull-requests` capability; trigger is gated like the other write
tools) and can pass the links as `contextLinks` or to `read_context_link`.

Code: [`apps/server/src/devinReview/`](../apps/server/src/devinReview/),
[`devinReview.ts`](../packages/contracts/src/devinReview.ts),
[`DevinReviewsPage.tsx`](../apps/web/src/components/devinReview/DevinReviewsPage.tsx), and
[`DevinReviewSettings.tsx`](../apps/web/src/components/settings/DevinReviewSettings.tsx). User
guide: [devin-review.md](./user/devin-review.md).

## Shared custom themes

A custom theme's card in **Settings → Appearance** has a **Share** button that publishes the
theme to the environment the web or desktop app runs on, as if its file had been saved in the
environment's `themes` directory. Every client of that environment can then pick it, and the
card offers to update the shared copy after an edit or to stop sharing. A shared copy also
follows edits other devices publish while it still matches what this device last saw shared.
Sharing needs the settings-write permission.

Upstream mobile keeps the themes added with **Add theme** on the device and ignores environment
themes. Here both mobile clients list the themes every connected environment publishes next to the
device's own, and keep a copy of a picked one so it still works offline. The card's menu can edit,
share, stop sharing, and remove a theme. A theme created on mobile is shared with every connected
environment that allows it, an edit to a shared theme updates the shared copies, and an imported
theme stays on the device until it is shared. An added theme's terminal uses its own 16 ANSI colors.
Mobile does not follow an environment's default theme.

The Expo app also has web's **Contrast** setting, applied to the same text and border colors.

**Sync theme across devices** is a per-device toggle on web, desktop, and the Expo app. Devices with it
on share their light and dark theme choices through the `syncedTheme` server setting, separate
from the `t3 theme set` default.

Code: `publish` in [environmentTheme.ts](../apps/server/src/environmentTheme.ts), the share
controls in [ThemeSettings.tsx](../apps/web/src/components/settings/ThemeSettings.tsx),
[themeSync.ts](../packages/client-runtime/src/themeSync.ts) with its web
([useThemeSync.ts](../apps/web/src/hooks/useThemeSync.ts)) and mobile
([themeSync.ts](../apps/mobile/src/features/settings/appearance/themeSync.ts)) controllers, and
[environmentThemes.ts](../packages/client-runtime/src/environmentThemes.ts) and
[themeSharing.ts](../packages/client-runtime/src/themeSharing.ts) for both mobile clients,
and `applyMobileContrast` in [mobileTheme.ts](../packages/shared/src/mobileTheme.ts).
User guide: [Appearance](./user/appearance.md#share-a-custom-theme).

## Terminal colors, cursor, and line height

Themes carry the terminal's 16 ANSI colors. A VS Code import reads `terminal.ansi*` and fills unset
ones with VS Code's defaults, and the theme editor's advanced view edits them under **Terminal
colors**. Built-in themes keep Ghostty's stock palette. Appearance settings add **Terminal cursor**
(block, bar, or underline) and **Terminal line height**, and terminal text is centred on the
font's line box rather than its ink. This is web and desktop; mobile keeps its own metrics, and its
own palette for built-in themes.

Code: `TERMINAL_ANSI_ROLES` in [themePalettes.ts](../packages/shared/src/themePalettes.ts),
`applyPalette` and `setDefaultCursorStyle` in
[core.ts](../packages/terminal-ghostty/src/core.ts), `measureGhosttyCell` in
[renderer.ts](../packages/terminal-ghostty/src/renderer.ts), and the ANSI mapping in
[vscodeThemeImport.ts](../packages/shared/src/vscodeThemeImport.ts). User guide:
[Appearance](./user/appearance.md#custom-themes).

## Terminals activate Python environments

**Activate Python environment in terminals** (off by default) and **Python interpreter path** make
new and restarted terminals activate a Python environment, like VS Code's
`python.terminal.activateEnvironment` and `python.defaultInterpreterPath`. An empty path finds a
`.venv` or `venv` in the terminal's working directory; a configured interpreter or environment
folder can be a virtual environment or a conda environment (`conda activate`). Both are
project-scoped settings, exposed in web, desktop, and mobile settings and in
`t3_environment_preferences_update`, and a repository can set the path with
`"pythonInterpreterPath"` in its `t3.json`.

Code: [pythonEnvironment.ts](../apps/server/src/terminal/pythonEnvironment.ts), called from
`startSession` in [Manager.ts](../apps/server/src/terminal/Manager.ts), which resolves the path with
`resolveTerminalPythonEnvironment`. User guide:
[Terminal](./user/terminal.md#python-environments).

## Expanded tool calls sit in a panel

An expanded tool call in the web and desktop timeline shows its call and output inside a rounded,
tinted panel, so the output stays visually separate from the assistant text around it. Upstream
renders them flush with the timeline. Inner cards and Input/Output labels stay removed as upstream
has them. Mobile follows upstream.

Code: the `panel` variant of `WorkLogDetails` in
[WorkLog.tsx](../apps/web/src/components/chat/WorkLog.tsx).

## Answered questions in the activity log

An answered question in the web, desktop, and mobile activity log shows the question on up to two
lines and the answer on the next line, marked with a corner arrow. Upstream keeps the question and
the answer on one truncated line.

Code: [`QuestionAnswerLabel`](../apps/web/src/components/chat/TimelineWorkEntryRow.tsx), live rows
in [`TimelineWorkGroupRows.tsx`](../apps/web/src/components/chat/TimelineWorkGroupRows.tsx), and
[`thread-work-log.tsx`](../apps/mobile/src/features/threads/thread-work-log.tsx).

## Refresh the open file

The file viewer header has a refresh button, and `mod+r` (command `file.refresh`, when
`fileFocus`) does the same while the viewer has focus. It reads the file again and refetches
media and rendered pages, so a file outside the workspace that never triggers a workspace
mutation can still be brought up to date. See [the user guide](user/keybindings.md#refresh-a-file)
and [`FilePreviewPanel.tsx`](../apps/web/src/components/files/FilePreviewPanel.tsx).

## Scheduled tasks catch up a missed run

A fixed-time scheduled task can opt in to **Catch up missed run** (`catchUpMissed` on the
`fixed_time` schedule, off when omitted). When the environment wakes or starts after missing the
time, it runs the most recent missed occurrence once if it is still the same local day. A later
slot that is still within the scheduler's grace period runs as scheduled, even with catch-up off. Web, mobile and the `schedule_task` /
`update_scheduled_task` MCP tools expose it. See [the user guide](user/project-settings.md#scheduled-tasks-on-mobile),
[`Schedule.ts`](../apps/server/src/scheduledTasks/Schedule.ts) and
[`ScheduledTaskService.ts`](../apps/server/src/scheduledTasks/ScheduledTaskService.ts).

## Run a thread's scheduled task from the keyboard

`mod+alt+r` (command `thread.runScheduledTask`) and the command palette's **Run scheduled task
now** run the scheduled task bound to the current thread or whose runs posted into it. Several
tasks open a palette list to choose from; webhook tasks are left out. See
[the user guide](user/keybindings.md#commands-with-special-behavior) and
[`useRunThreadScheduledTask.ts`](../apps/web/src/hooks/useRunThreadScheduledTask.ts).

## Type `>` in the file picker for commands

Typing `>` at the start of the file picker's (`mod+p`) search switches to the command palette's
actions-only search with the query kept, and deleting the `>` returns to file search. Upstream keeps
the two surfaces separate. See [the user guide](user/keybindings.md#jump-from-files-to-commands),
[`ProjectFilePicker.tsx`](../apps/web/src/components/files/ProjectFilePicker.tsx), and
[`CommandPalette.tsx`](../apps/web/src/components/CommandPalette.tsx).

## Keeping this page current

Update this page in the same change that adds, changes, or removes a user-visible fork-only
behavior. Rewrite the affected section so it describes the behavior as it is now. Link the code,
and the user guide when one exists. Do not append a changelog entry or describe the implementation
line by line.

Remove a section when upstream adopts the change or the fork drops it. An upstream sync includes
this check. A bugfix or refactor that leaves the described behavior the same does not need an
entry.

`README.md` only points here. Do not add a second feature list there.

## Managed worktree storage

**Settings → Worktrees → Managed worktrees** inventories managed checkouts per selected environment in a table of branch, linked threads, project, pull request, thread state, checkout state, created and updated dates, and size. Columns sort from their headers, the Filters menu narrows by state, checkout, pull request and project, and the date columns can show relative, date, or date and time. Sizes are measured on demand, one at a time or all at once. Individual and bulk removal rechecks local changes and running work under the workspace lease, refuses project checkouts and unmanaged paths, and keeps branches and thread history. Mobile offers the same inventory and safe cleanup in each environment’s Settings page.

Code: [`WorktreeInventory.ts`](../apps/server/src/git/WorktreeInventory.ts) and [`WorktreeInventory.tsx`](../apps/web/src/components/settings/WorktreeInventory.tsx). User guide: [Review worktree storage](user/project-settings.md#review-worktree-storage).

## Web fetch and search previews

Web tool calls record whether they read a page or ran a search. A fetch row reads
`Fetched docs.github.com › … › page`; its hover card and expanded row show the page as a linked
breadcrumb with its HTTP status, what the agent asked of the page, and the answer as markdown. A
search row reads `Searched “query”`, and its details list the ranked hits with their path and
snippet, plus any summary the provider wrote. Claude, Codex, OpenCode, ACP agents (Grok and the
registry agents) and Muse fill these in. Calls stored before this, including Claude fetches that
saved the raw WebFetch JSON, are read through the same view. Mobile shows the same fields in its
row details and inspector.

Code: `packages/client-runtime/src/work-log/webTool.ts`, rendered on web by
`apps/web/src/components/chat/WebToolDetail.tsx`.

## Quick message

A system-wide shortcut in the desktop app opens a floating window over any app, with the same
composer as the main window, on the local environment of this computer. Turn it on and record the
shortcut in **Settings → General → Quick message**. The window follows the app's theme, fonts, and
contrast. Press the shortcut again soon after hiding it and it reopens where it was, with any draft
you were writing. Hidden for longer, it opens a new draft. **Start a new draft** in the same
settings section sets how long that is: every time, a minute (the default), longer, or never.

New drafts in the window start on **Auto** when the environment offers a no-project home, so the
agent moves the thread into the project it picks. Switch to **No project** and a sent thread starts
in the **Quick messages** thread group, so quick questions stay out of the Threads list, unless the
composer's group chip picks another; pick a project in the window first and the thread starts in it. The group is passed as `groupName` on `orchestration.launchThread`
([ThreadLaunchService.ts](../apps/server/src/orchestration-v2/ThreadLaunchService.ts)).
The bar under the composer (worktree, branch, access level) starts hidden; a button in the
composer and `mod+shift+u` toggle it.

From a thread that already exists, open it in the main window; the floating window hides and next
opens a new draft. Settings and other pages that belong to the main window open there instead, and
the floating window hides once the main window has them. If the local environment is off, or you
still need to sign in, the shortcut shows that notice.

See [the user guide](user/keybindings.md#quick-message).
Code: [DesktopQuickMessage.ts](../apps/desktop/src/quickMessage/DesktopQuickMessage.ts) and
[DetachedChatShell.tsx](../apps/web/src/components/detachedChat/DetachedChatShell.tsx).

## HTML pages can link a generated bundle

`html_preview` and `html_render` also inline a local stylesheet or script that a page links by
absolute path (`<link rel="stylesheet" href="/abs/x.css">`, `<script src="/abs/x.js">`), when
the file's first line is the asset marker. Upstream inlines only local images. This lets
`vp run render-mock` build feature mocks from the web app's real components and stylesheet, a
bundle too large to pass as page text. The page theme also carries the reader's whole palette
under the web app's `--app-theme-*` names, so such a mock wears the reader's theme the way the app
does. Files without the marker are refused, so a page cannot pull
an arbitrary `.js` or `.css` file, such as one holding secrets, off the host.

Code: [HtmlRender.ts](../apps/server/src/htmlRender/HtmlRender.ts) and
[render-mock.ts](../apps/web/scripts/render-mock.ts). Agent guide:
[mock-t3-feature](../.agents/skills/mock-t3-feature/SKILL.md).

## Citation and context chip appearance

Web and desktop retain compact, rounded chips with a border and tinted background for
citations, file references, and other context attachments in messages and the composer.
The shared [ContextChip](../apps/web/src/components/ContextChip.tsx) keeps these references
visually distinct from surrounding prose.
