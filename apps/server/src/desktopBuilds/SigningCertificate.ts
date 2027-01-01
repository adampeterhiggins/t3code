import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  DesktopUpdateSetupError,
  SharedSigningCertificate,
  type DesktopUpdateSetup,
  type PeerLinkSigningCertificateRequest,
  PeerLinkSigningCertificateResponse,
} from "@t3tools/contracts/desktopUpdateSetup";
import type { PeerLinkRemoveResult } from "@t3tools/contracts/peerLink";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as StorageDevices from "../storageDevices/StorageDevices.ts";
import * as MacSigning from "./MacSigning.ts";

const SECRET = "signing-certificate";

const State = Schema.Struct({
  /** The copy linked Macs are given. Null while sharing is off. */
  shared: Schema.NullOr(SharedSigningCertificate),
  /** When sharing was last turned on or off, here or on the Mac this one heard it from. */
  changedAt: Schema.optionalKey(Schema.Int),
  /** Who was given one. They keep it, so turning sharing off forgets nobody. */
  sharedWith: Schema.Array(Schema.Struct({ environmentId: EnvironmentId, label: Schema.String })),
  receivedFrom: Schema.NullOr(EnvironmentId),
  /** Storage devices keeping a copy. */
  savedTo: Schema.optionalKey(
    Schema.Array(Schema.Struct({ id: Schema.String, label: Schema.String })),
  ),
});
type State = typeof State.Type;
const StateJson = Schema.fromJsonString(State);
const AnswerJson = Schema.fromJsonString(PeerLinkSigningCertificateResponse);
const decodeAnswer = Schema.decodeUnknownEffect(AnswerJson);
const encodeAnswer = Schema.encodeEffect(AnswerJson);
const decodeState = Schema.decodeUnknownEffect(StateJson);
const encodeState = Schema.encodeEffect(StateJson);
const EMPTY: State = { shared: null, sharedWith: [], receivedFrom: null };

/** Sharing turned on before decisions had a time still counts as one. */
const decidedAt = (state: State) => state.changedAt ?? (state.shared === null ? -1 : 0);

/**
 * The certificate this Mac signs desktop builds with, and whether linked Macs get it too. macOS
 * only lets a build replace one signed with the same certificate, so Macs that build for each
 * other need to hold one between them. Sharing is one setting for all of them: each passes on the
 * certificate it was given, and follows the latest decision it hears of.
 */
export class SigningCertificate extends Context.Service<
  SigningCertificate,
  {
    readonly summary: Effect.Effect<DesktopUpdateSetup["certificate"]>;
    /** Turning it on while it is on replaces an older certificate with the one in use now. */
    readonly setSharing: (enabled: boolean) => Effect.Effect<void, DesktopUpdateSetupError>;
    /** What to ask linked Macs with. */
    readonly held: Effect.Effect<
      Required<Pick<PeerLinkSigningCertificateRequest, "fingerprints" | "sharingChangedAt">>
    >;
    /** The sharing decision here, and the certificate when the linked Mac needs it. */
    readonly giveTo: (
      caller: PeerLinkSigningCertificateRequest,
    ) => Effect.Effect<PeerLinkSigningCertificateResponse>;
    /**
     * Follows a linked Mac's decision, and keeps the certificate it shared unless this one signs
     * with another team's.
     */
    readonly receive: (
      from: EnvironmentId,
      answer: PeerLinkSigningCertificateResponse,
    ) => Effect.Effect<void>;
    /**
     * Trades decisions with the storage devices, as with linked Macs, so two Macs that are never
     * awake together still hear of a change.
     */
    readonly syncDevices: Effect.Effect<void>;
    /** Which side still holds the certificate after the link between the two is gone. */
    readonly staysAfterUnlink: (
      environmentId: EnvironmentId,
    ) => Effect.Effect<PeerLinkRemoveResult["certificateStays"]>;
  }
>()("t3/desktopBuilds/SigningCertificate") {}

