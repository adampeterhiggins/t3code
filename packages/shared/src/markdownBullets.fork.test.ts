import { expect, it } from "vite-plus/test";

import { markdownWithTypedBullets } from "./markdownBullets.ts";
import { searchableMessageSegments } from "./threadFindText.ts";

it("reads typed bullets in an assistant quote as list items", () => {
  const text =
    "> Options:\n> • **First item**, so\n>     ◦ nested\n> • **Second item**\n>\n> After";
  const segments = (text: string) =>
    searchableMessageSegments({ role: "assistant", text, streaming: false, context: undefined });
  expect(segments(text)).toEqual(segments(text.replace(/[•◦]/gu, "-")));
  expect(segments(text)).toContain("Second item");
});

it("keeps offsets, and bullets inside code or mid-line", () => {
  const text =
    "• one\n    ▪︎ two\n\n```\n• fenced\n```\n\n> ~~~\n> • quoted fence\n> ~~~\n\n    • indented\n\na • b `x\n• span`";
  const result = markdownWithTypedBullets(text);
  expect(result).toBe(text.replace("• one", "- one").replace("▪︎ two", "-  two"));
  expect(result).toHaveLength(text.length);
});
