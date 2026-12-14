/// <reference lib="dom" />
import { expect } from "e2e";

import { test, WEB } from "./t3.ts";

test(
  "A chat tab opens beside the current one in split view",
  WEB,
  async ({ t3, app, browser, screen }) => {
    const project = await t3.project("split");
    const thread = await t3.thread({ project, title: "Left pane", messages: ["Start"] });
    await t3.open(thread);
    const newTab = screen.getByRole("main").getByRole("button", "New tab", { exact: true });
    await expect(newTab).toBeEnabled();
    await newTab.tap();
    await expect(newTab).toBeEnabled();

    await browser.evaluate(
      () =>
        document
          .querySelector('main [aria-label="New tab"]')
          ?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })) ??
        null,
    );
    const menu = screen.getByRole("menu");
    await menu.getByRole("menuitemradio", "Left pane", { exact: false }).hover();
    await menu.getByRole("button", "Open in split view", { exact: true }).tap();

    await expect(screen.getByRole("button", "Close split pane", { exact: true })).toHaveCount(2);
    await app.screenshot("split-view");
  },
);
