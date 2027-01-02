import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  filterFacets,
  passesDimension,
  type FacetChoice,
  type FilterDimension,
} from "@t3tools/shared/filterFacets";
import * as Atom from "effect/reactivity/Atom";
import { msg, type M } from "gt-i18n";

import { parseScopedThreadKey, scopedThreadKey, scopeThreadRef } from "../environment/scoped.ts";
import { threadKey } from "./entities.ts";
import type { EnvironmentCatalogState } from "./connections.ts";
import { threadRuntimeIsActive, type EnvironmentThreadShell } from "./models.ts";
import { isThreadRunWorking } from "./threadInbox.ts";
import { toSortableTimestamp } from "./threadSort.ts";

/** What picking between copies reads. Everything past the ids is optional, for partial rows. */
export type CopiedThread = Pick<EnvironmentThreadShell, "environmentId" | "id"> &
  Partial<
    Pick<
      EnvironmentThreadShell,
      | "handoff"
      | "hasActionableProposedPlan"
      | "hasPendingApprovals"
      | "hasPendingUserInput"
      | "interactionMode"
      | "itemCount"
      | "latestRun"
      | "latestUserMessageAt"
      | "movedHereAt"
      | "pendingGuestMessageCount"
      | "pendingSubagentRequest"
      | "remoteWorking"
      | "runtime"
      | "storedOn"
    >
  >;

export interface ThreadCopyOptions {
  /** The open thread keeps its row, so switching to an older copy shows where you are. */
  readonly openThreadKey?: string | null | undefined;
  /** Breaks ties between identical copies, so a Mac that is switched off does not win one. */
  readonly connectedEnvironmentIds?: ReadonlySet<EnvironmentId> | undefined;
  /** The machine this client runs on. It wins a tie between identical copies. */
  readonly primaryEnvironmentId?: EnvironmentId | null | undefined;
  /** The tabs a listed row stands for, by its key. Work in any of them counts as the row's. */
  readonly tabsByRowKey?: ReadonlyMap<string, ReadonlyArray<CopiedThread>> | undefined;
}

const NO_KEYS: ReadonlySet<string> = new Set();

/** The key `movedThreadCopyKeys` answers in. */
const entityKeyOf = ({ environmentId, id }: CopiedThread) =>
  threadKey({ environmentId, threadId: id });

const keyOf = (thread: CopiedThread) =>
  scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));

/** A copy at work, or waiting on the user, keeps its row whatever another copy holds. */
export function needsItsRow(thread: CopiedThread): boolean {
  return (
    thread.hasPendingApprovals === true ||
    thread.hasPendingUserInput === true ||
    thread.pendingSubagentRequest != null ||
    (thread.pendingGuestMessageCount ?? 0) > 0 ||
    threadRuntimeIsActive(thread.runtime ?? null) ||
    isThreadRunWorking({
      hasActionableProposedPlan: thread.hasActionableProposedPlan ?? false,
      hasPendingApprovals: false,
      hasPendingUserInput: false,
      interactionMode: thread.interactionMode ?? "default",
      latestRun: thread.latestRun ?? null,
      pendingGuestMessageCount: 0,
      pendingSubagentRequest: null,
      remoteWorking: thread.remoteWorking ?? false,
      runtime: thread.runtime ?? null,
    })
  );
}

// Left out: `updatedAt`, which settling or renaming an old copy moves, and the end of an
// interrupted run, which an import sets to its own time on a copy that holds less.
export function lastActivityAt(thread: CopiedThread): number {
  const run = thread.latestRun;
  const ended = run?.status === "completed" || run?.status === "failed" ? run.completedAt : null;
  return Math.max(
    ...[thread.latestUserMessageAt, run?.requestedAt, run?.startedAt, ended].map(
      (at) => toSortableTimestamp(at ?? undefined) ?? 0,
    ),
  );
}

// Shells are immutable, so an unchanged row is read once while others stream updates.
const read = new WeakMap<CopiedThread, { needsItsRow: boolean; lastActivityAt: number }>();
function standingOfOne(thread: CopiedThread) {
  let value = read.get(thread);
  if (value === undefined) {
    value = { needsItsRow: needsItsRow(thread), lastActivityAt: lastActivityAt(thread) };
    read.set(thread, value);
  }
  return value;
}

