import { useAtomValue } from "@effect/atom-react";
import { createPendingThreadOrderHold } from "@t3tools/client-runtime/state/thread-order-hold";
import * as Atom from "effect/reactivity/Atom";

import { getThreadListOrderedSection } from "../features/threads/threadList";
import { appAtomRegistry } from "./atom-registry";
import { threadListEnvironmentsAtom } from "./presentation";
import { environmentServerConfigsAtom } from "./server";
import { threadCopyOptionsAtom } from "./thread-copies";
import { steadyNavigationThreadShellsAtom } from "./threads";
import { queuedThreadKeysAtom } from "./use-thread-outbox";

export const threadArrangementOpenAtom = Atom.make(false).pipe(Atom.keepAlive);

export const threadDropBusyAtom = Atom.make(false).pipe(Atom.keepAlive);

export const { pendingThreadOrderAtom, getPendingThreadOrder, beginPendingThreadOrder } =
  createPendingThreadOrderHold({
    registry: appAtomRegistry,
    threadsAtom: steadyNavigationThreadShellsAtom,
    serverConfigsAtom: environmentServerConfigsAtom,
    queuedThreadKeysAtom,
    orderedSection: (input) => {
      const { groupsShownInThreads, groupsHidingSettled, automationsHidingSettledEnvironmentIds } =
        appAtomRegistry.get(threadListEnvironmentsAtom);
      return getThreadListOrderedSection({
        ...input,
        groupsShownInThreads,
        groupsHidingSettled,
        automationsHidingSettledEnvironmentIds,
        copies: appAtomRegistry.get(threadCopyOptionsAtom),
      });
    },
    label: "mobile:pending-thread-order",
  });

export function usePendingThreadOrder() {
  return useAtomValue(pendingThreadOrderAtom);
}
