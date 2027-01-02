import { useAtomValue } from "@effect/atom-react";
import {
  groupSidebarTabThreads,
  hiddenSidebarTabThreadKeys,
  listThreadTabMemberships,
  subscribeThreadTabGroupNames,
  threadTabGroupNames,
} from "@t3tools/client-runtime/thread-tabs";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ThreadTabMembership } from "@t3tools/contracts/threadTabs";
import { useEffect, useMemo, useState } from "react";

import { AppState } from "react-native";
import { runConnected } from "../../connection/runtime";
import { threadCopyOptionsAtom } from "../../state/thread-copies";
import { readPreparedConnection } from "../../state/session";
import { useWorkspaceState } from "../../state/workspace";

export function useHiddenTabThreads(threads: ReadonlyArray<EnvironmentThreadShell>) {
  const [nameRevision, setNameRevision] = useState(0);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to the tab group-name store; a rename refetches memberships.
  useEffect(() => subscribeThreadTabGroupNames(() => setNameRevision((value) => value + 1)), []);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- AppState listener; foregrounding refetches memberships another client may have changed.
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") setNameRevision((value) => value + 1);
    });
    return () => subscription.remove();
  }, []);
  const { environments } = useWorkspaceState();
  const threadIds = threads.map((thread) => `${thread.environmentId}:${thread.id}`).join("|");
  const [memberships, setMemberships] = useState<
    ReadonlyMap<EnvironmentId, ReadonlyArray<ThreadTabMembership>>
  >(() => new Map());

  const [checkedThreadKeys, setCheckedThreadKeys] = useState<ReadonlySet<string>>(() => new Set());
  const loadingEnvironmentIds = useMemo(
    () =>
      new Set(
        environments
          .filter((environment) => readPreparedConnection(environment.environmentId) !== null)
          .map((environment) => environment.environmentId),
      ),
    [environments],
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches tab memberships from each connected server; stale responses are dropped on cleanup.
  useEffect(() => {
    if (!threadIds) return;
    let active = true;
    const requestedThreadKeys = threadIds.split("|");
    void Promise.all(
      environments.map(async (environment) => {
        const prepared = readPreparedConnection(environment.environmentId);
        if (!prepared) return null;
        let rows: ReadonlyArray<ThreadTabMembership> | null = null;
        try {
          rows = await runConnected(listThreadTabMemberships(prepared));
        } catch {
          // Upstream servers do not serve tabs; their ordinary threads still need to appear.
        }
        if (!active) return;
        setCheckedThreadKeys(
          (previous) =>
            new Set([
              ...previous,
              ...requestedThreadKeys.filter((key) =>
                key.startsWith(`${environment.environmentId}:`),
              ),
            ]),
        );
        if (rows !== null) {
          const memberships = rows;
          setMemberships((previous) =>
            new Map(previous).set(environment.environmentId, memberships),
          );
        }
      }),
    );
    return () => {
      active = false;
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- A renamed group or a foregrounded app refetches memberships another client may have changed.
  }, [environments, threadIds, nameRevision]);

  const hidden = useMemo(
    () =>
      hiddenSidebarTabThreadKeys(threads, memberships, checkedThreadKeys, loadingEnvironmentIds),
    [threads, memberships, checkedThreadKeys, loadingEnvironmentIds],
  );
  const groupNames = useMemo(() => threadTabGroupNames(memberships), [memberships]);
  const copyOptions = useAtomValue(threadCopyOptionsAtom);
  // A folded tab has no row of its own, so its work has to count as its group's row.
  const copies = useMemo(
    () => ({
      ...copyOptions,
      tabsByRowKey: groupSidebarTabThreads(
        new Map(threads.map((thread) => [`${thread.environmentId}:${thread.id}`, thread])),
        hidden,
      ),
    }),
    [copyOptions, threads, hidden],
  );
  return useMemo(
    () => ({ hiddenTabThreads: hidden, groupNames, copies }),
    [hidden, groupNames, copies],
  );
}
