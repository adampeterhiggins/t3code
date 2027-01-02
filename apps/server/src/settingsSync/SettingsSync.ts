/**
 * Keeps this machine's settings the same as those of the machines linked to it. The server does
 * it, so no window has to be open. See docs/internals/19_settings-sync.md.
 */
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { canonicalJsonDigest } from "@t3tools/contracts/canonicalDigest";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  decodeSparseServerSettings,
  encodeSparseServerSettings,
  resolveTextGenerationSelectionEnabled,
  type ServerSettings as Settings,
} from "@t3tools/contracts/settings";
import {
  EVERY_MACHINE,
  SettingsSyncError,
  type PeerLinkSettingsSyncRequest,
  type PeerLinkSettingsSyncResponse,
  type SettingsSyncChange,
  type SettingsSyncDoc,
  type SettingsSyncMachine,
  type SettingsSyncMachineState,
  type SettingsSyncOverview,
  type SettingsSyncPreview,
  type SettingsSyncPreviewInput,
  type SettingsSyncReport,
  type SettingsSyncSnapshot,
  type SettingsSyncUpdateInput,
} from "@t3tools/contracts/settingsSync";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import {
  entryOfRegister,
  exceptionKey,
  isExcepted,
  isTakenInSince,
  mergeSyncDocs,
  nextStampAt,
  providersIn,
  sameRegister,
  sameValue,
  SERVER_SETTING_SYNC,
  settingOfRegister,
  settingRisk,
  settingSyncs,
  syncDocDigest,
  syncedValuesOf,
  wholeValue,
  withMirroredSettings,
  withSyncedValues,
  type SyncedValues,
} from "@t3tools/shared/settingsSync";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ServerSettings from "../serverSettings.ts";
import {
  endedOf,
  joined,
  Membership,
  reconcile,
  settled,
  trustOwn,
  trustVouched,
  vouchedIn,
  type LocalSettings,
} from "./reconcile.ts";
import * as SettingsSyncPeers from "./SettingsSyncPeers.ts";

const StateJson = Schema.fromJsonString(Schema.toCodecJson(Membership));
const decodeState = Schema.decodeUnknownEffect(StateJson);
const encodeState = Schema.encodeEffect(StateJson);

/** A save in Settings writes several times in a row. */
const SETTLE_DELAY = "300 millis";
const ASK_EVERY = "60 seconds";
/** Longer than `ASK_EVERY`: a machine that only links here shows up each time it asks. */
const RECENT_MS = 150_000;

const EMPTY_REPORT: SettingsSyncReport = { held: [], unsent: [] };

/** What the last exchange with a machine said. Asked again after a restart, so not kept. */
interface PeerState {
  readonly label: string;
  readonly problem: SettingsSyncPeers.PeerProblem | "not_added" | "unreadable" | null;
  /** Of what it then had, to tell whether it needs ours. */
  readonly digest: string | null;
  readonly report: SettingsSyncReport;
  readonly answeredAt: number | null;
  readonly syncedAt: number | null;
  /** The latest change both had. */
  readonly syncedStamp: number;
  /** It knows that the two no longer sync, so there is nothing left to ask it. */
  readonly told: boolean;
}

export class SettingsSync extends Context.Service<
  SettingsSync,
  {
    readonly overview: Effect.Effect<SettingsSyncOverview>;
    /** The overview now, and after each change to it. */
    readonly overviews: Stream.Stream<SettingsSyncOverview>;
    /** What turning sync on, or adding machines, would change on each. Changes nothing. */
    readonly preview: (
      input: SettingsSyncPreviewInput,
    ) => Effect.Effect<SettingsSyncPreview, SettingsSyncError>;
    /**
     * `seen` has the value here that the user was asked about, where `input` passes it on. Refused
     * when it is another one by now.
     */
    readonly update: (
      input: SettingsSyncUpdateInput,
      seen?: { readonly value: unknown },
    ) => Effect.Effect<SettingsSyncOverview, SettingsSyncError>;
    /**
     * Says the user just set these values, or agreed to them. Without it, one that loosens
     * something stays on this machine. Holds once: a later change back to the same needs its own.
     */
    readonly vouch: (values: ReadonlyMap<string, unknown>) => Effect.Effect<void>;
    /** Answers a machine with a full-access link to this one. */
    readonly answer: (
      request: PeerLinkSettingsSyncRequest,
    ) => Effect.Effect<PeerLinkSettingsSyncResponse>;
    /** This machine's settings that can sync. None while settings.json cannot be read. */
    readonly snapshot: Effect.Effect<Option.Option<SettingsSyncSnapshot>>;
    /** Another machine's, over its link. */
    readonly snapshotOf: (
      environmentId: EnvironmentId,
    ) => Effect.Effect<SettingsSyncPeers.PeerAnswer>;
    /**
     * What machines that follow a setting have or get, encoded, undefined being its default. None
     * where sync is off or every machine keeps its own.
     */
    readonly sharedValue: (
      setting: string,
    ) => Effect.Effect<Option.Option<{ readonly value: unknown }>>;
    /** Returns once every change so far was offered to every machine that answers. */
    readonly syncNow: Effect.Effect<void>;
  }
>()("t3/settingsSync/SettingsSync") {}

const unique = <A>(values: Iterable<A>): ReadonlyArray<A> => [...new Set(values)];

const currentOf = <V>(record: Readonly<Record<string, V>>, key: string): V | undefined =>
  Object.hasOwn(record, key) ? record[key] : undefined;

const activeIn = (membership: Membership | null, self: EnvironmentId): membership is Membership =>
  membership !== null && membership.doc.on.value && isMember(membership.doc, self);

const isMember = (doc: SettingsSyncDoc, id: EnvironmentId) =>
  currentOf(doc.machines, id)?.value.member === true;

/** A membership whose sync is over, or that one of the two was taken out of. */
const isApart = (doc: SettingsSyncDoc, one: EnvironmentId, other: EnvironmentId) =>
  !doc.on.value || !isMember(doc, one) || !isMember(doc, other);

const membersOf = (doc: SettingsSyncDoc): ReadonlyArray<EnvironmentId> =>
  (Object.keys(doc.machines) as Array<EnvironmentId>).filter(
    (id) => doc.machines[id]?.value.member,
  );

