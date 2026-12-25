import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { type ThreadTabMembership } from "@t3tools/contracts/threadTabs";
import { useLayoutEffect } from "react";
import { expect, it, vi } from "vite-plus/test";

import { act, render } from "../../../test/render";
import { useHiddenTabThreads } from "./useHiddenTabThreads";

const mocks = vi.hoisted(() => ({
  runPromise: vi.fn(),
  environments: [{ environmentId: "local", connection: { phase: "connected" } }],
}));
vi.mock("../../lib/runtime", () => ({ runtime: { runPromise: mocks.runPromise } }));
vi.mock("../../state/environments", () => ({
  useEnvironments: () => ({ environments: mocks.environments }),
}));
vi.mock("../../state/session", () => ({
  readPreparedConnection: (environmentId: string) => ({ environmentId }),
}));
vi.mock("@t3tools/client-runtime/thread-tabs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@t3tools/client-runtime/thread-tabs")>()),
  listThreadTabMemberships: (prepared: unknown) => prepared,
}));

const root = ThreadId.make("root");
const child = ThreadId.make("child");
const ordinary = ThreadId.make("ordinary");
const local = EnvironmentId.make("local");
const remote = EnvironmentId.make("remote");
const shell = (id: ThreadId, environmentId = local) =>
  ({ id, environmentId, archivedAt: null }) as EnvironmentThreadShell;

function pendingMemberships() {
  let resolve!: (rows: ReadonlyArray<ThreadTabMembership>) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<ReadonlyArray<ThreadTabMembership>>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

function Probe({
  threads,
  visibleRows,
}: {
  threads: ReadonlyArray<EnvironmentThreadShell>;
  visibleRows: string[][];
}) {
  const { hiddenTabThreads } = useHiddenTabThreads(threads);
  useLayoutEffect(() => {
    visibleRows.push(
      threads
        .filter((thread) => !hiddenTabThreads.has(`${thread.environmentId}:${thread.id}`))
        .map((thread) => thread.id),
    );
  });
  return null;
}

function setup(environmentIds: ReadonlyArray<EnvironmentId> = [local]) {
  mocks.runPromise.mockReset();
  mocks.environments = environmentIds.map((environmentId) => ({
    environmentId,
    connection: { phase: "connected" },
  }));
}

async function renderProbe(threads: ReadonlyArray<EnvironmentThreadShell>) {
  const visibleRows: string[][] = [];
  // The hook reads environments and runtime only through the mocks above, so no router.
  const screen = await render(<Probe threads={threads} visibleRows={visibleRows} />, {
    router: false,
  });
  return {
    visibleRows,
    show: (next: ReadonlyArray<EnvironmentThreadShell>) =>
      screen.rerender(<Probe threads={next} visibleRows={visibleRows} />),
    [Symbol.asyncDispose]: () => screen[Symbol.asyncDispose](),
  };
}

it("never commits a standalone tab row while membership is pending", async () => {
  setup();
  mocks.runPromise.mockResolvedValueOnce([]);
  await using probe = await renderProbe([shell(root)]);
  const { visibleRows } = probe;
  expect(visibleRows.at(-1)).toEqual([root]);
  const lookup = pendingMemberships();
  mocks.runPromise.mockReturnValueOnce(lookup.promise);
  await probe.show([shell(root), shell(child)]);
  expect(visibleRows.at(-1)).toEqual([root]);
  await act(() => {
    lookup.resolve([root, child].map((threadId) => ({ threadId, groupId: root })));
  });
  expect(visibleRows.every((rows) => !rows.includes(child))).toBe(true);
  expect(visibleRows.at(-1)).toEqual([root]);
});

it("ignores a stale response and releases ordinary threads if the endpoint fails", async () => {
  setup();
  mocks.runPromise.mockResolvedValueOnce([]);
  await using probe = await renderProbe([shell(root)]);
  const { visibleRows } = probe;
  const stale = pendingMemberships();
  const current = pendingMemberships();
  mocks.runPromise.mockReturnValueOnce(stale.promise).mockReturnValueOnce(current.promise);
  await probe.show([shell(root), shell(child)]);
  await probe.show([shell(root), shell(child), shell(ordinary)]);
  await act(() => {
    stale.resolve([]);
  });
  expect(visibleRows.at(-1)).toEqual([root]);
  await act(() => {
    current.reject(new Error("404: upstream has no tabs"));
  });
  expect(visibleRows.at(-1)).toEqual([root, child, ordinary]);
});

it("shows a classified local thread while another environment is still loading", async () => {
  setup([local, remote]);
  const localLookup = pendingMemberships();
  const remoteLookup = pendingMemberships();
  mocks.runPromise
    .mockReturnValueOnce(localLookup.promise)
    .mockReturnValueOnce(remoteLookup.promise);
  await using probe = await renderProbe([shell(root), shell(ordinary, remote)]);
  const { visibleRows } = probe;
  await act(() => {
    localLookup.resolve([]);
  });
  expect(visibleRows.at(-1)).toEqual([root]);
  await act(() => {
    remoteLookup.resolve([]);
  });
  expect(visibleRows.at(-1)).toEqual([root, ordinary]);
});
