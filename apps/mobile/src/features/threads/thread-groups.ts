import type { ThreadGroup, ThreadGroups } from "@t3tools/contracts/settings";

const NO_GROUPS: ThreadGroups = {};

/**
 * Groups are a shared setting written to every environment, so reading merges them. The first
 * environment to hold a group wins, so drift between servers never flips a group's look.
 */
export function mergeThreadGroups(perEnvironment: Iterable<ThreadGroups>): ThreadGroups {
  const held = [...perEnvironment].filter((own) => Object.keys(own).length > 0);
  if (held.length === 0) return NO_GROUPS;
  const merged: Record<string, ThreadGroup> = {};
  // Assigning last-first lets earlier environments win while keeping the old key order.
  for (const own of held.reverse()) Object.assign(merged, own);
  return merged;
}

/**
 * The full map to write when one group is registered, restyled, renamed
 * (`from` differs from `name`) or deleted (`group` null). Null when nothing
 * would change, so callers skip the write.
 */
export function planThreadGroups(
  groups: ThreadGroups,
  input: { readonly from?: string; readonly name: string; readonly group: ThreadGroup | null },
): ThreadGroups | null {
  const from = input.from ?? input.name;
  const { [from]: previous, ...rest } = groups;
  if (input.group === null) return previous === undefined ? null : rest;
  if (from === input.name && JSON.stringify(previous) === JSON.stringify(input.group)) return null;
  return { ...rest, [input.name]: input.group };
}
