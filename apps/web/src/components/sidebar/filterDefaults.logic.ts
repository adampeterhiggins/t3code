import * as Schema from "effect/Schema";
import type { SidebarPage, SidebarScope } from "./organization.logic";

const KEYS = Schema.Array(Schema.String);
const SCOPE = Schema.Struct({ picked: KEYS, excluded: KEYS });

/** The filters saved as this client's default, exactly as stored, before gone choices drop out. */
const SidebarFilterDefaultsSchema = Schema.Struct({
  pages: SCOPE,
  machines: SCOPE,
  organisations: SCOPE,
  projects: SCOPE,
});
export const SavedSidebarFilterDefaultsSchema = Schema.NullOr(SidebarFilterDefaultsSchema);

export const ALL_SCOPE: SidebarScope = { picked: [], excluded: [] };
const LIVE_PAGES: SidebarScope = { picked: ["threads"], excluded: [] };

const sameKeys = (left: readonly string[], right: readonly string[]) =>
  left.length === right.length && left.every((key) => right.includes(key));

/** One way a filter differs from its default, and the scope that undoes it. */
export interface SidebarScopeChange {
  /** The choice that changed; null when the default's picks gave way to everything. */
  readonly key: string | null;
  /** The choice is now left out, rather than now shown. */
  readonly excluded: boolean;
  readonly revert: SidebarScope;
}

export function sidebarScopeChanges(
  current: SidebarScope,
  fallback: SidebarScope,
): SidebarScopeChange[] {
  const off = current.picked.length === 0 && current.excluded.length === 0;
  if (off && fallback.picked.length > 0) return [{ key: null, excluded: false, revert: fallback }];
  const picking = current.picked.length > 0;
  const keys = picking ? current.picked : current.excluded;
  const baseline = picking ? fallback.picked : fallback.excluded;
  const scope = (next: readonly string[]): SidebarScope => {
    // Dropping the last pick means "no longer narrowed", which is the default, not everything.
    if (next.length === 0 && (picking || baseline.length === 0)) return fallback;
    return picking ? { picked: next, excluded: [] } : { picked: [], excluded: next };
  };
  return [
    ...keys
      .filter((key) => !baseline.includes(key))
      .map((key) => ({
        key,
        excluded: !picking,
        revert: scope(keys.filter((candidate) => candidate !== key)),
      })),
    ...baseline
      .filter((key) => !keys.includes(key))
      .map((key) => ({ key, excluded: picking, revert: scope([...keys, key]) })),
  ];
}

/**
 * The pages shown or left out compared with the default. Without a saved default, live threads
 * are the baseline and leaving them out is not called out.
 */
export function sidebarPageChanges(input: {
  readonly pages: readonly SidebarPage[];
  readonly excludedPages: readonly SidebarPage[];
  readonly availablePages: readonly SidebarPage[];
  /** Null without a saved default. */
  readonly defaultPages: readonly SidebarPage[] | null;
}): Array<{ page: SidebarPage; excluded: boolean }> {
  const { pages, excludedPages, availablePages, defaultPages } = input;
  if (defaultPages === null) {
    return excludedPages.length > 0
      ? excludedPages.map((page) => ({ page, excluded: true }))
      : pages.filter((page) => page !== "threads").map((page) => ({ page, excluded: false }));
  }
  return availablePages
    .filter((page) => pages.includes(page) !== defaultPages.includes(page))
    .map((page) => ({ page, excluded: defaultPages.includes(page) }));
}

/** The Show selection after showing or leaving out one page. */
export function toggleSidebarPage(input: {
  readonly page: SidebarPage;
  readonly shown: boolean;
  readonly pages: readonly SidebarPage[];
  readonly excludedPages: readonly SidebarPage[];
  readonly availablePages: readonly SidebarPage[];
  readonly defaultPages: readonly SidebarPage[] | null;
  readonly savedPages: SidebarScope | null;
}): SidebarScope {
  const { page, shown, pages, excludedPages, availablePages, defaultPages } = input;
  const fallback = input.savedPages ?? LIVE_PAGES;
  const next = availablePages.filter((candidate) =>
    candidate === page ? shown : pages.includes(candidate),
  );
  // Returning to the default restores how it was saved, so "all but Hidden" keeps new groups.
  if (next.length === 0 || (defaultPages !== null && sameKeys(next, defaultPages))) return fallback;
  if (excludedPages.length === 0) return { picked: next, excluded: [] };
  const left = excludedPages.filter((candidate) => candidate !== page);
  if (!shown) left.push(page);
  if (left.length > 0) return { picked: ["threads"], excluded: left };
  return defaultPages === null ? LIVE_PAGES : { picked: next, excluded: [] };
}
