/**
 * What one machine does with the shared settings: which of its own changes to pass on, and which
 * of the others' to take. Pure, so every order of events can be tested.
 */
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  EVERY_MACHINE,
  SettingsSyncDoc,
  SettingsSyncHeldReason,
  SettingsSyncStamp,
  type SettingsSyncReport,
} from "@t3tools/contracts/settingsSync";
import {
  exceptionKey,
  isExcepted,
  losesParts,
  nextStampAt,
  providersNamed,
  sameRegister,
  sameStamp,
  sameValue,
  settingOfRegister,
  settingRisk,
  syncDocKeys,
  wholeValue,
  withoutProviders,
  withUnreadParts,
  type SyncedValues,
} from "@t3tools/shared/settingsSync";
import * as Schema from "effect/Schema";

/** What this machine keeps about the sync it is part of. */
export const Membership = Schema.Struct({
  doc: SettingsSyncDoc,
  /** Each setting's value here when last looked at, so a change made since stands out. */
  seen: Schema.Record(Schema.String, Schema.Unknown),
  /**
   * Settings `seen` covers. One missing was excepted until now or added by an update, so its value
   * here is no change: the machine takes the others'.
   */
  covered: Schema.Array(Schema.String),
  /** The change each value here comes from. */
  applied: Schema.Record(Schema.String, SettingsSyncStamp),
  /**
   * By `syncDocKeys`, the changes made here, or that the machine they were made on answered for over
   * a full-access link. Only these may loosen anything here.
   */
  trusted: Schema.Record(Schema.String, SettingsSyncStamp),
  /** Registers this version could take only part of, so an update looks at them again. */
  unread: Schema.optionalKey(Schema.Array(Schema.String)),
  /** Providers values here named without this machine having them, when last looked at. */
  missing: Schema.optionalKey(Schema.Array(Schema.String)),
  /** There was a settings.json when last looked at, so one that is gone or new was lost. */
  hadFile: Schema.optionalKey(Schema.Boolean),
  /** Earlier generations that were turned off. */
  ended: Schema.optionalKey(Schema.Array(Schema.String)),
});
export type Membership = typeof Membership.Type;

/** The machine as it is now. */
export interface LocalSettings {
  readonly environmentId: EnvironmentId;
  readonly values: SyncedValues;
  /** Every setting this version syncs and the administrator leaves to the user. */
  readonly settings: ReadonlySet<string>;
  readonly locked: ReadonlySet<string>;
  /** Why this machine cannot take a value, which it may not know or have the provider for. */
  readonly refuses: (register: string, value: unknown) => SettingsSyncHeldReason | null;
  /** What this version makes of a value, whole. Undefined when it cannot read it. */
  readonly read: (register: string, value: unknown) => unknown;
  readonly hasProvider: (instanceId: string) => boolean;
  /** Values the administrator gives where the user chose none. */
  readonly unchosen: SyncedValues;
}

export interface Reconciled {
  readonly membership: Membership;
  /** Registers to set here. They count as applied once `settled` says so. */
  readonly apply: ReadonlyMap<string, unknown>;
  readonly report: SettingsSyncReport;
}

const own = <V>(record: Readonly<Record<string, V>>, key: string): V | undefined =>
  Object.hasOwn(record, key) ? record[key] : undefined;

/** Long enough for any machine that was away to hear that what it knows is over. */
const ENDED_KEPT = 20;

/** The generations a machine knows were turned off. */
export const endedOf = (membership: Membership | null): ReadonlyArray<string> =>
  membership === null
    ? []
    : [
        ...(membership.ended ?? []),
        ...(membership.doc.on.value ? [] : [membership.doc.generation]),
      ].slice(-ENDED_KEPT);

/** A machine that joins takes the doc's values, and adds what the doc says nothing about. */
export const joined = (
  doc: SettingsSyncDoc,
  local: LocalSettings,
  ended: ReadonlyArray<string>,
): Membership => ({
  doc,
  seen: Object.fromEntries(
    Object.entries(local.values).filter(
      ([key, value]) => own(doc.values, key) || sameValue(value, own(local.unchosen, key)),
    ),
  ),
  covered: [...local.settings],
  applied: {},
  trusted: {},
  ended,
});

/**
 * `agreed` has the values the user just set or agreed to, by setting. A change that loosens
 * something is only passed on when it is among them: settings.json can be edited by anything.
 */
