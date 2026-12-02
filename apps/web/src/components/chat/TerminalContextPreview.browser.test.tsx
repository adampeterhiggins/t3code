import { useMessages } from "gt-react";
import { expect, it } from "vite-plus/test";

import { render } from "../../../test/render";
import { terminalContextDisplayLabel } from "~/lib/terminalContext";
import { TerminalChipTrigger } from "./TerminalContextPreview";

function LocalizedTerminalChip({ lineEnd }: { readonly lineEnd: number }) {
  const resolve = useMessages();
  return (
    <TerminalChipTrigger
      label={terminalContextDisplayLabel(
        { terminalLabel: "ターミナル 2", lineStart: 7, lineEnd },
        resolve,
      )}
      expired={false}
    />
  );
}

it.each([
  { lineEnd: 7, label: "ターミナル 2 7 行目" },
  { lineEnd: 9, label: "ターミナル 2 7–9 行目" },
])("shows the exact Japanese line label $label", async ({ lineEnd, label }) => {
  await using screen = await render(<LocalizedTerminalChip lineEnd={lineEnd} />, { locale: "ja" });

  await expect.element(screen.getByText(label, { exact: true })).toBeVisible();
});
