/**
 * Devin ignores the composer's `$name` token and runs `@skills:<name>` inline
 * (docs.devin.ai/product-guides/skills). The pattern matches the composer chips'
 * (`packages/shared/src/composerInlineTokens.ts`) so chips and dispatch agree.
 */

const SKILL_MENTION_PATTERN =
  /(^|\s)\$(?![0-9][0-9_]*(?:[kKmMbBtT]|[eE][0-9]+)?(?:\s|$))(?=[a-zA-Z0-9:_-]*[a-zA-Z])([a-zA-Z0-9][a-zA-Z0-9:_-]*)(?=\s|$)/g;

export interface DevinSkillDispatch {
  /** The prompt with every known `$name` mention rewritten to `@skills:name`. */
  readonly prompt: string;
  /** The last skill name dispatched, for diagnostics. */
  readonly skillName: string;
}

/**
 * Returns `undefined` when no known skill is mentioned. Unknown mentions stay
 * literal: a `$HOME` in prose must not become a command.
 */
export function planDevinSkillDispatch(
  prompt: string,
  skillNames: ReadonlySet<string>,
): DevinSkillDispatch | undefined {
  let dispatched = "";
  let lastIndex = 0;
  let dispatchedAny = false;
  let lastSkillName = "";

  for (const match of prompt.matchAll(SKILL_MENTION_PATTERN)) {
    const name = match[2] ?? "";
    if (!skillNames.has(name)) {
      continue;
    }
    const leading = match[1] ?? "";
    const tokenStart = (match.index ?? 0) + leading.length;

    dispatched += prompt.slice(lastIndex, tokenStart) + `@skills:${name}`;
    lastIndex = tokenStart + name.length + 1;
    dispatchedAny = true;
    lastSkillName = name;
  }

  if (!dispatchedAny) {
    return undefined;
  }
  return { prompt: dispatched + prompt.slice(lastIndex), skillName: lastSkillName };
}

/**
 * Whether `prompt` carries any `$skill`-shaped token at all. The adapter uses
 * this to skip discovery entirely on ordinary turns — the CLI probe only runs
 * when a candidate token exists, so prompts without a mention never pay for it.
 */
export function hasCandidateSkillMention(prompt: string): boolean {
  for (const _ of prompt.matchAll(SKILL_MENTION_PATTERN)) {
    return true;
  }
  return false;
}
