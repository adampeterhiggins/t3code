import { expect } from "e2e";

import { test, WEB } from "./t3.ts";

test(
  "Going back from Pull Requests reveals the reopened thread in the sidebar",
  WEB,
  async ({ t3, app, browser, screen }) => {
    const project = await t3.project("first-project");
    await t3.project("other-project");
    const thread = await t3.thread({
      project,
      title: "First project conversation",
      messages: ["Resume earlier work"],
    });
    await t3.open(thread);

    const threadRow = browser.locator(`[data-sidebar-row$=":${thread.threadId}"]`);
    await threadRow.waitFor({ timeout: 120_000 });
    await screen.getByRole("button", "Pull requests", { exact: true }).click();
    await screen.getByRole("button", "Back", { exact: true }).waitFor();

    await screen.getByRole("button", /^Filter threads/).click();
    await screen.getByRole("menuitem", /^Projects/).click();
    await screen
      .getByRole("menuitemcheckbox", /^other-project/)
      .getByText("other-project")
      .click();
    await screen.getByRole("button", "Remove other-project filter").waitFor();
    await browser.keyboard.press("Escape");
    await threadRow.waitFor({ state: "hidden" });

    await browser.back();
    await screen.getByText("Resume earlier work", { exact: true }).waitFor();
    await app.screenshot("thread-reopened-from-pull-requests");
    await expect(threadRow).toBeVisible();
  },
);
