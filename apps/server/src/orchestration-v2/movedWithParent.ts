import type { OrchestrationV2AppThread } from "@t3tools/contracts/orchestrationV2";
import * as Effect from "effect/Effect";

import type * as ProjectionStore from "./ProjectionStore.ts";

/**
 * The move that took a subagent or side chat along with the thread it belongs to. That thread
 * kept its id, so this copy of its side chat must not go on here while the other one does there.
 */
export const parentMovedWhole = Effect.fn("orchestrationV2.parentMovedWhole")(function* (
  projections: Pick<ProjectionStore.ProjectionStoreV2["Service"], "findThread">,
  lineage: OrchestrationV2AppThread["lineage"],
) {
  let current = lineage;
  const seen = new Set<string>();
  while (
    current.parentThreadId !== null &&
    (current.sideChat === true || current.relationshipToParent === "subagent") &&
    !seen.has(current.parentThreadId)
  ) {
    seen.add(current.parentThreadId);
    const parent: OrchestrationV2AppThread | null = yield* projections.findThread(
      current.parentThreadId,
    );
    if (parent === null) return null;
    const { handoff } = parent;
    if (handoff?.state === "departing" && handoff.wholeThread !== undefined) {
      return { label: handoff.label, state: handoff.state };
    }
    if (handoff?.state === "departed" && handoff.threadId === parent.id) {
      return { label: handoff.label, state: handoff.state };
    }
    current = parent.lineage;
  }
  return null;
});
