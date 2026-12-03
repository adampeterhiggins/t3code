import { create } from "zustand";

import type { DraftId } from "./composerDraftStore";

interface AutoProjectDraftState {
  /** Drafts on the no-project home whose agent chooses the project once it reads the message. */
  readonly draftIds: ReadonlySet<DraftId>;
  readonly setAuto: (draftId: DraftId, auto: boolean) => void;
}

export const useAutoProjectDraftStore = create<AutoProjectDraftState>((set) => ({
  draftIds: new Set(),
  setAuto: (draftId, auto) =>
    set((state) => {
      if (state.draftIds.has(draftId) === auto) return state;
      const draftIds = new Set(state.draftIds);
      if (auto) draftIds.add(draftId);
      else draftIds.delete(draftId);
      return { draftIds };
    }),
}));

const AUTO_PROJECT_INSTRUCTIONS = `---
This thread started with no project; choose one for it before you begin.

1. Read enough of the message above, and anything it links to, to know what it is about. Only read: files written here stay behind when the thread moves. Don't start subagents, because a running subagent blocks the move.
2. Choose the project from \`t3_project_list\`. A repository, service, package or link in the message decides it.
3. If you are confident, make \`t3_thread_move\` your last action, with that \`projectId\` and a \`continuationPrompt\` that carries out my request there. For a pull request link, pass \`workspaceStrategy: {"type": "pull_request", "reference": "<PR URL>"}\` so the thread lands on its branch.
4. If you are not confident, or no project fits, stay here: say what the message is about, name your two or three best candidate projects, and ask me which one to move to.`;

/** The first message of an auto-project draft: the user's text, then how to pick the project. */
export function withAutoProjectInstructions(text: string): string {
  return `${text.trimEnd()}\n\n${AUTO_PROJECT_INSTRUCTIONS}`;
}
