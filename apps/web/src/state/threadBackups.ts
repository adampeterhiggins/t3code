import { useAtomValue } from "@effect/atom-react";
import {
  createCanBackUpThreadsAtom,
  createThreadBackupEnvironmentAtoms,
  deletedStoredThreadLines,
  offersThreadBackups,
} from "@t3tools/client-runtime/state/thread-backups";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { M } from "gt-react";

import { createThreadDialog } from "../components/chat/threadOverlayRetention";
import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { readThreadShell } from "./entities";
import { useEnvironmentQuery } from "./query";
import { environmentServerConfigsAtom } from "./server";

export const threadBackupEnvironment = createThreadBackupEnvironmentAtoms(connectionAtomRuntime);

/** How a machine's backups stand. Null for one that keeps none, which costs no subscription. */
export const useThreadBackupStatus = (environmentId: EnvironmentId | null) =>
  useEnvironmentQuery(
    environmentId === null ? null : threadBackupEnvironment.status({ environmentId, input: {} }),
  );

/** The storage device a machine's threads can go to now. Null without one. */
export function useReadyBackupDevice(environmentId: EnvironmentId): string | null {
  const available = useAtomValue(canBackUpThreadsAtom(environmentId));
  const status = useThreadBackupStatus(available ? environmentId : null).data;
  return status?.state === "ready" ? (status.device?.label ?? null) : null;
}

export const canBackUpThreadsAtom = createCanBackUpThreadsAtom({
  configsAtom: environmentServerConfigsAtom,
  environment: threadBackupEnvironment,
});

export const readCanBackUpThreads = (environmentId: EnvironmentId) =>
  appAtomRegistry.get(canBackUpThreadsAtom(environmentId));

export const readOffersThreadBackups = (environmentId: EnvironmentId) =>
  offersThreadBackups(appAtomRegistry.get(environmentServerConfigsAtom).get(environmentId));

/** Whether a machine can say what deleting backups would lose. Older ones cannot. */
export const readOffersBackupDeletePreview = (environmentId: EnvironmentId) =>
  appAtomRegistry.get(environmentServerConfigsAtom).get(environmentId)?.environment.capabilities
    .threadBackupDeletePreview === true;

/** A thread's saved versions. */
export const threadVersionsDialog = createThreadDialog("thread-backups:versions-dialog");

/** What a delete confirmation adds about copies on storage devices. */
export const storedCopiesGoLines = (refs: ReadonlyArray<ScopedThreadRef>, m: M): string[] =>
  deletedStoredThreadLines(
    refs.flatMap((ref) => readThreadShell(ref) ?? []),
    appAtomRegistry.get(environmentServerConfigsAtom),
    m,
  );
