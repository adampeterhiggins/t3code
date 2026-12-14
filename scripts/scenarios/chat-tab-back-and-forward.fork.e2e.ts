/// <reference lib="dom" />
import { expect } from "e2e";

import { test, WEB } from "./t3.ts";

test(
  "A new chat tab opens, and the sidebar back and forward buttons move between tabs",
  WEB,
  async ({ t3, app, browser, screen }) => {
    const project = await t3.project("tabs");
    const thread = await t3.thread({ project, title: "First tab", messages: ["Start"] });
    await t3.open(thread);
    const path = () => browser.evaluate(() => location.pathname);
    await expect(
      screen.getByRole("main").getByRole("button", "New tab", { exact: true }),
    ).toBeEnabled();
    const first = await path();
    expect(first).toContain(thread.threadId);

    await screen.getByRole("main").getByRole("button", "New tab", { exact: true }).tap();
    await expect.poll(path).not.toBe(first);
    const second = await path();
    await app.screenshot("second-tab");

    await screen.getByRole("button", "Go back", { exact: true }).tap();
    await expect.poll(path).toBe(first);
    await screen.getByRole("button", "Go forward", { exact: true }).tap();
    await expect.poll(path).toBe(second);
  },
);
