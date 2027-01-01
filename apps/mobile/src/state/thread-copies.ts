import {
  createThreadCopiesAtom,
  createThreadCopyOptionsAtom,
} from "@t3tools/client-runtime/state/thread-copies";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import { environmentCatalog } from "../connection/catalog";
import { appAtomRegistry } from "./atom-registry";
import { connectedEnvironmentIdsAtom } from "./presentation";
import { environmentThreadShells } from "./threads";

export const threadCopyOptionsAtom = createThreadCopyOptionsAtom(connectedEnvironmentIdsAtom);

export const threadCopiesAtom = createThreadCopiesAtom({
  catalogValueAtom: environmentCatalog.catalogValueAtom,
  threadCopyEnvironmentIdsAtom: environmentThreadShells.threadCopyEnvironmentIdsAtom,
});

export const readThreadCopies = (ref: ScopedThreadRef) =>
  appAtomRegistry.get(threadCopiesAtom(ref));
