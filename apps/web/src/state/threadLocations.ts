import {
  createThreadLocationRunner,
  createThreadLocationsAtoms,
  type ThreadLocationAction,
  type ThreadVersionChoice,
} from "@t3tools/client-runtime/state/thread-locations";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Atom from "effect/reactivity/Atom";
import { getMessages } from "gt-react";

import { stackedThreadToast, toastManager } from "../components/ui/toast";
import { environmentCatalog } from "../connection/catalog";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { environmentSummaries } from "./presentation";
import { environmentServerConfigsAtom } from "./server";
import { threadBackupEnvironment } from "./threadBackups";
import { openThreadHandoffDialog, threadHandoffEnvironment } from "./threadHandoff";
import { environmentThreadShells } from "./threads";

const sources = {
  threadShellAtom: environmentThreadShells.threadShellAtom,
  backups: threadBackupEnvironment,
  handoffs: threadHandoffEnvironment,
};

const { locationsAtom, runsAtom } = createThreadLocationsAtoms({
  ...sources,
  catalogValueAtom: environmentCatalog.catalogValueAtom,
  connectedEnvironmentIdsAtom: environmentSummaries.connectedEnvironmentIdsAtom,
  configsAtom: environmentServerConfigsAtom,
  threadCopyEnvironmentIdsAtom: environmentThreadShells.threadCopyEnvironmentIdsAtom,
});
export const threadLocationsAtom = locationsAtom;

const runner = createThreadLocationRunner({
  ...sources,
  registry: appAtomRegistry,
  runsAtom,
  labelOf: (id) =>
    appAtomRegistry.get(environmentCatalog.catalogValueAtom).entries.get(id)?.target.label ?? id,
});
export const dismissThreadLocationFailures = runner.dismissFailures;

/** The two copies the user is choosing between. */
export const threadVersionChoiceAtom = Atom.make<{
  readonly threadRef: ScopedThreadRef;
  readonly action: ThreadVersionChoice;
} | null>(null).pipe(Atom.keepAlive, Atom.withLabel("thread-locations:version-choice"));

/** Does what a location offers and says how it went, or opens the dialog that has to ask first. */
export async function runThreadLocationAction(
  threadRef: ScopedThreadRef,
  action: ThreadLocationAction,
  chosen?: "replace" | "copy",
): Promise<void> {
  if (action.kind === "choose" && chosen === undefined) {
    appAtomRegistry.set(threadVersionChoiceAtom, { threadRef, action });
    return;
  }
  if (action.kind === "move" && action.needsProject) {
    openThreadHandoffDialog(threadRef);
    return;
  }
  const notice = await runner.run(threadRef, action, await getMessages(), chosen);
  if (notice === null) return;
  toastManager.add(
    stackedThreadToast({
      type: notice.type,
      title: notice.title,
      ...(notice.detail === undefined ? {} : { description: notice.detail }),
    }),
  );
}
