import type { NamedThreadGroup as ThreadGroup, ThreadGroups } from "@t3tools/contracts/settings";
import { useAtomValue } from "@effect/atom-react";

import { environmentServerConfigsAtom } from "../state/server";
import { useUpdatePrimarySettings } from "./useSettings";

const NO_GROUPS: ThreadGroups = {};

/**
 * The user's thread groups and their looks. They are a shared server setting, written to every
 * connected environment, so reading merges them: a group exists and looks the same whichever
 * server its threads are on, and stays when its last thread leaves.
 */
export function useThreadGroups() {
  const serverConfigs = useAtomValue(environmentServerConfigsAtom);
  const updateSettings = useUpdatePrimarySettings();
  const held = [...serverConfigs.values()]
    .map((config) => config.settings.threadGroups)
    .filter((own) => Object.keys(own).length > 0);
  let groups: ThreadGroups = NO_GROUPS;
  if (held.length > 0) {
    const merged: Record<string, ThreadGroup> = {};
    // Last-first, so the first environment to hold a group wins and drift never flips its look.
    for (const own of held.reverse()) Object.assign(merged, own);
    groups = merged;
  }

  /** Saves a group, renaming its entry when `from` names another one. */
  const saveGroup = (input: { from?: string; name: string; group: ThreadGroup }) => {
    const rest = { ...groups };
    delete rest[input.from ?? input.name];
    updateSettings({ threadGroups: { ...rest, [input.name]: input.group } });
  };

  const deleteGroup = (name: string) => {
    const rest = { ...groups };
    delete rest[name];
    updateSettings({ threadGroups: rest });
  };

  return { groups, saveGroup, deleteGroup };
}
