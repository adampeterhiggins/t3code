import { EnvironmentId, MessageId, RunId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerConfig } from "@t3tools/contracts/server";
import * as Effect from "effect/Effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { mSource } from "gt-i18n";
import { describe, expect, it } from "vite-plus/test";

import { previewThreads } from "../threadRowPreviewThreads.ts";
import type { EnvironmentThreadShell } from "./models.ts";
import {
  createThreadLocationRunner,
  messagesOnlyIn,
  resolveThreadLocations,
  STORAGE_LOCATION,
  threadLocationCatchUps,
  type ThreadLocationMachine,
  type ThreadLocationRun,
} from "./threadLocations.ts";

const [PRO, AIR, STUDIO] = ["pro", "air", "studio"].map((id) => EnvironmentId.make(id)) as [
  EnvironmentId,
  EnvironmentId,
  EnvironmentId,
];
const at = (minute: number) => `2026-06-01T00:${String(minute).padStart(2, "0")}:00.000Z`;

const base: EnvironmentThreadShell = {
  ...previewThreads({
    environmentId: PRO,
    providerInstanceId: ProviderInstanceId.make("codex"),
    now: Date.parse("2026-06-02T00:00:00.000Z"),
    random: null,
  })[1]!.thread,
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
    ordinal: 1,
    status: "completed",
    requestedAt: at(minute),
    startedAt: at(minute),
    completedAt: at(minute),
    usageLimitPaused: false,
    sourcePlanRef: null,
  } as unknown as EnvironmentThreadShell["latestRun"],
  ...changes,
});

const configOf = (backups: boolean, deviceId: string | null = "nas") =>
  ({
    environment: {
      platform: { machine: "laptop" },
      capabilities: { peerLinks: backups, threadBackups: backups },
    },
    settings: { threadBackups: { deviceId } },
  }) as unknown as ServerConfig;

const machine = (
  environmentId: EnvironmentId,
  thread: EnvironmentThreadShell | null,
  changes: Partial<ThreadLocationMachine> = {},
): ThreadLocationMachine => ({
  environmentId,
  label: environmentId,
  connected: true,
  config: configOf(true),
  thread,
  holds: thread !== null,
  mayBackUp: true,
  mayRestore: true,
  ...changes,
});

const resolve = (
  machines: ReadonlyArray<ThreadLocationMachine>,
  changes: Partial<Parameters<typeof resolveThreadLocations>[0]> = {},
) =>
  resolveThreadLocations({
    thread: machines[0]!.thread!,
    machines,
    moveOptions: [{ environmentId: STUDIO, label: "studio", projectId: null, reason: null }],
    mayMove: true,
    device: { label: "nas", lastBackupAt: at(1) },
    runs: new Map(),
    ...changes,
  });
const does = (locations: ReturnType<typeof resolve>, key: string) =>
  [...locations.on, ...locations.off]
    .find((entry) => entry.key === key)
    ?.actions.map(({ kind }) => kind);

