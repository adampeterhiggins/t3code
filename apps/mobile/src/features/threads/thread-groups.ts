import type { NamedThreadGroup as ThreadGroup, ThreadGroups } from "@t3tools/contracts/settings";

export { mergeThreadGroups } from "@t3tools/client-runtime/state/thread-list-environments";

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
