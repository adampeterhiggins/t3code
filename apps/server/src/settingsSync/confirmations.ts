/** The questions asked before a change only the user may make, in words that need no context. */
import type {
  SettingRisk,
  SettingsSyncChange,
  SettingsSyncPreview,
} from "@t3tools/contracts/settingsSync";
import type { UserConfirmation } from "@t3tools/contracts/threadBackupTools";
import { sameRegister, sameValue, settingRisk, withDefault } from "@t3tools/shared/settingsSync";

import * as UserConfirmations from "../mcp/UserConfirmations.ts";

const CONSEQUENCES: Record<SettingRisk, string> = {
  agent_permissions: "Agents can then do more without asking you first.",
  agent_tools: "Agents can then use something they cannot use now.",
  runs_commands: "T3 Code can then run commands there by itself.",
  deletes_worktrees:
    "Worktrees can then be deleted automatically, with any work in them that exists nowhere else.",
  deletes_files: "Older files are then deleted automatically.",
  deletes_history: "Older history is then deleted for good.",
  spending: "Agents can then keep working past your subscription's limit, which can cost extra.",
  starts_agents: "What other people write or do elsewhere can then start agents on this machine.",
  sends_data: "T3 Code can then send its makers more about how you use it.",
  remote_access: "This machine can then be reached by more devices or people.",
};

/**
 * Of a value that can do no harm. Any other is shown whole: what is cut off is agreed to unseen.
 */
const SHORT_VALUE_LENGTH = 60;
/** Room for those of the values that can do no harm. Past it, they are only counted. */
const HARMLESS_ROOM = 6_000;
/** Longer than anyone reads in a chat. What needs more is for the user to do themselves. */
export const MAX_QUESTION_LENGTH = 12_000;

/** `defaultRuntimeMode` as "Default runtime mode", with the name agents and files use. */
const named = (setting: string, entry: string | null = null) => {
  const words = setting.replace(/[A-Z]/g, (letter) => ` ${letter.toLowerCase()}`);
  const title = `${words.charAt(0).toUpperCase()}${words.slice(1)}`;
  return entry === null ? title : `${title} ${inQuotes(entry)}`;
};

const inQuotes = (value: unknown) =>
  JSON.stringify(value).replace(
    /[\p{Cf}\p{Zl}\p{Zp}\u0080-\u009f]/gu,
    (one) => `\\u{${one.codePointAt(0)!.toString(16)}}`,
  );

/** Quotes what an agent may have written, so that none of it can pass for part of the question. */
const shownWhole = (value: unknown) =>
  typeof value === "string" && /^[\w.-]{1,40}$/.test(value) ? value : inQuotes(value);

const shown = (value: unknown, length = Infinity) => {
  if (value === undefined) return "the default";
  if (value === null) return "none";
  const text = shownWhole(value);
  return text.length <= length ? text : `${text.slice(0, length)}…`;
};

/** A machine's name, on one line. */
const plain = (label: string) => label.replace(/[\p{C}\p{Zl}\p{Zp}\s]+/gu, " ").trim();

const list = (labels: ReadonlyArray<string>) => {
  const names = labels.map(plain);
  return names.length < 2
    ? (names[0] ?? "")
    : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
};

/** Values are as settings.json holds them, undefined being the default. */
export interface SettingChange {
  readonly setting: string;
  readonly before: unknown;
  readonly after: unknown;
  /** What the other machines that will get `after` have now. */
  readonly shared?: { readonly value: unknown } | undefined;
}

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** Of a setting that holds several choices, only those that change. */
const shownChange = (setting: string, before: unknown, after: unknown, length?: number) => {
  const from = withDefault(setting, before);
  const to = withDefault(setting, after);
  if (Array.isArray(from) && Array.isArray(to)) {
    const without = (all: ReadonlyArray<unknown>, others: ReadonlyArray<unknown>) =>
      all.filter((one) => !others.some((other) => sameValue(one, other)));
    const added = without(to, from);
    const removed = without(from, to);
    const parts = [
      ...(added.length === 0 ? [] : [`adds ${shown(added, length)}`]),
      ...(removed.length === 0 ? [] : [`removes ${shown(removed, length)}`]),
    ];
    return parts.length === 0 ? "put in another order" : parts.join(", ");
  }
  if (!isRecord(from) || !isRecord(to)) return `${shown(from, length)} → ${shown(to, length)}`;
  const differing = [...new Set([...Object.keys(from), ...Object.keys(to)])].filter(
    (key) => !sameValue(from[key], to[key]),
  );
  return differing
    .map(
      (key) =>
        `${plain(key)} ${shown(from[key] ?? null, length)} → ${shown(to[key] ?? null, length)}`,
    )
    .join(", ");
};

