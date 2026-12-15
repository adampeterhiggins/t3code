import { maskMultilineCodeSpans, visitMarkdownLines } from "./markdownLinks.ts";

const BULLET_LINE = /^((?:[ \t]*>)*[ \t]*)[•◦▪▫](?=︎?[ \t]+\S)/u;
const HAS_BULLET_LINE = new RegExp(BULLET_LINE.source, "mu");

/**
 * Agents write Slack-style `• item` lines, which CommonMark folds into one paragraph. Reads them
 * as `- item`, outside code. The result has the same length, so source offsets still line up.
 */
export function markdownWithTypedBullets(markdown: string): string {
  if (!HAS_BULLET_LINE.test(markdown)) return markdown;
  let out = "";
  let copied = 0;
  visitMarkdownLines(maskMultilineCodeSpans(markdown), (line, start, code) => {
    const prefix = code ? undefined : BULLET_LINE.exec(line)?.[1];
    if (prefix === undefined) return;
    const bullet = start + prefix.length;
    const textStyled = markdown[bullet + 1] === "︎";
    out += `${markdown.slice(copied, bullet)}-${textStyled ? " " : ""}`;
    copied = bullet + (textStyled ? 2 : 1);
  });
  return out + markdown.slice(copied);
}
