import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { collectComposerContextReferences } from "@t3tools/shared/composerContextReferences";
import { expect, it } from "vite-plus/test";
import { render } from "../../../test/render";
import { detectComposerTrigger } from "../../composer-logic";
import { useComposerDraftStore } from "../../composerDraftStore";
import { useRepositoryContextStore } from "../../repositoryContextStore";
import { useCheckoutContextStore } from "../../checkoutContextStore";
import type { ComposerReferenceItem } from "./composerReferenceMenu.logic";
import { useComposerReferenceSelection } from "./useComposerReferenceSelection";

it("keeps cross-tab picks on a rejected edit and attaches both exactly once on retry", async () => {
  const environmentId = EnvironmentId.make("local");
  const threadId = ThreadId.make("reference-selection");
  const ref = { environmentId, threadId };
  const draft = useComposerDraftStore.getState();
  const prompt = () => draft.getComposerDraft(ref)?.prompt ?? "";
  using stack = new DisposableStack();
  stack.defer(() => {
    draft.setPrompt(ref, "");
    useRepositoryContextStore.getState().clear(threadId);
    useCheckoutContextStore.getState().clear(threadId);
  });
  draft.setPrompt(ref, "Inspect #");
  const trigger = detectComposerTrigger(prompt(), prompt().length)!;
  const items: ComposerReferenceItem[] = [
    {
      id: "repository:acme/app",
      type: "repository",
      nameWithOwner: "acme/app",
      remoteUrl: "https://github.com/acme/app",
      label: "Repository",
      description: "",
    },
    {
      id: "checkout:app",
      type: "checkout",
      environmentId,
      path: "/work/app",
      branch: "main",
      headSha: null,
      changedFiles: 0,
      ahead: 0,
      selectable: true,
      label: "Checkout",
      description: "",
    },
  ];
  function Harness({ editable }: { editable: boolean }) {
    const selection = useComposerReferenceSelection({
      trigger,
      environmentId,
      routeThreadRef: ref,
      composerDraftTarget: ref,
      pullRequestProjectId: null,
      selectedProvider: null,
      readTrigger: () => ({ trigger, snapshot: { value: prompt() } }),
      replace: (start, end, text, expected) => {
        if (!editable || prompt().slice(start, end) !== expected) return false;
        draft.setPrompt(ref, prompt().slice(0, start) + text + prompt().slice(end));
        return true;
      },
      clearHighlight: () => {},
    });
    return (
      <>
        {items.map((item) => (
          <button
            key={item.id}
            onClick={() =>
              selection.selectReference(item, prompt(), trigger, [item], { toggle: true })
            }
          >
            {item.label}
          </button>
        ))}
        <button onClick={selection.commitReferenceSelection}>Attach</button>
      </>
    );
  }
  await using screen = await render(<Harness editable={false} />);
  const click = (name: string) => screen.getByRole("button", { name }).click();
  await click("Repository");
  await click("Checkout");
  await click("Attach");
  expect(prompt()).toBe("Inspect #");
  expect(useRepositoryContextStore.getState().recordsByThreadId[threadId]).toBeUndefined();
  await screen.rerender(<Harness editable />);
  await click("Attach");
  await click("Attach");
  expect(collectComposerContextReferences(prompt()).map((item) => item.kind)).toEqual([
    "repository",
    "checkout",
  ]);
});
