import {
  WEB_PAGE_DESCRIPTION_MAX_CHARS,
  WEB_PAGE_TITLE_MAX_CHARS,
  type WebPageContext,
} from "@t3tools/contracts/webPage";

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ndash: "\u2013",
  // oxlint-disable-next-line t3code/no-em-dash-copy -- decodes HTML entities, not product copy
  mdash: "\u2014",
  hellip: "…",
  rsquo: "’",
  lsquo: "‘",
  rdquo: "”",
  ldquo: "“",
  middot: "·",
  bull: "•",
  copy: "©",
};

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/giu, (entity, body: string) => {
    if (body.startsWith("#")) {
      const code =
        body[1] === "x" || body[1] === "X" ? parseInt(body.slice(2), 16) : Number(body.slice(1));
      return Number.isInteger(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : entity;
    }
    return NAMED_ENTITIES[body.toLowerCase()] ?? entity;
  });
}

function clean(text: string | undefined, max: number): string | null {
  if (text === undefined) return null;
  const cleaned = decodeEntities(text).replace(/\s+/gu, " ").trim();
  if (cleaned === "") return null;
  return cleaned.length > max ? `${cleaned.slice(0, max - 1)}…` : cleaned;
}

const META_TAG = /<meta\b[^>]*>/giu;
const ATTRIBUTE = /([a-z][a-z0-9:_-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/giu;

function metaValues(head: string): Map<string, string> {
  const values = new Map<string, string>();
  for (const [tag] of head.matchAll(META_TAG)) {
    const attributes = new Map<string, string>();
    for (const match of tag.matchAll(ATTRIBUTE)) {
      attributes.set(match[1]!.toLowerCase(), match[2] ?? match[3] ?? match[4] ?? "");
    }
    const key = (attributes.get("property") ?? attributes.get("name"))?.toLowerCase();
    const content = attributes.get("content");
    // The first of a repeated tag is the page's own; later ones are often for embeds.
    if (key !== undefined && content !== undefined && !values.has(key)) values.set(key, content);
  }
  return values;
}

/** A name for a page that says nothing about itself: its host and last path segment. */
export function fallbackWebPageTitle(url: URL): string {
  const host = url.hostname.replace(/^www\./u, "");
  const last = url.pathname.split("/").filter(Boolean).at(-1);
  if (last === undefined) return host;
  let segment = last;
  try {
    segment = decodeURIComponent(last);
  } catch {}
  return `${host}: ${segment}`.slice(0, WEB_PAGE_TITLE_MAX_CHARS);
}

/** The title and description a page gives in its `<head>`, preferring Open Graph's. */
export function parseWebPageHead(html: string, url: URL): WebPageContext {
  const headEnd = html.search(/<\/head\s*>|<body\b/iu);
  const head = headEnd === -1 ? html : html.slice(0, headEnd);
  const meta = metaValues(head);
  const title =
    clean(meta.get("og:title"), WEB_PAGE_TITLE_MAX_CHARS) ??
    clean(meta.get("twitter:title"), WEB_PAGE_TITLE_MAX_CHARS) ??
    clean(/<title\b[^>]*>([\s\S]*?)<\/title\s*>/iu.exec(head)?.[1], WEB_PAGE_TITLE_MAX_CHARS) ??
    fallbackWebPageTitle(url);
  return {
    url: url.href,
    title,
    description:
      clean(meta.get("og:description"), WEB_PAGE_DESCRIPTION_MAX_CHARS) ??
      clean(meta.get("description"), WEB_PAGE_DESCRIPTION_MAX_CHARS) ??
      clean(meta.get("twitter:description"), WEB_PAGE_DESCRIPTION_MAX_CHARS),
    siteName: clean(meta.get("og:site_name"), WEB_PAGE_TITLE_MAX_CHARS),
  };
}
