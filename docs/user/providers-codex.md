# Codex

Use your ChatGPT plan or an existing Codex CLI login to code in T3 Code.

## Set up Codex

Connect during onboarding or in **Settings → Providers**. For a remote machine,
select that environment first. T3 Code handles Codex installation; sign in on
OpenAI and allow sharing of your ChatGPT plan.

Use **Sign in to Codex** in **Settings → Providers** to use the CLI’s own sign-in. The Welcome page also offers CLI setup when it is available.

- **Same computer**: OpenAI's sign-in page opens in your browser. Sign in with your ChatGPT account and T3 Code updates.
- **Another device**: T3 Code shows a code. Open the link, enter the code, and sign in. The first time, turn on device code sign-in in your ChatGPT security settings.
- **API key**: Choose **Use API key** instead of **Sign in** and paste your key.
- **Your own login**: You can also run `codex login` on the environment's machine. To use a custom binary or `CODEX_HOME`, set **Command** or **Config folder** in a Codex provider's settings. See [provider setup](./install.md#providers).

Manage shared usage and credits in ChatGPT through **Manage usage** in T3 Code.
If a request uses a feature that ChatGPT sharing does not support, use another
provider for that request.

Fast and Ultrafast speeds are unavailable with this connection. To use the speed
options your account supports, [use an existing Codex login](#use-an-existing-codex-login).

When reconnecting, choose the same account in T3 Code and on OpenAI's sign-in
page. Disconnecting stops running threads but keeps their history and lets you
reconnect later.

If remote sign-in cannot return automatically, paste the full URL from the final
localhost page into the sign-in panel, even if that page could not load.

## Use an existing Codex login

T3 Code can use your installed Codex and its existing login. Run `codex login`
on the environment's machine to sign in. [Provider setup](./install.md#providers)
covers installation and custom configuration.

Running `codex login` does not change a managed ChatGPT connection. In
**Settings > Providers**, add a Codex instance, choose **Configure manually**,
and complete the wizard. Then select that instance from the thread's model
picker. See [Use multiple accounts](#use-multiple-accounts).

## Allow more time for provider checks

If an authenticated Codex installation reports “Timed out while checking Codex
app-server provider status,” set `T3CODE_CODEX_PROBE_TIMEOUT_MS=60000` in the
T3 server's environment and restart it. See [Provider check timeouts](./install.md#provider-check-timeouts)
for configuration and other providers.

## Generate images

Codex can generate images directly in a T3 Code thread when your Codex version,
model, and account support native image generation.

If Codex reports that its image tool is unavailable, image generation may be
disabled in its configuration. In **Settings → Providers**, edit your existing
Codex provider and add this to **Launch arguments**, keeping any other arguments:

```text
-c features.image_generation=true
```

This enables the feature for that T3 Code provider without changing your shared
Codex configuration. You do not need another provider instance or a separate image
API key. The flag does not add image support to an unsupported model or account.

Launch arguments apply to Codex sessions started after you save them. Start a new
thread with the same Codex provider and ask it to generate an image. The completed
image appears in the thread.

## Generate audio

To generate audio, type `$sound` in a Codex thread, select **Sound**, and describe the clip. Try “Make a five-second stereo loop of rain falling on a tent.” T3 Code saves the WAV in the thread. Open it to play or download it. The Sound plugin must be installed and enabled for the Codex account on that environment.

## Use multiple accounts

Add another ChatGPT account in **Settings → Providers**, then select the account
from the thread's model picker. Compatible accounts can continue the same thread.
Connecting accounts through T3 Code leaves your CLI login unchanged.

### Multiple CLI logins

A shared Codex home with a shadow home lets work and personal accounts continue
the same threads. The accounts share Codex sessions and configuration while keeping
their own login and available models.

Keep your first account in `~/.codex`. On the environment's machine, sign the
second account into a fresh directory:

```bash
mkdir -p ~/.codex_personal
CODEX_HOME=~/.codex_personal codex login
```

Then add a second Codex instance in **Settings > Providers**:

| Instance       | Config folder | Account folder      |
| -------------- | ------------- | ------------------- |
| Codex Work     | `~/.codex`    | Leave empty         |
| Codex Personal | `~/.codex`    | `~/.codex_personal` |

![Settings → Providers with a Codex instance selected; its Config folder and Account folder fields are highlighted](./images/provider-instance-card.webp)

Both instances must use the same **Config folder**. T3 Code prepares the shared
state in the shadow directory; do not populate it by copying your whole Codex
home.

The shadow account needs its own `auth.json` file. If Codex uses an OS credential
store, configure file storage for this setup. See
[OpenAI's credential storage guide](https://learn.chatgpt.com/docs/auth#credential-storage).

## Connect a ChatGPT account

Use the Codex CLI sign-in above for a better experience. It gives you Fast and Ultrafast speeds, image generation, audio input on models that support audio, Codex subagents, and your 5-hour and weekly usage limits in T3 Code, all with your same ChatGPT subscription. A ChatGPT account connection runs T3 Code's own copy of Codex without those features. Connections you made earlier keep working.

To move a connection to the Codex CLI on web or desktop, open it in **Settings → Providers** and choose **Switch** under **Switch to Codex CLI**:

- Finish running threads first. Switching stops them, keeps thread history, and continues each thread in a new session from a summary.
- The main Codex provider uses the Codex CLI sign-in on that environment. It may be a different account or an API key, so check the account on the page before you start a turn. If the CLI is missing or signed out, install it and sign in on the same page.
- Other connections keep their own account folder and CLI sign-in.
- Choose **Switch back** on the same page to return to the ChatGPT connection.

To add a connection anyway, open **Settings → Providers → Add provider → Codex** and choose **Connect a ChatGPT account instead**. On mobile, choose **ChatGPT** in **Add provider**.

- **Usage limits**: **Manage usage** opens shared usage and credits in ChatGPT.
- **Remote sign-in**: If sign-in doesn't return automatically, paste the full `localhost` redirect URL into the sign-in panel.
- Signing out stops running threads while preserving history.

Use a completely separate **Config folder**, with no shadow home, when you want
separate Codex sessions and configuration. That instance cannot continue threads
from the other home.

## Let Codex work longer

Choose **Persistent** under **Reasoning** in the model picker to let Codex work longer on a task. This can use up your limits faster. Choose another level to turn it off. Only models and accounts that offer Persistent show it.

## Switch accounts in an existing thread

Open the model picker and choose the other account from the account menu in its
footer (shown when more than one Codex account is enabled). T3 Code offers compatible Codex
instances that share the thread's **Config folder**. Changing accounts does
not move the conversation into a separate Codex home. The transcript marks the
switch with the two account names. Once the thread has started, accounts that
do not share that home are marked **New tab**. Choosing one opens a new tab on
that account, with a summary of the chat and a copy of your draft, and the new
tab's fork row names both accounts.

If the account is missing from the picker, compare the home paths in provider
settings. If two instances show the same unexpected account or models, check their
reported accounts, refresh provider status, and confirm the second instance has
its own shadow path and login. A shadow-home conflict usually means the directory
contains a copied Codex setup. Use a fresh shadow directory and sign in again.

## Answer questions while Codex works

Codex can ask a question and keep working. Answer it in the thread's question
panel. The answer becomes a new message: it reaches the active turn, or starts
another turn if Codex has finished. Unanswered questions survive reconnects.
If you do not want to answer, dismiss the question from its panel. Dismissing
closes it without sending anything to Codex. This requires a Codex version that
supports async questions.

## Approve app access

Codex tools can request access to another app. Respond to the named app's request
in the thread on web, desktop, or mobile. Some tools offer access for one request,
the current session, or permanently. See [Permission modes](./permission-modes.md)
for command and file approvals.

## Sign in to an MCP server

When an MCP server you added to Codex needs you to sign in, open **Settings → Tools** and select
**Sign in** next to the server. Approve access on the page it opens. Your browser then goes
to a page that may not load, especially when Codex runs on another machine: copy that page's
address, paste it into T3 Code, and choose **Finish sign-in**. Codex reconnects the server in that
thread and keeps the sign-in for other threads on the same Codex instance; an instance with its own
home, such as a second account, may need to sign in separately. Signing in needs permission to
manage providers.

## Use the OpenAI Chrome extension

Connecting ChatGPT in **Settings → Providers** signs in the Codex provider.
Using your signed-in Chrome profile through the extension requires a browser
connection for the current Codex thread.

If a T3 Code thread reports `The browser access host is unavailable`, its browser
host is unavailable; this does not identify an extension connection failure.
For a task that requested Chrome, follow [OpenAI's setup guide](https://learn.chatgpt.com/docs/chrome-extension),
then select Chrome in a Codex chat in the ChatGPT desktop app.
If the task runs on a remote environment, `localhost` in the desktop browser
refers to your computer. Forward the remote page's port or use a URL reachable
from your computer before repeating the task. Connecting to T3 Code through a
relay or tunnel does not by itself expose that page. T3 Code's built-in browser
preview uses its own browser session.

## Use Daybreak

Models with cyber access programs show a Cyber Access option in the model
options. It starts on Standard, or on Daybreak when `config.toml` in your Codex
home sets `daybreak = true` or the model only runs under Daybreak. Your choice carries
over to new threads. Custom models do not offer it. If Codex rejects a turn
because your login lacks the program, switch Cyber Access back to Standard or
sign in to Codex with an account that has it.

## Codex says I hit a usage limit

When Codex stops on a usage limit, the thread names the window that ran out and
when it resets, when Codex reports them. On a workspace plan the message also
says whether your workspace owner needs to add credits or raise the spend limit
to continue sooner.

The thread keeps its work and offers a way to pick it back up:

- **Resume at reset** continues the same session about a minute after the
  reset, even if no app is open. **Cancel auto-resume** turns it off again. It
  appears only when Codex reported a reset time. **Snooze until reset** hides
  the thread until then.
- **Resume now** continues straight away, for example after your workspace
  added credits. Pick another model in the composer first to continue there
  instead of on the limited account.
- **Continue in new tab** (web and desktop) forks the chat into a new tab on
  another account or model, carrying this conversation over. See
  [Switch accounts in an existing thread](#switch-accounts-in-an-existing-thread).

To stop at the allowance instead of continuing on credits, use **Stop at
subscription limit**. See [Stop at subscription limits](./usage.md#stop-at-subscription-limits).

Scheduling and cancelling an automatic resume are noted in the stopped turn.
Sending any new message also moves the thread past the stop. See
[Inspect agent work](./thread-sidebar.md#inspect-agent-work) for the settings
that schedule or snooze every limit stop by default.

## Send feedback to OpenAI

In an existing Codex thread, send `/feedback` with an optional description, for
example `/feedback The agent stopped before finishing the tests`. This uploads
the conversation and Codex logs to OpenAI. The returned thread ID can be shared
with OpenAI support.
