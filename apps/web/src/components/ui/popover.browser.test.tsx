import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { Popover, PopoverPopup, PopoverTrigger } from "./popover";

it("hides an open popover while its trigger is scrolled out of its container, keeping its focus", async () => {
  await using screen = await render(
    <div data-testid="pane" className="mt-40 h-32 overflow-y-auto">
      <Popover>
        <PopoverTrigger>Update available</PopoverTrigger>
        <PopoverPopup>
          Update details
          <input aria-label="Search" />
        </PopoverPopup>
      </Popover>
      <div className="h-96" />
    </div>,
  );
  await userEvent.click(screen.getByRole("button", { name: "Update available" }));
  const popup = page.getByText("Update details");
  await expect.element(popup).toBeVisible();
  const search = page.getByRole("textbox", { name: "Search" });
  await userEvent.click(search);

  const positioner = popup.element().closest('[data-slot="popover-positioner"]')!;
  const opacity = () => getComputedStyle(positioner).opacity;

  const pane = screen.getByTestId("pane").element();
  pane.scrollTop = pane.scrollHeight;
  await vi.waitFor(() => expect(opacity()).toBe("0"));

  pane.scrollTop = 0;
  await vi.waitFor(() => expect(opacity()).toBe("1"));
  await expect.element(search).toHaveFocus();
});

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
