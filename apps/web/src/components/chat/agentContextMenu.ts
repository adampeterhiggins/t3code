/**
 * Fork: the right-click menu of a subagent, wherever the parent chat lists it (thread lineage,
 * the conversation's agent rows, the Subagents panel): attach it to this chat as its `@handle` chip,
 * which carries its task and result, copy the handle, open it in an agent tab, continue from its
 * work in a new chat tab, or find it in the Subagents panel.
 */
import {
  scopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import type { ContextMenuItem } from "@t3tools/contracts/ipc";
import type { NodeId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadProjection } from "@t3tools/contracts/orchestrationV2";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { AgentFleetEntry } from "@t3tools/client-runtime/state/agent-fleet";
import { useNavigate } from "@tanstack/react-router";
import { msg } from "gt-react";
import type { MouseEvent } from "react";

import { useAgentDrillStore } from "~/agentDrillStore";
import { m } from "~/i18n/messages";
import { readLocalApi } from "~/localApi";
import { useRightPanelStore } from "~/rightPanelStore";
import { loadThreadProjection, readProject, readThreadProjection } from "~/state/entities";
import { buildThreadRouteParams } from "~/threadRoutes";

import { copyAgentHandle, attachAgentToChat, resolveAgentContextRecord } from "./agentReferences";
import { continueAgentInChat } from "./agentChatActions";

type AgentMenuAction =
  | "attach"
  | "copy-handle"
  | "open-in-tab"
  | "continue-in-chat"
  | "show-in-subagents";

function menuPosition(event: MouseEvent<HTMLElement>): { x: number; y: number } {
  if (event.clientX === 0 && event.clientY === 0) {
    const bounds = event.currentTarget.getBoundingClientRect();
    return { x: bounds.left, y: bounds.bottom };
  }
  return { x: event.clientX, y: event.clientY };
}

/** An agent the menu acts on: by its child thread, or by its record before the thread exists. */
export type AgentMenuTarget =
  | { childThreadId: ThreadId; title: string; ownerThreadId?: ThreadId }
  | { childThreadId: null; subagentId: NodeId; title: string };

/** The Subagents panel's drill key for an agent (`AgentFleetEntry.key`). */
function agentMenuTargetKey(agent: AgentMenuTarget): string {
  return agent.childThreadId ?? `subagent:${agent.subagentId}`;
}

/** Opens the Subagents panel on one agent's detail; Back returns to the list. */
export function showAgentInPanel(parentRef: ScopedThreadRef, key: string): void {
  useAgentDrillStore.getState().focus(scopedThreadKey(parentRef), key);
  useRightPanelStore.getState().open(parentRef, "subagents");
}

/** Opens the Subagents panel on its list. */
export function showAgentsPanel(parentRef: ScopedThreadRef): void {
  useAgentDrillStore.getState().reset(scopedThreadKey(parentRef));
  useRightPanelStore.getState().open(parentRef, "subagents");
}

/**
 * Context-menu handler for agents listed in `parentRef`'s chat; tabs open in its right panel. A
 * nested agent's `ownerThreadId` record loads when the menu opens; agents without a child thread
 * have no tab. `showInSubagentsPanel` adds a Subagents panel item for lists outside that panel.
 */
export function useAgentContextMenu(
  parentRef: ScopedThreadRef,
  options?: { readonly showInSubagentsPanel?: boolean },
) {
  const navigate = useNavigate();
  const showInSubagentsPanel = options?.showInSubagentsPanel ?? true;
  return (event: MouseEvent<HTMLElement>, agent: AgentMenuTarget) => {
    const api = readLocalApi();
    if (!api) return;
    const ownerThreadId = agent.childThreadId === null ? undefined : agent.ownerThreadId;
    const ownerRef =
      ownerThreadId === undefined || ownerThreadId === parentRef.threadId
        ? parentRef
        : scopeThreadRef(parentRef.environmentId, ownerThreadId);
    const loadedOwner = readThreadProjection(ownerRef);
    const findSubagent = (owner: OrchestrationV2ThreadProjection | null) =>
      owner?.subagents.find((candidate) =>
        agent.childThreadId === null
          ? candidate.id === agent.subagentId
          : candidate.childThreadId === agent.childThreadId,
      ) ?? null;
    // Without a record there is nothing to act on; leave the native menu alone.
    if (loadedOwner !== null && findSubagent(loadedOwner) === null) return;
    event.preventDefault();
    event.stopPropagation();
    const position = menuPosition(event);
    void (async () => {
      const subagent = findSubagent(loadedOwner ?? (await loadThreadProjection(ownerRef)));
      if (!subagent) return;
      const childThreadId = agent.childThreadId;
      const referenceTarget = {
        environmentId: parentRef.environmentId,
        ownerThreadId: ownerRef.threadId,
        childThreadId,
        subagentId: subagent.id,
      };
      const record = await resolveAgentContextRecord(referenceTarget);
      const items: ContextMenuItem<AgentMenuAction>[] = [
        { id: "attach", label: m(msg("Attach to chat")) },
        ...(record === null
          ? []
          : [
              {
                id: "copy-handle" as const,
                label: m(msg`Copy @${{ handle: record.handle }}`),
              },
            ]),
        ...(childThreadId === null
          ? []
          : [{ id: "open-in-tab" as const, label: m(msg("Open in new tab")) }]),
        { id: "continue-in-chat", label: m(msg("Continue in chat")) },
        ...(showInSubagentsPanel
          ? [{ id: "show-in-subagents" as const, label: m(msg("Show in Subagents panel")) }]
          : []),
      ];
      const action = await api.contextMenu.show(items, position);
      if (action === "attach") {
        await attachAgentToChat(parentRef, referenceTarget);
      } else if (action === "copy-handle") {
        if (record !== null) copyAgentHandle(record.handle);
      } else if (action === "open-in-tab") {
        if (childThreadId !== null) {
          useRightPanelStore.getState().openAgent(parentRef, { childThreadId, title: agent.title });
        }
      } else if (action === "show-in-subagents") {
        showAgentInPanel(parentRef, agentMenuTargetKey(agent));
      } else if (action === "continue-in-chat") {
        // The new chat tab belongs to the chat the user is in, even for a nested agent.
        const parent = readThreadProjection(parentRef);
        if (!parent) return;
        const workspaceRoot =
          parent.thread.worktreePath ??
          readProject(scopeProjectRef(parentRef.environmentId, parent.thread.projectId))
            ?.workspaceRoot ??
          null;
        await continueAgentInChat({
          environmentId: parentRef.environmentId,
          parentThread: parent.thread,
          subagent,
          title: agent.title,
          workspaceRoot,
          openTab: (tabRef) =>
            navigate({
              to: "/$environmentId/$threadId",
              params: buildThreadRouteParams(tabRef),
            }),
        });
      }
    })().catch(() => undefined);
  };
}

/** The menu target for a fleet row; null for a nested agent row that has neither. */
export function agentMenuTargetOf(entry: AgentFleetEntry): AgentMenuTarget | null {
  if (entry.childThreadId !== null) {
    return {
      childThreadId: entry.childThreadId,
      title: entry.title,
      ownerThreadId: entry.ownerThreadId,
    };
  }
  return entry.subagent === null
    ? null
    : { childThreadId: null, subagentId: entry.subagent.id, title: entry.title };
}