export function reconcile(
  membership: Membership,
  local: LocalSettings,
  agreed: ReadonlyMap<string, unknown>,
  now: number,
): Reconciled {
  const { doc } = membership;
  const values: Record<string, SettingsSyncDoc["values"][string]> = { ...doc.values };
  const seen: Record<string, unknown> = { ...membership.seen };
  const applied: Record<string, SettingsSyncStamp> = { ...membership.applied };
  const trusted: Record<string, SettingsSyncStamp> = { ...membership.trusted };
  const covered = new Set(membership.covered);
  const apply = new Map<string, unknown>();
  const held = new Map<string, SettingsSyncHeldReason>();
  const unsent = new Set<string>();
  const unread = new Set(membership.unread);
  const missing = new Set(membership.missing);
  const stamp: SettingsSyncStamp = { at: nextStampAt(doc, now), by: local.environmentId };

  /** Whether a machine that answered for it ended every exception this one had. */
  const follows = (setting: string) =>
    [local.environmentId, EVERY_MACHINE].every((machine) => {
      const exception = own(own(doc.exceptions, setting) ?? {}, machine);
      return (
        exception === undefined ||
        sameStamp(own(trusted, exceptionKey(setting, machine)), exception)
      );
    });

  /** What is left of a value once providers that were here at the last look are gone. */
  const cleared = (register: string, value: unknown) =>
    withoutProviders(register, value, (one) => local.hasProvider(one) || missing.has(one));

  /** Whether this version keeps all of a value. */
  const keeps = (register: string, value: unknown) =>
    !losesParts(wholeValue(register, value), local.read(register, value));

  const see = (register: string, value: unknown) => {
    if (value === undefined) delete seen[register];
    else seen[register] = value;
  };

  const registers = new Set([
    ...Object.keys(values),
    ...Object.keys(seen),
    ...Object.keys(local.values),
  ]);
  for (const register of registers) {
    const setting = settingOfRegister(register);
    if (isExcepted(doc.exceptions, setting, local.environmentId)) {
      delete seen[register];
      delete applied[register];
      unread.delete(register);
      continue;
    }
    const shared = own(values, register);
    if (!local.settings.has(setting)) {
      // Kept and passed on for the machines that do know it.
      if (shared !== undefined)
        held.set(setting, local.locked.has(setting) ? "managed" : "version");
      continue;
    }
    const value = own(local.values, register);
    if (!covered.has(setting)) {
      see(register, value);
      delete applied[register];
    }
    const current = shared !== undefined && sameStamp(own(applied, register), shared);
    if (
      !sameRegister(register, own(seen, register), value) &&
      sameValue(local.read(register, own(seen, register)), wholeValue(register, value))
    ) {
      // An update reads what was here another way, such as with a part it added.
      see(register, value);
    }
    const was = own(seen, register);
    if (shared === undefined && sameValue(value, own(local.unchosen, register))) {
      see(register, value);
      continue;
    }
    if (!sameValue(was, value) && sameValue(value, cleared(register, was))) {
      // Cleared here along with its provider, which the others still have.
      see(register, value);
      delete applied[register];
    } else if (
      !sameRegister(register, value, was) &&
      !(shared !== undefined && sameRegister(register, value, shared.value))
    ) {
      const before = shared === undefined ? undefined : { value: shared.value };
      const isAgreed = agreed.has(setting) && sameValue(agreed.get(setting), value);
      if (!isAgreed && settingRisk(setting, value, before) !== null) {
        if (shared === undefined || current) {
          unsent.add(setting);
          continue;
        }
      } else {
        const whole = wholeValue(register, value);
        const next = current ? withUnreadParts(whole, shared?.value, was) : whole;
        values[register] = next === undefined ? stamp : { value: next, ...stamp };
        applied[register] = stamp;
        trusted[register] = stamp;
        see(register, value);
        if (keeps(register, next)) unread.delete(register);
        else unread.add(register);
        continue;
      }
    }
    if (shared === undefined) continue;
    if (sameRegister(register, value, shared.value)) {
      see(register, value);
      applied[register] = { at: shared.at, by: shared.by };
      unread.delete(register);
      continue;
    }
    const complete = keeps(register, shared.value);
    if (sameStamp(own(applied, register), shared)) {
      if (!unread.has(register)) continue;
      if (!complete) {
        held.set(setting, "version");
        continue;
      }
    }
    const reason =
      local.refuses(register, shared.value) ??
      (settingRisk(setting, shared.value, { value }) !== null &&
      !(sameStamp(own(trusted, register), shared) && follows(setting))
        ? "untrusted"
        : null);
    if (reason !== null) {
      held.set(setting, reason);
      continue;
    }
    apply.set(register, shared.value);
    if (complete) unread.delete(register);
    else {
      unread.add(register);
      held.set(setting, "version");
    }
  }

  return {
    membership: {
      ...membership,
      doc: { ...doc, values },
      seen,
      covered: [...local.settings].filter(
        (setting) => !isExcepted(doc.exceptions, setting, local.environmentId),
      ),
      applied,
      trusted,
      unread: [...unread],
      missing: [
        ...new Set(
          Object.entries(seen).flatMap(([register, value]) => [...providersNamed(register, value)]),
        ),
      ].filter((instanceId) => !local.hasProvider(instanceId)),
    },
    apply,
    report: {
      held: [...held].map(([setting, reason]) => ({ setting, reason })),
      unsent: [...unsent],
    },
  };
}