describe("resolveThreadLocations", () => {
  it("lists every place, also for a thread in only one", () => {
    const locations = resolve([machine(PRO, copy(PRO, 5)), machine(STUDIO, null)]);
    expect(locations.on.map(({ key }) => key)).toEqual([PRO]);
    expect(locations.off.map(({ key }) => key)).toEqual([STUDIO, STORAGE_LOCATION]);
    expect(does(locations, STUDIO)).toEqual(["copy", "move"]);
    expect(does(locations, STORAGE_LOCATION)).toEqual(["back-up", "store"]);
    expect(locations.upToDate).toBe(false);
  });

  it("offers the catch-up on the copy that changes, from the one that went furthest", () => {
    const behind = resolve([machine(PRO, copy(PRO, 2)), machine(AIR, copy(AIR, 9))]);
    expect(behind.on[0]!.actions).toEqual([{ kind: "catch-up", from: AIR, to: PRO }]);
    expect(does(behind, AIR)).toEqual([]);
    const same = resolve([machine(PRO, copy(PRO, 2)), machine(AIR, copy(AIR, 2))]);
    expect(same.upToDate).toBe(true);
    const several = resolve([
      machine(PRO, copy(PRO, 9)),
      machine(AIR, copy(AIR, 2)),
      machine(STUDIO, copy(STUDIO, 3)),
    ]);
    expect(threadLocationCatchUps(several)).toHaveLength(2);
    expect(threadLocationCatchUps(behind)).toEqual([]);
  });

  it("asks for a version until either copy changes", () => {
    const [pro, air] = [copy(PRO, 9), copy(AIR, 2)];
    const standing = (left: EnvironmentThreadShell, right: EnvironmentThreadShell) =>
      [left, right]
        .map((one) => `${one.environmentId}@${Date.parse(one.latestUserMessageAt!)}`)
        .join("|");
    const runs = new Map<string, ThreadLocationRun>([
      [AIR, { state: "separate", standing: standing(pro, air) }],
    ]);
    const separate = resolve([machine(PRO, pro), machine(AIR, air)], { runs });
    expect(separate.on[1]).toMatchObject({ status: "separate", actions: [{ kind: "choose" }] });
    const moved = resolve([machine(PRO, pro), machine(AIR, copy(AIR, 3))], { runs });
    expect(does(moved, AIR)).toEqual(["catch-up"]);
  });

  it("offers nothing that the machines cannot do", () => {
    const pro = machine(PRO, copy(PRO, 9));
    const air = (changes: Partial<ThreadLocationMachine>, thread = copy(AIR, 2)) =>
      resolve([pro, machine(AIR, thread, changes)]).on[1]!;
    expect(air({ connected: false })).toMatchObject({ status: "offline", actions: [] });
    expect(air({ mayRestore: false }).actions).toEqual([]);
    expect(air({ config: configOf(true, "other") }).actions).toEqual([]);
    expect(air({ config: configOf(false) })).toMatchObject({ status: "outdated", actions: [] });
    expect(air({}, copy(AIR, 2, { hasPendingUserInput: true }))).toMatchObject({
      status: "working",
      actions: [],
    });
    // What a move left behind there takes the thread back, but no copy.
    const left = resolve([pro, machine(STUDIO, copy(STUDIO, 2), { holds: false })]);
    expect(does(left, STUDIO)).toEqual(["move"]);
    const readOnly = resolve([{ ...pro, mayBackUp: false }, machine(STUDIO, null)], {
      mayMove: false,
    });
    expect(readOnly.off.flatMap(({ actions }) => actions)).toEqual([]);
  });

  it("says why it waits, and keeps showing what it could do", () => {
    const waiting = resolve([
      machine(PRO, copy(PRO, 5, { hasPendingApprovals: true })),
      machine(STUDIO, null),
    ]);
    expect(waiting.blocked).toBe("waiting");
    expect(does(waiting, STUDIO)).toEqual(["copy", "move"]);
  });

  it("only takes a thread off the storage device it lives on", () => {
    const stored = copy(PRO, 5, { storedOn: { deviceId: "nas", label: "nas", at: at(8) } });
    const locations = resolve([
      machine(PRO, stored),
      machine(AIR, null),
      machine(STUDIO, null, { config: configOf(true, "other") }),
    ]);
    expect(locations.on.map(({ key }) => key)).toEqual([STORAGE_LOCATION]);
    expect([PRO, AIR, STUDIO].map((id) => does(locations, id))).toEqual([
      ["bring-back"],
      ["bring-back"],
      [],
    ]);
  });

  it("follows a move on the place it goes to", () => {
    const handoff = { handoffId: "move", environmentId: STUDIO, label: "studio" };
    const to = (state: object) =>
      resolve([
        machine(PRO, copy(PRO, 5, { handoff: { ...handoff, ...state } as never })),
        machine(STUDIO, null),
      ]).off[0]!;
    expect(to({ state: "departing" })).toMatchObject({
      run: { state: "running", kind: "move" },
      actions: [],
    });
    expect(to({ state: "failed", lastError: "No room." }).run).toMatchObject({
      state: "failed",
      reason: "No room.",
    });
  });
});

describe("messagesOnlyIn", () => {
  const holding = (...ids: string[]) =>
    ({
      visibleTurnItems: ids.map((id) => ({
        item: { type: "user_message", messageId: MessageId.make(id), text: id },
      })),
    }) as unknown as Parameters<typeof messagesOnlyIn>[0];

  it("finds what a copy gained since the last message both hold", () => {
    const extra = messagesOnlyIn(holding("a", "b", "c", "d"), holding("b", "x"));
    expect(extra.messages.map(({ id }) => id)).toEqual(["c", "d"]);
    expect(extra.complete).toBe(true);
  });

  it("says when it cannot see far enough back", () => {
    expect(messagesOnlyIn(holding("c", "d"), holding("x")).complete).toBe(false);
  });
});