function standing(thread: CopiedThread, options: ThreadCopyOptions) {
  const own = standingOfOne(thread);
  const tabs = options.tabsByRowKey?.size ? options.tabsByRowKey.get(keyOf(thread)) : undefined;
  if (tabs === undefined) return own;
  const all = [own, ...tabs.map(standingOfOne)];
  return {
    needsItsRow: all.some((one) => one.needsItsRow),
    lastActivityAt: Math.max(...all.map((one) => one.lastActivityAt)),
  };
}

/** What a thread leaves behind when it moves reads like the thread, but it goes on elsewhere. */
const movedAway = (thread: CopiedThread) => thread.handoff?.state === "departed";

/** When it moved to a storage device, or from one. The last move says which equal copy is it. */
const lastMovedAt = (thread: CopiedThread) => thread.storedOn?.at ?? thread.movedHereAt ?? "";
function compareMoves(left: CopiedThread, right: CopiedThread) {
  const [from, to] = [lastMovedAt(left), lastMovedAt(right)];
  return from === to ? 0 : from > to ? -1 : 1;
}

const isConnected = (thread: CopiedThread, options: ThreadCopyOptions) =>
  options.connectedEnvironmentIds?.has(thread.environmentId) !== false;

/**
 * Negative when `left` should stand for the thread. Identical copies are the usual case after an
 * import, so the id settles what is left: list order would flip the row between loads.
 */
function compareCopies(left: CopiedThread, right: CopiedThread, options: ThreadCopyOptions) {
  const primary = (thread: CopiedThread) =>
    thread.environmentId === options.primaryEnvironmentId ? 1 : 0;
  return (
    standing(right, options).lastActivityAt - standing(left, options).lastActivityAt ||
    Number(movedAway(left)) - Number(movedAway(right)) ||
    compareMoves(left, right) ||
    (right.itemCount ?? 0) - (left.itemCount ?? 0) ||
    Number(isConnected(right, options)) - Number(isConnected(left, options)) ||
    primary(right) - primary(left) ||
    (left.environmentId < right.environmentId ? -1 : 1)
  );
}

/**
 * Whether a thread has arrived where this copy is still sending it. This one takes no messages,
 * and stays that way for as long as it gets no answer from there.
 */
const arrivedElsewhere = (thread: CopiedThread, copies: ReadonlyArray<CopiedThread>) => {
  const { handoff } = thread;
  return (
    handoff?.state === "departing" &&
    copies.some(
      (copy) =>
        copy.environmentId === handoff.environmentId &&
        copy.movedHereAt !== undefined &&
        copy.handoff == null,
    )
  );
};

/** The copies of one thread that another of them stands for. */
function passedOver<T extends CopiedThread>(
  all: ReadonlyArray<T>,
  options: ThreadCopyOptions,
): ReadonlyArray<T> {
  const copies = all.filter((thread) => !arrivedElsewhere(thread, all));
  const isOpen = (thread: T) =>
    options.openThreadKey != null && keyOf(thread) === options.openThreadKey;
  const kept = copies.filter((thread) => isOpen(thread) || standing(thread, options).needsItsRow);
  // A machine switched off mid-run looks busy for as long as it is off, so what it last said
  // must not hide newer work elsewhere. Both stay listed until it is back.
  const keptIsLive = kept.some((thread) => isOpen(thread) || isConnected(thread, options));
  const newest = keptIsLive
    ? null
    : copies.reduce((best, thread) => (compareCopies(thread, best, options) < 0 ? thread : best));
  return all.filter((thread) => thread !== newest && !kept.includes(thread));
}

/**
 * Finishes what `movedThreadCopyKeys` hides for threads that several machines hold under one id.
 * A move to an older T3 Code gives the thread a new id, so the copies of it nobody carried on go too.
 */
