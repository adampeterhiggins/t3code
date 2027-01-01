import { useAtomValue } from "@effect/atom-react";
import {
  createThreadCopiesAtom,
  otherCopiesStayLines as copiesStayLines,
} from "@t3tools/client-runtime/state/thread-copies";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { M } from "gt-react";

import { environmentCatalog } from "../connection/catalog";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { environmentThreadShells } from "./threads";

const threadCopiesAtom = createThreadCopiesAtom({
  catalogValueAtom: environmentCatalog.catalogValueAtom,
  threadCopyEnvironmentIdsAtom: environmentThreadShells.threadCopyEnvironmentIdsAtom,
});

export const useThreadCopies = (ref: ScopedThreadRef | null) => useAtomValue(threadCopiesAtom(ref));

export const readThreadCopies = (ref: ScopedThreadRef) =>
  appAtomRegistry.get(threadCopiesAtom(ref));

export const otherCopiesStayLines = (refs: ReadonlyArray<ScopedThreadRef>, m: M) =>
  copiesStayLines(refs, readThreadCopies, m);
