import { createPendingThreadOrderHold } from "@t3tools/client-runtime/state/thread-order-hold";
import { getThreadListOrderedSection } from "@t3tools/client-runtime/state/thread-list";
import * as Atom from "effect/reactivity/Atom";

import { appAtomRegistry } from "./registry.ts";
import { threadCopyOptionsAtom } from "./threadCopies.ts";
import { environmentServerConfigsAtom } from "./threadList.ts";
import { steadyNavigationThreadShellsAtom } from "./threads.ts";

/** apps/mobile's pending thread order: a moved row keeps its new place while its save runs. */
export const { pendingThreadOrderAtom, getPendingThreadOrder, beginPendingThreadOrder } =
  createPendingThreadOrderHold({
    registry: appAtomRegistry,
    threadsAtom: steadyNavigationThreadShellsAtom,
    serverConfigsAtom: environmentServerConfigsAtom,
    orderedSection: (input) =>
      getThreadListOrderedSection({
        ...input,
        copies: appAtomRegistry.get(threadCopyOptionsAtom),
      }),
    label: "nitro:pending-thread-order",
  });

/** True while a cross-section or reorder drop from the arrangement sheet is saving. */
export const threadDropBusyAtom = Atom.make(false).pipe(
  Atom.keepAlive,
  Atom.withLabel("nitro:thread-drop-busy"),
);