/** What a change does here and, where the others have something else, there. */
const changeLines = ({ setting, before, after, shared }: SettingChange) => {
  const sides = [
    { where: "", before, risk: settingRisk(setting, after, { value: before }) },
    ...(shared === undefined || sameRegister(setting, shared.value, before)
      ? []
      : [
          {
            where: " on the other machines",
            before: shared.value,
            risk: settingRisk(setting, after, shared),
          },
        ]),
  ].filter((side) => !sameRegister(setting, side.before, after));
  return sides.every(({ risk }) => risk === null)
    ? []
    : sides.map(
        (side) =>
          `• ${named(setting)}${side.where}: ${shownChange(setting, side.before, after)}${side.risk === null ? "" : `. ${CONSEQUENCES[side.risk]}`}`,
      );
};

/** One question for everything in `changes` that needs one, or null. Each machine is named once. */
export const settingsQuestion = (
  changes: ReadonlyArray<SettingChange>,
  machines: ReadonlyArray<string>,
): UserConfirmation | null => {
  const lines = changes.flatMap(changeLines);
  return lines.length === 0
    ? null
    : UserConfirmations.makeConfirmation(
        [`Change this on ${list(machines)}?`, ...lines].join("\n"),
        [changes, machines],
      );
};

/** Asked when a value starts going to machines whose own is not known here. */
export const spreadQuestion = (
  setting: string,
  values: ReadonlyArray<unknown>,
  machines: ReadonlyArray<string>,
): UserConfirmation | null => {
  const risks = values.flatMap((value) => {
    const risk = settingRisk(setting, value);
    return risk === null ? [] : [{ value, risk }];
  });
  return risks.length === 0
    ? null
    : UserConfirmations.makeConfirmation(
        [
          `Change this on ${list(machines)}?`,
          ...risks.map(
            ({ value, risk }) =>
              `• ${named(setting)}: ${shown(withDefault(setting, value))}. ${CONSEQUENCES[risk]}`,
          ),
        ].join("\n"),
        [setting, values, machines],
      );
};

const changeLine = ({ setting, entry, after, before, risk }: SettingsSyncChange) => {
  const length = risk === null ? SHORT_VALUE_LENGTH : undefined;
  const values =
    entry === null
      ? shownChange(setting, before, after, length)
      : // One entry has no default: it is there or not.
        `${shown(before ?? null, length)} → ${shown(after ?? null, length)}`;
  return `  • ${named(setting, entry)}: ${values}${risk === null ? "" : `. ${CONSEQUENCES[risk as SettingRisk] ?? ""}`}`;
};

/** Those that can do harm first and whole, then as many others as there is room for. */
const changeList = (changes: ReadonlyArray<SettingsSyncChange>, room: number) => {
  const lines = changes.filter(({ risk }) => risk !== null).map(changeLine);
  const others = changes.filter(({ risk }) => risk === null).map(changeLine);
  let left = room;
  const fitting = others.filter((line) => (left -= line.length) >= 0);
  const rest = others.length - fitting.length;
  return [
    ...lines,
    ...fitting,
    ...(rest === 0 ? [] : [`  • and ${rest} more that loosen nothing and delete nothing`]),
  ];
};

/** Turning sync on replaces values, so it is always asked, with everything it replaces. */
export const turnOnQuestion = (preview: SettingsSyncPreview): UserConfirmation => {
  const taking = preview.machines.filter(
    ({ problem, changes }) => problem === null || changes.length > 0,
  );
  const start = preview.machines.find(({ environmentId }) => environmentId === preview.startFrom);
  return UserConfirmations.makeConfirmation(
    [
      `Keep the settings of ${list(taking.map(({ label }) => label))} the same, starting from ${start === undefined ? "this machine" : plain(start.label)}'s?`,
      ...taking.flatMap(({ label, problem, changes }) => {
        const room = HARMLESS_ROOM / taking.length;
        const reached = problem === null ? "" : " once it can be reached";
        const groups = [
          { when: reached, some: changes.filter(({ held }) => held === null) },
          {
            when: " once it has the provider they name",
            some: changes.filter(({ held }) => held === "provider"),
          },
          {
            when: " once T3 Code is updated there",
            some: changes.filter(({ held }) => held !== null && held !== "provider"),
          },
        ].filter(({ some }) => some.length > 0);
        return groups.length === 0
          ? [`${plain(label)}: nothing changes.`]
          : groups.flatMap(({ when, some }) => [
              `${plain(label)}: ${some.length === 1 ? "1 setting changes" : `${some.length} settings change`}${when}.`,
              ...changeList(some, room),
            ]);
      }),
      "From then on, a change on one of them is made on all of them.",
    ].join("\n"),
    preview.id,
  );
};
