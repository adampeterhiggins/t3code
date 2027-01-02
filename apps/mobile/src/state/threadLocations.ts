import {
  createThreadLocationRunner,
  createThreadLocationsAtoms,
} from "@t3tools/client-runtime/state/thread-locations";

import { environmentCatalog } from "../connection/catalog";
import { appAtomRegistry } from "./atom-registry";
import { connectedEnvironmentIdsAtom } from "./presentation";
import { environmentServerConfigsAtom } from "./server";
import { threadBackupEnvironment } from "./threadBackups";
import { threadHandoffEnvironment } from "./threadHandoff";
import { environmentThreadShells } from "./threads";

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