describe("createThreadLocationRunner", () => {
  /** Machines that refuse a second backup while one runs, as the real ones do. */
  function setup(restored: { readonly behindThreads?: ReadonlyArray<object> } = {}) {
    const registry = AtomRegistry.make();
    const runsAtom = Atom.make<ReadonlyMap<string, ReadonlyMap<string, ThreadLocationRun>>>(
      new Map(),
    ).pipe(Atom.keepAlive);
    const calls: Array<readonly [string, string, unknown]> = [];
    let id = 0;
    const jobs = () => {
      const family = Atom.family((_environmentId: string) =>
        Atom.make(AsyncResult.success({ job: null as null | Record<string, unknown> })).pipe(
          Atom.keepAlive,
        ),
      );
      const start =
        (name: string, finished: object) =>
        (_registry: unknown, target: { environmentId: string; input: unknown }) =>
          Effect.sync(() => {
            const atom = family(target.environmentId);
            expect(AsyncResult.getOrThrow(registry.get(atom)).job?.status).not.toBe("running");
            calls.push([name, target.environmentId, target.input]);
            const job = { id: String(++id), kind: "backup", status: "running" };
            registry.set(atom, AsyncResult.success({ job }));
            queueMicrotask(() =>
              registry.set(
                atom,
                AsyncResult.success({ job: { ...job, status: "completed", ...finished } }),
              ),
            );
            return job;
          });
      return {
        atom: ({ environmentId }: { readonly environmentId: string }) => family(environmentId),
        start,
      };
    };
    const [saves, restores] = [jobs(), jobs()];
    const { run } = createThreadLocationRunner({
      registry,
      runsAtom,
      threadShellAtom: (ref) =>
        Atom.make(copy(ref.environmentId, ref.environmentId === PRO ? 9 : 2)),
      labelOf: (environmentId) => environmentId,
      backups: {
        status: saves.atom,
        transfer: restores.atom,
        thread: () => Atom.make(null),
        start: { label: "start", run: saves.start("save", { error: null }) },
        restore: {
          label: "restore",
          run: restores.start("restore", {
            error: null,
            failedThreads: [],
            behindThreads: [],
            ...restored,
          }),
        },
      } as never,
      handoffs: {} as never,
    });
    const ref = { environmentId: PRO, threadId: base.id };
    return {
      calls,
      runOf: (key: string) => registry.get(runsAtom).get(base.id)?.get(key),
      run: (...args: [Parameters<typeof run>[1], ("replace" | "copy")?]) =>
        run(ref, args[0], mSource, args[1]),
    };
  }

  it("saves the newer copy, then adds its messages to the older one", async () => {
    const { calls, run, runOf } = setup();
    const notice = await run({ kind: "catch-up", from: PRO, to: AIR });
    expect(notice?.type).toBe("success");
    expect(calls).toEqual([
      ["save", PRO, { threadIds: [base.id] }],
      ["restore", AIR, { threadIds: [base.id], mode: "merge" }],
    ]);
    expect(runOf(AIR)?.state).toBe("done");
  });

  it("leaves a copy that was carried on alone, and then asks which to keep", async () => {
    const { calls, run, runOf } = setup({
      behindThreads: [{ threadId: base.id, title: "", reason: "changed-here" }],
    });
    await run({ kind: "catch-up", from: PRO, to: AIR });
    expect(runOf(AIR)?.state).toBe("separate");
    await run({ kind: "choose", from: PRO, to: AIR }, "replace");
    expect(calls.at(-1)).toEqual([
      "restore",
      AIR,
      { threadIds: [base.id], mode: "replace", environmentId: PRO },
    ]);
  });

  it("catches several copies up without two backups at once", async () => {
    const { run, runOf } = setup();
    await Promise.all([AIR, STUDIO].map((to) => run({ kind: "catch-up", from: PRO, to })));
    expect([AIR, STUDIO].map((key) => runOf(key)?.state)).toEqual(["done", "done"]);
  });
});
