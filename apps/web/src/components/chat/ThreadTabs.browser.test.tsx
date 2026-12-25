import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { type ThreadTabGroup } from "@t3tools/contracts/threadTabs";
import { expect, it } from "vite-plus/test";

import { render } from "../../../test/render";
import { selectThreadRightPanelState, useRightPanelStore } from "../../rightPanelStore";
import { useRightPanelFollowsTabSwitch } from "./ThreadTabs";

const environmentId = EnvironmentId.make("local");
const first = ThreadId.make("first");
const second = ThreadId.make("second");
const unrelated = ThreadId.make("unrelated");
const group = {
  groupId: first,
  tabs: [first, second].map((threadId) => ({ threadId, title: threadId })),
} as unknown as ThreadTabGroup;

function Probe(props: { threadId: ThreadId; group: ThreadTabGroup | null }) {
  useRightPanelFollowsTabSwitch(environmentId, props.threadId, props.group);
  return null;
}

async function renderProbe() {
  useRightPanelStore.setState({ byThreadKey: {}, userActionRevisionByThreadKey: {} });
  // Leaving the tab group forgets it, so no switch carries over from a previous test.
  // The hook reads only the right-panel store, so it needs no router.
  const screen = await render(<Probe threadId={unrelated} group={null} />, { router: false });
  return {
    show: (threadId: ThreadId, tabGroup: ThreadTabGroup | null) =>
      screen.rerender(<Probe threadId={threadId} group={tabGroup} />),
    [Symbol.asyncDispose]: () => screen[Symbol.asyncDispose](),
  };
}

const isOpen = (threadId: ThreadId) =>
  selectThreadRightPanelState(
    useRightPanelStore.getState().byThreadKey,
    scopeThreadRef(environmentId, threadId),
  ).isOpen;

it("keeps the right panel open when switching to a sibling tab", async () => {
  await using probe = await renderProbe();
  useRightPanelStore.getState().open(scopeThreadRef(environmentId, first), "diff");
  await probe.show(first, group);
  await probe.show(second, group);
  expect(isOpen(second)).toBe(true);
});

it("keeps the right panel closed when switching to a sibling tab", async () => {
  await using probe = await renderProbe();
  useRightPanelStore.getState().open(scopeThreadRef(environmentId, second), "diff");
  await probe.show(first, group);
  await probe.show(second, group);
  expect(isOpen(second)).toBe(false);
});

it("leaves threads outside the tab group alone", async () => {
  await using probe = await renderProbe();
  useRightPanelStore.getState().open(scopeThreadRef(environmentId, first), "diff");
  await probe.show(first, group);
  await probe.show(unrelated, null);
  expect(isOpen(unrelated)).toBe(false);
});