export function settleCopiesThatShareAnId(
  threads: ReadonlyArray<CopiedThread>,
  hidden: Set<string>,
): void {
  const left = new Map<string, { readonly thread: CopiedThread; readonly to: string }>();
  const movedAs = new Map<string, number>();
  for (const thread of threads) {
    const { handoff } = thread;
    if (handoff?.state !== "departed") continue;
    const key = entityKeyOf(thread);
    left.set(key, { thread, to: threadKey(handoff) });
    if (handoff.threadId !== thread.id && hidden.has(key)) {
      const { lastActivityAt } = standingOfOne(thread);
      movedAs.set(thread.id, Math.max(lastActivityAt, movedAs.get(thread.id) ?? 0));
    }
  }
  for (const thread of movedAs.size === 0 ? [] : threads) {
    const movedAt = movedAs.get(thread.id);
    if (movedAt === undefined || movedAway(thread)) continue;
    const { needsItsRow: busy, lastActivityAt } = standingOfOne(thread);
    if (!busy && lastActivityAt <= movedAt) hidden.add(entityKeyOf(thread));
  }
  // A thread that came back can look moved away on every machine while one is offline. Then the
  // one it went to last stays.
  for (const start of left.keys()) {
    let last = left.get(start)!;
    const seen = new Set([start]);
    let next = last.to;
    for (let step = left.get(next); step !== undefined && !seen.has(next); step = left.get(next)) {
      seen.add(next);
      if (compareMoves(step.thread, last.thread) < 0) last = step;
      next = step.to;
    }
    if (next === start) hidden.delete(last.to);
  }
}

/**
 * Keys (`scopedThreadKey`) of the copies another listed copy stands for. An import keeps a thread's id, so the same
 * thread on two environments is one conversation and lists show it once, as the copy with the
 * newest activity. Pass only the threads a list would show: a copy its filters leave out must
 * not hide the one that is left.
 */
export function supersededThreadCopyKeys(
  threads: ReadonlyArray<CopiedThread>,
  options: ThreadCopyOptions = {},
): ReadonlySet<string> {
  const only = threads[0]?.environmentId;
  // One environment holds each id once, which is every list for most people.
  if (threads.every((thread) => thread.environmentId === only)) return NO_KEYS;
  const firstById = new Map<string, CopiedThread>();
  let copiesById: Map<string, CopiedThread[]> | undefined;
  for (const thread of threads) {
    const first = firstById.get(thread.id);
    if (first === undefined) {
      firstById.set(thread.id, thread);
      continue;
    }
    copiesById ??= new Map();
    const copies = copiesById.get(thread.id);
    if (copies === undefined) copiesById.set(thread.id, [first, thread]);
    else copies.push(thread);
  }
  if (copiesById === undefined) return NO_KEYS;
  return new Set(
    [...copiesById.values()].flatMap((copies) => passedOver(copies, options)).map(keyOf),
  );
}

/**
 * Threads with each one listed once. `matched` keeps an older copy too when a search found a
 * message that only that copy holds.
 */
export function listThreadsOnce<
  T extends CopiedThread & Pick<EnvironmentThreadShell, "archivedAt">,
>(
  threads: ReadonlyArray<T>,
  options: ThreadCopyOptions,
  matched?: { readonly has: (key: string) => boolean },
): ReadonlyArray<T> {
  const superseded = supersededThreadCopyKeys(
    threads.filter((thread) => thread.archivedAt === null),
    options,
  );
  if (superseded.size === 0) return threads;
  const shownMatches = new Set(
    threads
      .filter((thread) => matched?.has(keyOf(thread)) && !superseded.has(keyOf(thread)))
      .map((thread) => thread.id),
  );
  return threads.filter((thread) => {
    const key = keyOf(thread);
    return !superseded.has(key) || (matched?.has(key) === true && !shownMatches.has(thread.id));
  });
}

/**
 * `filterFacets` for a list that shows each thread once. The list picks a copy among the threads
 * its machine and project filters leave, then files it on a page, so each choice is counted by
 * picking again within it. Machines count every copy they hold.
 */
export function copiedThreadFacets<
  T extends { readonly environmentId: string },
  Scope extends string,
