import { EnvironmentId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { M } from "gt-i18n";
import { describe, expect, it } from "vite-plus/test";

import { previewThreads } from "../threadRowPreviewThreads.ts";
import { buildAttentionInbox } from "./attentionInbox.ts";
import type { EnvironmentThreadShell } from "./models.ts";
import {
  listThreadsOnce,
  otherCopiesStayLines,
  supersededThreadCopyKeys,
  type ThreadCopies,
  type ThreadCopyOptions,
} from "./threadCopies.ts";
import { threadSearchMatchKey } from "./threadSearch.ts";
import {
  buildThreadListItems,
  filterVisibleThreadListThreads,
  layoutThreadListRowMenuActions,
} from "./threadList.ts";

const NOW = "2026-06-02T00:00:00.000Z";
const PRO = EnvironmentId.make("pro");
const AIR = EnvironmentId.make("air");
const at = (minute: number) => `2026-06-01T00:${String(minute).padStart(2, "0")}:00.000Z`;

const base: EnvironmentThreadShell = {
  ...previewThreads({
    environmentId: PRO,
    providerInstanceId: ProviderInstanceId.make("codex"),
    now: Date.parse(NOW),
    random: null,
  })[1]!.thread,
  pinnedAt: null,
  settledOverride: null,
  settledAt: null,
  runtime: null,
  hasPendingApprovals: false,
  hasPendingUserInput: false,
  pendingSubagentRequest: null,
  pendingGuestMessageCount: 0,
  remoteWorking: false,
  pendingBackgroundTasks: [],
};

const copy = (
  environmentId: EnvironmentId,
  minute: number,
  changes: Partial<EnvironmentThreadShell> = {},
): EnvironmentThreadShell => ({
  ...base,
  environmentId,
  latestUserMessageAt: at(minute),
  latestRun: {
    runId: RunId.make("run"),
    status: "completed",
    requestedAt: at(minute),
    startedAt: at(minute),
    completedAt: at(minute),
    assistantMessageId: null,
  },
  ...changes,
});

const shown = (
  threads: EnvironmentThreadShell[],
  options: Parameters<typeof filterVisibleThreadListThreads>[1] = {},
) => filterVisibleThreadListThreads(threads, options).map((thread) => thread.environmentId);

const layout = (
  threads: EnvironmentThreadShell[],
  input: Partial<Parameters<typeof buildThreadListItems>[0]> = {},
) =>
  buildThreadListItems({
    threads,
    environmentId: null,
    searchQuery: "",
    now: NOW,
    settledShelfExpanded: true,
    ...input,
  }).items.map((item) => item.thread.environmentId);

describe("one row for a thread several environments hold", () => {
  it("shows an equal copy of a thread where the thread was last moved", () => {
    const nas = { deviceId: "nas", label: "nas", at: at(5) };
    const stored = copy(AIR, 1, { storedOn: nas });
    const shownFrom = (pro: EnvironmentThreadShell) => shown([pro, stored]);
    expect(shownFrom(copy(PRO, 1))).toEqual([AIR]);
    expect(shownFrom(copy(PRO, 1, { movedHereAt: at(4) }))).toEqual([AIR]);
    expect(shownFrom(copy(PRO, 1, { movedHereAt: at(6) }))).toEqual([PRO]);
    // Carried on without the device, it went further.
    expect(shownFrom(copy(PRO, 2))).toEqual([PRO]);
  });

  it("shows the copy with the newest activity, not the one touched last", () => {
    const settledLater = copy(AIR, 1, { updatedAt: at(50) });
    expect(shown([settledLater, copy(PRO, 9)])).toEqual([PRO]);
  });

  it("gives identical copies the same row in any order, this machine's own when it has one", () => {
    const identical = [copy(PRO, 5), copy(AIR, 5)];
    for (const threads of [identical, identical.toReversed()]) {
      expect(shown(threads)).toEqual([AIR]);
      expect(shown(threads, { copies: { primaryEnvironmentId: PRO } })).toEqual([PRO]);
    }
  });

  it("keeps newer work listed beside a copy whose machine was switched off while waiting", () => {
    const waiting = copy(PRO, 1, { hasPendingUserInput: true });
    const copies = { connectedEnvironmentIds: new Set([AIR]) };
    expect(shown([waiting, copy(AIR, 9)], { copies })).toEqual([PRO, AIR]);
    expect(shown([copy(PRO, 9, { hasPendingUserInput: true }), copy(AIR, 1)], { copies })).toEqual([
      PRO,
    ]);
    const openThreadKey = `${PRO}:${waiting.id}`;
    expect(shown([waiting, copy(AIR, 9)], { copies: { ...copies, openThreadKey } })).toEqual([PRO]);
  });

  it("ignores the end time an import gives a run it cut short", () => {
    const cutShort = copy(AIR, 5);
    const imported = {
      ...cutShort,
      latestRun: { ...cutShort.latestRun!, status: "interrupted" as const, completedAt: at(30) },
    };
    const original = copy(PRO, 5);
    const finished = { ...original, latestRun: { ...original.latestRun!, completedAt: at(7) } };
    expect(shown([imported, finished])).toEqual([PRO]);
  });

  it.each([
    ["needs approval", { hasPendingApprovals: true }],
    ["asks a question", { hasPendingUserInput: true }],
    ["has a subagent that asks", { pendingSubagentRequest: "approval" as const }],
    ["runs", { runtime: { ...runningRuntime() } }],
  ])("never hides an older copy that %s", (_label, changes) => {
    expect(shown([copy(AIR, 1, changes), copy(PRO, 9)])).toEqual([AIR]);
    expect(
      shown([copy(AIR, 1, changes), copy(PRO, 9)], { copies: { openThreadKey: `pro:${base.id}` } }),
    ).toEqual([AIR, PRO]);
  });

  it("keeps the row on the copy that is open", () => {
    const copies = { openThreadKey: `air:${base.id}` };
    expect(shown([copy(AIR, 1), copy(PRO, 9)], { copies })).toEqual([AIR]);
    expect(layout([copy(AIR, 1), copy(PRO, 9)], { selectedThreadKey: `air:${base.id}` })).toEqual([
      AIR,
    ]);
  });

  it("shows the other copy when the newest one's environment is filtered out or gone", () => {
    expect(shown([copy(AIR, 1), copy(PRO, 9)], { environmentId: AIR })).toEqual([AIR]);
    expect(
      shown([copy(AIR, 1), copy(PRO, 9)], {
        scopedProjectKeys: new Set([`air:${base.projectId}`]),
      }),
    ).toEqual([AIR]);
    expect(shown([copy(AIR, 1), copy(PRO, 9, { archivedAt: NOW })])).toEqual([AIR]);
  });

  it("gives identical copies to an environment that is connected", () => {
    const connectedEnvironmentIds = new Set([AIR]);
    expect(shown([copy(PRO, 5), copy(AIR, 5)], { copies: { connectedEnvironmentIds } })).toEqual([
      AIR,
    ]);
    // Newer work on an unreachable environment still wins, so nobody carries on an old copy.
    expect(shown([copy(PRO, 9), copy(AIR, 5)], { copies: { connectedEnvironmentIds } })).toEqual([
      PRO,
    ]);
  });

  it("leaves different threads, and one environment's list, alone", () => {
    const other = { ...copy(AIR, 1), id: "other" as EnvironmentThreadShell["id"] };
    expect(shown([copy(PRO, 9), other])).toEqual([PRO, AIR]);
    expect(supersededThreadCopyKeys([copy(PRO, 9), copy(PRO, 1)]).size).toBe(0);
  });

  it("does not bring an older copy back when the newest is on a page the list leaves out", () => {
    const settled = copy(PRO, 9, { settledOverride: "settled", settledAt: at(10) });
    const pages = {
      hidingEnvironmentIds: new Set<EnvironmentId>(),
      groupEnvironmentIds: new Set<EnvironmentId>(),
    };
    expect(layout([copy(AIR, 1), settled], { ...pages, pages: ["threads"] })).toEqual([]);
    expect(layout([copy(AIR, 1), settled], { ...pages, pages: ["threads", "settled"] })).toEqual([
      PRO,
    ]);
  });

  it("finds a message only the older copy holds", () => {
    const threads = [copy(AIR, 1), copy(PRO, 9)];
    expect(layout(threads, { searchQuery: base.title })).toEqual([PRO]);
    expect(
      layout(threads, {
        searchQuery: "zebra",
        messageMatches: new Map([
          [threadSearchMatchKey({ environmentId: AIR, threadId: base.id }), {}],
        ]),
      }),
    ).toEqual([AIR]);
  });

  it("counts a conversation once in the attention inbox", () => {
    const visited = { [`air:${base.id}`]: at(0), [`pro:${base.id}`]: at(0) };
    const inbox = (threads: EnvironmentThreadShell[]) =>
      buildAttentionInbox(threads, { lastVisitedAtByKey: visited, now: NOW }).map(
        (entry) => entry.thread.environmentId,
      );
    expect(inbox([copy(AIR, 1), copy(PRO, 9)])).toEqual([PRO]);
    expect(inbox([copy(AIR, 1, { hasPendingApprovals: true }), copy(PRO, 9)])).toEqual([AIR]);
  });

  it("finds work in the inbox that the list shows, whichever copy the list picked", () => {
    const inbox = (
      threads: EnvironmentThreadShell[],
      copies: ThreadCopyOptions,
      visited: Record<string, string>,
    ) =>
      buildAttentionInbox(threads, { lastVisitedAtByKey: visited, now: NOW, copies }).map(
        (entry) => entry.thread.environmentId,
      );
    // Identical copies, and only this machine's was ever opened.
    expect(
      inbox(
        [copy(AIR, 5), copy(PRO, 5)],
        { primaryEnvironmentId: PRO },
        { [`pro:${base.id}`]: at(1) },
      ),
    ).toEqual([PRO]);
    // The other machine went away mid-run, so the newer result is listed beside it.
    expect(
      inbox(
        [copy(PRO, 1, { runtime: runningRuntime() }), copy(AIR, 9)],
        { connectedEnvironmentIds: new Set([AIR]) },
        { [`air:${base.id}`]: at(1) },
      ),
    ).toEqual([AIR]);
  });

  it("keeps the row whose folded tab waits for an answer", () => {
    const tab = copy(PRO, 1, { id: ThreadId.make("tab"), hasPendingApprovals: true });
    const tabsByRowKey = new Map([[`pro:${base.id}`, [tab]]]);
    expect(shown([copy(PRO, 1), copy(AIR, 9)], { copies: { tabsByRowKey } })).toEqual([PRO]);
  });

  it("promises that copies stay only when they do", () => {
    const resolve = (message: string) => message;
    const ref = (environmentId: EnvironmentId) => ({ environmentId, threadId: base.id });
    const copiesOf = ({ environmentId }: { environmentId: EnvironmentId }) => ({
      machine: environmentId,
      others: [environmentId === AIR ? PRO : AIR].map((id) => ({ environmentId: id, label: id })),
    });
    expect(otherCopiesStayLines([ref(AIR)], copiesOf, resolve as M)).toHaveLength(1);
    expect(otherCopiesStayLines([ref(AIR), ref(PRO)], copiesOf, resolve as M)).toEqual([]);
  });

  it("lists an older copy beside the newest only when it alone holds the message searched for", () => {
    const older = copy(PRO, 1);
    const newest = copy(AIR, 9);
    const listed = (...matches: string[]) =>
      listThreadsOnce([older, newest], {}, new Set(matches)).map((thread) => thread.environmentId);
    expect(listed()).toEqual([AIR]);
    expect(listed(`${PRO}:${older.id}`, `${AIR}:${older.id}`)).toEqual([AIR]);
    expect(listed(`${PRO}:${older.id}`)).toEqual([PRO, AIR]);
  });

  it("names the machine in the mobile menu actions that end a copy, and offers the other", () => {
    const menu = (copies: ThreadCopies | null) =>
      layoutThreadListRowMenuActions({
        direct: [{ id: "settle", title: "Settle" }],
        trailing: [{ id: "archive", title: "Archive" }],
        destructive: [{ id: "delete", title: "Delete" }],
        copies,
      }).map((action) => action.title);
    expect(menu(null)).toEqual(["Settle", "Archive", "Delete"]);
    expect(
      menu({ machine: "MacBook Air", others: [{ environmentId: PRO, label: "MacBook Pro" }] }),
    ).toEqual([
      "Settle on MacBook Air",
      "Open copy on MacBook Pro",
      "Archive on MacBook Air",
      "Delete from MacBook Air",
    ]);
  });
});

function runningRuntime(): NonNullable<EnvironmentThreadShell["runtime"]> {
  return {
    status: "running",
    activeRunId: null,
    providerInstanceId: ProviderInstanceId.make("codex"),
    providerName: "Codex",
    lastError: null,
    updatedAt: at(1),
  };
}
