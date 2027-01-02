import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { expect, it } from "vite-plus/test";

import { previewThreads } from "../threadRowPreviewThreads.ts";
import { buildThreadListItems } from "./threadList.ts";

const NOW = "2026-06-02T00:00:00.000Z";

it("offers Un-settle for a settled thread in a group or Automations, in lists and in search", () => {
  const base = previewThreads({
    environmentId: EnvironmentId.make("environment-1"),
    providerInstanceId: ProviderInstanceId.make("codex"),
    now: Date.parse(NOW),
    random: null,
  })[1]!.thread;
  const thread = (id: string, settled: boolean, changes: object) => ({
    ...base,
    id: ThreadId.make(id),
    title: `Nightly ${id}`,
    settledOverride: settled ? ("settled" as const) : null,
    ...changes,
  });
  const threads = [
    thread("grouped", false, { groupName: "Ops" }),
    thread("grouped-settled", true, { groupName: "Ops" }),
    thread("automation", false, { scheduledTaskId: "task" }),
    thread("automation-settled", true, { scheduledTaskId: "task" }),
  ];
  const slim = (searchQuery: string) =>
    buildThreadListItems({
      threads,
      environmentId: null,
      searchQuery,
      pages: ["group:Ops", "automations"],
      now: NOW,
      settledLimit: 10,
    } as Parameters<typeof buildThreadListItems>[0])
      .items.filter(({ variant }) => variant === "slim")
      .map(({ thread: { id } }) => id)
      .toSorted();
  // The slim row is the one whose action un-settles.
  expect(slim("")).toEqual(["automation-settled", "grouped-settled"]);
  expect(slim("nightly")).toEqual(["automation-settled", "grouped-settled"]);
});
