import { describe, expect, it } from "vite-plus/test";
import { parseNotionBlockId, parseNotionDiscussionId, parseNotionPageId } from "./notion.ts";
const id = "914a8531-daa8-4753-aacd-f01274df8ec5";
describe("Notion page references", () => {
  it("normalizes IDs and private or published page links", () => {
    for (const value of [
      id,
      id.replaceAll("-", ""),
      `https://www.notion.so/acme/Design-${id.replaceAll("-", "")}?pvs=4#block`,
      `https://acme.notion.site/Design-${id}`,
      `https://notion.so/${id}`,
      `https://app.notion.com/p/acme/Design-${id.replaceAll("-", "")}?source=copy_link`,
      `https://www.notion.com/acme/Design-${id.replaceAll("-", "")}`,
    ])
      expect(parseNotionPageId(value)).toBe(id);
  });
  it("rejects homepages, lookalike domains and unrelated URLs", () => {
    for (const value of [
      "https://notion.so",
      "https://notion.so/acme/Design",
      `https://notion.so.evil.test/${id}`,
      `https://notion.com.evil.test/${id}`,
      `https://evil.test/${id}`,
      `http://notion.so/${id}`,
      `https://user:password@notion.so/${id}`,
    ])
      expect(parseNotionPageId(value)).toBeNull();
  });
  it("reads the block a link points at", () => {
    const link =
      "https://app.notion.com/p/focaldata/Inventory-move-dev-to-staging-40699cd1efb781e9ac59e34f3d9ecea5?source=copy_link#2e0043798baf4ca5931fba9b654e6fa1";
    expect(parseNotionPageId(link)).toBe("40699cd1-efb7-81e9-ac59-e34f3d9ecea5");
    expect(parseNotionBlockId(link)).toBe("2e004379-8baf-4ca5-931f-ba9b654e6fa1");
    for (const value of [
      `https://www.notion.so/acme/Design-${id.replaceAll("-", "")}?pvs=4#block`,
      `https://www.notion.so/acme/Design-${id.replaceAll("-", "")}`,
      `https://evil.test/${id}#${id}`,
      id,
    ])
      expect(parseNotionBlockId(value)).toBeNull();
  });
  it("reads the comment thread a link points at", () => {
    const link =
      "https://app.notion.com/p/Rendered-questionnaire-in-Postgres-proposal-42999cd1efb7810187dac8715fdc7b03?d=42999cd1efb7806e9e19001c981d0639&c=42999cd1efb780219b5b001d8159697b&source=copy_link#42999cd1efb7815a9dd1e8b78b182994";
    expect(parseNotionPageId(link)).toBe("42999cd1-efb7-8101-87da-c8715fdc7b03");
    expect(parseNotionBlockId(link)).toBe("42999cd1-efb7-815a-9dd1-e8b78b182994");
    expect(parseNotionDiscussionId(link)).toBe("42999cd1-efb7-806e-9e19-001c981d0639");
    for (const value of [
      `https://www.notion.so/acme/Design-${id.replaceAll("-", "")}?d=nope`,
      `https://www.notion.so/acme/Design-${id.replaceAll("-", "")}`,
      `https://evil.test/${id}?d=${id}`,
    ])
      expect(parseNotionDiscussionId(value)).toBeNull();
  });
  it("reads the row a database peek link opens", () => {
    const database = "b86b869f6c8340a898606fa4a21406b2";
    const view = "f2c64efa0fc04c4a9e9df85cc495fffa";
    const link = `https://www.notion.so/acme/${database}?v=${view}&p=${id.replaceAll("-", "")}&pm=s`;
    expect(parseNotionPageId(link)).toBe(id);
    expect(parseNotionPageId(`https://www.notion.so/acme/${database}?v=${view}`)).toBe(
      "b86b869f-6c83-40a8-9860-6fa4a21406b2",
    );
    expect(parseNotionPageId(`https://www.notion.so/acme/${database}?p=nope`)).toBe(
      "b86b869f-6c83-40a8-9860-6fa4a21406b2",
    );
    expect(parseNotionBlockId(`${link}#2e0043798baf4ca5931fba9b654e6fa1`)).toBe(
      "2e004379-8baf-4ca5-931f-ba9b654e6fa1",
    );
  });
});
