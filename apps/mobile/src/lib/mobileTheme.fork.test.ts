import { expect, it } from "vite-plus/test";

import {
  applyMobileContrast,
  DEFAULT_MOBILE_THEME_ID,
  getMobileThemeVariables,
} from "./mobileTheme";

it("applies web's contrast setting to text and borders", () => {
  const variables = {
    ...getMobileThemeVariables(DEFAULT_MOBILE_THEME_ID, "dark"),
    "--color-screen": "#000000",
    "--color-foreground": "#808080",
    "--color-border": "#ffffff",
  };
  expect(applyMobileContrast(variables, "dark", 100)).toBe(variables);
  const low = applyMobileContrast(variables, "dark", 50);
  expect(low["--color-foreground"]).toBe("#404040");
  expect(low["--color-border"]).toBe("rgba(255, 255, 255, 0.5)");
  const high = applyMobileContrast(variables, "dark", 200);
  expect(high["--color-foreground"]).toBe("#ffffff");
  expect(high["--color-screen"]).toBe("#000000");
});
