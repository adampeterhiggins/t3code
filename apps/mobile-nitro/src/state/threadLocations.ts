import {
  createThreadLocationRunner,
  createThreadLocationsAtoms,
} from "@t3tools/client-runtime/state/thread-locations";

import { environmentCatalog } from "./environments.ts";
import { threadHandoffEnvironment } from "./peerLinks.ts";
import { appAtomRegistry } from "./registry.ts";
import { threadBackupEnvironment } from "./threadBackups.ts";
import { connectedEnvironmentIdsAtom, environmentServerConfigsAtom } from "./threadList.ts";
import { environmentThreadShells } from "./threads.ts";

const sources = {
  threadShellAtom: environmentThreadShells.threadShellAtom,
  backups: threadBackupEnvironment,
  handoffs: threadHandoffEnvironment,
};

const { locationsAtom, runsAtom } = createThreadLocationsAtoms({
  ...sources,
  catalogValueAtom: environmentCatalog.catalogValueAtom,
  connectedEnvironmentIdsAtom,
  configsAtom: environmentServerConfigsAtom,
  threadCopyEnvironmentIdsAtom: environmentThreadShells.threadCopyEnvironmentIdsAtom,
});
export const threadLocationsAtom = locationsAtom;

export const { run: runThreadLocation, dismissFailures: dismissThreadLocationFailures } =
  createThreadLocationRunner({
    ...sources,
    registry: appAtomRegistry,
    runsAtom,
    labelOf: (id) =>
      appAtomRegistry.get(environmentCatalog.catalogValueAtom).entries.get(id)?.target.label ?? id,
  });
