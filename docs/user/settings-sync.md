# Keep settings the same on your machines

Settings sync keeps T3 Code's settings the same on your linked machines. Turn it on once, and a
change on one machine reaches the others, whether you make it in Settings, with `t3`, or by asking
an agent. Your machines do this themselves, so T3 Code does not need to be open.

The machines must be [linked](./remote-access.md) with full access, in at least one direction, and
run a T3 Code with settings sync.

## Turn it on

Choose whose settings all machines start from. T3 Code lists every setting that changes on each
machine, and changes nothing until you agree.

```sh
t3 settings sync on --from studio
```

Or ask an agent: "Keep my settings the same on all my machines, starting from this one." You then
confirm it in the thread.

Link another machine later and run the same command to add it. You see what changes there first. A
machine that already syncs with others joins from there: add this one on one of them.

## Keep one machine's own value

Every setting syncs until you say otherwise, including ones added in later versions.

```sh
t3 settings sync keep-own branchNamePrefix --for laptop   # laptop keeps its own
t3 settings sync keep-own branchNamePrefix                # every machine keeps its own
t3 settings sync follow branchNamePrefix --for laptop     # sync it there again
t3 settings set branchNamePrefix me/ --only-here          # change it here and keep it here
```

`t3 settings sync status` lists the exceptions and says how each machine stands.

## When machines are apart

A machine that is off or out of reach gets the changes when it is back. If you changed the same
setting on two machines in the meantime, the later change wins on both. Changes to different
settings are all kept, and so are different thread groups added on each.

`t3 settings sync off` stops it. Every machine keeps the settings it has at that moment.

## What does not sync

- **What belongs to one machine:** its name and icon, folders and other paths, editors, the
  microphone and speech models, device hosts, and how others reach it.
- **Anything that can hold a credential:** providers and their sign-ins, MCP servers, secret
  managers, source control hosts and storage devices.
- **Project overrides.** The same project has a different id on each machine.
- **Triggers from Slack, Discord and Linear.** On two machines, one mention would start the same
  work twice.
- **Settings your administrator set** on a managed machine.

A model from a provider that a machine does not have waits there until it does. `status` says so.

## Dangerous changes

T3 Code asks you before an agent or a `t3` command changes something that lets agents do more
without asking, deletes worktrees, files or history, runs commands, starts agents from other
people's messages, costs money or opens the machine to others. It asks once and names every machine the change reaches. Agents cannot answer.

If such a change is made by editing `settings.json`, it stays on that machine until you send it on
with `t3 settings sync pass-on <setting>`.

## Other machines from here

`t3 settings show`, `set` and `unset` take `--machine <name>` to work on a linked machine. `t3
settings compare` shows where machines differ. Agents can do the same.