>(
  items: ReadonlyArray<T>,
  filters: {
    readonly machine: FilterDimension<T>;
    readonly scopes: Record<Scope, FilterDimension<T>>;
    readonly page: FilterDimension<T>;
  },
  copiedThreadOf: (item: T) => CopiedThread | undefined,
  options: ThreadCopyOptions = {},
): Record<"machine" | "page" | Scope, FacetChoice[]> {
  type Key = "machine" | "page" | Scope;
  const { machine, scopes, page } = filters;
  const before = { machine, ...scopes } as Record<Key, FilterDimension<T>>;
  const facets = filterFacets(items, { ...before, page } as Record<Key, FilterDimension<T>>);
  if (items.every((item) => item.environmentId === items[0]?.environmentId)) return facets;
  const itemByThread = new Map<CopiedThread, T>();
  const copiesById = new Map<string, CopiedThread[]>();
  for (const item of items) {
    const thread = copiedThreadOf(item);
    if (thread === undefined) continue;
    itemByThread.set(thread, item);
    const copies = copiesById.get(thread.id);
    if (copies === undefined) copiesById.set(thread.id, [thread]);
    else copies.push(thread);
  }
  const counted = (["page", ...Object.keys(scopes)] as Array<"page" | Scope>).map((key) => ({
    key,
    dimension: key === "page" ? page : scopes[key],
    others: (Object.keys(before) as Key[]).filter((other) => other !== key).map((k) => before[k]),
    uncounted: new Map<string, number>(),
  }));
  for (const copies of copiesById.values()) {
    if (copies.length < 2) continue;
    // Most copies pass the same filters and share every choice, so one pick serves them all.
    let all: ReadonlyArray<CopiedThread> | undefined;
    const passedOverOf = (left: ReadonlyArray<CopiedThread>) =>
      left.length < copies.length ? passedOver(left, options) : (all ??= passedOver(left, options));
    for (const { key, dimension, others, uncounted } of counted) {
      const discount = (choice: string) => uncounted.set(choice, (uncounted.get(choice) ?? 0) + 1);
      const choicesOf = (thread: CopiedThread) => dimension.values(itemByThread.get(thread)!);
      const inScope = copies.filter((thread) => {
        const item = itemByThread.get(thread)!;
        return others.every((other) => passesDimension(other, item));
      });
      if (inScope.length < 2) continue;
      // A thread is filed on a page after the pick, so the page never decides it.
      if (key === "page") {
        for (const thread of passedOverOf(inScope)) new Set(choicesOf(thread)).forEach(discount);
        continue;
      }
      const byChoice = new Map<string, CopiedThread[]>();
      for (const thread of inScope) {
        for (const choice of choicesOf(thread)) {
          const left = byChoice.get(choice);
          if (left === undefined) byChoice.set(choice, [thread]);
          else left.push(thread);
        }
      }
      for (const [choice, left] of byChoice) {
        if (left.length < 2) continue;
        for (const thread of passedOverOf(left)) {
          if (passesDimension(page, itemByThread.get(thread)!)) discount(choice);
        }
      }
    }
  }
  for (const { key, dimension, uncounted } of counted) {
    if (uncounted.size === 0) continue;
    facets[key] = facets[key]
      .map(({ value, count }) => ({ value, count: count - (uncounted.get(value) ?? 0) }))
      .filter(({ value, count }) => count > 0 || dimension.selected.includes(value))
      .sort((left, right) => right.count - left.count);
  }
  return facets;
}

/** What the machine holding this copy is called, and the machines holding the others. */
export interface ThreadCopies {
  readonly machine: string;
  readonly others: ReadonlyArray<{ readonly environmentId: EnvironmentId; readonly label: string }>;
}

/** Picks between copies by which machines answer, for a client with no machine of its own. */
export const createThreadCopyOptionsAtom = (
  connectedEnvironmentIdsAtom: Atom.Atom<ReadonlyArray<EnvironmentId>>,
) =>
  Atom.make((get) => ({ connectedEnvironmentIds: new Set(get(connectedEnvironmentIdsAtom)) })).pipe(
    Atom.withLabel("thread-copy-options"),
  );

const NO_COPIES_ATOM = Atom.make<ThreadCopies | null>(null);