/** Settings that went with their file were not reset, but for what the user set since. */
const withLostFile = (membership: Membership, agreed: ReadonlyMap<string, unknown>): Membership => {
  const isSet = (register: string) => {
    const entry = entryOfRegister(register);
    const value = agreed.get(settingOfRegister(register));
    return entry === null || Object.hasOwn(Object(value), entry);
  };
  const kept = <V>(record: Readonly<Record<string, V>>) =>
    Object.fromEntries(Object.entries(record).filter(([register]) => isSet(register)));
  return {
    ...membership,
    covered: membership.covered.filter((setting) => agreed.has(setting)),
    seen: kept(membership.seen),
    applied: kept(membership.applied),
  };
};

const invalid = (message: string) => new SettingsSyncError({ reason: "invalid", message });

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const settings = yield* ServerSettings.ServerSettingsService;
  const environment = yield* ServerEnvironment.ServerEnvironment;
  const random = yield* SecureRandom.SecureRandom;
  const peers = yield* SettingsSyncPeers.SettingsSyncPeers;
  const self = yield* environment.getEnvironmentId;
  const statePath = path.join(config.stateDir, "settings-sync.json");

  /** Held while `membership` is read, worked out and written. Never over a request. */
  const lock = yield* Semaphore.make(1);
  const peerStates = yield* Ref.make<ReadonlyMap<EnvironmentId, PeerState>>(new Map());
  const report = yield* Ref.make<SettingsSyncReport>(EMPTY_REPORT);
  const changes = yield* PubSub.sliding<void>(1);
  const toPush = yield* PubSub.sliding<void>(1);
  /** Machines with the same doc are told only when `report` changed. */
  const reportIsNew = yield* Ref.make(false);

  const locked = new Set(
    (settings.managedPolicy?.lockedSettings ?? []).map((lockedPath) => lockedPath.split(".")[0]!),
  );
  const synced = new Set(
    Object.keys(SERVER_SETTING_SYNC).filter((key) => settingSyncs(key) && !locked.has(key)),
  );

  const lostTrack = yield* Ref.make(false);
  const membershipRef = yield* fs.readFileString(statePath).pipe(
    Effect.flatMap(decodeState),
    Effect.catch((error) =>
      error._tag === "PlatformError" && error.reason._tag === "NotFound"
        ? Effect.succeed(null)
        : Effect.logWarning("Could not read what settings sync keeps, so it is off here.", {
            path: statePath,
            cause: error,
          }).pipe(Effect.andThen(Ref.set(lostTrack, true)), Effect.as(null)),
    ),
    Effect.flatMap((membership) => Ref.make<Membership | null>(membership)),
  );

  const keep = Effect.fn("SettingsSync.keep")(
    function* (membership: Membership) {
      const before = yield* Ref.get(membershipRef);
      if (before !== null && sameValue(before, membership)) return;
      yield* writeFileStringAtomically({
        filePath: statePath,
        contents: yield* encodeState(membership),
      }).pipe(
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, path),
      );
      yield* Ref.set(membershipRef, membership);
      yield* Ref.set(lostTrack, false);
      if (before === null || syncDocDigest(before.doc) !== syncDocDigest(membership.doc)) {
        yield* PubSub.publish(toPush, undefined);
      }
    },
    Effect.mapError(
      (cause) =>
        new SettingsSyncError({
          reason: "storage",
          message: "This machine could not save its settings sync. Check that its disk has room.",
          cause,
        }),
    ),
  );

  const providerWorks = (saved: Settings, instanceId: string) =>
    resolveTextGenerationSelectionEnabled(saved, null, ProviderInstanceId.make(instanceId));

  const registersOf = (saved: Settings): SyncedValues =>
    Object.fromEntries(
      Object.entries(syncedValuesOf(encodeSparseServerSettings(saved))).filter(([register]) =>
        synced.has(settingOfRegister(register)),
      ),
    );

  /** What this version makes of a value. Throws where it cannot read it, or not write it back. */
  const readAs = (register: string, value: unknown): unknown =>
    wholeValue(
      register,
      syncedValuesOf(
        encodeSparseServerSettings(
          decodeSparseServerSettings(withSyncedValues({}, new Map([[register, value]]))),
        ),
      )[register],
    );

  const localOf = (saved: Settings, defaults: Settings): LocalSettings => ({
    environmentId: self,
    values: registersOf(saved),
    unchosen: registersOf(defaults),
    settings: synced,
    locked,
    refuses: (register, value) => {
      try {
        readAs(register, value);
      } catch {
        return "version";
      }
      return providersIn(value).every((instanceId) => providerWorks(saved, instanceId))
        ? null
        : "provider";
    },
    read: (register, value) => {
      try {
        return readAs(register, value);
      } catch {
        return undefined;
      }
    },
    hasProvider: (instanceId) =>
      Object.hasOwn(saved.providerInstances, instanceId) || providerWorks(saved, instanceId),
  });

  const readLocal = settings.savedSettings.pipe(
    Effect.map(({ settings: saved, defaults, file }) => ({
      saved,
      file,
      local: localOf(saved, defaults),
    })),
  );

  /** Sets registers, except one that changed here since `expected` was read. Gives those it set. */
  const applyHere = Effect.fn("SettingsSync.applyHere")(function* (
    registers: ReadonlyMap<string, unknown>,
    expected: SyncedValues,
  ) {
    let wanted: ReadonlyMap<string, unknown> = new Map();
    const after = yield* settings.updateSavedSettings((saved) => {
      const sparse = encodeSparseServerSettings(saved);
      const values = syncedValuesOf(sparse);
      wanted = new Map(
        [...registers].filter(([register]) => sameValue(values[register], expected[register])),
      );
      const names = new Set([...wanted.keys()].map(settingOfRegister));
      const next = decodeSparseServerSettings(
        withSyncedValues(
          Object.fromEntries(Object.entries(sparse).filter(([key]) => names.has(key))),
          wanted,
        ),
      );
      const picked = Object.fromEntries(Object.entries(next).filter(([key]) => names.has(key)));
      return withMirroredSettings({ ...saved, ...picked } as Settings, names);
    });
    const values = registersOf(after);
    return [...wanted.keys()].map((register) => [register, values[register]] as const);
  });

  /**
   * Passes on what changed here and takes what changed elsewhere. Call under `lock`. A
   * settings.json that cannot be read stands for its defaults, so nothing is done with it.
   */
  const settle = Effect.fn("SettingsSync.settle")(function* (
    membership: Membership,
    agreed: ReadonlyMap<string, unknown> = new Map(),
  ) {
    if (!activeIn(membership, self)) {
      yield* Ref.set(report, EMPTY_REPORT);
      return yield* keep(membership);
    }
    const read = yield* readLocal.pipe(Effect.option);
    if (Option.isNone(read)) return yield* keep(membership);
    const { local, file } = read.value;
    const outcome = reconcile(
      {
        ...(membership.hadFile === true && file !== "kept"
          ? withLostFile(membership, agreed)
          : membership),
        hadFile: file !== "missing",
      },
      local,
      agreed,
      yield* Clock.currentTimeMillis,
    );
    // Kept first: what is then set here must not look like a change made here.
    yield* keep(outcome.membership);
    const held = new Map(outcome.report.held.map(({ setting, reason }) => [setting, reason]));
    if (outcome.apply.size > 0) {
      const done = yield* applyHere(outcome.apply, local.values).pipe(
        Effect.catch(() =>
          // One that is refused must not keep the others away.
          Effect.forEach(
            Map.groupBy(outcome.apply, ([register]) => settingOfRegister(register)),
            ([setting, registers]) =>
              applyHere(new Map(registers), local.values).pipe(
                Effect.catch((error) => {
                  held.set(
                    setting,
                    error.operation === "write-managed-setting" ||
                      error.operation === "use-disallowed-provider"
                      ? "managed"
                      : "failed",
                  );
                  return Effect.logWarning("Could not take a synced setting.", {
                    setting,
                    cause: error,
                  }).pipe(Effect.as([]));
                }),
              ),
          ).pipe(Effect.map((all) => all.flat())),
        ),
      );
      yield* keep({
        ...settled(outcome.membership, new Map(done)),
        hadFile: file !== "missing" || done.length > 0,
      });
    }
    // After what was set here, which may have written the file.
    yield* settings.acceptNewFile;
    const next = {
      held: [...held].map(([setting, reason]) => ({ setting, reason })),
      unsent: outcome.report.unsent,
    };
    if (sameValue(yield* Ref.getAndSet(report, next), next)) return;
    yield* Ref.set(reportIsNew, true);
    yield* PubSub.publish(toPush, undefined);
  });

  const announce = PubSub.publish(changes, undefined);

  const settleNow = (agreed?: ReadonlyMap<string, unknown>) =>
    lock.withPermits(1)(
      Ref.get(membershipRef).pipe(
        Effect.flatMap((membership) =>
          activeIn(membership, self) ? settle(membership, agreed) : settings.acceptNewFile,
        ),
      ),
    );

  const notePeer = (environmentId: EnvironmentId, change: Partial<PeerState>) =>
    Ref.update(peerStates, (all) => {
      const before = all.get(environmentId) ?? {
        label: "",
        problem: null,
        digest: null,
        report: EMPTY_REPORT,
        answeredAt: null,
        syncedAt: null,
        syncedStamp: 0,
        told: false,
      };
      return new Map(all).set(environmentId, { ...before, ...change });
    });

  /** Notes what a machine said, and whether both now have the same. */
  const noteExchange = Effect.fnUntraced(function* (
    environmentId: EnvironmentId,
    said: {
      readonly digest: string;
      readonly report: SettingsSyncReport;
      readonly label?: string;
      /** It has ours by now. */
      readonly told: boolean;
    },
  ) {
    const now = yield* Clock.currentTimeMillis;
    const membership = yield* Ref.get(membershipRef);
    const same = membership !== null && syncDocDigest(membership.doc) === said.digest;
    yield* notePeer(environmentId, {
      ...(said.label === undefined ? {} : { label: said.label }),
      problem: null,
      digest: said.digest,
      report: said.report,
      answeredAt: now,
      told: said.told && membership !== null && isApart(membership.doc, self, environmentId),
      ...(same ? { syncedAt: now, syncedStamp: nextStampAt(membership.doc, 0) - 1 } : {}),
    });
  });

  /**
   * What this machine has once it knows `sent`. One that was taken out and back in takes the
   * others' settings, as the preview said, so nothing it did since is a change to pass on.
   */
  const withSent = Effect.fnUntraced(function* (membership: Membership, sent: SettingsSyncDoc) {
    const doc = mergeSyncDocs(membership.doc, sent);
    if (!doc.on.value || !isTakenInSince(sent, membership.doc, self)) return { ...membership, doc };
    const { local } = yield* readLocal;
    return { ...joined(sent, local, endedOf(membership)), trusted: membership.trusted };
  });

  /** Takes in a doc that `from` sent. `vouched` is what it answers for, if it may. */
  const takeIn = (
    sent: SettingsSyncDoc,
    from: EnvironmentId,
    vouched: ReadonlyArray<string> | null,
  ) =>
    lock.withPermits(1)(
      Effect.gen(function* () {
        const membership = yield* Ref.get(membershipRef);
        if (membership === null || membership.doc.generation !== sent.generation) return;
        // One that was taken out has no more say, nor while it has not heard that it is back in.
        // With a full-access link, it can also be the first to tell that it was taken in.
        const isIn =
          isMember(membership.doc, from) ||
          (vouched !== null && isTakenInSince(sent, membership.doc, from));
        if (!isIn || isTakenInSince(membership.doc, sent, from)) return;
        const next = yield* withSent(membership, sent);
        yield* settle(vouched === null ? next : trustVouched(next, sent, vouched, from));
      }),
    );

  /** A member says that the sync was turned off, and has since gone on to another. */
  const endedBy = (environmentId: EnvironmentId, generation: string) =>
    lock.withPermits(1)(
      Effect.gen(function* () {
        const membership = yield* Ref.get(membershipRef);
        if (!activeIn(membership, self) || membership.doc.generation !== generation) return;
        if (!isMember(membership.doc, environmentId)) return;
        const at = nextStampAt(membership.doc, yield* Clock.currentTimeMillis);
        yield* settle({
          ...membership,
          doc: { ...membership.doc, on: { value: false, at, by: self } },
        });
      }),
    );

  const thisMachine = environment.getDescriptor.pipe(
    Effect.map(({ label }) => ({ from: self, label })),
  );

  /** Trades what both have. Sends ours when the other lacks it, or lacks it from its author. */
  const exchange = Effect.fn("SettingsSync.exchange")(function* (environmentId: EnvironmentId) {
    const membership = yield* Ref.get(membershipRef);
    if (membership === null) return;
    const before = (yield* Ref.get(peerStates)).get(environmentId);
    const digest = syncDocDigest(membership.doc);
    const vouched = vouchedIn(membership, self);
    const distrusts = (said: SettingsSyncReport) =>
      said.held.some(
        ({ setting, reason }) =>
          reason === "untrusted" &&
          vouched.some(
            (key) =>
              settingOfRegister(key) === setting || key.startsWith(exceptionKey(setting, "")),
          ),
      );
    const ask = Effect.fnUntraced(function* (withDoc: boolean) {
      const answer = yield* peers.send(environmentId, {
        type: "exchange",
        ...(yield* thisMachine),
        generation: membership.doc.generation,
        digest,
        report: yield* Ref.get(report),
        vouched: withDoc ? vouched : [],
        ...(withDoc ? { doc: membership.doc } : {}),
      });
      if (answer.status === "problem") {
        return yield* notePeer(environmentId, { problem: answer.problem });
      }
      if (answer.status === "unreadable") {
        return yield* notePeer(environmentId, { problem: "unreadable" });
      }
      if (answer.status !== "ok") {
        if (answer.status === "apart" && answer.ended === true) {
          yield* endedBy(environmentId, membership.doc.generation);
        }
        return yield* notePeer(environmentId, { problem: "not_added", digest: null, told: true });
      }
      // What comes back is not trusted: this machine linked to that one, not the other way round.
      if (answer.doc !== undefined) yield* takeIn(answer.doc, environmentId, null);
      yield* noteExchange(environmentId, {
        ...answer,
        told: withDoc || answer.digest === digest,
      });
      return answer;
    });
    const sentDoc = before?.digest !== digest || (before !== undefined && distrusts(before.report));
    const answer = yield* ask(sentDoc);
    if (answer && !sentDoc && (answer.digest !== digest || distrusts(answer.report))) {
      yield* ask(true);
    }
  });

  const underWay = new Map<
    EnvironmentId,
    { again: boolean; readonly done: Deferred.Deferred<void> }
  >();
  /** One at a time each, so a machine that takes long to fail holds up neither the rest nor itself. */
  const exchangeOnce = (environmentId: EnvironmentId): Effect.Effect<void> =>
    Effect.suspend(() => {
      const current = underWay.get(environmentId);
      if (current !== undefined) {
        current.again = true;
        return Deferred.await(current.done);
      }
      const mine = { again: false, done: Deferred.makeUnsafe<void>() };
      underWay.set(environmentId, mine);
      return Effect.suspend(() => {
        mine.again = false;
        return exchange(environmentId);
      }).pipe(
        Effect.ignore({ log: true }),
        Effect.repeat({ while: () => mine.again }),
        Effect.ensuring(
          Effect.suspend(() => {
            underWay.delete(environmentId);
            return Deferred.succeed(mine.done, undefined);
          }),
        ),
      );
    });

  /** The machines to trade with: every member, and those that may not know they are none. */
  const exchangeWith = Effect.fn("SettingsSync.exchangeWith")(function* (everyone: boolean) {
    const membership = yield* Ref.get(membershipRef);
    if (membership === null) return;
    const digest = syncDocDigest(membership.doc);
    const states = yield* Ref.get(peerStates);
    yield* Effect.forEach(
      (yield* peers.links).filter(({ environmentId }) => {
        if (currentOf(membership.doc.machines, environmentId) === undefined) return false;
        const state = states.get(environmentId);
        return isApart(membership.doc, self, environmentId)
          ? state?.told !== true
          : everyone || state?.digest !== digest;
      }),
      ({ environmentId }) => exchangeOnce(environmentId).pipe(Effect.andThen(announce)),
      { concurrency: 8, discard: true },
    );
  });

  const snapshot = Effect.gen(function* () {
    const { saved, local } = yield* readLocal;
    const membership = yield* Ref.get(membershipRef);
    const instances = unique([
      "codex",
      "claudeAgent",
      ...Object.keys(saved.providerInstances),
      ...Object.keys(saved.textGenerators),
    ]);
    return {
      environmentId: self,
      label: (yield* environment.getDescriptor).label,
      values: {
        ...local.values,
        ...Object.fromEntries(
          [...synced].flatMap((setting) => {
            const value = wholeValue(setting, local.values[setting]);
            return SERVER_SETTING_SYNC[setting as keyof Settings] === "entries" ||
              value === undefined
              ? []
              : [[setting, value]];
          }),
        ),
      },
      settings: [...synced],
      providers: instances.filter((instanceId) => providerWorks(saved, instanceId)),
      generation: activeIn(membership, self) ? membership.doc.generation : null,
    } satisfies SettingsSyncSnapshot;
  }).pipe(Effect.option);

  const snapshotOf: SettingsSync["Service"]["snapshotOf"] = Effect.fnUntraced(
    function* (environmentId) {
      if (environmentId !== self) {
        return yield* peers.send(environmentId, { type: "snapshot", ...(yield* thisMachine) });
      }
      const own = yield* snapshot;
      return Option.isNone(own)
        ? { status: "unreadable" as const }
        : { status: "snapshot" as const, snapshot: own.value };
    },
  );

  const overview = Effect.gen(function* () {
    const membership = yield* Ref.get(membershipRef);
    const active = activeIn(membership, self);
    const links = yield* peers.links;
    const states = yield* Ref.get(peerStates);
    const now = yield* Clock.currentTimeMillis;
    const digest = active ? syncDocDigest(membership.doc) : null;
    const members: ReadonlyArray<EnvironmentId> = active ? membersOf(membership.doc) : [];
    const linked = new Map(links.map((link) => [link.environmentId, link]));
    const mine = yield* Ref.get(report);
    const readable = yield* readLocal.pipe(Effect.option);

    const other = (environmentId: EnvironmentId): SettingsSyncMachine => {
      const link = linked.get(environmentId);
      const state = states.get(environmentId);
      const member = members.includes(environmentId);
      const recent = state?.answeredAt != null && now - state.answeredAt < RECENT_MS;
      const standing = (): SettingsSyncMachineState => {
        if (!member) return link?.problem ?? (state?.problem === "old" ? "old" : "not_added");
        if (state?.problem === "not_added" || state?.problem === "unreadable") return state.problem;
        // It may be out of reach from here and still ask for changes itself.
        if (recent && state.problem !== "offline") {
          return state.digest === digest ? "synced" : "waiting";
        }
        return link === undefined ? "no_link" : (link.problem ?? state?.problem ?? "waiting");
      };
      const at = standing();
      return {
        environmentId,
        label:
          link?.label ||
          state?.label ||
          (active && currentOf(membership.doc.machines, environmentId)?.value.label) ||
          environmentId,
        here: false,
        state: at,
        syncedAt:
          state?.syncedAt == null ? null : DateTime.formatIso(DateTime.makeUnsafe(state.syncedAt)),
        waiting:
          member && at !== "synced" && state !== undefined && state.syncedAt !== null && active
            ? unique(
                Object.entries(membership.doc.values).flatMap(([register, value]) =>
                  value.at > state.syncedStamp &&
                  !isExcepted(membership.doc.exceptions, settingOfRegister(register), environmentId)
                    ? [settingOfRegister(register)]
                    : [],
                ),
              )
            : [],
        held: member ? (state?.report.held ?? []) : [],
        unsent: member ? (state?.report.unsent ?? []) : [],
      };
    };

    return {
      environmentId: self,
      on: active,
      machines: [
        {
          environmentId: self,
          label: (yield* environment.getDescriptor).label,
          here: true,
          state: Option.isNone(readable)
            ? "unreadable"
            : active
              ? "synced"
              : (yield* Ref.get(lostTrack))
                ? "lost_track"
                : "not_added",
          syncedAt: null,
          waiting: [],
          ...(active ? mine : EMPTY_REPORT),
        },
        ...unique([...members, ...linked.keys()])
          .filter((id) => id !== self)
          .map(other),
      ],
      exceptions: active
        ? Object.entries(membership.doc.exceptions).flatMap(([setting, machines]) =>
            Object.entries(machines).flatMap(([id, { value }]) =>
              value && (id === EVERY_MACHINE || members.includes(id as EnvironmentId))
                ? [
                    {
                      setting,
                      environmentId: id === EVERY_MACHINE ? null : (id as EnvironmentId),
                    },
                  ]
                : [],
            ),
          )
        : [],
    } satisfies SettingsSyncOverview;
  }).pipe(Effect.withSpan("SettingsSync.overview"));

  /** The preview, with what `turn_on` then needs to do exactly that. */
  const plan = Effect.fn("SettingsSync.plan")(function* (input: SettingsSyncPreviewInput) {
    for (const { setting } of input.exceptions ?? []) {
      if (!settingSyncs(setting)) return yield* invalid(`${setting} does not sync.`);
    }
    const membership = yield* Ref.get(membershipRef);
    const active = activeIn(membership, self) ? membership : null;
    const ended = endedOf(membership);
    const members = active === null ? [] : membersOf(active.doc);
    const ids = unique([self, ...members, input.startFrom, ...input.machines]);
    const labels = new Map((yield* peers.links).map((link) => [link.environmentId, link.label]));
    const answers = yield* Effect.forEach(
      ids,
      (id) => snapshotOf(id).pipe(Effect.map((answer) => ({ id, answer }))),
      { concurrency: 8 },
    );
    const problemOf = (id: EnvironmentId): SettingsSyncMachineState | null => {
      const answer = answers.find((one) => one.id === id)?.answer;
      if (answer?.status === "snapshot") {
        const { generation } = answer.snapshot;
        // Taking it over would end the sync it has with others, who would not know why.
        return id === self ||
          generation === null ||
          generation === active?.doc.generation ||
          ended.includes(generation)
          ? null
          : "other_sync";
      }
      if (answer?.status === "problem") return answer.problem;
      return answer?.status === "unreadable" ? "unreadable" : "offline";
    };
    const snapshots = new Map(
      answers.flatMap(({ id, answer }) =>
        answer.status === "snapshot" && problemOf(id) === null
          ? [[id, answer.snapshot] as const]
          : [],
      ),
    );
    const start = snapshots.get(input.startFrom);
    if (start === undefined) {
      const name = labels.get(input.startFrom) ?? "That machine";
      return yield* new SettingsSyncError({
        reason: "unreachable",
        message:
          problemOf(input.startFrom) === "other_sync"
            ? `${name} already syncs its settings with other machines. Add this machine from there, or turn that off first.`
            : `${name} did not send its settings. Start from another machine, or try again when it is on and linked with full access.`,
      });
    }
    const exceptions: Record<string, Record<string, { readonly value: boolean }>> = {};
    for (const [setting, machines] of Object.entries(active?.doc.exceptions ?? {})) {
      exceptions[setting] = { ...machines };
    }
    for (const { setting, environmentId } of input.exceptions ?? []) {
      (exceptions[setting] ??= {})[environmentId ?? EVERY_MACHINE] = { value: true };
    }
    const excepted = (setting: string, id: EnvironmentId) =>
      isExcepted(exceptions as SettingsSyncDoc["exceptions"], setting, id);

    // A member already has the shared values, or will, but for what it holds.
    const sharedStart = active !== null && members.includes(input.startFrom);
    const shared = active?.doc.values ?? {};
    /** What every machine gets, or null where nothing says. */
    const valueFor = (register: string): { readonly value: unknown } | null => {
      const setting = settingOfRegister(register);
      const from = (one: SettingsSyncSnapshot) => ({ value: currentOf(one.values, register) });
      const decides = ([id, one]: readonly [EnvironmentId, SettingsSyncSnapshot]) =>
        one.settings.includes(setting) && !excepted(setting, id);
      if (!sharedStart && decides([input.startFrom, start])) return from(start);
      const held = currentOf(shared, register);
      if (held !== undefined) return { value: held.value };
      if (sharedStart) return settingSyncs(setting) ? { value: undefined } : null;
      // The starting machine keeps its own or does not know it, so another one has to say.
      const other = [...snapshots].find(decides);
      return other === undefined ? null : from(other[1]);
    };
    const values = new Map(
      unique([
        ...Object.keys(shared),
        ...[...snapshots.values()].flatMap((one) => Object.keys(one.values)),
      ])
        .toSorted()
        .flatMap((register) => {
          const given = valueFor(register);
          if (given === null) return [];
          const value = wholeValue(register, given.value);
          // One that is at its default everywhere needs no saying.
          const matters =
            !sameRegister(register, value, undefined) ||
            [...snapshots.values()].some(
              (one) =>
                one.settings.includes(settingOfRegister(register)) &&
                !sameRegister(register, value, currentOf(one.values, register)),
            );
          return matters ? [[register, value] as const] : [];
        }),
    );

    const machines = answers.map(({ id }) => {
      const problem = problemOf(id);
      const there = snapshots.get(id);
      // A member that is away has the shared values, as far as this machine knows.
      const before = (register: string) =>
        there === undefined
          ? currentOf(shared, register)?.value
          : currentOf(there.values, register);
      const known = there === undefined ? null : new Set(there.settings);
      const providers = there === undefined ? null : new Set(there.providers);
      const changes =
        there === undefined && !members.includes(id)
          ? []
          : [...values].flatMap(([register, after]): ReadonlyArray<SettingsSyncChange> => {
              const setting = settingOfRegister(register);
              const was = before(register);
              if (excepted(setting, id) || sameRegister(register, was, after)) return [];
              return [
                {
                  setting,
                  entry: entryOfRegister(register),
                  ...(was === undefined ? {} : { before: was }),
                  ...(after === undefined ? {} : { after }),
                  risk: settingRisk(setting, after, { value: was }),
                  held:
                    known !== null && !known.has(setting)
                      ? "version"
                      : providers === null ||
                          providersIn(after).every((instanceId) => providers.has(instanceId))
                        ? null
                        : "provider",
                },
              ];
            });
      return {
        environmentId: id,
        label:
          labels.get(id) ??
          there?.label ??
          currentOf(active?.doc.machines ?? {}, id)?.value.label ??
          id,
        problem,
        changes,
      };
    });
    const preview: SettingsSyncPreview = {
      id: canonicalJsonDigest({ machines, exceptions, startFrom: input.startFrom }),
      startFrom: input.startFrom,
      machines,
    };
    const takingPart = members.filter((id) => {
      const there = snapshots.get(id);
      return there === undefined || there.generation === active?.doc.generation;
    });
    return { preview, active, members, takingPart, values };
  });

  const changedSincePreview = new SettingsSyncError({
    reason: "changed",
    message: "Settings changed since this was previewed. Preview it again.",
  });

  const turnOn = Effect.fn("SettingsSync.turnOn")(function* (
    input: Extract<SettingsSyncUpdateInput, { type: "turn_on" }>,
  ) {
    const planned = yield* plan(input);
    if (planned.preview.id !== input.previewId) {
      return yield* changedSincePreview;
    }
    const answering = planned.preview.machines.filter(({ problem }) => problem === null);
    // One that lost track of the sync is still a member, but has to be told again.
    const joining = answering.filter(
      ({ environmentId }) => environmentId !== self && !planned.takingPart.includes(environmentId),
    );
    if (planned.active === null && joining.length === 0) {
      return yield* new SettingsSyncError({
        reason: "unreachable",
        message: planned.preview.machines.some(({ problem }) => problem === "other_sync")
          ? "The other machines already sync their settings. Add this machine from one of them, or turn that off first."
          : "No other machine can take part yet. Link one with full access and try again.",
      });
    }
    const generation = planned.active?.doc.generation ?? (yield* random.uuidV4());
    const made = yield* lock.withPermits(1)(
      Effect.gen(function* () {
        const before = yield* Ref.get(membershipRef);
        const current = activeIn(before, self) ? before : null;
        // Turned off, or joined to another sync, while the machines were asked.
        if (current?.doc.generation !== planned.active?.doc.generation) {
          return yield* changedSincePreview;
        }
        const now = yield* Clock.currentTimeMillis;
        const stamp = {
          at: current === null ? now : nextStampAt(current.doc, now),
          by: self,
        };
        const values: Record<string, SettingsSyncDoc["values"][string]> = {
          ...current?.doc.values,
        };
        for (const [register, value] of planned.values) {
          const shared = currentOf(values, register);
          if (shared !== undefined && sameRegister(register, shared.value, value)) continue;
          values[register] = value === undefined ? stamp : { value, ...stamp };
        }
        const exceptions: Record<string, SettingsSyncDoc["exceptions"][string]> = {
          ...current?.doc.exceptions,
        };
        for (const { setting, environmentId } of input.exceptions ?? []) {
          exceptions[setting] = {
            ...exceptions[setting],
            [environmentId ?? EVERY_MACHINE]: { value: true, ...stamp },
          };
        }
        const next: SettingsSyncDoc = {
          generation,
          on: current?.doc.on ?? { value: true, ...stamp },
          machines: {
            ...current?.doc.machines,
            ...Object.fromEntries(
              answering
                .filter(
                  ({ environmentId }) => current === null || !isMember(current.doc, environmentId),
                )
                .map(({ environmentId, label }) => [
                  environmentId,
                  { value: { label, member: true }, ...stamp },
                ]),
            ),
          },
          values,
          exceptions,
        };
        const read = yield* readLocal.pipe(
          Effect.mapError(() => invalid("This machine's settings.json cannot be read.")),
        );
        const membership =
          current === null ? joined(next, read.local, endedOf(before)) : { ...current, doc: next };
        const decided = trustOwn(membership, stamp);
        yield* settle(decided);
        return (yield* Ref.get(membershipRef)) ?? decided;
      }),
    );
    const caller = yield* thisMachine;
    const missed = yield* Effect.forEach(
      joining,
      ({ environmentId }) =>
        Effect.gen(function* () {
          const answer = yield* peers.send(environmentId, {
            type: "join",
            ...caller,
            doc: made.doc,
            vouched: vouchedIn(made, null),
            ended: endedOf(made),
          });
          if (answer.status === "ok") {
            yield* noteExchange(environmentId, { ...answer, told: true });
            return [];
          }
          if (answer.status === "apart" && answer.ended === true) {
            yield* endedBy(environmentId, generation);
            return yield* changedSincePreview;
          }
          yield* notePeer(environmentId, {
            problem: answer.status === "problem" ? answer.problem : "not_added",
          });
          return planned.members.includes(environmentId) ? [] : [environmentId];
        }),
      { concurrency: 8 },
    ).pipe(Effect.map((all) => all.flat()));
    // It never took part, and joining later would change it without a preview.
    if (missed.length > 0) yield* setMembers(missed, false);
  });

  /** Changes the doc as a decision made here and now. */
  const decide = (
    change: (
      doc: SettingsSyncDoc,
      stamp: { readonly at: number; readonly by: EnvironmentId },
    ) => SettingsSyncDoc,
  ) =>
    lock.withPermits(1)(
      Effect.gen(function* () {
        const membership = yield* Ref.get(membershipRef);
        if (!activeIn(membership, self)) {
          return yield* new SettingsSyncError({
            reason: "off",
            message: "Settings sync is off on this machine. Turn it on first.",
          });
        }
        const stamp = {
          at: nextStampAt(membership.doc, yield* Clock.currentTimeMillis),
          by: self,
        };
        yield* settle(trustOwn({ ...membership, doc: change(membership.doc, stamp) }, stamp));
      }),
    );

  const setMembers = (ids: ReadonlyArray<EnvironmentId>, member: boolean) =>
    decide((doc, stamp) => ({
      ...doc,
      machines: {
        ...doc.machines,
        ...Object.fromEntries(
          ids.flatMap((id) => {
            const known = currentOf(doc.machines, id);
            return known === undefined
              ? []
              : [[id, { value: { ...known.value, member }, ...stamp }] as const];
          }),
        ),
      },
    }));

  const setException = Effect.fnUntraced(function* (
    input: Extract<SettingsSyncUpdateInput, { type: "except" }>,
    seen: { readonly value: unknown } | undefined,
  ) {
    const { setting, environmentId, excepted } = input;
    if (!settingSyncs(setting)) return yield* invalid(`${setting} does not sync.`);
    // Every machine kept its own until now, so the one this is done on says what they all get.
    const own =
      !excepted && environmentId === null
        ? yield* readLocal.pipe(
            Effect.map(({ saved }) => encodeSparseServerSettings(saved)),
            Effect.mapError(() => invalid("This machine's settings.json cannot be read.")),
          )
        : null;
    if (own !== null && seen !== undefined && !sameValue(own[setting], seen.value)) {
      return yield* changedSince(setting);
    }
    yield* decide((doc, stamp) => {
      const values: Record<string, SettingsSyncDoc["values"][string]> = { ...doc.values };
      if (own !== null) {
        const mine = syncedValuesOf(own);
        for (const register of unique([...Object.keys(values), ...Object.keys(mine), setting])) {
          if (settingOfRegister(register) !== setting) continue;
          if (register === setting && SERVER_SETTING_SYNC[setting as keyof Settings] === "entries")
            continue;
          const value = wholeValue(register, currentOf(mine, register));
          values[register] = value === undefined ? stamp : { value, ...stamp };
        }
      }
      return {
        ...doc,
        values,
        exceptions: {
          ...doc.exceptions,
          [setting]: {
            ...currentOf(doc.exceptions, setting),
            [environmentId ?? EVERY_MACHINE]: { value: excepted, ...stamp },
          },
        },
      };
    });
  });

  const changedSince = (setting: string) =>
    new SettingsSyncError({
      reason: "changed",
      message: `${setting} changed on this machine since you were asked. Try again.`,
    });

  const vouch: SettingsSync["Service"]["vouch"] = Effect.fnUntraced(function* (values) {
    yield* settleNow(values).pipe(Effect.ignore({ log: true }));
    yield* announce;
  });

  /** Passes on a change that was kept here until the user agreed. */
  const share = Effect.fnUntraced(function* (
    setting: string,
    seen: { readonly value: unknown } | undefined,
  ) {
    const { local } = yield* readLocal.pipe(
      Effect.mapError(() => invalid("This machine's settings.json cannot be read.")),
    );
    const value = local.values[setting];
    if (seen !== undefined && !sameValue(value, seen.value)) return yield* changedSince(setting);
    yield* vouch(new Map([[setting, value]]));
  });

  const answer: SettingsSync["Service"]["answer"] = Effect.fn("SettingsSync.answer")(
    function* (request) {
      const own = yield* snapshot;
      if (Option.isNone(own)) return { status: "unreadable" as const };
      if (request.type === "snapshot") return { status: "snapshot" as const, snapshot: own.value };
      if (request.type === "join") {
        if (!request.doc.on.value || !isMember(request.doc, self)) {
          return { status: "apart" as const };
        }
        yield* lock.withPermits(1)(
          Effect.gen(function* () {
            const before = yield* Ref.get(membershipRef);
            const active = activeIn(before, self);
            const same = active && before.doc.generation === request.doc.generation;
            // It may have joined another since the preview. The check below then refuses this one.
            if (active && !same && !request.ended.includes(before.doc.generation)) return;
            // The other has not heard that it was turned off. The check below says so.
            if (endedOf(before).includes(request.doc.generation)) return;
            const next = same
              ? yield* withSent(before, request.doc)
              : joined(
                  request.doc,
                  (yield* readLocal).local,
                  unique([
                    ...endedOf(before),
                    ...(active ? [before.doc.generation] : []),
                    ...request.ended,
                  ]),
                );
            yield* settle(trustVouched(next, request.doc, request.vouched, null));
          }),
        );
      }
      const membership = yield* Ref.get(membershipRef);
      const generation = request.type === "join" ? request.doc.generation : request.generation;
      const over = endedOf(membership).includes(generation);
      if (
        membership === null ||
        membership.doc.generation !== generation ||
        (request.type === "join" && over)
      ) {
        return { status: "apart" as const, ended: over };
      }
      // One that was removed while away still learns so from the answer.
      if (request.type === "exchange" && request.doc !== undefined) {
        yield* takeIn(request.doc, request.from, request.vouched);
      }
      const doc = (yield* Ref.get(membershipRef))?.doc ?? membership.doc;
      const digest = syncDocDigest(doc);
      if (request.type === "exchange") {
        // It merges the answer, so both then have the same.
        yield* noteExchange(request.from, {
          digest: request.digest === digest || request.doc !== undefined ? digest : request.digest,
          report: request.report,
          label: request.label,
          told: true,
        });
      }
      yield* announce;
      return {
        status: "ok" as const,
        digest,
        report: yield* Ref.get(report),
        ...(request.type === "exchange" && request.digest !== digest ? { doc } : {}),
      };
    },
    Effect.catch((error) =>
      Effect.logWarning("Could not answer a linked machine about settings.", {
        cause: error,
      }).pipe(Effect.as({ status: "unreadable" as const })),
    ),
  );

  const sharedValue: SettingsSync["Service"]["sharedValue"] = (setting) =>
    Ref.get(membershipRef).pipe(
      Effect.map((membership) => {
        if (
          !activeIn(membership, self) ||
          !synced.has(setting) ||
          isExcepted(membership.doc.exceptions, setting, EVERY_MACHINE)
        ) {
          return Option.none();
        }
        const registers = Object.entries(membership.doc.values).flatMap(([register, { value }]) =>
          settingOfRegister(register) === setting ? [[register, value] as const] : [],
        );
        return Option.some({ value: withSyncedValues({}, new Map(registers))[setting] });
      }),
    );

  const syncNow = settleNow().pipe(
    Effect.ignore({ log: true }),
    Effect.andThen(exchangeWith(true)),
  );

  const update: SettingsSync["Service"]["update"] = Effect.fn("SettingsSync.update")(
    function* (input, seen) {
      switch (input.type) {
        case "turn_on":
          yield* turnOn(input);
          break;
        case "turn_off":
          yield* decide((doc, stamp) => ({ ...doc, on: { value: false, ...stamp } }));
          break;
        case "remove_machine":
          yield* setMembers([input.environmentId], false);
          break;
        case "except":
          yield* setException(input, seen);
          break;
        case "share":
          yield* share(input.setting, seen);
          break;
        case "sync_now":
          yield* syncNow;
          break;
      }
      yield* announce;
      return yield* overview;
    },
  );

  // Subscribed before the first look, so a change during startup is not missed.
  const settingsChanges = yield* settings.subscribeChanges;
  const pushes = yield* PubSub.subscribe(toPush);
  yield* settingsChanges.pipe(
    Stream.debounce(SETTLE_DELAY),
    Stream.runForEach(() =>
      settleNow().pipe(Effect.ignore({ log: true }), Effect.andThen(announce)),
    ),
    Effect.forkScoped,
  );
  yield* Stream.fromSubscription(pushes).pipe(
    Stream.mapEffect(() => Ref.getAndSet(reportIsNew, false).pipe(Effect.flatMap(exchangeWith)), {
      concurrency: "unbounded",
    }),
    Stream.runDrain,
    Effect.forkScoped,
  );
  yield* settings.ready.pipe(
    Effect.ignore,
    Effect.andThen(syncNow),
    Effect.andThen(
      exchangeWith(true).pipe(Effect.schedule(Schedule.spaced(ASK_EVERY)), Effect.asVoid),
    ),
    Effect.forkScoped,
  );

  return SettingsSync.of({
    overview,
    overviews: Stream.unwrap(
      PubSub.subscribe(changes).pipe(
        Effect.map((subscription) =>
          Stream.fromSubscription(subscription).pipe(
            Stream.prepend([undefined]),
            Stream.mapEffect(() => overview),
            Stream.changesWith((one: SettingsSyncOverview, next: SettingsSyncOverview) =>
              sameValue(one, next),
            ),
          ),
        ),
      ),
    ),
    preview: Effect.fn("SettingsSync.preview")(function* (input) {
      return (yield* plan(input)).preview;
    }),
    update,
    vouch,
    answer,
    snapshot,
    snapshotOf,
    sharedValue,
    syncNow,
  });
});

