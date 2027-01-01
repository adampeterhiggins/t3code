import {
  atomCommandFailureMessage,
  isAtomCommandInterrupted,
  runAtomCommand,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { getMessages, msg } from "gt-react-native";

import * as Dialog from "../../components/ui/Dialog";
import { appAtomRegistry } from "../../state/atom-registry";
import { requestThreadBackupJob } from "../../state/threadBackups";
import { threadEnvironment } from "../../state/threads";

/** Runs a choice of a thread's "Backup behavior" menu, and says how a backup went. */
export async function runThreadBackupAction(action: string, thread: EnvironmentThreadShell) {
  const { environmentId, id: threadId } = thread;
  if (action === "backup:now") {
    const notice = await requestThreadBackupJob("backup", environmentId, { threadIds: [threadId] });
    if (notice !== null) Dialog.alert(notice.title, notice.detail);
    return;
  }
  const result = await runAtomCommand(
    appAtomRegistry,
    threadEnvironment.setBackup,
    {
      environmentId,
      input: {
        threadId,
        backup: action === "backup:on" ? "on" : action === "backup:off" ? "off" : null,
      },
    },
    { label: "set thread backup behavior", reportFailure: false },
  );
  if (result._tag === "Success" || isAtomCommandInterrupted(result)) return;
  const m = await getMessages();
  Dialog.alert(
    m(msg("Could not change the thread's backup behavior")),
    atomCommandFailureMessage(result, m),
  );
}