/** A thread's copies by machine name. Null for a thread that only one environment lists. */
export function createThreadCopiesAtom(input: {
  readonly catalogValueAtom: Atom.Atom<EnvironmentCatalogState>;
  readonly threadCopyEnvironmentIdsAtom: (
    ref: ScopedThreadRef,
  ) => Atom.Atom<ReadonlyArray<EnvironmentId>>;
}) {
  const family = Atom.family((key: string) => {
    const ref = parseScopedThreadKey(key);
    if (ref === null) return NO_COPIES_ATOM;
    return Atom.make((get): ThreadCopies | null => {
      const others = get(input.threadCopyEnvironmentIdsAtom(ref));
      if (others.length === 0) return null;
      const { entries } = get(input.catalogValueAtom);
      const labelOf = (id: EnvironmentId) => entries.get(id)?.target.label ?? id;
      return {
        machine: labelOf(ref.environmentId),
        others: others.map((environmentId) => ({ environmentId, label: labelOf(environmentId) })),
      };
    }).pipe(
      Atom.withEquality(
        (left: ThreadCopies | null, right: ThreadCopies | null) =>
          left === right || JSON.stringify(left) === JSON.stringify(right),
      ),
      Atom.withLabel(`thread-copies:${key}`),
    );
  });
  return (ref: ScopedThreadRef | null) =>
    ref === null ? NO_COPIES_ATOM : family(scopedThreadKey(ref));
}

/** What an archive or delete confirmation adds when copies on other machines are left alone. */
export function otherCopiesStayLines(
  refs: ReadonlyArray<ScopedThreadRef>,
  copiesOf: (ref: ScopedThreadRef) => ThreadCopies | null,
  resolve: M,
): string[] {
  // Both copies can be listed and picked, and then neither stays.
  const ending = new Set(refs.map(scopedThreadKey));
  const copies = refs.flatMap((ref) => {
    const held = copiesOf(ref);
    const others = (held?.others ?? []).filter(
      ({ environmentId }) => !ending.has(scopedThreadKey({ ...ref, environmentId })),
    );
    return held === null || others.length === 0 ? [] : [{ machine: held.machine, others }];
  });
  if (copies.length === 0) return [];
  const [only] = copies;
  const other = refs.length === 1 && only?.others.length === 1 ? only.others[0] : undefined;
  return only !== undefined && other !== undefined
    ? [
        resolve(
          msg`This is the copy on ${{ machine: only.machine }}. The copy on ${{ other: other.label }} stays.`,
        ),
      ]
    : [resolve(msg("Copies on other machines stay."))];
}

/** Menu titles that say which copy an action ends. Undefined leaves the usual title. */
export function threadCopyActionTitle(
  action: string | undefined,
  copies: ThreadCopies | null | undefined,
  resolve: M,
): string | undefined {
  if (copies == null) return undefined;
  const { machine } = copies;
  switch (action) {
    case "settle":
      return resolve(msg`Settle on ${{ machine }}`);
    case "unsettle":
      return resolve(msg`Un-settle on ${{ machine }}`);
    case "archive":
      return resolve(msg`Archive on ${{ machine }}`);
    case "delete":
      return resolve(msg`Delete from ${{ machine }}`);
    default:
      return undefined;
  }
}

/** Follows the machine name a row already shows, where "Also on" would cut the other one off. */
export const threadCopiesRowLabel = (copies: ThreadCopies | null) =>
  copies === null
    ? null
    : `+ ${copies.others.length === 1 ? copies.others[0]!.label : copies.others.length}`;

const OPEN_COPY = "open-copy:";

/** A menu entry for each other copy. `openedThreadCopy` reads the choice back. */
export function openThreadCopyActions(copies: ThreadCopies | null | undefined, resolve: M) {
  return (copies?.others ?? []).map((copy) => ({
    id: `${OPEN_COPY}${copy.environmentId}` as const,
    title: resolve(msg`Open copy on ${{ machine: copy.label }}`),
  }));
}

export const isOpenThreadCopyAction = (action: string) => action.startsWith(OPEN_COPY);

export function openedThreadCopy(action: string, ref: ScopedThreadRef): ScopedThreadRef | null {
  return isOpenThreadCopyAction(action)
    ? scopeThreadRef(EnvironmentId.make(action.slice(OPEN_COPY.length)), ref.threadId)
    : null;
}