/** After registers were set here. `done` has what the machine then holds, which may be tidied. */
export function settled(membership: Membership, done: ReadonlyMap<string, unknown>): Membership {
  const seen: Record<string, unknown> = { ...membership.seen };
  const applied: Record<string, SettingsSyncStamp> = { ...membership.applied };
  for (const [register, value] of done) {
    const shared = own(membership.doc.values, register);
    if (shared === undefined) continue;
    applied[register] = { at: shared.at, by: shared.by };
    if (value === undefined) delete seen[register];
    else seen[register] = value;
  }
  return { ...membership, seen, applied };
}

/** What this machine answers for to others: what was done on it or, for one that joins, all it trusts. */
export const vouchedIn = (
  membership: Membership,
  by: EnvironmentId | null,
): ReadonlyArray<string> =>
  [...syncDocKeys(membership.doc)].flatMap(([key, change]) =>
    (by === null || change.by === by) && sameStamp(own(membership.trusted, key), change)
      ? [key]
      : [],
  );

/** Trusts the changes stamped `stamp`, which were just made here. */
export const trustOwn = (membership: Membership, stamp: SettingsSyncStamp): Membership => ({
  ...membership,
  trusted: {
    ...membership.trusted,
    ...Object.fromEntries(
      [...syncDocKeys(membership.doc)].flatMap(([key, change]) =>
        sameStamp(stamp, change) ? [[key, { at: change.at, by: change.by }]] : [],
      ),
    ),
  },
});

/**
 * Trusts what a machine with a full-access link, which could set it here anyway, answered for.
 * `by` limits that to what was done on it. Anyone could have sent another value under its stamp
 * before, so the one it sent takes its place.
 */
export function trustVouched(
  membership: Membership,
  sent: SettingsSyncDoc,
  vouched: ReadonlyArray<string>,
  by: EnvironmentId | null,
): Membership {
  const { doc } = membership;
  const trusted: Record<string, SettingsSyncStamp> = { ...membership.trusted };
  const values: Record<string, SettingsSyncDoc["values"][string]> = { ...doc.values };
  const exceptions: Record<string, SettingsSyncDoc["exceptions"][string]> = { ...doc.exceptions };
  const applied: Record<string, SettingsSyncStamp> = { ...membership.applied };
  const ours = syncDocKeys(doc);
  const theirs = syncDocKeys(sent);
  for (const key of vouched) {
    const change = theirs.get(key);
    const mine = ours.get(key);
    if (change === undefined || mine === undefined || !sameStamp(change, mine)) continue;
    if (by !== null && change.by !== by) continue;
    trusted[key] = { at: change.at, by: change.by };
    if (sameValue(change, mine)) continue;
    if (own(sent.values, key) !== undefined) {
      values[key] = sent.values[key]!;
      // What is here may be the value it replaces.
      delete applied[key];
    }
    for (const [setting, machines] of Object.entries(sent.exceptions)) {
      for (const [machine, one] of Object.entries(machines)) {
        if (exceptionKey(setting, machine) === key) {
          exceptions[setting] = { ...exceptions[setting], [machine]: one };
        }
      }
    }
  }
  return { ...membership, doc: { ...doc, values, exceptions }, applied, trusted };
}