const make = Effect.gen(function* () {
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const signing = yield* MacSigning.MacSigning;
  const devices = yield* StorageDevices.StorageDevices;
  const lock = yield* Semaphore.make(1);
  /** Several links can offer the same certificate at once. */
  const receiving = yield* Semaphore.make(1);

  const read = secrets.get(SECRET).pipe(
    Effect.flatMap(
      Option.match({
        onNone: () => Effect.succeed(EMPTY),
        onSome: (bytes) => decodeState(new TextDecoder().decode(bytes)),
      }),
    ),
    Effect.catch((error) =>
      Effect.logWarning("Could not read the shared signing certificate.", { cause: error }).pipe(
        Effect.as(EMPTY),
      ),
    ),
  );
  const update = (change: (state: State) => State) =>
    read.pipe(
      Effect.flatMap((state) => encodeState(change(state))),
      Effect.flatMap((text) => secrets.set(SECRET, new TextEncoder().encode(text))),
      lock.withPermits(1),
    );

  const summary = Effect.gen(function* () {
    const [state, [current]] = yield* Effect.all([read, signing.identities]);
    // Still offered after it left the keychain, so it has to stay visible to be turned off.
    const certificate = current ?? state.shared;
    if (certificate === null) return null;
    return {
      expiresAt: certificate.expiresAt,
      sharing:
        state.shared === null
          ? ("off" as const)
          : state.shared.fingerprint === certificate.fingerprint
            ? ("on" as const)
            : ("outdated" as const),
      sharingChangedAt: decidedAt(state),
      sharedWith: [...state.sharedWith, ...(state.savedTo ?? [])].map(({ label }) => label),
    };
  }).pipe(Effect.withSpan("SigningCertificate.summary"));

  const setSharing: SigningCertificate["Service"]["setSharing"] = Effect.fn(
    "SigningCertificate.setSharing",
  )(
    function* (enabled) {
      const now = yield* Clock.currentTimeMillis;
      // Later than a decision from a Mac whose clock is ahead, so this one is followed.
      const decide = (shared: State["shared"]) =>
        update((state) => ({ ...state, shared, changedAt: Math.max(now, decidedAt(state) + 1) }));
      if (!enabled) return yield* decide(null);
      const [current] = yield* signing.identities;
      if (current === undefined) {
        return yield* new DesktopUpdateSetupError({
          message: "This Mac has no signing certificate to share.",
        });
      }
      const exported = yield* signing.exportIdentity(current.fingerprint);
      yield* decide({ ...current, ...exported });
    },
    Effect.mapError((cause) =>
      cause._tag === "DesktopUpdateSetupError"
        ? cause
        : new DesktopUpdateSetupError({
            message:
              cause._tag === "MacSigningError"
                ? cause.message
                : "Could not save the sharing setting.",
            cause,
          }),
    ),
  );

  const held = Effect.gen(function* () {
    const [state, identities] = yield* Effect.all([read, signing.identities]);
    return {
      fingerprints: identities.map(({ fingerprint }) => fingerprint),
      sharingChangedAt: decidedAt(state),
    };
  });

  /** The decision here with the certificate it stands for. */
  const offer = Effect.gen(function* () {
    const state = yield* read;
    const { shared } = state;
    // Deleting it from the keychain is how someone takes it off this Mac.
    const certificate =
      shared !== null &&
      (yield* signing.identities).some(({ fingerprint }) => fingerprint === shared.fingerprint)
        ? shared
        : null;
    return { certificate, sharing: { enabled: shared !== null, changedAt: decidedAt(state) } };
  });

  const giveTo: SigningCertificate["Service"]["giveTo"] = Effect.fn("SigningCertificate.giveTo")(
    function* ({ environmentId, label, fingerprints, sharingChangedAt }) {
      const { certificate, sharing } = yield* offer;
      if (
        certificate === null ||
        // Turned off or on again elsewhere since, which this Mac has yet to hear.
        (sharingChangedAt !== undefined && sharingChangedAt > sharing.changedAt) ||
        // One that has it only needs the copy it passes on, which a keychain asks a password for.
        (fingerprints.includes(certificate.fingerprint) &&
          (sharingChangedAt === undefined || sharingChangedAt === sharing.changedAt))
      ) {
        return { certificate: null, sharing };
      }
      yield* update((current) => ({
        ...current,
        sharedWith: [
          ...current.sharedWith.filter((known) => known.environmentId !== environmentId),
          { environmentId, label },
        ],
      }));
      yield* Effect.logInfo("Shared the signing certificate with a linked Mac.", { label });
      return { certificate, sharing };
    },
    Effect.catch((cause) =>
      Effect.logWarning("Could not share the signing certificate.", { cause }).pipe(
        Effect.as({ certificate: null }),
      ),
    ),
  );

  const receive = Effect.fn("SigningCertificate.receive")(
    function* (
      from: EnvironmentId | null,
      { certificate, sharing }: PeerLinkSigningCertificateResponse,
    ) {
      const changedAt = sharing?.changedAt ?? 0;
      const { shared, ...before } = yield* read;
      const known = decidedAt({ shared, ...before });
      if (changedAt < known) return;
      if (certificate === null) {
        if (sharing?.enabled !== false || changedAt === known) return;
        return yield* update((state) => ({ ...state, shared: null, changedAt }));
      }
      const mine = yield* signing.identities;
      const has = (identities: typeof mine) =>
        identities.some(({ fingerprint }) => fingerprint === certificate.fingerprint);
      const imported = !has(mine);
      if (!imported && changedAt === known && shared?.fingerprint === certificate.fingerprint) {
        return;
      }
      if (imported) {
        // Another team's would leave two to choose from, and builds from here could not be installed.
        const unwanted = mine.some(
          ({ team, expiresAt }) => team !== certificate.team || expiresAt >= certificate.expiresAt,
        );
        if (unwanted) return;
        yield* signing.importIdentity(certificate);
        if (!has(yield* signing.identities)) {
          return yield* Effect.logWarning("macOS did not accept the shared signing certificate.");
        }
        yield* Effect.logInfo("Added the signing certificate a linked Mac shared.");
      }
      yield* update((state) =>
        // Turned on or off here while it was being added.
        decidedAt(state) > changedAt
          ? state
          : {
              ...state,
              shared: certificate,
              changedAt,
              receivedFrom: imported ? from : state.receivedFrom,
            },
      );
    },
    receiving.withPermits(1),
    Effect.catch((cause) =>
      Effect.logWarning("Could not add the shared signing certificate.", { cause }),
    ),
  );

  /** Whether the device then holds the decision here. */
  const syncDevice = Effect.fn("SigningCertificate.syncDevice")(function* (
    known: StorageDevices.KnownStorageDevice,
  ) {
    const there = yield* devices.readSecret(known).pipe(
      Effect.flatMap((secret) => Effect.fromOption(secret).pipe(Effect.flatMap(decodeAnswer))),
      // Unreadable counts as empty, and is replaced. An unreachable device is left alone.
      Effect.catchIf(
        (error) => error._tag !== "StorageDeviceError",
        () => Effect.succeed<PeerLinkSigningCertificateResponse>({ certificate: null }),
      ),
    );
    if (there.sharing !== undefined) yield* receive(null, there);
    const here = yield* offer;
    const thereAt = there.sharing?.changedAt ?? -1;
    if (here.sharing.changedAt <= thereAt) return here.sharing.changedAt === thereAt;
    if (here.sharing.enabled && here.certificate === null) return false;
    yield* devices.writeSecret(known, yield* encodeAnswer(here));
    return true;
  });

  const syncDevices = Effect.gen(function* () {
    yield* devices.ensureSealingKeys;
    const known = (yield* devices.all).filter(({ sealingKey }) => sealingKey !== undefined);
    const before = (yield* read).savedTo ?? [];
    const holding = yield* Effect.forEach(
      known,
      (entry) =>
        syncDevice(entry).pipe(
          Effect.catch((cause) =>
            Effect.logDebug("Could not sync the signing certificate with a storage device.", {
              cause,
            }).pipe(Effect.as(before.some(({ id }) => id === entry.device.id))),
          ),
          Effect.map((holds) =>
            holds ? [{ id: entry.device.id, label: entry.device.label }] : [],
          ),
        ),
      { concurrency: 4 },
    );
    const savedTo = holding.flat();
    const ids = (entries: typeof before) => entries.map(({ id }) => id).join();
    if (ids(savedTo) !== ids(before)) yield* update((state) => ({ ...state, savedTo }));
  }).pipe(Effect.ignore({ log: true }), Effect.withSpan("SigningCertificate.syncDevices"));

  const staysAfterUnlink: SigningCertificate["Service"]["staysAfterUnlink"] = Effect.fn(
    "SigningCertificate.staysAfterUnlink",
  )(function* (environmentId) {
    const { receivedFrom, sharedWith } = yield* read;
    if (receivedFrom === environmentId) return "here";
    return sharedWith.some((known) => known.environmentId === environmentId) ? "there" : undefined;
  });

  return SigningCertificate.of({
    summary,
    setSharing,
    held,
    giveTo,
    receive,
    syncDevices,
    staysAfterUnlink,
  });
});

export const layer = Layer.effect(SigningCertificate, make);