export const layer: Layer.Layer<
  SettingsSync,
  never,
  | ServerConfig.ServerConfig
  | FileSystem.FileSystem
  | Path.Path
  | ServerSettings.ServerSettingsService
  | ServerEnvironment.ServerEnvironment
  | SecureRandom.SecureRandom
  | SettingsSyncPeers.SettingsSyncPeers
> = Layer.effect(SettingsSync, make);

const OVERVIEW_NOOP: SettingsSyncOverview = {
  environmentId: EnvironmentId.make("environment-noop"),
  on: false,
  machines: [],
  exceptions: [],
};

const off = Effect.fn("SettingsSync.off")(function* () {
  return yield* invalid("Settings sync is off.");
});

/** Sync is off, for tests that do not exercise it. */
export const layerNoop = Layer.succeed(SettingsSync, {
  overview: Effect.succeed(OVERVIEW_NOOP),
  overviews: Stream.make(OVERVIEW_NOOP),
  preview: off,
  update: off,
  vouch: Effect.fn("SettingsSync.vouch")(() => Effect.void),
  answer: Effect.fn("SettingsSync.answer")(() => Effect.succeed({ status: "apart" as const })),
  snapshot: Effect.succeedNone,
  snapshotOf: Effect.fn("SettingsSync.snapshotOf")(() =>
    Effect.succeed({ status: "problem" as const, problem: "no_link" as const }),
  ),
  sharedValue: Effect.fn("SettingsSync.sharedValue")(() => Effect.succeedNone),
  syncNow: Effect.void,
});
