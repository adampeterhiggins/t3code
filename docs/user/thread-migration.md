# Move and migrate threads

## Move threads to another machine

To carry on with one thread and its code on a linked machine, use [Move to location…](./remote-access.md#continue-a-thread-on-another-machine) instead. This page is about copying many threads at once.

Export your threads to a folder on the old machine, copy the folder across, and import it on the new one. Importing merges: the new machine keeps everything it has, so you can run it again or import from several machines. With a NAS or another always-on device, [thread backups](./thread-backups.md) do this without copying a folder.

In **Settings → Maintenance → Thread history** on web or desktop, choose **Export…** on the old machine and **Import…** on the new one. Before importing, T3 Code shows how many threads are new, how many will be brought up to date, and which project each one joins. Once [thread backups](./thread-backups.md) are on, both can also use your storage device in place of a folder; those threads are saved encrypted. Or use the command line:

```sh
# Old machine. T3 Code can keep running.
t3 history export ~/t3-history

# New machine, with T3 Code running. See what would happen, then import.
t3 history import --dry-run ~/t3-history
t3 history import ~/t3-history
```

`t3 history export` also takes `--project <id>` or `--thread <id>`, repeatable, to export only some threads. Subagent threads come with their parent. Both machines need a version with this command, and the new one must be at least as new as the old one.

The folder holds your chats in full, including anything secret that was pasted into them or printed by a command. Keep it private and delete it when you are done.

### Import again

Export and import again to bring over new threads and bring the earlier ones up to date. A thread you have not carried on here since it was imported gets everything the old machine added: messages, tool activity, plans, and attachments. Nothing that is already here is removed.

These threads keep the messages they have:

- **Carried on here**: you sent a message or reverted a turn here since the last import, or moved the thread from here to another machine. The two copies are not joined, so open the old machine for the rest.
- **Running here**: import again once the thread has finished.
- **Not imported**: the thread was started here, so T3 Code cannot tell what changed here since the copies were the same.

The check before importing counts these and lists the first 50 with the reason. Each thread is updated completely or not at all, also when you stop the import.

Threads also take the old machine's newer sidebar group, and thread groups take their newer icon, colour, and list settings. A thread settled or un-settled on both machines keeps whichever you did last. Settling this way does not run the project's settle script again. How a thread is filed here stays yours: its pin, tags, snooze, archive, and a title you gave it.

The model, permissions, and workspace you chose here also stay. A new fork of a thread that went on differently here is left out and listed, because it would show the wrong messages.

A group you changed on the new machine since the last import stays as it is, and so does the settled status of a thread you have carried on there. To replace those changes too, tick **Overwrite changes made here** after checking the folder, or add `--overwrite` to the command. It never adds messages to a thread you carried on here, and leaves the settled status of a thread that is running.

### Import from a backup

If you only have a copy of the old `userdata` folder, import that instead: `t3 history import /path/to/userdata`. Quit T3 Code before you copy `userdata`, so the copy is complete. The folder is only read. Sign-ins, secrets, and settings other than your thread groups are ignored.

### What comes across

- **Included**: threads with their messages, tool activity, plans, attachments, tabs, groups, drafts, and archived, settled, or pinned state. Your thread groups keep their icon, colour, and list settings. Scheduled tasks come too, always switched off: check each one and turn it on. A webhook task gets a new URL.
- **Not included**: sign-ins, secrets, other settings, and provider accounts; deleted threads; Home Screen widgets; browser captures; and checkpoint snapshots, which live in each repository, so older turns cannot be reverted on the new machine.

### Projects and paths

A thread joins the project with the same Git repository, then one at the same folder. Otherwise its project is added at its original path, even if that folder does not exist yet. Clone or add your repositories on the new machine first to have threads land in them.

If your account name changed, tell the import both home folders:

```sh
t3 history import --map-home /Users/old=/Users/new ~/t3-history
```

Projects, worktrees, and checkpoints then point at the new home. Add it to the first import, because the folders of threads that are already there stay as they are. Later imports remember it for each thread; for threads you imported with an older T3 Code, add it again. It moves no files, so copy or clone the folders yourself.

Messages and tool output keep the paths they were written with, so links to files under the old home folder will not open. A symlink from the old home folder to the new one fixes those for folders you have copied.

### Continue an imported thread

Your next message starts a fresh provider session with the thread's history as context, within the [portable handoff budget](./composer.md#switch-providers). A thread that was running when you exported it arrives stopped. If it used a custom provider that the new machine does not have, choose a model first.

An import that is stopped or interrupted leaves no half-imported threads. Run it again to add the rest.

## Threads from older T3 Code versions

On your first V2 launch, T3 Code automatically copies your V1 database (`state.sqlite`) to `statev2.sqlite` in the same data directory and migrates it. V1 and V2 stay independent afterward (changes in one do not sync to the other), while settings, attachments, and workspace files remain shared.

### What migrates

- **Included**: Thread metadata (title, project, provider/model, modes, branch/worktree, archive/settle/snooze/pin state, linked PR), user/assistant messages, timestamps, and supported attachments. On desktop, first launch also copies V1 stashed prompts, drafts, layout, and theme (browser cookies/caches do not carry over).
- **Not included**: Live provider sessions, old run records, checkpoints/diffs, tool activity, approvals, and proposed plan history.

### Continuing a migrated thread

Sending your first message starts a fresh provider session using the [portable handoff budget](./composer.md#switch-providers). Omitted text remains saved in the thread and readable by the agent, though for long or critical threads it's worth restating key constraints—or starting a fresh thread with a short summary.

### Keeping a recovery copy

Before a major server update, stop the server and back up your `userdata` directory (`~/.t3/userdata` by default, or `<base-dir>/userdata`).

If a migrated transcript is missing, inspect your backup read-only without pointing a server at it:

```sh
sqlite3 -readonly /path/to/recovery-copy/state.sqlite
```

```sql
-- List legacy threads
.headers on
.mode tabs
SELECT thread_id, title, updated_at
FROM projection_threads
ORDER BY updated_at DESC;

-- Print one transcript
SELECT role, text, created_at
FROM projection_thread_messages
WHERE thread_id = '<thread-id>'
  AND role IN ('user', 'assistant')
ORDER BY created_at, message_id;
```
