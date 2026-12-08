import { expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { Popover, PopoverPopup, PopoverTrigger } from "./popover";

// The bug needs the popup to stay mounted while it animates out, as the app's CSS does.
function popupExitTransition(): Disposable {
  const style = document.createElement("style");
  style.textContent =
    "[data-slot=popover-popup]{transition:opacity 150ms}[data-slot=popover-popup][data-ending-style]{opacity:0}";
  document.head.append(style);
  return { [Symbol.dispose]: () => style.remove() };
}

it("leaves focus on a control clicked while a hover-opened popover is open", async () => {
  using _style = popupExitTransition();
  // A bare popover has no links or navigation hooks.
  await using _screen = await render(
    <div style={{ padding: 200, display: "flex", gap: 200 }}>
      <input aria-label="Search threads" />
      <Popover>
        <PopoverTrigger openOnHover delay={0} closeDelay={120}>
          Chip
        </PopoverTrigger>
        <PopoverPopup>
          <button type="button">Inside</button>
        </PopoverPopup>
      </Popover>
    </div>,
    { router: false },
  );

  await userEvent.hover(page.getByRole("button", { name: "Chip" }));
  const inside = page.getByRole("button", { name: "Inside" });
  await userEvent.click(inside);
  await expect.element(inside).toHaveFocus();

  const search = page.getByRole("textbox", { name: "Search threads" });
  await userEvent.click(search);
  await expect.poll(() => document.querySelector("[data-slot=popover-popup]")).toBeNull();
  await expect.element(search).toHaveFocus();
});
