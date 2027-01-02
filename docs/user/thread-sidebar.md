# Working with threads

Use a new thread for a separate task. Choose **New worktree** when its code changes
need a separate branch and working directory. Threads in the same checkout share its
branch, so T3 Code refuses a branch switch there while one of them is working.

## Resize or hide the sidebar

## Filter the thread list

On web and desktop, click the filter button beside Search to choose which threads the sidebar lists. **Projects**, **Machines**, and **Organisations** narrow the list, including its drafts and search results; hover a choice and click **Exclude** to hide just that one. To add a project, choose **Projects → Add project**.

The app remembers your choices on this device. [Pin and reorder threads](#pin-and-reorder-threads) covers **Show**, pills, and saving a default.

## Threads copied to another machine

When you [move threads to another machine](thread-migration.md#move-threads-to-another-machine) and connect both, each copied thread shows once. The row opens the copy with the newest activity. A copy that is working, or waiting for your answer or approval, takes the row instead, and while you have a copy open its row stands for the thread.

On web and desktop, a **+** on the location's icon means the thread is in other places too. Hover the icon, or click it, to see every location and when the thread was last active there, and choose one to open that copy. Rows that don't show the location have a devices icon instead. On mobile, a label such as **+ MacBook Air** names the other machine: touch and hold the thread and choose **Open copy on MacBook Air**. The same choice is in the row's menu everywhere.

- **Actions act on the copy in the row.** The menu names its machine, as in **Archive on MacBook Pro**. Archiving or deleting that copy leaves the other one, which then takes the row. Settling, snoozing, or hiding it puts the thread away until the other copy has newer activity. With [thread backups](./thread-backups.md#keep-machines-in-step) the other copy can follow what you settle or un-settle.
- **Machines filter.** If you leave out the machine whose copy the row shows, the row shows the other copy.
- **A machine that is switched off.** Its copy keeps the row if it is the newest. If it was working or waiting when the machine went away, both copies are listed so newer work stays in reach.

The two copies stay separate: a message you send in one does not reach the other. To carry on with the thread on the other machine, [move it there](./remote-access.md#what-moves-with-a-thread): that brings the other copy up to date, and only one stays open for messages.

## Start a thread

On web and desktop, drag the sidebar's right edge to resize it. Continue left past its minimum
width to preview hiding it, then release to keep it hidden. Dragging back right before releasing
shows it again and continues resizing.

Move the mouse to the middle of the left window edge to find a handle. Drag it right or click
it to show the sidebar again. Dragging back to the edge before releasing hides the preview
and leaves it hidden. The sidebar toggle and shortcut still keep it open.

- **Defaults**: New threads inherit your last mode. See [how T3 Code chooses the model](composer.md#model-defaults).

### Start without a project

Threads don't require a project. Pick **No project** (or press `mod+alt+n` on web/desktop) to start a scratch thread in `~/.t3/scratch/<date>-<slug>-<id>`.

- Deleting a scratch thread leaves its folder on disk.
- Git branch, worktree, and diff controls are hidden (and scratch threads are unavailable if your T3 data directory itself is inside a Git repo).
- Choose **Turn into project** from the thread menu to make the folder a project in place. To start a repository, choose **Initialize Git** in [Git actions](./source-control.md#show-git-actions).

### Start in the background and multi-model runs

- **Background start** (web/desktop): Press `Cmd+Enter` (macOS) or `Ctrl+Enter` (Windows/Linux) in a new thread to submit it and immediately open another draft with the same workspace mode and base branch.
- **Send and go to next** (web/desktop): Press the same shortcut in an existing idle thread to send and open the next thread in the list. After the last thread, it opens a new thread. If your send shortcut already requires `Cmd/Ctrl+Enter`, add `Shift`.
- **Same prompt, multiple models** (web/desktop, Git projects): `Shift`-click models in a new thread's model picker to select several. Sending starts a separate thread and worktree for each model.

## Move a thread on the same machine

Choose **Move to project…** from an idle thread's menu or the command palette. The thread keeps its conversation, its side chats and [subagents](./subagents.md), and its link. The next message runs in the destination project folder. Files stay in the folder where you left them. A side chat or subagent that is still working, or a subagent with its own worktree, blocks the move.

If a turn fails because its workspace folder is missing, T3 pauses sending and shows recovery options at the end of the conversation. If you restore the folder yourself, use **Check again** to re-enable sending.

- **Change project folder** opens the folder picker on the thread's machine. Threads that use the project folder pick up the new path. For a thread in a missing worktree, **Choose folder** changes that thread's workspace.
- **Continue without project** moves only this thread to an empty folder managed by T3 Code. Use **Move to project…** when you want to attach it to a project again.

## Start a thread

On web and desktop, **New thread** opens the project picker when you have more than one
open project in the default or project-grouped sidebar. Archived projects don't count. **Shift-click** to start in
the current project, or use a project's own new-thread action. A new thread carries
your model and mode selections, unless the destination project has its own model default.
Its branch and workspace mode come from your configured defaults. To continue in
an existing worktree, use **New thread in this worktree** from the branch toolbar.
While the sidebar is filtered to one project, the sidebar's **New thread** button
starts the thread in that project instead of asking which project to use.

To set up a thread before you know what to ask, leave the composer empty and click **Create
worktree** (**Create thread** in Local mode), or press Enter. The thread opens right away while
the worktree and its setup script get ready without starting the agent, so you can add files or
context first; sending waits until the setup is done. Your first message then names the thread and
its branch. This is not available on mobile.

On mobile, **New thread** starts in the current thread's project, or else in the
project the thread list is filtered to, or else in the last project you opened
or chose on that device. If none is available, the project picker opens. Turn
off **Settings → General → Use last project** to choose a project every time.
When you pick a project that is on more than one machine, the thread starts on
a connected one if any is connected.

When you change a new thread's project, T3 Code stays in the current environment
if that project exists there. Otherwise it selects an environment that has it.

### Continue in another tab

Click **+** at the end of the header breadcrumb (`project / thread / tab / +`) to open a separate
chat in the same workspace. Right-click **+** for the tab menu, which switches between tabs.
You can also hover a chat's sidebar row and click **+**, or right-click it and choose **New tab**.
Each tab has its own provider and conversation. Closing a tab archives it, so undo or
**Settings → Archived threads** brings it back. By default the sidebar shows one row per chat,
with a count of its tabs, and opening that row returns to the tab you last had open. Clicking the
chat's row while one of its tabs is already open leaves that tab selected.

On web and desktop, press `Cmd+Option+T` on macOS or `Ctrl+Alt+T` on Windows and Linux to list
each tab under its chat instead, with its own status, provider, and time. Clicking the tabs
button in the sidebar header does the same. Right-click it for a menu that hides tabs, lists every
tab, or lists up to a number of them per chat. Past that number the rest fold behind a **more** row, which also shows when a hidden tab is
working or needs you. Hover the collapsed row to see those tabs, and click one to open it. Expand
the row to list them in the sidebar; it folds again when you open a tab or thread. The
tab you have open always stays listed. Click a listed tab to switch to it. The same shortcut switches between hiding tabs and your
last choice, and the command palette and **Settings → General → Tabs in sidebar** set it too.

The same menu, or **Settings → General → Sort tabs by**, orders tabs by latest response, when
they were created, or when you last opened them, newest or oldest first. A new tab counts as the
newest, so it lands at the top of a newest-first list. These orders update as replies arrive, but hold still while your pointer is over the list. Drag a tab to put it where you
want; that switches to **Manual** order, and the notice that appears can undo the switch. Manual
order is kept in this browser or desktop app.

To switch tabs without listing them, hover the tab count on a chat's row and click a tab. To list
or fold one chat's tabs on their own, click the tab count. Changing the view for
every chat resets those choices. Moving, pinning, or settling the chat's row applies to the row,
and its tabs stay under it. Hover a listed tab and click **×**, or right-click it and choose
**Close tab**, to close it.

To bring in another tab's conversation, type `@` in the composer, switch to **Chats** and pick
the tab; its summary lands as a chip at the cursor. On web and desktop, the same tab also lists other threads on that
server, from any project, by title, so you can pull in a chat that was never a tab here. You can
also choose **Thread** from the composer's attachment menu, or **Attach thread** from the command
palette, to search other unarchived threads on that server. Filter by project or provider, sort
by update time, creation time, or title, and hover a result to preview the summary you will attach.
A thread's tabs are listed together. Search by the thread's or the tab's title to find a tab,
then select the tab whose conversation you want to attach.
Before the first message in a new tab, you can also pick a sibling
under **Include context from**; hover one first to preview its summary. Its menu offers
**Attach summary**, which adds a chip you can combine with others, or **Continue this
conversation**, which replaces the new tab with a fork that carries the sibling's whole
conversation and your draft. Continuing needs a finished response in that tab, and undo brings
the new tab back. The siblings follow the
sidebar's tab order and limit, so the tabs past the limit sit behind a **more** pill;
hover it to see which tabs those are. Move or delete
the chip like any other context.
The summary covers that chat's recent conversation, the commands and tools its agent ran, errors,
files it changed, and its latest plan, trimmed to fit.
The summary is captured when you click, so later changes in that chat do not change it. Tabs in
the same workspace can edit the same files, so review the current checkout before restoring
changes.

To retry a message with another model or provider on web or desktop, hover the message and click
**Fork into new tab**. The new tab carries the conversation up to that message, and its composer
holds the message itself and its attachments. Pick a model, edit if you like, and send.
To continue from an agent response, use its **Fork from this response** action. The new tab
carries the conversation through that response, on the same model, ready for your follow-up.
Files the original chat changed after that message stay changed, since tabs share the workspace.

To carry on with a different model instead, open the model picker after the first message and
click the fork button on a model. A new tab opens on that model, carrying the conversation through
its latest finished response, with a copy of what you had typed. A fork made before any response
has finished starts from a summary of the chat instead. Models the chat cannot switch to in place stay listed too, but
clicking their row does nothing; use its fork button. Picking another account in the model picker's
account menu works the same way, and those accounts are marked **New tab**.
On mobile, tap **Hand off** beside the tab switcher and pick a provider and model; the new tab
carries the conversation the same way.

### View two chats side by side

On web and desktop, you can show two chats next to each other, for example an implementation tab
beside its review tab. Each side is a full chat with its own timeline, composer, and right panel.

- **Open.** In the tab menu, hover a tab and click the split button. You can also right-click any
  thread in the sidebar and choose **Open in split view**, or press `Cmd+\` on macOS or `Ctrl+\`
  on Windows and Linux to open the tab you used most recently beside the current one.
  In the sidebar, you can also drag a tab onto another tab and hold it there until the row lights
  up, then let go.
- **Focus.** The focused side has a colored line along its top, and shortcuts act on that side.
  Click the other side, or press `Cmd+Option+\` / `Ctrl+Alt+\`, to move focus there.
- **Swap and resize.** Drag the small handle at the top of either side onto the other side to swap
  them. Drag the line between them to resize, or double-click it to make them equal again.
- **In the sidebar.** Both chats show a side-by-side icon, and the one you're not focused on has a
  lighter highlight.
- **Close.** Click **×** in either side's header to close that side. `Cmd+\` / `Ctrl+\`, the command
  palette, or **Close split view** in the sidebar menu closes the other side and keeps the focused one.

Each side's tab menu switches only that side. Opening a chat that is not in the split shows it on
its own, and going back to either chat brings the split back. Split view needs a wide window;
narrower windows and the mobile app show one chat at a time.

### Start without a project

A thread does not need a project. To start one without a project, click **or
start without a project** under a new thread's heading, pick **No project** from
the project menu in that heading or from **New thread in...** in the command
palette, or press `mod+alt+n`. On mobile, pick **No project** from the project
list. It starts on your current machine; before sending, pick another machine
from the machine menu to move it there. To move a draft into a project, pick the
project in the heading.

Each thread without a project works in its own folder under `~/.t3/scratch` (the
`scratch` folder of your T3 data directory), named after its date, the first words
of its first message, and a short id, like
`2026-09-25-convert-these-pngs-to-webp-a1b2c3d4`. Deleting a thread keeps its
folder, so the files the agent wrote stay until you delete them. Branch, worktree, and diff controls stay hidden because
these folders are not Git repositories. This is unavailable when the data
directory itself sits inside a Git checkout.

When the work grows into something real, pick **Turn into project** from the
thread's menu. The thread's folder becomes a project where it is, so nothing
moves and the agent keeps working in the same place. Other threads in that folder
move with it. Rename the project in its settings, and use **Initialize Git** to
get branch and diff controls.

To move an existing conversation into another project, choose **Move to project** from its
menu in the sidebar or the chat header (on mobile, press and hold the thread), or ask its agent
to move it. The conversation stays intact and future work uses that project's main checkout;
an agent can instead land it in one of the project's worktrees or on a pull request's branch.
Linked pull requests are cleared. Files stay where they were; ask the agent to copy them into
the project first if needed. Stop a running thread before moving it, and resolve any sibling
tabs, scheduled tasks, or pending requests first. An agent needs full access to move a thread.

### Start in the background

In a desktop browser or the desktop app, press `Cmd+Enter` on macOS or `Ctrl+Enter`
on Windows and Linux to start a new thread and immediately open another draft. The
next draft keeps the workspace mode and base branch you selected. With **New
worktree**, each background submission creates its own worktree.

To send the same prompt to several models on web or desktop, **Shift-click** models
in a new thread's model picker to add or remove them. A regular click returns to a
single model. Choose a base branch and send. Each selection starts a separate thread
and worktree while you stay in the new thread composer. This requires a Git project.

## See what needs you

On web and desktop, the inbox button appears in the sidebar header while a thread needs you. It
lists threads from every project and chat tab that are waiting for an approval or an answer, that
failed, or that finished since you last opened them. Click an entry to open that exact tab. Use
the check mark to mark a failure or completion read; **Mark unread** in the thread menu brings a
completion back. Approvals and questions stay listed until you answer them. Snoozed threads stay
out until they wake or ask for you. Press `Cmd+Option+Shift+N` on macOS or `Ctrl+Alt+Shift+N` on Windows
and Linux, or search the command palette for **Needs attention**, to see the same list.

## Pin and reorder threads

On web and desktop, set **Settings → General → Project order** to **Manual**, then drag a project heading onto another heading to move the folder and its threads. Pinned projects stay above unpinned projects.

Pin a thread from its menu to keep it above your active work.

On web and desktop, unpinning, settling, snoozing, and archiving a thread each show
a notification with **Undo** for five seconds. Undo restores the thread's previous
state, including its pinned position, and reopens an archived thread you were
viewing. Discarding an unsent draft from the sidebar works the same way: Undo brings
back its text and attachments. `mod+z` triggers the most recent Undo, even from the composer; see
[Keybindings](./keybindings.md#commands-with-special-behavior).

On web and desktop, you can also drag files from your computer onto any thread row:
the thread opens and the files are attached in its composer, ready for
your next message. The same per-message file limits apply as when attaching
files directly; see [Attach files](./composer.md#attach-files).

On web and desktop, pinning or unpinning a thread keeps the sidebar at your current
scroll position instead of following the thread to its new place in the list.

Pinning does not prevent automatic settlement. Settling a thread removes its pin.

The thread list shows live work, with your scheduled tasks' threads under **Automations** below
it. To also see snoozed, hidden, or settled threads, open the filter
button in the sidebar header on web and desktop, or the thread list's filter menu on mobile, and
pick them under **Show**. Pick as many as you like, or **Only** to show one; each appears as its
own titled group below your live threads. On web and desktop, click a group's title to collapse
it, and click again to expand it. **Organisations** narrows the list to repositories
owned by the people or organisations you pick, read from each project's Git remote, and
**Projects** narrows it to the projects you pick. Hover a choice and click **Exclude** to show
everything except it instead; excluded choices appear struck through in the menu and as dashed pills marked with a minus, and new
groups and projects still show. **Exclude** works under **Show** too. Each choice shows how many threads picking it
would leave with your other filters, so you can see where work is before you narrow. On web and desktop, the filter button shows how
many filters are on, hovering it lists the ones that are selected, and each one appears as a pill
under the search bar: click its × to remove it, or **Clear all** to go back to the default list.

To make your current filters the normal view on web and desktop, choose **Set as default** at the bottom of the filter
menu. Their pills disappear, and from then on pills show only what differs from your default. If
Hidden is part of your default, turning it off shows a dashed **Hidden** pill marked with a minus;
click its × to bring it back. **Clear all** returns to your default, and **Remove saved default**
in the same menu goes back to the original one without changing what is shown. The default is saved
on that browser or desktop app.

On web and desktop, selecting a sidebar search result keeps the search applied as a filter.
Click the search field to edit it, or remove its pill to show the full list again.

To give an organisation a friendlier name or an icon, open **Settings → Organisations** (also
reachable from **Organisation settings…** at the bottom of the **Organisations** filter). A
GitHub organisation shows its GitHub avatar until you choose an icon; **Use GitHub avatar** switches
back. Names and
icons are shared with every connected server, so they show the same on your other devices; mobile
shows the names.

On web and desktop, while only **Threads** is shown, drag a thread up into the pinned section to
pin it at the spot you drop it; drag a pinned thread down into the active list to unpin it. Dragging a pinned thread out of the pinned section does not
ask for unpin confirmation. Pinned and active boundary labels appear only while dragging, without
moving the rows. The other rows slide aside to show where the thread will land. When you cross
into the other section, the dragged thread shows **Pin** or **Unpin**. Its status and hover
actions hide during the drag. Reordering within the same section shows no badge. When there are
no pins, drag to the top edge to pin a thread.

Drag within the pinned or active section to change its order. Other rows slide aside to show the
spot where the thread will land. Drops into either section keep the position you choose. On
mobile, open a thread's menu and choose **Arrange threads**. Drag a handle within or between
**Pinned** and **Active** to reorder, pin, or unpin. Drop onto the **Settled** divider to
settle a thread. The dragged card shows the action before you release it. Expand **Snoozed**
or **Settled** to drag a parked thread back into either live section. Each drop saves; close the sheet to return to the thread list.
**Move up** and **Move down** are also available in the thread menu. The server
saves the order, so it survives a refresh and appears on your other connected devices.

On web and desktop, the list also animates section changes made with thread actions such as
**Pin**, **Settle**, and **Snooze**. These transitions respect your system's reduced-motion
preference. While dragging, rows follow the insertion gap without replaying a second transition
after the drop.

New threads appear above the active threads you have arranged. Settling clears a thread's active
position, so using **Un-settle** returns it to the top. Pinning and snoozing preserve its active
position until you move it again. Thread activity does not change the order. Settled threads are
listed by settlement time.

If dragging is unavailable for one environment, update the T3 Code server running in that
environment. Pinned and active reordering require server support. Threads from older servers keep
their default order until the server is updated.

To generate a fresh title from the conversation, open a thread's menu and choose
**Regenerate title**. The action is unavailable while title generation is in progress
or when the connected environment needs a server update.

To change how titles are written, add **Thread title instructions** in **Settings → Threads →
Text generation**, under Advanced, such as a length limit or an identifier to put first. They apply to new and
regenerated titles. Select a project to give it its own instructions.

Agents connected through T3 Code can use the same server-owned metadata workflow to
rename a thread, regenerate its title, or link and unlink a pull request. These changes
appear on web, desktop, and mobile without requiring the originating browser to remain
open.

### Fold working threads (beta)

Threads that are working or waiting on work they will resume from move into a collapsed
**Working** section below the active list.
That includes subagents, watched pull requests with checks still running, Claude monitors and
`sleep` timers, and background commands or other monitors the agent says it is waiting on. A dev server or other process an agent leaves running does not keep a thread
there. A thread returns to the top of the active list when it finishes, fails, or needs an approval or
answer. The Working section lists the thread you last sent work to first. Pinned threads stay in
the pinned section. Named thread groups stay in Active or Pinned.

This is on by default. Turn it off with **Settings → General → Working section** on web and desktop,
or **Settings → General → Working section** on iOS and Android. Each device keeps its own
choice.

While this is on, the active list is ordered by when each thread last came back to you, so you
cannot drag or move threads within it. Your saved order returns when you turn it off.

### Group threads by project

Turn on **Settings → General → Boring sidebar (group by project)** on web, desktop, or mobile to put active
threads in a folder for each project. Pinned projects come first. A project with no active
threads has no folder unless it is pinned or you pick it in the project filter. An archived
project's folder comes last and shows only while it has active threads. Click a folder to open or
close it. A closed folder shows how many threads it holds, and a dot when one of them
needs you. Use the pen button on a folder, or right-click it, to start a thread in that project.
Pinned threads stay above the folders, and Snoozed and Settled stay below them. In this mode you
can drag a thread onto the composer to mention it, or onto another project's folder to open
**Move to project…** with that project first, but not reorder threads, and the Working section is
off. Each device keeps its own choice.

### Thread groups (beta)

Enable **Settings → Labs → Thread groups** for each machine. The setting belongs to the machine, so web, desktop, and mobile all follow it. A group keeps threads with a shared goal together in the sidebar. Its threads can be in different projects and on different machines.

**Add to group** and **Move to group** hide a group once all its threads are settled. Reopen a thread to list the group again. Typing a listed group's name joins it. Typing a settled group's name creates a separate group.

- **Add threads** (web/desktop): Open a thread's sidebar menu and choose **Add to group…**. When the menu has more organize actions, it is under **Organize**. In the dialog, pick a group, or type a name and click **Create group**. **Remove from group** takes a thread out.
- **Add threads** (mobile): Long press a thread and open **More** (iOS) or **More → Organize** (Android). **Add to group** lists the groups to join and **New group…**, which asks for a name. When there is no group to join, **Add to group…** asks for a name right away. For a thread already in a group, **More → Group** (iOS) lists the other groups, **New group…**, and **Remove from group**; on Android, **Move to group** and **Remove from group** show.
- **Add several threads** (web/desktop): Select the threads and right-click one of them. Choose **Add to group**, then pick a group or **New group…**. When there is no group to join, **Add to group…** opens the same dialog. In both menus, **Add** becomes **Move** when the thread, or any selected thread, is already in a group.
- **Start a thread in a group**: Choose **New thread in group** in the group's **⋯** menu. It opens a draft that joins the group when you send it. When the group's threads are in more than one project or on more than one machine, pick where the thread starts. The draft is separate from the project's normal new-thread draft.
- **Drag** (web/desktop): In **Pinned** and **Active**, drop a thread on a group's heading or between its threads to add it. Drag a thread out of the group to remove it. Drag the heading to move the whole group. In **Active**, groups list above ungrouped threads.
- **Threads an agent starts**: When a thread starts another thread, the new thread joins its group. If the first thread has no group, both join a new group named after it. This also applies to a thread started on a linked machine when both machines have the setting on. A fork joins the group of the thread you forked, and a thread with no group joins a new group with its first fork. Subagents, side chats, delegated tasks, and workflow steps do not join groups, and a thread one of them starts gets no new group. A thread you take out of a group stays out. If you take the first thread out, the next thread it starts joins a new group with it.
- **Ask an agent**: Agents can read each thread's group and add or remove threads, on this machine and on linked machines. Ask one to organize your threads, or schedule a task that keeps them organized. Agents can also choose an icon for a group.
- **What each row shows**: On web and desktop, grouped rows follow your sidebar row settings and show the provider icon without the model name. On mobile, rows show only the details that differ between the group's threads.
- **Collapse a group**: Click or tap its heading. Groups in **Snoozed** and **Settled** start collapsed. On web and desktop, a collapsed group shows its most urgent thread status in place of the count. Mobile shows a status dot. Working and waiting threads take priority over unread results. The thread you have open stays visible. Each device remembers which groups you opened or closed.
- **Act on the group**: Right-click the group's heading or open its **⋯** menu (web/desktop), or long press the heading or tap its **⋯** (mobile). It ungroups the group's threads, or opens **Edit group** to change its name and icon. Pin, settle, reopen, snooze, and wake act on the threads under that heading. **Unpin group** in **Pinned** unpins every pinned thread in the group, also threads in other projects and snoozed threads. Snoozed threads stay snoozed. A group with threads in more than one section has a heading in each. Each thread still has its own menu and hover controls. **Settled** lists a large group one page at a time: a count such as **10+** means more of the group's settled threads are below **Show more**.
- **Order**: A group stays in place while its threads run, ask for input, or finish, also with the **Working** section on. The first thread in the group lists first, and new threads join below the others. Snoozed and settled threads stay in their sections.
- **Snoozed groups**: A thread you add to a group whose open threads on that machine are all snoozed is snoozed with them, until the latest wake time set when it joins. Settled and archived threads do not count, and a thread that waits on you stays awake.

While the setting is off for a machine, its threads list as normal threads on every device, and its agents cannot see or change groups. The threads keep their groups, which show again when you turn the setting on. A group with threads on several machines shows only the threads from machines that have it on.

Mobile cannot drag threads or add several selected threads to a group; use web or desktop for those. Threads on a machine with an older server cannot join a group until you update it. Rename and ungroup do not reach archived threads, or older settled threads this device has not loaded.

## Settle finished work

Choose **Settle thread** from its menu to move finished work out of the active list
without deleting the conversation. **Un-settle thread** restores it to active work
and prevents automatic settlement until new activity resumes the usual rules.
Manually settling an idle thread dismisses unanswered async questions without
sending an answer or restarting the agent. Settling also closes the thread's
terminals that wait at an idle prompt, and keeps their output. A terminal that
runs a command, such as a dev server, stays open unless its action has **Stop this action
when the thread settles** enabled in Settings > Projects > Actions. You can also set
`"stopOnSettle": true` on a `t3.json` action and import it there. Start the command through
that action so T3 can stop its terminal and child processes. Commands started through an
agent's own shell tools are managed by the provider.

You can settle or snooze a thread while its environment is offline. The thread shows
**Pending** (**Waiting to sync** on mobile), and the change is sent when the environment
reconnects. Undo, Un-settle, or Wake before then cancels it. If the thread changed there in
the meantime, the environment's state wins and your change is dropped. A thread with a
pending settle cannot be snoozed until it syncs.

To reclaim disk space from settled work, turn on **Run in the thread's worktree when the
thread settles** for one of the project's actions, or set `"runOnSettle": true` on a
`t3.json` script, for example `cargo clean`. It runs each time a thread in its own
worktree settles, manually or automatically, even if a terminal there still runs a
command such as a dev server. Threads in the project's main checkout skip it. Its terminal
closes when the command succeeds and stays open when it fails.

On web and desktop, press a thread's **Settle** button and drag up or down to
settle every thread in that section between it and the one you release on.
The **Un-settle** and **Wake** buttons work the same way in their sections.
Press `Escape` while dragging to cancel.

![Dragging down from one thread's Settle button selects the threads below it; releasing settles all of them and the Settled count goes up](./images/drag-to-settle.webp)

By default, environments settle inactive threads after seven days and settle
threads whose pull request merged. A closed pull request can also settle an idle
thread. An empty thread's inactivity counts from when it was created.
Work in progress, pending questions or approvals, and background work the agent
is waiting on prevent automatic settlement. An open pull request does not prevent inactivity
settlement unless you turn on **Keep threads with a PR** in **Settings → Threads**,
but an old closed or merged pull request does not settle work you
resumed after it closed. Your own messages count as resuming, and so does a
message an agent sends with `t3_thread_send` or `t3 thread send`. A turn that finished
background work or a pull request watch starts on its own does not.

You can ask an agent to merge a PR and keep the thread open. With the built-in merge tool, that PR
stays linked and its merge cannot settle the thread, even after a later wake. The inactivity rule
still applies.

### Snooze options

Customize presets in **Settings → Threads → Snooze options** (durations like `3 hours` or times like `9:00 PM tomorrow`), or pick **Snooze → Custom…** for an exact date/time or duration. **Snooze → Indefinitely** keeps a thread snoozed until you wake it (it still wakes early on approvals, questions, errors, or new messages). Choose **Wake thread** to bring a thread back early.

To keep one thread out of the settled shelf no matter how long it sits idle, open its menu,
choose **Auto-settle behavior**, and pick **Never**. The current option is checked. Pick
**Follow settings** to return to the rules in **Settings → Threads**. While those rules are off,
a thread on **Follow settings** does not settle automatically either. Manual settle, snooze, and
archive still work while it is set to **Never**.

Change these rules in **Settings → Threads**.
They continue to run when your apps are closed. On web and desktop, choose an environment at the
top to change only its rules, or **All environments** to update connected environments together.
Mixed values show where the selected environments disagree. Mobile applies these
rules to connected environments that support shared settings. Offline environments
and older servers keep their previous values. Changing a rule does not reopen
already settled threads.

### Settle or archive

Settle is for work that is done for now. A settled thread stays in the sidebar's Settled
section and in search, and a message to it, from you, an agent, or a scheduled task, makes it
active again. Archive is for work you want out of the way. An archived thread leaves the
sidebar and search and shows only in **Settings → Archive**, where you can unarchive or
delete it. It refuses new messages, including ones from agents and scheduled tasks, until you
unarchive it. Removing a project deletes its threads either way.

A scheduled task that posts into one thread keeps running after you archive that thread, and
each run fails. Settle the thread instead, or move or pause the task in **Settings → Scheduled
tasks**.

## Link a pull request

The server finds the PR for each unsettled thread's saved branch, even when your
apps are closed. Settled threads keep their saved links. Update the server if
automatic branch links do not appear.

On web and desktop, right-click a pull request link in a thread and choose
**Link to thread** to select a different PR. Use **Unlink from thread** on the
same link to return to the branch PR, if one exists.

Merging or closing a PR can settle the thread if you opened it there, checked
it out there, or linked it yourself. This also applies to PRs in the same stack.
If an agent links an unrelated PR, you can track it without its merge or closure
settling the thread. An open linked PR prevents another PR from settling the
thread.

Merging or closing a PR can settle the thread if you opened it there, checked it out there, or linked it yourself. This also applies to other PRs in the same stack. While any linked PR is open, merging or closing another PR cannot settle the thread.

An agent can also designate a PR for review when it launches a dedicated thread. That PR can settle the review thread even in a separate worktree. A fork keeps the PR link but loses the review designation. Asking for a review in an existing thread or having the agent link a PR for context doesn’t give it that designation.

## Find and reference work

Choose **Copy link** from a thread’s menu to paste a reference into another composer. Use **Copy other → Thread ID** for scripts.

On web and desktop, open the command palette with `Cmd/Ctrl+K` to search threads
across connected environments by title, branch, pull request, or project.
Threads you open often or recently rank higher, and for three weeks the thread
you last picked for a query ranks higher when you type that query again.
Threads whose messages contain all your words appear below, under **In
messages**, and open at the matching message. Message search needs at least
one word of three or more letters, or two for Chinese, Japanese, and Korean.
Put a search in double quotes, such as `"missing position files"`, to find only
titles and messages that hold those words together, exactly as typed.
On mobile, the thread list search also lists message matches and opens them at
the matching message; on an iPad with a keyboard, `Cmd+K` opens the same
palette.

Use **Settings → Keybindings** to find or customize shortcuts for searching files
and copying a thread reference. A copied reference uses the thread's pull request
link when available, otherwise a link to the thread, which opens it from anywhere
you paste it and pastes into a composer as a thread chip (see
[sharing a thread](./prompt-links.md#share-a-thread)). To copy the thread even
when it has a PR, choose **Copy → Thread** from its context menu, or **Copy
thread** from its long-press menu on mobile.
**Thread ID** copies the bare ID for scripts and the `t3` CLI. See
[keybindings](./keybindings.md) for custom configuration.

## Export a transcript

On web and desktop, right-click a thread or tab and choose **Export transcript…**, or run
**Export transcript** from the command palette, to bring a conversation into another app. If the
chat has more than one tab, pick which tab to export at the top of the preview. Choose
**Concise** for just the prompts and replies, or **Full** to also include the commands, tool calls,
file edits, and plans. Turn off **Header** to drop the project, branch, and model details at the
top. **Save…** saves a Markdown file on the device you are using, even when the thread runs on a
remote server; **Copy** puts the same Markdown on your clipboard.

## Import a CLI conversation

On web and desktop, run **Import conversation…** from the command palette, or right-click a
project in the legacy sidebar and choose **Import conversation…**, to bring in a Claude Code or
Codex conversation you started in a terminal. The list covers all your projects; use **Filters**
to narrow it to one project or source. Paste a full or partial conversation ID into search to
find a specific Claude Code or Codex session; titles and prompts are searchable too.
It shows conversations from the last 30 days
that ran in the project's folder or any subfolder of it on the computer hosting it, newest first, with their first
prompt, message count, and age. Choosing one creates a thread with its messages. Your next message
continues the same Claude or Codex session, so the agent keeps its full context. Close the CLI
session first so both sides do not write to it at once.

Conversations that already have a thread, including ones T3 Code started itself, show **Open**
instead. An archived thread does not count, so importing makes a fresh one. Imported history keeps the first prompt and the newest 200 messages, without tool
activity or attachments. Other providers and the mobile app do not offer import.

## Import a Conductor workspace

The same picker lists the project's active Conductor workspaces when Conductor is installed on the
Mac hosting the project. Choosing one brings the workspace's open tabs over as chat tabs of one
thread, on the same branch and in the same worktree, so your files, changes, and Conductor notes
are where Conductor left them. Images and files you sent come along, and diff comments you sent to
the agent appear in their message. Claude Code and Codex tabs continue their agent session; Cursor
tabs start a new session that is given the earlier conversation. Terminal history does not come
along. Conductor itself is not changed.

**Import all Conductor** brings in every active workspace shown for the projects you're viewing.
You can stop it and run it again. Workspaces that already have threads are not imported twice, but
their imported messages are brought up to date if an update to T3 Code reads them better, such as
files an earlier import missed. Anything you sent in T3 Code since is left as it is. Turn
on **Include archived** to also bring in workspaces you archived in Conductor. Those become settled
threads, so they stay out of the live list until you show settled threads. Conductor has usually
deleted an archived workspace's folder, so the thread keeps the conversation but not a working copy.

The worktree of an active workspace still belongs to Conductor. Stop using that workspace in
Conductor once you move it, and do not archive it there, or Conductor deletes the folder the thread
runs in.

## Inspect agent work

**Subagents**: Follow delegated work in the conversation or tap the agent count beside the collapsed work duration on mobile. On web and desktop, you can also use **Lineage** or the right panel's **Subagents** tab. With proactive panels enabled, the tab opens automatically when a new subagent starts. After you dismiss it, it stays closed until another subagent starts or you reopen it. Stopping a parent thread also stops its delegated subagents. Subagents started internally by the provider are read-only. Message the parent thread instead.

**Limited** means the provider stopped on a usage or rate limit. The conversation
keeps the provider's explanation. Retry after the limit resets, or switch to
another provider instance.
Press **Resume** in an empty composer to continue a limited or interrupted turn
manually when the provider supports native continuation, or send a message to continue.
Do this when the provider reports no reset time, because nothing continues the turn on its own.
Queued messages stay saved while the limit blocks the thread. They run after
the continuation finishes. If the queue was held by a restart, resume it then.

When the provider reports a reset time, choose **Resume at reset** to schedule a
continuation. It continues early once the usage readings show the used-up limit clearing.
You can cancel it from the thread. Enable **Resume after
usage limits** in **Settings → Threads** to schedule limit stops by default.
The environment must be running when the reset arrives; it resumes overdue
continuations after a restart. Stopping the thread, sending a new message,
archiving, or settling it prevents a pending continuation from starting.

Delegated work can wait up to five minutes for a known quota reset. For longer waits, the parent
receives the limit and reset time. Settling or archiving the parent prevents automatic retries of
its local subagents, but a **Resume at reset** choice on the child still applies. Cancel a task
you've replaced so it stays stopped. Workflow steps follow the workflow's retry policy; you can
still choose **Resume at reset** on a specific step.

Choose **Snooze until reset** to hide the thread until its allowance returns.
Snooze and auto-resume are independent: snooze alone wakes the thread without
sending a message; enabling both wakes and continues it. **Wake now** cancels
the snooze. Enable **Snooze until limits reset** in thread behavior settings to
snooze limit stops by default. Providers without a reset time offer manual
retry and the normal snooze choices.

On web and desktop, you can follow subagents in these views:

- **Subagents** in the side panel lists every agent of the thread, including agents that an agent
  started, indented under it. It opens automatically when proactive panels are enabled, and again
  when a new subagent starts after you close it. You can also open it from the side panel's
  launcher or **+** menu, the command palette (**Show subagents**), or the button in the
  **Lineage** header. In the conversation, choose **Details** on an agent's row to open the panel
  on that agent, or the bot button next to it for the whole list; clicking the row itself still
  opens the agent's thread. Right-click an agent in the conversation or in Lineage and choose
  **Show in Subagents panel** to do the same. Click a row to open the agent's thread. Hover it for
  buttons that stop the agent, show its details, or open its thread in the main view. The footer counts agents by status and adds up
  the usage they reported; hover a number for its label, or the total for the full breakdown.
- **Lineage** in the thread details panel lists the agents this thread started, next to its forks;
  click one to [open its thread](#open-a-thread-beside-the-one-you-are-in) and read its
  conversation. The Subagents panel's Lineage button brings you back here.

With two or more agents you can search either list, filter it by status, or sort it by status,
tokens, or duration; both lists share the same filter and sort. Agents are listed in the order they
started, and token and duration sorts keep working agents at the top in that order, so rows don't
jump while you read them. A working agent's row shows its latest tool call, with `…` while the call
runs and **waiting** when the agent needs you, and other rows the agent's latest result or error;
the list's details button hides these lines. Each row shows the agent's tokens and running time.
Hover an agent in the Subagents panel to preview its provider, model, prompt, result, latest tool
calls, and usage; the preview stays open while you move onto it, so you can hover a tool call inside
it to see the whole call. Click the preview to open the agent, or click a tool call to open the
agent with that call expanded. Hover an agent in Lineage to preview its model, status, result, and
token usage.

Hover an agent in the Subagents panel and choose **Show details** to see what it is doing without
leaving the panel. You get its
status, model and reasoning effort, how many times it has run, and its running time; the prompt it
was given (choose **Show all** for a long one); its result or error; any files or remote session it
left under **Artifacts**; and the agents it started. Click one of those to look inside it too.
**Back** goes up one level, and from the top back to the list. Below the header, **Tool calls** lists
the agent's tool calls (click the heading to switch to **Transcript**); hover or click one to see its command, output, or diff. **Transcript**
follows the agent live: its messages, the reasoning it shares, and each tool call as it runs, each
with its time. Click a call or thought to expand its command, output, or diff. While you are at
the bottom, new activity scrolls into view; scroll up to read and it stays put. **Tools** lists
calls newest first; filter them by status or tool, or sort oldest first or by duration. When a
provider reports which response made each call, those calls are grouped into steps with that
response's token use while the list is newest or oldest first, and a button in the header hides
the steps. Sorting by duration lists the calls flat, and that button stays disabled until the
list is in time order again. Search either view; a search
or filter shows how many entries it kept. Paths read
relative to the checkout the agent works in, including a separate worktree it was given. The
footer shows the agent's token usage, and its runs and retries when there were several; hover a
number for its label, or the total for the full breakdown.

An agent that has not started its own thread yet still opens, with its prompt, result, and usage;
its activity appears once it starts.

**Stop agent** shows when the agent's own thread can be interrupted. Some subagents, such as
Claude's, stop only when you stop the parent thread. Stop on a thread also stops the subagents it
delegated to.

To keep an agent beside the list, choose **Open in new tab** in its detail, or right-click it
anywhere and choose the same. The agent gets its own tab in the side panel with the same view.
The detail's buttons also open the agent's own thread. The Subagents panel and agent tabs belong to
the current thread and are restored when you reopen the app; the agent you had open inside the
panel is not. Close a tab with its close button and open it again the same way.

To use what an agent found in your next message, choose **Attach to chat** in its detail or
from the right-click menu. T3 Code adds the agent as a chip in the composer, and the agent you
send to receives its task and result.

To pick up an agent's line of work in its own conversation, choose **Continue in chat**. A new chat
tab opens with the agent's task, result, and tool calls attached, so you can ask follow-up questions
or push the investigation further. The new chat starts fresh with that context; it does not resume
the agent itself.

Claude and Codex report each agent's token usage. A delegated task's usage appears once it
finishes, on any provider that reports usage for its own turns (Claude, Codex, Cursor, and
OpenCode). While that task is still working, its footer says the usage is not reported yet.
Agents built into other providers, and finished tasks that never reported usage, show it as not
reported.
When a provider doesn't report an agent's tool calls, **Tools** says so and shows the agent's
latest progress while it works.

On mobile, open a subagent from its conversation card or **Agents** in the thread header. On iOS
layouts with an inspector, its thread opens beside the parent. Maximize it to
fill the screen; close the full-screen view to return to the parent and inspector.
Stop on a thread also stops the subagents it delegated to.
Before archiving the parent, wait for its delegated tasks to finish or cancel them.

Subagent threads started by the agent can't take messages; message the parent
thread instead. When such a subagent needs an approval or an answer, the parent
thread asks for it.

Expand a tool call in the conversation to see its full command and output.
Summaries shorten shell wrappers and can still describe the latest call after it
finishes; the call's own result shows its status.

On web and desktop, the thread details card lists the local servers that the
thread's terminals or its Claude agent started, with their ports. Not every one
serves a web page. A server the agent started stays listed after the agent's
turn ends.
Select a server to open it in the browser panel. **Stop** ends the server's job
and keeps the agent, the terminal, and T3 Code running. Stop needs terminal
access to the environment and is not available on Windows.

To choose what the thread details card shows, right-click the card or open
**Settings → Appearance → Thread details**. Hidden rows keep their keyboard
shortcuts, such as Open in editor and project scripts. **Reset to default** brings
back the standard rows.

## Open a thread beside the one you are in

On web and desktop, a subagent, a side chat, and a
[thread on a linked machine](remote-access.md#read-a-linked-machines-threads)
all open the same way. Click one to open it as a tab in the right panel, so the
thread you are in stays in view. Hold ⌘ (Ctrl on Windows and Linux) while you
click, or middle-click, to open it in the main view instead. With the keyboard,
Enter and ⌘/Ctrl + Enter do the same. Right-click for **Open in side panel** and
**Open in main view**.

![The right panel, highlighted, open beside a thread. Its + button opens a new tab: Browser, Terminal, Files, Diff, Pull request, Linked items, Device, or Side chat](./images/right-panel.webp)

To make the main view the place a plain click opens them, set **Settings → Chat →
Open subagents and side chats in** to **Main view**. The modifier then opens
the side panel.

From a tab, **Open in main view** at the top of the tab, or in the tab's
right-click menu, moves it to the main view. The bottom of the view depends on
the thread: a side chat or a subagent you delegated has a composer, a subagent
the agent started is read-only, and a thread on a linked machine is read-only
with **Connect to interact**.

Other thread links open in the main view as before.

On mobile these threads open in the inspector on layouts that have one, where
Maximize fills the screen, and full screen everywhere else.

## Pop a thread out into its own window (beta)

In the desktop app, enable **Settings → Labs → Thread pop-out windows**. Then choose **Pop out into window** from the thread's title menu, its right-click menu in the sidebar, or the command palette. You can also bind a key to `thread.popout`. The thread opens in its own window, so you can keep it on another screen while you work in the main window.

- A pop-out shows one thread with its thread details, terminal, and right panel. Files, diffs, pull requests, and commands you open or run there stay in that window. It has no thread list.
- To bring a thread back, choose **Return to main window** from the pop-out's title menu, or **Bring back here** in the main window. Closing the pop-out also returns the thread, and leaves the main window where it is. A running turn and open terminals continue.
- When you follow a link to another thread from a pop-out, its own window comes forward if it has one. Otherwise, the thread opens in the main window. A quote takes you to the quoted text in the window that shows it.
- New threads, Settings, and the command palette open in the main window. The pop-out stays open.
- A browser tab that the desktop app hosts stays in the main window. Its tab in the pop-out offers **Return to main window to view browser**. Side chats and other threads opened as right-panel tabs show again when the thread returns.
- Pop-outs close with the main window.

## Side chats

A side chat lets you ask a question about a thread without adding to it. It starts
with what the thread knows, and the thread keeps working while you ask.

On web and desktop, start a message with `/side` or `/btw`, then your question.
You can also choose **Side chat** from the **+** menu in the right panel. The side
chat opens as a tab there, with its own composer. Side chats do not show in the
sidebar. Find one again under **Side chats** in thread details, where it opens
[like a subagent does](#open-a-thread-beside-the-one-you-are-in).

On web and desktop, select text in an assistant message and click **Ask in side chat**
to open a new draft with the selection quoted. Send it when you are ready. The parent
thread keeps its draft. This action needs a server that supports side chats and a ready worktree.

A side chat works in the same folder as the thread and starts with the permissions,
model, and reasoning level shown in the thread's composer, including for its first
reply. Change them for an individual side chat in its composer. Later changes to the
parent do not change existing side chats.

To use what you learned, choose **Add to chat** at the top of the side chat, or type
`@` and a word from its title in the thread's composer. The thread's message gets a
link to the side chat, and the agent reads as much of it as it needs. This works
while the thread is busy, once you have sent a message in the side chat. An agent on
an external OpenCode server cannot read the link, so put the details in your message
instead.

Closing a side chat you never sent a message in deletes it. To delete one you used,
choose **Delete** at the top of the side chat. Deleting a thread also deletes its
side chats. Archiving a thread also archives its side chats and stops their work, and
unarchiving the thread brings them back.

On mobile, a thread lists its side chats above the composer. Tap one to open it and
answer its questions.

## Snooze until later

To change the choices in the snooze menu, open **Settings → Threads → Snooze options**.
Each option is a duration, such as 3 hours, or a time on a day, such as 9:00 PM
tomorrow. A weekday means the next one after today. Menus list the options soonest
first and hide a today option after its time passes. Saved with **All environments**
selected, the options apply to every connected environment, and the mobile app uses them too.

Choose **Snooze → Custom…** from a thread's menu to pick a date and time in your
local time zone, or a duration in minutes, hours, or days. Durations start when
you confirm; one day means 24 hours. On web and desktop, you can also snooze
several selected threads together. Choose **Wake thread** to bring a thread back early.

A snoozed thread keeps working and stays hidden until its wake time, even while
its agent wakes itself for background work. It comes back early for an approval,
a new question, a failed run, or a message or answer you send. You can snooze an existing
question and answer when the thread wakes; the question stays unanswered.

## Hide a thread

Choose **Hide thread** from a thread's menu to take it out of your thread list without settling,
snoozing, or archiving it. A thread with chat tabs hides and unhides together, so every tab
leaves the list and comes back with it. The thread keeps working and still turns up in search.
New activity does not bring it back, but a hidden thread that needs an approval or an answer still
appears in the inbox. Pick **Hidden** under **Show** in the filter menu, described in
[Pin and reorder threads](#pin-and-reorder-threads), to see hidden threads. Choose **Unhide
thread** from a thread's menu, or the eye on its row on web and desktop, to put it back. Hidden threads are saved on the server, so they stay
hidden on your other devices.

On web and desktop, **Settings → General → Thread groups** lets you choose detailed cards or
compact rows for each built-in page: pinned, working and active threads under **Threads**, then
**Automations**, **Snoozed**, **Hidden** and **Settled**. Hidden threads start with detailed cards so their project
and branch remain visible.

## Group threads

Make your own groups, such as "Research" or "Later", to file threads away from your live list.
Choose **Move to group → New group…** from a thread's menu to create one and move the thread into
it, or **New group…** under **Show** in the filter menu to create an empty one. Each group has a
name, an optional icon, and an accent colour. A grouped thread leaves your live thread list and
keeps working. Pick a group under **Show** to list it, alone or alongside other groups and your
live threads. Groups stay until you delete them, even when empty. A thread with tabs moves as a
whole: moving it takes all its tabs along, and a new tab joins the same group.

To start a new thread straight in a group on web and desktop, pick the group from the button beside
the attach button in a new thread's composer, including the quick message window. It shows where
the thread will go before you send: the project's default group, **Quick messages** in the quick
message window, or **No group**. Pick **No group** to skip the project's default. Agents can do the
same when they start a thread.

To use a group as a label instead, turn on **Also show its threads in Threads, Snoozed and
Settled** when creating or editing it. Its threads then stay in your live list (or Snoozed or
Settled), and picking the group under **Show** still lists all of them.

**Show settled threads** is on unless you turn it off. Turning it off lists that group's settled
threads under Settled instead of in the group. Snoozed threads stay in the group. You can also set
it for each group in **Settings → General**, under **Thread groups** on web and desktop or **Show
settled threads in groups** on mobile.

On web and desktop, **Rows** in the same dialog picks Detailed or Compact rows for that group's
page, and **Settings → General → Thread groups** has the same choice for each group. **Default**
follows **Settings → General → Grouped threads**. The Thread groups section can also create, edit
and delete groups.

To file a project's new threads automatically, open the project's settings and pick a group under
**New threads → Thread group**. Every new thread in that project starts in the group, however it
was started, including by agents. Threads a scheduled task starts go to **Automations** instead. A
fork starts in the same group as the thread it came from, and a thread you move to another machine
keeps its group. A settled thread stays settled when you move it, and its agent does not start.

On web and desktop, right-click a group's title to rename it, change its icon or colour, or delete
it. The icon and colour show in the filter menu and settings. Renaming moves every thread in it; deleting returns its threads to your
live list. Choose **Move to group → Remove from group** to bring one thread back. Groups are saved
on your servers, so they appear on your other devices.

## Automation threads

Threads that scheduled tasks start, and threads a task posts into, are listed under
**Automations** instead of your live threads, settled or not by default, so a task's runs stay together. It
appears below your live threads by default. Settled ones are dimmed and offer **Un-settle**. Untick **Automations** under **Show** to leave it out.
Hiding a thread or moving it into one of your groups takes it out of Automations. To list settled
automation threads under Settled instead, choose **Move to Settled** under Automations in
**Settings → General → Thread groups** on web and desktop, or turn off **Automations** under **Show
settled threads in groups** on mobile.

When you delete a task, the thread it posted into returns to your live list. Threads its runs
started stay under Automations as its history; archive them to clear them away. Threads from runs
before this update are not filed under Automations.

- **Start** (web/desktop): Send `/side <question>` or `/btw <question>`, or choose **Side chat** from the right panel's **+** menu.
- **Ask about a passage** (web/desktop): Select text in an assistant message or an HTML preview in the chat and click **Ask in side chat**. A new side chat opens with the selection quoted in its composer. Nothing is sent until you send it, and the parent thread's draft stays as it is. The action shows once the thread's worktree is set up, and needs a server that supports side chats.
- Side chats stay in their original project. To continue in another project, choose **Fork from this response** under a reply, then move the new thread. On web and desktop, **Context from** links back to the thread that supplied the side chat's context.
- **Find later**: Listed under **Side chats** in thread details (web/desktop) or above the composer (mobile); hidden from the main sidebar.
- **Bring results back**: Click **Add to chat** in the side chat, or `@`-mention its title in the parent composer (not readable by external OpenCode servers).
- **Lifecycle**: Closing an unused side chat deletes it. Deleting or archiving the parent thread deletes or archives its side chats.
