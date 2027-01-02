# Settings sync

Keeps server settings the same on the user's linked machines. Each server does it, so no window has to be open. User guide: [settings-sync.md](../user/settings-sync.md).

- [`SettingsSync.ts`](../../apps/server/src/settingsSync/SettingsSync.ts) is the service. [`reconcile.ts`](../../apps/server/src/settingsSync/reconcile.ts) decides, without side effects, what a machine passes on and takes. [`packages/shared/src/settingsSync.ts`](../../packages/shared/src/settingsSync.ts) holds which settings sync and what counts as dangerous.

## Adding a setting

`SERVER_SETTING_SYNC` has to name every key of `ServerSettings`, so a new one does not compile until someone decides. Choose `syncs` unless the setting names a path, app, device or server of one machine, changes how others reach it, can hold a credential, or is keyed by project id. Choose `entries` for a record of named things, so two machines can each add one while apart.

If a change to it can loosen what agents may do, run commands, delete something, cost money, send data or open the machine to others, add it to `GUARDS` in the same file. Any other goes in `UNGUARDED_SETTINGS`, and it does not compile until it is in one of them. Everything else follows from those two: the question asked, the preview, and what may travel.

## How machines agree

The state is a set of registers, each a value with the time and machine that last set it. The latest wins. Merging in any order, any number of times, gives the same result, so there are no conflicts to resolve, no echo, and changes can travel through a machine in between.

- A stamp is always later than every stamp its machine knew, so a slow clock cannot lose a change and one that ran ahead does not block later ones. After a clock was far ahead, two changes made while apart may not be ordered by time.
- `seen` is what each setting was here at the last look. A change is a difference from it. `covered` names the settings it says anything about: one that was excepted until now, or that an update just added, is not a change made here.
- Each time sync is turned on makes a new `generation`, and machines only exchange within one. A machine that was away while sync was turned off and on again cannot bring old values back. Members remember the generations that `ended`, which tells such a machine that its sync is over and lets it join the new one.
- A machine that was taken out has no more say with those that know, even before it does itself. They keep telling it. One that has not heard yet still takes its changes and passes them on, except that nobody else takes a dangerous one from it.
- A register holds its value even at the default, because versions can differ in what that is. Compare with `sameRegister`, since settings.json leaves defaults out.
- A machine taken back into a sync joins it anew: it drops its own state for the others', so what it changed in between is not passed on. Until it has heard, which the stamp of its `machines` entry shows, nobody takes its state.
- Values cleared because their provider was removed on one machine are not a change. The others still have it. `missing` names the providers that were gone before, so removing a favourite of one is a change.
- A settings.json that went missing means settings were lost, so the machine takes the others' values. Loading or a save can write a new one in its place first, so the settings service leaves a marker beside it until sync accepts the new file. An unreadable one sends and takes nothing.
- A setting or value this version does not know is kept in the state and passed on untouched. Where it can read only part of a value it takes that part and names the register in `unread`, so the rest is taken after an update. What an update newly fills in is no change by the user.

Machines trade with `POST /api/links/settings-sync` after a change and every minute. Links are one-way, so either side may ask, and the answer carries what the asker lacks. Asking does not renew a link.

## What may loosen a machine

A dangerous value is taken only when it came straight from the machine that set it, over that machine's own full-access link. Such a link could set it directly anyway. Through a less trusted link, or through a third machine, it stays `held: untrusted` until its author delivers it. The same goes for the end of an exception, which can loosen a machine as much as a value can.

The name on a change proves nothing, because any member can write any name. So a machine lists what it answers for in `vouched` when it sends its state: only what was done on it. One that invites another answers for everything it trusts itself, since the user agreed to the preview.

A dangerous change is passed on only when the user is known to have made it: in a client with access rights, or by answering T3 Code's question. settings.json can be edited by anything that runs as the user, so a loosening found there stays on that machine as `unsent`. What the user agreed to is a value, not a setting, and counts once: `vouch` gets the exact values and forgets them after that look. A save that changes one part of a setting vouches for the setting only if that part is all that differs from what the others have.

Agents change settings through [the settings tools](../../apps/server/src/mcp/toolkits/settings/handlers.ts), which compare with both this machine's value and the one the others have. Comparing only with this machine's would let an edit of settings.json followed by the same value through the tool go everywhere without a question. The question shows both differences, and a dangerous value is never cut short in it. `t3` uses the same tools, and `settings.update` refuses the command's own session until the user answered in the terminal.

An agent with a shell that runs as the user can imitate the user in a terminal. Nothing here prevents that, as nothing prevents it from editing the file. The confirmations stop what an agent does by itself.

## Credentials

Settings that can hold one are of kind `secret` and never become registers, so they are in no request, snapshot, preview or comparison. Adding credentials to a setting of another kind would send them.
