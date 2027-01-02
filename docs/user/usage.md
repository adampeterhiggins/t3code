# Usage and limits

Open **Usage** from the usage footer's popover (the sidebar's Usage button on narrow screens) or
the command palette, or press `mod+u` on web and
desktop when the terminal is not focused. Press it again to close Usage. Customize
**Usage: Toggle** in
**Settings → Keybindings**.

On mobile, choose **Usage** in the workspace navigation.

## Understand your usage

**Usage** combines Codex, Claude Code, Grok Build, GitHub Copilot, Devin ACP, OpenCode, Antigravity, Pi, Muse Code, and Cursor history
from your connected environments. It shows token use, cache savings, model breakdowns, and estimated API-equivalent
cost, split by token type and by speed. These estimates are not your subscription bill.
**Premium** is what Fast and Ultrafast requests cost above standard rates. Cost that cannot be
split, such as a provider-reported cost for a model without public rates, shows as **Other**.
Select a model under **Breakdown** to see its trend, cache hit rate, and cost per million tokens.

- **Cache savings** compare the price of cached input with the full input price. A provider can report the total charge even when those rates are missing. Usage then shows **Unavailable** for savings. A partial amount covers only the cached input with known rates.
- **Show in Usage**: T3 Code reads an agent's local history only for agents you have turned on and allowed. The first time you open Usage, it asks which agents to include; change your answer per agent with **Show in Usage** in **Settings → Providers**. Grok Build, OpenCode Go, and Antigravity limits, Claude reset credits, and matching Claude limits to your account read the agent's sign-in, so they also wait for this permission.
- **Retention**: Servers keep scanned usage history for **92 days** by default (preserving Claude history after Claude's 30-day cleanup). Change `usageHistoryRetentionDays` in `<t3-home>/userdata/settings.json` (e.g. `365` or `"unlimited"`; views show up to 90 days).
- **Legacy Grok Build ACP**: Usage history stays visible for instances previously granted usage access.
- **Custom data directories**: Honors `CODEX_HOME`, `CLAUDE_CONFIG_DIR`, `GROK_HOME`, `COPILOT_HOME`, `PI_CODING_AGENT_DIR` / `PI_CODING_AGENT_SESSION_DIR`, `OPENCODE_DATA_DIR`, `ANTIGRAVITY_DATA_DIR`, and `XDG_DATA_HOME` (Muse). Use absolute or `~/` paths. Set `T3CODE_HOST_ID` to pin a container's host identity.
- **Exclusions**: Codex and Claude Code 2.0.63+ text-generation runs (titles, commits, PR text, review guides) are not included.

Devin records come from the Devin CLI's local session history, so they include sessions run
outside T3. Use the provider filter above the breakdown to focus the chart and tables, and
use the download button to export the current window as CSV. The page can optionally show official
Devin organization ACUs in a separate section when a `cog_...` service key with
`ViewOrgConsumption` permission and `DEVIN_ORG_ID` are configured on the server; ACUs are never
combined with token-cost estimates. The normal CLI login is not an account-usage credential.

## See your year in Wrapped

**T3 Code Wrapped 2026** is a short story about your year: your models, your hours, and what your agents did across all your computers. It ends with a card you can share.

- **Open it**: Click the gift in the sidebar, run **Open Wrapped 2026** from the command palette, or type `/wrapped` in the composer. On mobile, it is at the top of **Usage**.
- **All your computers**: Every connected environment counts. One that is offline still counts if this device read it before. An environment on an older T3 Code is read from its threads, so some numbers are missing.
- **Other tools**: Wrapped can compare T3 Code with what your agents cost everywhere. That uses the same permission as Usage, so it asks first. Changing it later in **Settings → Providers** changes both.
- **Prices** are API-equivalent estimates, not what you paid, and start when T3 Code began storing token counts.
- **Privacy**: Rankings are looked up on your device, so Wrapped itself sends no numbers anywhere. The card has no project names, computer names, or prices.

## Read usage from the CLI

Run these commands on the machine hosting your T3 Code server. Each prints one JSON object for the running local environment. Use `--base-dir /path/to/t3-home` or `T3CODE_HOME` to select another local server.

```sh
t3 usage limits
t3 usage tokens
t3 usage cost --since 2026-09-01 --until 2026-09-26
```

`limits` reads cached quotas, counts duplicate accounts once, and reports remaining percentages, reset times, and when each account was checked. HTTP quotas appear under `quotaSources`. Check `notices` for failed readings. The command never refreshes providers or spends reset credits.

`tokens` and `cost` report daily totals by model. Each date defaults to today in UTC. Both dates are inclusive. Token totals count reasoning tokens once. Costs estimate what the same usage would cost at API rates. In `cost`, check `cacheSavingsStatus` before using `cacheSavingsUsd`. Check `unpricedRecords` for records with no known price and `accessRequests` for providers awaiting usage access in the app.

## Custom model prices and filtering

Totals depend on the history available on each server. Grok turns without a saved completed-turn
record are missing from the totals.
Text generation (thread titles, commit messages, PR text, branch names and review guides) is not in
the totals for Codex or Claude Code 2.0.63 and newer, because those runs save no session history.

The server keeps scanned usage history for 92 days by default. Claude Code deletes its own
transcripts after 30 days, so for older Claude usage this history is the only record left. To keep
it longer, set `usageHistoryRetentionDays` in `<T3 home>/userdata/settings.json` to a number of days
such as `365`, or to `"unlimited"`. Usage views still show at most 90 days. Lowering the value
prunes older history on the next refresh, and raising it again does not bring pruned history back.
While `settings.json` cannot be read, nothing is pruned.

OpenCode reads its SQLite database and older JSON history. Antigravity reads local conversation
databases, including T3-managed profiles. Set `OPENCODE_DATA_DIR` or `ANTIGRAVITY_DATA_DIR` on the
server to read a different data directory; comma-separated paths read multiple directories.

Cursor reads account usage from Cursor's dashboard API with each Cursor account's own sign-in or
`CURSOR_API_KEY`, and with the CLI login saved on the server. This includes headless T3 sessions and
desktop usage across machines; the same account counts once, however many accounts or connected
environments are signed in to it. Without a readable sign-in or CLI login, T3 shows a notice instead
of incomplete local totals. T3 does not estimate missing tokens from conversation text.
On macOS without a T3 sign-in, choose **Enable Cursor usage** on Usage to allow T3 to read your existing CLI login
from Keychain. You can turn it off in **Settings → Providers → Usage providers**. macOS may ask
you to allow access on the server Mac.

Usage includes each configured account's history, including disabled accounts. Custom homes follow
the account's home setting or its `CODEX_HOME`, `CLAUDE_CONFIG_DIR`, or `GROK_HOME` environment
variable. Pi reads `~/.pi/agent/sessions`, or the `sessions` directory under
`PI_CODING_AGENT_DIR`. Set `PI_CODING_AGENT_SESSION_DIR` to read a different session directory.
To include sessions saved through `--session-dir` or Pi's `sessionDir` setting, set this environment
variable to the same directory. Pi includes recorded tool and summary costs under `Tools/summaries`.
Muse Code reads native session history, including child sessions, from the home reported by the
configured Muse CLI. Its environment settings, including `XDG_DATA_HOME`, apply. Models without
known prices still contribute tokens and appear as unpriced; set custom prices to estimate their cost.
Use absolute paths or `~/` paths in the account's environment settings; relative environment paths
depend on each project's working directory and cannot be reliably discovered by Usage. Accounts
sharing a history directory count once.

The server saves its first hostname in `<T3 home>/usage-host-id`, so a recreated container keeps
its usage identity when T3 home is persisted. Set `T3CODE_HOST_ID` to choose the identity
explicitly.

When your app and server support different providers, usage totals may cover only the providers
your app understands. Update the app to include newly supported providers.

On web and desktop, use the environment dropdown to filter costs, tokens, and limits. All
environments are selected by default. The dropdown shows which environments are still scanning;
results appear as each one responds, and figures still updating are dimmed. Cursor shows its last
saved totals first, then updates them when Cursor's API responds.

If recent work is missing or a new model shows no cost, refresh to rescan session history and
update model pricing.

## Set custom model prices

On web or desktop, open the environment dropdown on **Usage**, then choose **Model prices** to add,
edit, or reset a model's estimated price. **Apply to** starts with your current Usage filter;
choose all environments or select individual destinations. Enter the exact model ID and USD
rates per million input and output tokens. You can enter any model ID, including models
without public pricing. When a model on **Usage** has no known price, select it under
**Breakdown** and choose **Set price** to open this table with that model added.

Cache read and cache write rates are optional and use the input rate when blank. Enter `0` for
tokens that are free. Saved prices replace automatic pricing for all of that environment's
history and are shared with clients connected to it. When environments have different prices,
cells show **Mixed**. Edit rates directly in the table, then choose **Save changes** to apply all
edited rows. Untouched cells keep each environment's rate. Select one environment to inspect its
prices. **Reset to automatic** marks a model's override for removal when you save; you can undo
it before saving.

To count one model as another, such as a preview model under its released name, enter the target
model ID under **Map to**. The mapped model no longer appears on **Usage**: its tokens and cost
move to the target model and use the target's price. Clear **Map to** or reset the row to show
the model on its own again.

Each destination reports whether the change saved. Offline or unavailable environments are
marked **Not saved**. Reconnect them and choose **Retry failed saves** to finish the same change
without writing again to environments that already saved. Changes are not queued after you close
the dialog.

## Show only some models

To count only some models, or to leave some out, add `usageModelFilter` to the server's
`settings.json` in its `userdata` directory, such as `~/.t3/userdata/settings.json`:

```json
{
  "usageModelFilter": {
    "include": [{ "provider": "claude", "model": "orbit-1" }, { "model": "orbit-2" }],
    "exclude": [{ "model": "drift-9" }]
  }
}
```

`include` keeps only the listed models and `exclude` leaves the listed models out. `provider` is
one of `claude`, `codex`, `cursor`, `grok`, `opencode`, `antigravity`, `pi`, or `muse`; omit it
to match a model ID from any provider. Use the model ID that Usage shows without **Map to**, such
as a provider-prefixed ID for Pi. Filters apply before **Map to**, so a model you leave out is not
counted under its mapped name. Usage applies each environment's own filter. Remove the setting to
show every model again.

If the setting is invalid, Usage ignores it and shows every model, and the next save of any other
setting removes it from `settings.json`.

Use `/usage-limits` for the current model. Pure API keys rarely report quotas. Antigravity can count the same Google account once per environment. It hides Claude and GPT limits until you use some of them. To always see them, turn on **Other models** in the **…** menu next to Antigravity. **Use reset** spends banked Codex or Claude reset credits where supported.

## Track subscription limits

Open **Usage → Limits** to see pooled subscription quotas by provider across connected
environments and hubs. Use the environment and provider filters to narrow the list.
If Claude, Codex, Cursor, Devin, or Grok reports a service problem, select the warning
to open the provider’s status page.

Select an account segment or row to inspect its plan and reset times. Select **Use reset**
and confirm to spend a banked Codex or Claude credit. Claude resets are unavailable with
macOS Keychain logins.

T3 Code counts the same account once across machines when it can match the sign-ins.
Antigravity 1.5.22 or newer reports Gemini and shared Claude/GPT limits for Google
sign-ins. The same Google account can appear once per environment.

Opening Limits checks the selected connected environments automatically. Each client waits at
least five minutes between automatic checks of an environment, including after a failed check.
If a window still looks stale, refresh Limits to re-check every provider and hub.

Pick `/usage-limits` from the composer's command menu, or send it as a message, to check the
current model's limits without leaving the conversation. The result opens above the composer and
closes when you dismiss it or send your next message. It uses the same snapshot as **Usage → Limits**, so it does not run the agent or refresh
anything. The command is offered only for providers that appear under **Usage → Limits**.

To keep them in view on web and desktop, turn on **Usage limits** in **Settings → Appearance → Thread details**, or right-click the thread details card. Drag the grip at an item’s left edge to reorder it.
The bottom of the thread details card then shows how much is left in each limit window of the
current provider account. Some windows, such as a weekly Opus limit, count only one model. Hover a
row to see when it resets and your pace. Turn on **Context window** to also show the thread's
context use against the model's limit. A tick on the bar marks where the provider compacts
automatically, when it reports that point.

On web and desktop, a bar along the bottom of the main view, between the sidebar and any open
side panel, shows each provider's busiest limit as
a percentage used and the time until it resets. With several accounts for one provider, it shows
their combined reading. Hover an entry to see every window for that provider or account. The
arrow at the left of the bar opens the full panel: **Compact** lists each shown account on its own row
and opens its windows beside the list, **Detailed** shows those accounts at once. Claude's
**Extra usage** shows the amount spent against your monthly cap. Show or hide the bar with the
footer button at the bottom of the sidebar, `mod+alt+u` (`usage.toggleFooter`), the command
palette, or **Usage footer** in **Settings → Appearance**.

The sliders button at the top of that panel, or the rows under **Usage footer** in **Settings → Appearance**, customize the bar: pick which providers the bar and the panel show,
show one entry per account instead of one per provider (useful with several Cursor accounts,
where you can also hide single accounts from both), show the percent left instead of used, and turn the
reset time and provider names on or off. Under each provider, **Limit** picks which of its limits the bar shows, such as Claude's Session and Weekly; it shows the busiest one unless you choose. If you hide everything, the bar shows **Usage** so you
can open the panel and turn them back on.

OpenCode 2 servers with usage reporting show Go allowances and Console budgets for the
connected workspace. A local server can also report Go allowances using an OpenCode Go API
key. Set `OPENCODE_API_KEY` in the OpenCode instance's **Environment variables**, then refresh
provider status. A Console browser sign-in alone does not report allowances. Cursor reports
its monthly allowance, including separate Auto and API usage, for each account using `CURSOR_AUTH_TOKEN` when set, then its own T3 sign-in or
`CURSOR_API_KEY`, then its CLI login. On macOS, this includes the default Keychain login after you enable Cursor
usage. Sign-in, API key, and Keychain login report limits only with Cursor's default API endpoint. If you configure
a custom Cursor endpoint, use an explicit token or file-based CLI login for limits.

Grok reports the remaining subscription allowance and reset time for its current billing period
after signing in with `grok login`. Explicit `XAI_API_KEY` connections and custom authentication
or endpoint configurations do not report subscription limits.

Muse Code reports its session and weekly windows and its tier once the Muse CLI has run in a thread.
Until then it shows no limits. Readings are not kept across a server restart.

API-key accounts may not report subscription limits. This also applies to Claude connections
using a proxy through `ANTHROPIC_AUTH_TOKEN`.

On iOS or Android, add the **Subscription usage** widget to see Codex and Claude quotas
from your home screen.

## Stop at subscription limits

Claude, Codex, and Cursor can keep working past a used-up subscription allowance on paid usage:
Claude's extra usage, Codex credits, or Cursor on-demand usage. For unattended work, **Stop at
subscription limit** stops a thread at the allowance instead.

- To protect every Claude, Codex, and Cursor thread on the selected environments, including
  delegated threads, enable it in **Settings > General** (**Settings > Threads > Usage limits** on
  mobile). It overrides a thread's own Off, and enabling it checks running sessions immediately.
- For selected threads only, leave that setting off and enable **Stop at subscription limit** in the
  thread's model options or its right-click menu (long-press on mobile). Changing it also applies
  to a turn that is already running. Agents can set `stopAtSubscriptionLimit: true` through model
  options. A protected thread's delegated threads are protected too, on any Claude, Codex, or
  Cursor model, and its agent cannot turn that off. Turning a thread's option on or off later does
  not change delegated threads it already started.

T3 checks fresh usage before each protected turn and refuses to send the prompt if an allowance is
used up or usage cannot be read. While a turn runs, it stops the turn when the provider reports the
allowance used up: Claude and Codex report this as they work, and Cursor is rechecked about once a
minute. A stopped turn appears as **Limited** with the usual **Resume now**, **Resume at reset**, and
**Snooze until reset** controls. Resuming keeps the guard; switch provider or turn the guard off to
allow paid usage.

The guard needs subscription usage from the account, so API-key connections that do not report
limits cannot use it. For Cursor, that includes a configured `CURSOR_API_KEY`; on macOS a CLI login
also needs Cursor usage enabled. Cursor checks only the allowances the thread's model draws from:
Grok, Composer, and Auto use the Cursor Models allowance and then the API allowance, so they stop
once both are used up, and other models stop when the API allowance is used up. Provider reports
can arrive late, so this guards against unattended spending but does not guarantee zero paid
usage.

## Connect a CLIProxyAPI hub

To see pooled accounts, open **Settings → Providers → Usage sources → Add source → CLIProxyAPI hub**. Choose the
environment that will connect to the hub and enter its URL and management key.

The accounts appear under **Usage → Limits**. Codex, Claude, Grok, Devin, and Kimi
accounts on the hub report their subscription windows. Codex accounts show banked reset credits;
select an account and choose **Use reset** to redeem one. No hub plugin is required.

This connection supplies usage information; configure
the provider separately to send agent requests through the hub. A thread uses the hub's limits and
reset times only when its provider's endpoint has the same address as the hub, for example
`http://127.0.0.1:8317` for both. Remove the hub from the same settings section when you no longer
need it.

## Connect an HTTP quota source

In **Settings → Providers → Usage sources → Add source → HTTP quota source**, choose the environment that can
reach your quota server and enter the full endpoint URL. If the endpoint requires authentication,
supply a bearer token. The selected T3 environment sends a read-only GET with
`Accept: application/json` and shows the result in **Usage → Limits**.

Return JSON in this format, with stable IDs for accounts and their windows.

```json
{
  "version": 1,
  "accounts": [
    {
      "id": "primary",
      "label": "My coding plan",
      "providerInstanceId": "work-codex",
      "windows": [
        {
          "id": "monthly",
          "kind": "monthly",
          "label": "Monthly budget",
          "usedPercent": 35,
          "resetsAt": "2026-12-01T00:00:00Z"
        }
      ]
    }
  ]
}
```

Set `kind` to `session`, `weekly`, `monthly`, or `other`. Use a percentage from 0 to 100 and
omit `resetsAt` when the reset time is unknown. Your quota server handles the upstream provider
credentials and APIs. Set the optional `providerInstanceId` to the exact instance ID configured for that environment
in **Settings → Providers**. The account’s quota windows then appear in the
thread details usage card on web and desktop when that instance is selected. Accounts without
a binding still appear in **Usage → Limits**.

## Subscription usage widget

Add **Subscription usage** from your iOS or Android widget gallery to see remaining Codex and
Claude quotas. Tap it to open **Usage → Limits**; on Android this works while T3 is running in
the background, otherwise open the app from the launcher. On iOS, use **Edit Widget** to choose
Session, Weekly, or both for each provider. Reopen T3 to refresh expired readings.

## Keyboard shortcuts

On web and desktop, open Usage from the command palette. While on Usage,
press `C`, `T`, or `L` for Cost, Tokens, or Limits while not typing in a field.
Use `Ctrl+Shift+1/2/3/4` (`Cmd+Shift+1/2/3/4` on macOS) for the past
24 hours, 7 days, 30 days, or 90 days. Period shortcuts do nothing on Limits.
Press `Escape` to return to the previous page. Customize these shortcuts in
**Settings → Keybindings**.
