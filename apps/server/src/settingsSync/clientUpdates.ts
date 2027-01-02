/** What a settings change from a client means for sync, and what the `t3` command must ask first. */
import { AuthAccessWriteScope } from "@t3tools/contracts/auth";
import {
  decodeSparseServerSettings,
  encodeSparseServerSettings,
  type ServerSettings as Settings,
  type ServerSettingsPatch,
} from "@t3tools/contracts/settings";
import { SettingConfirmationNeeded } from "@t3tools/contracts/settingsSync";
import { applyServerSettingsPatch } from "@t3tools/shared/serverSettings";
import { machinesReached, sameRegister, sameValue } from "@t3tools/shared/settingsSync";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as UserConfirmations from "../mcp/UserConfirmations.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as Confirmations from "./confirmations.ts";
import * as SettingsSync from "./SettingsSync.ts";

type Session = Pick<EnvironmentAuth.AuthenticatedSession, "subject" | "scopes">;

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const unique = (values: ReadonlyArray<string>) => [...new Set(values)];

const changesOf = (before: Settings, after: Settings): Array<Confirmations.SettingChange> => {
  const from = encodeSparseServerSettings(before);
  const to = encodeSparseServerSettings(after);
  return unique([...Object.keys(from), ...Object.keys(to)]).flatMap((setting) =>
    sameValue(from[setting], to[setting])
      ? []
      : [{ setting, before: from[setting], after: to[setting] }],
  );
};

/** A project without a value of its own has its machine's, before the change and after. */
const projectChangesOf = (before: Settings, after: Settings) => {
  const from = encodeSparseServerSettings(before);
  const own = (sparse: Readonly<Record<string, unknown>>, projectId: string) => {
    const all = sparse.projectSettingsOverrides;
    const one = isRecord(all) ? all[projectId] : undefined;
    return isRecord(one) ? one : {};
  };
  const to = encodeSparseServerSettings(after);
  return unique(
    [before, after].flatMap((one) => Object.keys(one.projectSettingsOverrides)),
  ).flatMap((projectId) => {
    const was = { ...from, ...own(from, projectId) };
    const is = { ...to, ...own(to, projectId) };
    return unique([from, to].flatMap((one) => Object.keys(own(one, projectId)))).flatMap(
      (setting): ReadonlyArray<Confirmations.SettingChange> =>
        sameValue(was[setting], is[setting])
          ? []
          : [{ setting, before: was[setting], after: is[setting] }],
    );
  });
};

/**
 * Fails where `patch` comes from the `t3` command and changes something only the user may, unless
 * they approved exactly that in their terminal. Gives what that approval covers.
 */
export const requireApproval = Effect.fn("settingsSync.requireApproval")(function* (
  session: Session,
  patch: ServerSettingsPatch,
) {
  if (session.subject !== EnvironmentAuth.COMMAND_SUBJECT) return new Map<string, unknown>();
  const service = yield* ServerSettings.ServerSettingsService;
  const sync = yield* SettingsSync.SettingsSync;
  const { settings: saved } = yield* service.savedSettings;
  const next = applyServerSettingsPatch(saved, patch);
  const overview = yield* sync.overview;
  const changes = yield* Effect.forEach(changesOf(saved, next), (change) =>
    sync.sharedValue(change.setting).pipe(
      Effect.map((shared) => ({
        ...change,
        shared:
          machinesReached(overview, change.setting).length > 1
            ? Option.getOrUndefined(shared)
            : undefined,
      })),
    ),
  );
  const reached = new Set(
    changes.flatMap(({ setting }) =>
      machinesReached(overview, setting).map(({ environmentId }) => environmentId),
    ),
  );
  const confirmation = Confirmations.settingsQuestion(
    [...changes, ...projectChangesOf(saved, next)],
    overview.machines
      .filter(({ here, environmentId }) => here || reached.has(environmentId))
      .map(({ label }) => label),
  );
  const covered = new Map(changes.map(({ setting, after }) => [setting, after]));
  if (confirmation === null) return covered;
  if (!(yield* UserConfirmations.takeFromTerminal(confirmation.id))) {
    return yield* new SettingConfirmationNeeded({ confirmation });
  }
  return covered;
});

/**
 * After the change, which left `saved`. What the user set or approved may go to the others: of a
 * setting with several parts only what they changed, as the rest may come from an edited file.
 */
export const passOn = Effect.fn("settingsSync.passOn")(function* (
  session: Session,
  patch: ServerSettingsPatch,
  approved: ReadonlyMap<string, unknown>,
  saved: Settings,
) {
  const sync = yield* SettingsSync.SettingsSync;
  if (session.subject === EnvironmentAuth.COMMAND_SUBJECT) return yield* sync.vouch(approved);
  if (!session.scopes.includes(AuthAccessWriteScope)) return;
  const values = encodeSparseServerSettings(saved);
  const meant = (setting: string, shared: unknown) => {
    try {
      const base = decodeSparseServerSettings(shared === undefined ? {} : { [setting]: shared });
      const { [setting as keyof Settings]: value } = base;
      const next = applyServerSettingsPatch({ ...saved, [setting]: value } as Settings, patch);
      return sameRegister(setting, encodeSparseServerSettings(next)[setting], values[setting]);
    } catch {
      return false;
    }
  };
  const agreed = yield* Effect.filter(Object.keys(patch), (setting) =>
    sync
      .sharedValue(setting)
      .pipe(Effect.map((shared) => Option.isNone(shared) || meant(setting, shared.value.value))),
  );
  yield* sync.vouch(new Map(agreed.map((setting) => [setting, values[setting]])));
});
