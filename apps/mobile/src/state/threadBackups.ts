import { useAtomValue } from "@effect/atom-react";
import { createHistoryTransferEnvironmentAtoms } from "@t3tools/client-runtime/state/history-transfer";
import {
  createCanBackUpThreadsAtom,
  createThreadBackupEnvironmentAtoms,
  runThreadBackupJob,
  storedThreadMachines,
  type ThreadBackupNotice,
} from "@t3tools/client-runtime/state/thread-backups";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ThreadBackupJob, ThreadBackupStartInput } from "@t3tools/contracts/threadBackup";
import * as Atom from "effect/reactivity/Atom";
import { getMessages } from "gt-react-native";

import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "./atom-registry";
import { connectedEnvironmentIdsAtom } from "./presentation";
import { useEnvironmentQuery } from "./query";
import { environmentServerConfigsAtom } from "./server";

export const threadBackupEnvironment = createThreadBackupEnvironmentAtoms(connectionAtomRuntime);
export const historyTransferEnvironment =
  createHistoryTransferEnvironmentAtoms(connectionAtomRuntime);

export const canBackUpThreadsAtom = createCanBackUpThreadsAtom({
  configsAtom: environmentServerConfigsAtom,
  environment: threadBackupEnvironment,
});

const NO_BACKUPS = Atom.make(false);

export const useCanBackUpThreads = (environmentId: EnvironmentId | null): boolean =>
  useAtomValue(environmentId === null ? NO_BACKUPS : canBackUpThreadsAtom(environmentId));

/** How a machine's backups stand. Null for one that keeps none, which costs no subscription. */
export const useThreadBackupStatus = (environmentId: EnvironmentId | null) =>
  useEnvironmentQuery(
    environmentId === null ? null : threadBackupEnvironment.status({ environmentId, input: {} }),
  );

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
export const requestThreadBackupJob = async (
  kind: ThreadBackupJob["kind"],
  environmentId: EnvironmentId,
  input: ThreadBackupStartInput,
): Promise<ThreadBackupNotice | null> =>
  runThreadBackupJob(
    appAtomRegistry,
    threadBackupEnvironment,
    { kind, environmentId, input },
    await getMessages(),
  );
