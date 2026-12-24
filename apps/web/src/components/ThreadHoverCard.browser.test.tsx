import { expect, it } from "vite-plus/test";

import { render } from "../../test/render";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { AppAtomRegistryProvider } from "../rpc/atomRegistry";
import { ThreadPreview } from "./ThreadHoverCard";

it("lays a right-to-left thread title out right to left", async () => {
  const title = "إصلاح صفحة تسجيل الدخول في التطبيق";
  await using screen = await render(
    <AppAtomRegistryProvider>
      <ThreadPreview
        record={{
          title,
          environmentId: EnvironmentId.make("environment"),
          threadId: ThreadId.make("thread"),
        }}
        read={{ title, status: null, model: null, branch: null, items: [], moreItems: 0 }}
      />
    </AppAtomRegistryProvider>,
  );

  await expect.element(screen.getByText(title)).toHaveAttribute("dir", "rtl");
});
