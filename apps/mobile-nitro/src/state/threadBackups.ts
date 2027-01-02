import { useAtomValue } from "@effect/atom-react";
import {
  createHistoryTransferEnvironmentAtoms,
  currentRestore,
} from "@t3tools/client-runtime/state/history-transfer";
import {
  createCanBackUpThreadsAtom,
  createThreadBackupEnvironmentAtoms,
  runThreadBackupJob,
  storedThreadMachines,
  type ThreadBackupNotice,
} from "@t3tools/client-runtime/state/thread-backups";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { HistoryTransferStatus } from "@t3tools/contracts/historyTransfer";
import type {
  ThreadBackupJob,
  ThreadBackupStartInput,
  ThreadBackupStatus,
} from "@t3tools/contracts/threadBackup";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { connectionAtomRuntime } from "../connection/runtime.ts";
import { m } from "../i18n/messages.ts";
import { appAtomRegistry } from "./registry.ts";
import { connectedEnvironmentIdsAtom, environmentServerConfigsAtom } from "./threadList.ts";

export const threadBackupEnvironment = createThreadBackupEnvironmentAtoms(connectionAtomRuntime);
export const historyTransferEnvironment =
  createHistoryTransferEnvironmentAtoms(connectionAtomRuntime);

export const canBackUpThreadsAtom = createCanBackUpThreadsAtom({
  configsAtom: environmentServerConfigsAtom,
  environment: threadBackupEnvironment,
});

const NO_STATUS = Atom.make(AsyncResult.initial<ThreadBackupStatus>());
const NO_TRANSFER = Atom.make(AsyncResult.initial<HistoryTransferStatus>());

export const useCanBackUpThreads = (environmentId: EnvironmentId): boolean =>
  useAtomValue(canBackUpThreadsAtom(environmentId));

/** How a machine's backups stand. Null for one that keeps none, which costs no subscription. */
export const useThreadBackupStatus = (environmentId: EnvironmentId | null) =>
  useAtomValue(
    environmentId === null
      ? NO_STATUS
      : threadBackupEnvironment.status({ environmentId, input: {} }),
  );

/** The running or last restore or catch-up, where this client may start one. */
export function useCurrentRestore(environmentId: EnvironmentId) {
  const allowed = useAtomValue(threadBackupEnvironment.catchUp.permissionAtom(environmentId));
  const status = useAtomValue(
    allowed ? historyTransferEnvironment.status({ environmentId, input: {} }) : NO_TRANSFER,
  );
  return currentRestore(AsyncResult.getOrElse(status, () => null));
}

/** Where a thread on a storage device can go on. */
export function useStoredThreadMachines(
  thread: Pick<EnvironmentThreadShell, "environmentId" | "storedOn"> | null,
) {
  const environmentIds = useAtomValue(connectedEnvironmentIdsAtom);
  const configs = useAtomValue(environmentServerConfigsAtom);
  if (thread?.storedOn == null) return [];
  return storedThreadMachines({
    thread: { environmentId: thread.environmentId, storedOn: thread.storedOn },
    environmentIds: [...environmentIds],
    configs,
    canBackUp: (environmentId) => appAtomRegistry.get(canBackUpThreadsAtom(environmentId)),
  });
}

/** Resolves once the machine is done, with what to tell the user. */
export const requestThreadBackupJob = (
  kind: ThreadBackupJob["kind"],
  environmentId: EnvironmentId,
  input: ThreadBackupStartInput,
): Promise<ThreadBackupNotice | null> =>
  runThreadBackupJob(appAtomRegistry, threadBackupEnvironment, { kind, environmentId, input }, m);
