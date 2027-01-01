import { offersLinkedEnvironments } from "@t3tools/client-runtime/link-request";
import { createThreadHandoffEnvironmentAtoms } from "@t3tools/client-runtime/state/peerLinks";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { threadCanMoveLocation } from "@t3tools/client-runtime/state/thread-backups";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";

import { createThreadDialog } from "../components/chat/threadOverlayRetention";
import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { environmentPresentations } from "./presentation";
import { readCanBackUpThreads } from "./threadBackups";

export const threadHandoffEnvironment = createThreadHandoffEnvironmentAtoms(connectionAtomRuntime);

/** Whether `environmentId` offers links and this client may move its threads over one. */
export const canMoveThreadsAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make(
    (get) =>
      offersLinkedEnvironments(
        get(environmentPresentations.serverConfigsAtom).get(environmentId),
      ) && get(threadHandoffEnvironment.start.permissionAtom(environmentId)),
  ).pipe(Atom.withLabel(`thread-handoff:available:${environmentId}`)),
);

function readCanMoveThreads(environmentId: EnvironmentId): boolean {
  return appAtomRegistry.get(canMoveThreadsAtom(environmentId));
}

/** Whether a thread's menu offers another location: a linked machine, or a storage device. */
export const readCanMoveThreadLocation = (
  thread: Pick<EnvironmentThreadShell, "environmentId" | "handoff" | "storedOn">,
): boolean =>
  threadCanMoveLocation(thread, {
    moveThreads: readCanMoveThreads(thread.environmentId),
    backUp: readCanBackUpThreads(thread.environmentId),
  });

export const threadHandoffDialog = createThreadDialog("thread-handoff:dialog-thread");
export const openThreadHandoffDialog = threadHandoffDialog.open;

/** Failed moves this client closed, hidden until the environment clears them. */
export const dismissedThreadHandoffsAtom = Atom.make<ReadonlySet<string>>(new Set<string>()).pipe(
  Atom.keepAlive,
  Atom.withLabel("thread-handoff:dismissed"),
);
