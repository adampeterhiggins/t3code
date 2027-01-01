import {
  createThreadCopiesAtom,
  createThreadCopyOptionsAtom,
} from "@t3tools/client-runtime/state/thread-copies";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import { environmentCatalog } from "./environments.ts";
import { appAtomRegistry } from "./registry.ts";
import { connectedEnvironmentIdsAtom } from "./threadList.ts";
import { environmentThreadShells } from "./threads.ts";

export const threadCopyOptionsAtom = createThreadCopyOptionsAtom(connectedEnvironmentIdsAtom);

export const threadCopiesAtom = createThreadCopiesAtom({
  catalogValueAtom: environmentCatalog.catalogValueAtom,
  threadCopyEnvironmentIdsAtom: environmentThreadShells.threadCopyEnvironmentIdsAtom,
});

export const readThreadCopies = (ref: ScopedThreadRef) =>
  appAtomRegistry.get(threadCopiesAtom(ref));
