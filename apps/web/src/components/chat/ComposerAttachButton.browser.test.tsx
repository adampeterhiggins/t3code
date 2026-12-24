import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ComposerAttachMenu } from "./ComposerAttachMenu";

it("opens the Files and Folder menu with a mouse click and picks a folder", async () => {
  const onOpenPicker = vi.fn();
  const onPickFolder = vi.fn();
  await using _screen = await render(
    <ComposerAttachMenu
      environmentId={EnvironmentId.make("test")}
      pullRequestsAvailable={false}
      githubIssuesAvailable={false}
      checkoutsAvailable={false}
      onAttachFiles={onOpenPicker}
      onPickFolder={onPickFolder}
      onPick={() => undefined}
    />,
  );

  await userEvent.click(page.getByRole("button", { name: "Attach" }));
  await userEvent.click(page.getByRole("menuitem", { name: "Folder…" }));

  expect(onPickFolder).toHaveBeenCalledOnce();
  expect(onOpenPicker).not.toHaveBeenCalled();
});
