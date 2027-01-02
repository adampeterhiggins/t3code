# Thread locations and backups

Every thread has a location: the machine it lives on, or a storage device such as a NAS. Its location shows on its sidebar row and at the top of the thread's details. You can move a thread between locations, and keep an encrypted backup of every thread on a storage device.

## Move a thread

Choose **Move to location…** from the thread's menu or the command palette, or select its location in the details panel. You can also move it from its [list of locations](#see-and-change-where-a-thread-is), which on mobile is the only place. Then pick where it should go:

- **Another machine**: the thread carries on there with its code and its full history. See [Continue a thread on another machine](./remote-access.md#continue-a-thread-on-another-machine).
- **A storage device**: frees the space the thread takes on this machine. It settles, and you can still read its messages here. What its agent did in between, such as commands and edits, goes with it. Its code stays where it is.

Agents cannot run on a storage device. To carry on with a thread there, select **Move to** in the notice above the composer, or use **Move to location…** to choose another of your machines. A thread has to be idle to move.

## See and change where a thread is

Point at the machine icon on a thread's sidebar row, or select it, to open **Locations**. On mobile, choose **Locations** from the thread's long-press menu. It lists every machine you are connected to and your storage device, first the ones the thread is on. Point at a row to see what you can do there:

- **Catch up** brings an older copy up to date with the newest one.
- **Copy the chat** puts a copy of the conversation on a machine that does not have it. The code stays here, and the two copies then carry on separately.
- **Move the chat and code** moves the thread there, after asking you to confirm.
- **Back up now** saves it to the storage device.

Select the row of another copy to open it. Copying and catching up go through the storage device, so both machines need [thread backups](#back-up-threads) turned on with the same one. They wait until the agent is idle.

If you carried on with both copies, catching up changes nothing and the row says **Carried on separately**. Select **Choose a version…** to keep one of them on both machines or to keep both. It shows which messages would be replaced. A version you replace is backed up first, and you find it under **Backup behavior → Earlier versions…**.

## Back up threads

You need an always-on device you can reach over SSH, such as a NAS. [Add it](./updating.md#update-the-desktop-app-from-your-own-machines) under **Settings → Environments → Storage devices**, then open **Settings → Maintenance → Thread backups** on web or desktop and select **Turn on…**.

T3 Code shows a recovery code the first time. **Keep it in your password manager.** Backups are encrypted, and if you lose every machine, the code is the only way to open them. It is the same for all your machines. Machines linked with full access get the device and the code from each other, so there you only turn backups on. To see the code again, select **Show…** next to **Recovery code**.

While your Macs [share signing certificates](./updating.md#update-the-desktop-app-from-your-own-machines), the code unlocks those on the device too. Anyone with both could sign apps as you, including public releases, so do not keep the code on the device.

The first backup starts right away and can take a while. Later ones run once a day and send only what changed. T3 Code has to be running, and a day that was missed is caught up when it next is. If there has been no good backup for three days, a warning appears at the bottom of the sidebar.

- **Back up now** is in the same settings, in each thread's **Backup behavior** menu, and on mobile under **Settings → Thread backups**.
- **Back up automatically** turns the daily backup off. Threads set to **Enabled** are still backed up every day.
- **Backup behavior**, in a thread's menu, is **Follow settings**, **Enabled**, or **Disabled**. A disabled thread is left out, also when you back everything up by hand. Versions already saved stay, and **Back up now** in its own menu still saves it. Subagents and side chats do as the thread they belong to.
- **Versions to keep** is how many earlier versions of each thread stay, 10 to begin with.
- **Keep deleted threads for** is how long a thread can be restored after you delete it, 30 days to begin with. Backups of a machine you no longer have stay until you delete them.

A backup holds the same things as [an export](./thread-migration.md#what-comes-across): no sign-ins, secrets, or settings, and no files from your projects.

### Use another storage device

Each machine backs up to one device at a time. To switch, add the other device, then select **Change…** next to **Storage device**. The next backup puts every thread on it. Backups on the old device stay there, and you can still move back threads that live on it. To browse or restore its backups, change back to it. Your recovery code stays the same.

## Get threads back

- **An earlier version**: choose **Backup behavior → Earlier versions…** in the thread's menu, then **Restore…**. Add it as a new thread, or replace the one that is here. The current version is backed up before it is replaced. With **Versions to keep** at 1, that copy goes at the next backup.
- **A thread from any machine**: select **Browse…** next to **Saved threads**, then **Restore**.
- **Everything, on a new Mac**: add the storage device, select **Turn on…** under **Thread backups**, and enter your recovery code. Then select **Browse…** and **Restore all…**. It shows what will be added first. Clone your repositories before that to have threads land in them. If your Macs shared signing certificates, they come back when you enter the code, and T3 Code tells you which. macOS may ask for the login password.

Restored threads keep their identity, so one that is also on another machine still shows once. A thread that [moved between your machines](./remote-access.md#what-moves-with-a-thread) has one list of earlier versions. Restoring never removes a thread. Threads you have carried on here are left alone and listed.

## Keep machines in step

**Catch up now** adds what other machines did to threads that are on this one too. Turn on **Catch up from other machines** to do it after each backup; it is off to begin with. A thread carried on in both places is left alone and listed. After that it no longer counts as behind, until either copy changes.

## Turn backups off, or remove the device

Turning backups off, or removing the storage device, leaves what is saved there. Threads that live on the device open again once backups are back on, and T3 Code asks you to move them back before it removes the device. To delete one machine's backups, choose the machine under **Browse…**, then **Delete…**. If no other copy of some threads can be found, it lists them before you confirm. It checks the machine you are on and the other backups, so another of your machines may still have them. To keep them, restore them first.

Backups are in `thread-backups` in the folder you chose for the device. T3 Code touches only its own files. The device sees how many files there are and how large they are, but not your threads, their titles, or your machines' names.

## From the command line

```sh
t3 storage-devices add nas.local --user me   # asks for the password if the login needs one
t3 backup setup nas                      # start here, or --recovery-code - to use what is there
t3 backup status
t3 backup now
t3 backup settings --keep-versions 20    # without options, shows the settings
t3 backup settings --thread <thread-id>  # its backup behavior. Add --behavior on, off or follow to set it
t3 backup now --thread <thread-id>       # only this thread, also when it is disabled
t3 backup catch-up --dry-run             # what is behind, then without --dry-run
t3 backup list                           # machines, or --from <machine> for its threads
t3 backup restore --dry-run              # then without --dry-run
t3 backup restore --thread <thread-id> --version <id> --as-new   # or --replace
t3 backup delete <machine>               # asks first
t3 backup store <thread-id>              # move to the storage device
t3 backup bring-back <thread-id>         # move to this machine
```

Add `--machine <name>` to do any of these on a machine linked with full access. `bring-back` then brings the thread to that machine. A recovery code is typed at a hidden prompt or read from standard input, never given as an option. Deleting, and anything else that loses data, needs you at a terminal outside T3 Code.

## With agents

Ask an agent to do any of this, here or on a machine linked with full access: back up, catch up, browse and restore, move threads to the storage device and back, change the backup settings or one thread's **Backup behavior**, delete a machine's backups, or add, change and remove storage devices. It shows what a restore or a deletion would do first, and its answer says what changes, including for [app updates](./updating.md#update-the-desktop-app-from-your-own-machines).

- **What loses data needs you.** T3 Code asks in the thread before it deletes backups, drops earlier versions, turns backups or automatic backups off, or removes or moves a device that a machine relies on. It asks the same way before it trusts a device it has not seen, or one whose host key changed. The agent cannot answer for you. Where T3 Code cannot ask, such as from another app's agent, do it in Settings.
- **You are warned about the only copy.** When no other copy of a thread can be found, the question says so and names the threads, up to five. You can restore them first, or delete anyway. Threads that live on the storage device have to be moved to a machine first.
- **Recovery codes and passwords stay private.** You type them into a card that only T3 Code reads. An agent can turn backups on with your code, but never sees it. When T3 Code makes a new code, open **Show…** next to **Recovery code** yourself and save it.

### Your own files on a storage device

Agents with full access can also work with your files on a storage device. Call it by its name: "store this page on the NAS", "find last year's invoices there", "copy that folder back here". They can list and search folders, copy files and folders both ways, move and rename, and delete.

- Agents reach what the device's login can reach, not only the folder T3 Code uses.
- Nothing is overwritten unless the agent was asked to replace that file. Folders are never overwritten.
- Before anything is deleted, T3 Code asks you in the thread and lists what goes.
- Your thread backups, T3 Code's updates and the login itself cannot be changed this way.

An agent with full access can run commands as you on this machine, so this keeps secrets out of chats and logs, not out of reach of a program that goes looking for them.
