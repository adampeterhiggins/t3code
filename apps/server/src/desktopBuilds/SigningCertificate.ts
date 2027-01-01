import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  DesktopUpdateSetupError,
  PublicSigningCertificate,
  SharedSigningCertificate,
  type AddSigningCertificatesResult,
  PublicCertificateChoice,
  type DesktopUpdateSetup,
  type PublicCertificatesResult,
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
import { readRecoveryCodes, type RecoveryCodes } from "../threadBackups/recoveryCodes.ts";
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
  /** Storage devices keeping a copy. `recoverable`: the recovery code there opens it. */
  savedTo: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        id: Schema.String,
        label: Schema.String,
        recoverable: Schema.optionalKey(Schema.Boolean),
      }),
    ),
  ),
  /** Kept while sharing is off, without their files, so turning it on again decides nothing new. */
  publicCertificates: Schema.optionalKey(Schema.Array(PublicSigningCertificate)),
  publicChoice: Schema.optionalKey(PublicCertificateChoice),
});
type State = typeof State.Type;
const StateJson = Schema.fromJsonString(State);
const AnswerJson = Schema.fromJsonString(PeerLinkSigningCertificateResponse);
const decodeAnswer = Schema.decodeUnknownOption(AnswerJson);
const encodeAnswer = Schema.encodeEffect(AnswerJson);
const decodeState = Schema.decodeUnknownEffect(StateJson);
const encodeState = Schema.encodeEffect(StateJson);
const EMPTY: State = { shared: null, sharedWith: [], receivedFrom: null };

/** Sharing turned on before decisions had a time still counts as one. */
const decidedAt = (state: State) => state.changedAt ?? (state.shared === null ? -1 : 0);

const withoutFile = ({
  file: _file,
  ...claim
}: PublicSigningCertificate): PublicSigningCertificate => claim;

/** The same whichever list is added to the other, and adding one twice changes nothing. */
const mergePublic = (
  ...lists: ReadonlyArray<ReadonlyArray<PublicSigningCertificate>>
): ReadonlyArray<PublicSigningCertificate> => {
  const merged = new Map<string, PublicSigningCertificate>();
  for (const claim of lists.flat()) {
    const known = merged.get(claim.fingerprint);
    const file = known?.file ?? claim.file;
    const released = [known?.releasedAt, claim.releasedAt].filter((at) => at !== undefined);
    merged.set(claim.fingerprint, {
      fingerprint: claim.fingerprint,
      madeAt: claim.madeAt,
      ...(released.length > 0 ? { releasedAt: Math.max(...released) } : {}),
      ...(file === undefined ? {} : { file }),
    });
  }
  return [...merged.values()].sort((a, b) => a.fingerprint.localeCompare(b.fingerprint));
};

const laterChoice = (
  a: PublicCertificateChoice | undefined,
  b: PublicCertificateChoice | undefined,
) => {
  if (a === undefined || b === undefined) return a ?? b;
  if (a.decidedAt !== b.decidedAt) return a.decidedAt > b.decidedAt ? a : b;
  return a.fingerprint > b.fingerprint ? a : b;
};

/**
 * The certificate for public releases: the one someone picked, or else the one that signed the
 * latest release, since installed copies take updates from no other. Without either, two different
 * ones settle nothing.
 */
const agreedPublic = ({ publicCertificates: claims = [], publicChoice }: State) => {
  if (publicChoice !== undefined) {
    return claims.find(({ fingerprint }) => fingerprint === publicChoice.fingerprint);
  }
  if (claims.length < 2) return claims[0];
  return claims.reduce<PublicSigningCertificate | undefined>(
    (latest, claim) =>
      claim.releasedAt !== undefined && claim.releasedAt > (latest?.releasedAt ?? -1)
        ? claim
        : latest,
    undefined,
  );
};

/** Whether the certificate for the user's own builds a linked Mac has takes the place of ours. */
const takesOver = (
  ours: MacSigning.SigningIdentity,
  theirs: MacSigning.SigningIdentity,
  decidedLater: boolean,
) => {
  // A renewal from the same team, which macOS takes for the same signer.
  if (ours.team === theirs.team && ours.expiresAt !== theirs.expiresAt) {
    return theirs.expiresAt > ours.expiresAt;
  }
  return decidedLater || theirs.fingerprint > ours.fingerprint;
};

/** Whether a device already holds all of `here`, so it is only written to when that changes. */
const holdsAll = (
  there: PeerLinkSigningCertificateResponse | undefined,
  here: PeerLinkSigningCertificateResponse,
) => {
  const list = (answer: PeerLinkSigningCertificateResponse) =>
    JSON.stringify([
      answer.sharing?.enabled,
      answer.sharing?.changedAt,
      answer.certificate?.fingerprint,
      answer.publicChoice?.decidedAt,
      answer.publicChoice?.fingerprint,
      (answer.publicCertificates ?? []).map((claim) => [
        claim.fingerprint,
        claim.releasedAt,
        claim.file !== undefined,
      ]),
    ]);
  return there !== undefined && list(there) === list(here);
};

/**
 * The certificates all the user's Macs sign with, for their own builds and for public releases.
 * While sharing is on, each Mac passes on what it has and this list decides what is signed with.
 * Any other certificate is left where it is, unused.
 */
export class SigningCertificate extends Context.Service<
  SigningCertificate,
  {
    readonly summary: Effect.Effect<DesktopUpdateSetup["certificate"]>;
    /** Turning it on while it is on shares what this Mac has and the others were not given yet. */
    readonly setSharing: (enabled: boolean) => Effect.Effect<void, DesktopUpdateSetupError>;
    /**
     * Exports what this Mac has and its others were not given, including one that renews the
     * certificate for the user's own builds. macOS asks whoever is at the Mac.
     */
    readonly shareMissing: Effect.Effect<void, DesktopUpdateSetupError>;
    /** What to ask linked Macs with. */
    readonly held: Effect.Effect<
      Required<Omit<PeerLinkSigningCertificateRequest, "environmentId" | "label">>
    >;
    /** What to sign with. Null while sharing is off, which leaves it to each Mac. */
    readonly list: Effect.Effect<{
      readonly builds: string;
      readonly releases: string | "undecided" | null;
      /** Whether someone picked that one, and not just what the Macs already had. */
      readonly releasesChosen: boolean;
    } | null>;
    readonly publicStanding: Effect.Effect<DesktopUpdateSetup["publicCertificate"]>;
    /**
     * Adds what the list has to this Mac, and to the list what only this Mac has. macOS asks for
     * the login password, so this is for when someone is at the Mac and expects it.
     */
    readonly addHere: Effect.Effect<
      Omit<NonNullable<AddSigningCertificatesResult["certificates"]>, "unreachable">
    >;
    /** Every certificate public releases were or can be signed with, as this Mac knows them. */
    readonly publicCertificates: Effect.Effect<Omit<PublicCertificatesResult, "published">>;
    /**
     * Signs public releases with this one from now on, or with one made here when null. The list
     * only changes once this Mac has signed something with it.
     */
    readonly setPublic: (
      fingerprint: string | null,
    ) => Effect.Effect<void, DesktopUpdateSetupError>;
    /** Notes which one signed a published release, and when. */
    readonly recordReleased: (fingerprint: string, releasedAt: number) => Effect.Effect<void>;
    /** The sharing decision here, and the certificates when the linked Mac needs them. */
    readonly giveTo: (
      caller: PeerLinkSigningCertificateRequest,
    ) => Effect.Effect<PeerLinkSigningCertificateResponse>;
    /** Follows a linked Mac's decision, and keeps the certificates it shared to pass them on. */
    readonly receive: (
      from: EnvironmentId,
      answer: PeerLinkSigningCertificateResponse,
    ) => Effect.Effect<void>;
    /**
     * Trades decisions with the storage devices, as with linked Macs, so two Macs that are never
     * awake together still hear of a change. Answers with the names of those out of reach.
     */
    readonly syncDevices: Effect.Effect<ReadonlyArray<string>>;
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
  const changingPublic = yield* Semaphore.make(1);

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
  const update = Effect.fn("SigningCertificate.update")(function* (
    change: (state: State) => State,
  ) {
    const before = yield* read;
    const after = change(before);
    const text = yield* encodeState(
      after.shared === null && after.publicCertificates !== undefined
        ? { ...after, publicCertificates: after.publicCertificates.map(withoutFile) }
        : after,
    );
    if (text === (yield* encodeState(before))) return;
    yield* secrets.set(SECRET, new TextEncoder().encode(text));
  }, lock.withPermits(1));

  /** One of the same team that lasts longer than the one shared. */
  const renewalOf = (
    shared: MacSigning.SigningIdentity,
    identities: ReadonlyArray<MacSigning.SigningIdentity>,
  ) =>
    identities.find(({ team, expiresAt }) => team === shared.team && expiresAt > shared.expiresAt);

  const standingOf = (
    state: State,
    held: ReadonlyArray<MacSigning.PublicIdentity>,
  ): DesktopUpdateSetup["publicCertificate"] => {
    if (state.shared === null || (state.publicCertificates ?? []).length === 0) return undefined;
    const agreed = agreedPublic(state);
    if (agreed === undefined) return held.length === 0 ? undefined : "undecided";
    const mine = held.find(({ fingerprint }) => fingerprint === agreed.fingerprint);
    if (mine?.trusted === true) return agreed.file === undefined ? "not_shared" : "ready";
    if (mine === undefined && held.length > 0) return "different";
    return mine !== undefined || agreed.file !== undefined ? "not_added" : "missing";
  };

  const publicStanding = Effect.all([read, signing.publicIdentities]).pipe(
    Effect.map(([state, held]) => standingOf(state, held)),
  );

  const list = Effect.map(read, (state) =>
    state.shared === null
      ? null
      : {
          builds: state.shared.fingerprint,
          releases:
            (state.publicCertificates ?? []).length === 0
              ? null
              : (agreedPublic(state)?.fingerprint ?? "undecided"),
          releasesChosen: state.publicChoice !== undefined,
        },
  );

  const summary = Effect.gen(function* () {
    const [state, identities] = yield* Effect.all([read, signing.identities]);
    const { shared, savedTo = [] } = state;
    const renewal = shared === null ? undefined : renewalOf(shared, identities);
    // Still offered after it left the keychain, so it has to stay visible to be turned off.
    const certificate = renewal ?? shared ?? identities[0];
    if (certificate === undefined) return null;
    return {
      expiresAt: certificate.expiresAt,
      sharing:
        shared === null
          ? ("off" as const)
          : renewal === undefined
            ? ("on" as const)
            : ("outdated" as const),
      sharingChangedAt: decidedAt(state),
      sharedWith: [...state.sharedWith, ...savedTo].map(({ label }) => label),
      // One device the code opens is enough.
      notRecoverableFrom: savedTo.some(({ recoverable }) => recoverable === true)
        ? []
        : savedTo.flatMap(({ label, recoverable }) => (recoverable === false ? [label] : [])),
    };
  }).pipe(Effect.withSpan("SigningCertificate.summary"));

  /**
   * Puts this Mac's public certificates on the list when it has none that are there, which says so
   * when Macs differ. A pick, or one that signed a release, has settled it already.
   */
  const addPublicHere = Effect.gen(function* () {
    const held = yield* signing.publicIdentities;
    yield* update((state) => {
      const claims = state.publicCertificates ?? [];
      const settled =
        state.publicChoice !== undefined ||
        claims.some(
          ({ releasedAt, fingerprint }) =>
            releasedAt !== undefined || held.some((mine) => mine.fingerprint === fingerprint),
        );
      return state.shared === null || settled || held.length === 0
        ? state
        : {
            ...state,
            publicCertificates: mergePublic(
              claims,
              held.map(({ fingerprint, madeAt }) => ({ fingerprint, madeAt })),
            ),
          };
    });
  });

  const sharingFailed = (cause: { readonly _tag: string; readonly message: string }) =>
    cause._tag === "DesktopUpdateSetupError"
      ? (cause as DesktopUpdateSetupError)
      : new DesktopUpdateSetupError({
          message:
            cause._tag === "MacSigningError"
              ? cause.message
              : "Could not save the change to this Mac's certificates.",
          cause,
        });

  const shareMissing = Effect.gen(function* () {
    yield* addPublicHere;
    const { shared, publicCertificates = [] } = yield* read;
    if (shared === null) return;
    const renewal = renewalOf(shared, yield* signing.identities);
    if (renewal !== undefined) {
      const renewed = { ...renewal, ...(yield* signing.exportIdentity(renewal.fingerprint)) };
      yield* update((state) =>
        // No decision of its own: sharing may have been turned off elsewhere since.
        state.shared?.fingerprint === shared.fingerprint ? { ...state, shared: renewed } : state,
      );
    }
    const held = yield* signing.publicIdentities;
    for (const claim of publicCertificates) {
      if (
        claim.file !== undefined ||
        !held.some(({ fingerprint }) => fingerprint === claim.fingerprint)
      ) {
        continue;
      }
      const file = yield* signing.exportIdentity(claim.fingerprint);
      yield* update((state) => ({
        ...state,
        publicCertificates: mergePublic(state.publicCertificates ?? [], [{ ...claim, file }]),
      }));
    }
  }).pipe(Effect.mapError(sharingFailed), Effect.withSpan("SigningCertificate.shareMissing"));

  const setSharing: SigningCertificate["Service"]["setSharing"] = Effect.fn(
    "SigningCertificate.setSharing",
  )(function* (enabled) {
    const now = yield* Clock.currentTimeMillis;
    // Later than a decision from a Mac whose clock is ahead, so this one is followed.
    const decide = (shared: State["shared"]) =>
      update((state) => ({ ...state, shared, changedAt: Math.max(now, decidedAt(state) + 1) }));
    if (!enabled) return yield* decide(null);
    // On already: the list keeps its certificate, unless this Mac has the one renewing it.
    if ((yield* read).shared !== null) {
      yield* shareMissing;
      return yield* decide((yield* read).shared);
    }
    const [current] = yield* signing.identities;
    if (current === undefined) {
      return yield* new DesktopUpdateSetupError({
        message: "This Mac has no signing certificate to share.",
      });
    }
    const exported = yield* signing.exportIdentity(current.fingerprint);
    yield* decide({ ...current, ...exported });
    yield* shareMissing;
  }, Effect.mapError(sharingFailed));

  const addHere = Effect.gen(function* () {
    const attempt = <E extends { readonly message: string }>(effect: Effect.Effect<void, E>) =>
      effect.pipe(
        Effect.as(null),
        Effect.catch((error) =>
          Effect.logWarning("Could not add or share a signing certificate.", {
            cause: error,
          }).pipe(Effect.as(error.message)),
        ),
      );
    const notShared = yield* attempt(shareMissing);
    const before = yield* read;
    const agreed = agreedPublic(before);
    const notAdded =
      before.shared === null || agreed === undefined
        ? null
        : yield* attempt(
            signing.publicIdentities.pipe(
              Effect.flatMap((held) => {
                const mine = held.find(({ fingerprint }) => fingerprint === agreed.fingerprint);
                return mine?.trusted === true || (mine === undefined && agreed.file === undefined)
                  ? Effect.void
                  : signing.trustPublicIdentity(agreed.fingerprint, agreed.file);
              }),
            ),
          );
    const [state, identities, held] = yield* Effect.all([
      read,
      signing.identities,
      signing.publicIdentities,
    ]);
    const { shared } = state;
    return {
      sharing: shared !== null,
      builds:
        shared === null
          ? ("none" as const)
          : identities.some(({ fingerprint }) => fingerprint === shared.fingerprint)
            ? ("ready" as const)
            : ("missing" as const),
      releases: standingOf(state, held) ?? ("none" as const),
      problem: notAdded ?? notShared,
    };
  }).pipe(Effect.withSpan("SigningCertificate.addHere"));

  const publicCertificates = Effect.gen(function* () {
    const [state, held] = yield* Effect.all([read, signing.publicIdentities]);
    const agreed = agreedPublic(state);
    const certificates = mergePublic(
      state.publicCertificates ?? [],
      held.map(({ fingerprint, madeAt }) => ({ fingerprint, madeAt })),
    ).map(({ fingerprint, madeAt, releasedAt, file }) => {
      const onThisMac = held.some((mine) => mine.fingerprint === fingerprint);
      return {
        fingerprint,
        madeAt,
        onThisMac,
        hasCopy: onThisMac || file !== undefined,
        inUse: agreed?.fingerprint === fingerprint,
        releasedAt: releasedAt ?? null,
      };
    });
    return { certificates, chosenAt: state.publicChoice?.decidedAt ?? null };
  }).pipe(Effect.withSpan("SigningCertificate.publicCertificates"));

  /** Finds a copy of one and has this Mac able to sign with it. */
  const readyPublic = Effect.fn("SigningCertificate.readyPublic")(function* (fingerprint: string) {
    const [state, held] = yield* Effect.all([read, signing.publicIdentities]);
    const known = state.publicCertificates?.find((claim) => claim.fingerprint === fingerprint);
    const mine = held.find((identity) => identity.fingerprint === fingerprint);
    const madeAt = mine?.madeAt ?? known?.madeAt;
    if (madeAt === undefined || (mine === undefined && known?.file === undefined)) {
      return yield* new DesktopUpdateSetupError({
        message: "That Mac has no copy of this certificate. Choose it on a Mac that has it.",
      });
    }
    yield* signing.trustPublicIdentity(fingerprint, known?.file);
    yield* signing.trySigning(fingerprint);
    const file = known?.file ?? (yield* signing.exportIdentity(fingerprint));
    return { fingerprint, madeAt, file };
  });

  const makePublic = Effect.gen(function* () {
    const { fingerprint, madeAt, p12, password } = yield* signing.createPublicIdentity;
    yield* signing.trustPublicIdentity(fingerprint, undefined).pipe(
      Effect.andThen(signing.trySigning(fingerprint)),
      // Nobody has seen it yet, so a cancelled password leaves the Mac as it was.
      Effect.onError(() => signing.discardPublicIdentity(fingerprint)),
    );
    return { fingerprint, madeAt, file: { p12, password } };
  });

  const setPublic: SigningCertificate["Service"]["setPublic"] = Effect.fn(
    "SigningCertificate.setPublic",
  )(
    function* (fingerprint) {
      const off = new DesktopUpdateSetupError({
        message: "Turn on certificate sharing first, so all your Macs hear of the change.",
      });
      if ((yield* read).shared === null) return yield* off;
      // The one in use stays on the list, so its copy has to be there to switch back to.
      yield* addPublicHere;
      const ready = yield* fingerprint === null ? makePublic : readyPublic(fingerprint);
      const now = yield* Clock.currentTimeMillis;
      yield* update((state) => ({
        ...state,
        publicCertificates: mergePublic(state.publicCertificates ?? [], [ready]),
        publicChoice: {
          fingerprint: ready.fingerprint,
          // Later than one from a Mac whose clock is ahead, so this one is followed.
          decidedAt: Math.max(now, (state.publicChoice?.decidedAt ?? -1) + 1),
        },
      }));
      yield* Effect.logInfo("Changed the certificate public releases are signed with.");
    },
    changingPublic.withPermits(1),
    Effect.mapError(sharingFailed),
  );

  const recordReleased: SigningCertificate["Service"]["recordReleased"] = Effect.fn(
    "SigningCertificate.recordReleased",
  )(
    function* (fingerprint, releasedAt) {
      const held = yield* signing.publicIdentities;
      yield* update((state) => {
        const claims = state.publicCertificates ?? [];
        const known =
          claims.find((claim) => claim.fingerprint === fingerprint) ??
          held.find((identity) => identity.fingerprint === fingerprint);
        return known === undefined
          ? state
          : {
              ...state,
              publicCertificates: mergePublic(claims, [
                { fingerprint, madeAt: known.madeAt, releasedAt },
              ]),
            };
      });
    },
    Effect.catch((cause) =>
      Effect.logWarning("Could not note which certificate signed a release.", { cause }),
    ),
  );

  const held = Effect.gen(function* () {
    const [state, identities] = yield* Effect.all([read, signing.identities]);
    return {
      fingerprints: identities.map(({ fingerprint }) => fingerprint),
      sharingChangedAt: decidedAt(state),
      sharedFingerprint: state.shared?.fingerprint ?? null,
      publicFiles: (state.publicCertificates ?? []).flatMap(({ fingerprint, file }) =>
        file === undefined ? [] : [fingerprint],
      ),
    };
  });

  /** The decision here with the certificates it stands for. */
  const offer = Effect.gen(function* () {
    const state = yield* read;
    const { shared } = state;
    // Deleting it from the keychain is how someone takes it off this Mac.
    const certificate =
      shared !== null &&
      (yield* signing.identities).some(({ fingerprint }) => fingerprint === shared.fingerprint)
        ? shared
        : null;
    return {
      certificate,
      sharing: { enabled: shared !== null, changedAt: decidedAt(state) },
      publicCertificates: state.publicCertificates ?? [],
      ...(state.publicChoice === undefined ? {} : { publicChoice: state.publicChoice }),
    };
  });

  const giveTo: SigningCertificate["Service"]["giveTo"] = Effect.fn("SigningCertificate.giveTo")(
    function* ({
      environmentId,
      label,
      fingerprints,
      sharingChangedAt,
      sharedFingerprint,
      publicFiles,
    }) {
      const { certificate, sharing, publicCertificates, ...picked } = yield* offer;
      // Turned off or on again elsewhere since, which this Mac has yet to hear.
      const outdated = sharingChangedAt !== undefined && sharingChangedAt > sharing.changedAt;
      // One that has it only needs the copy it passes on, which a keychain asks a password for.
      const has =
        certificate !== null &&
        fingerprints.includes(certificate.fingerprint) &&
        (sharingChangedAt === undefined || sharingChangedAt === sharing.changedAt) &&
        (sharedFingerprint === undefined || sharedFingerprint === certificate.fingerprint);
      const given = outdated || has ? null : certificate;
      const givenPublic = publicCertificates.map((claim) =>
        outdated || publicFiles?.includes(claim.fingerprint) === true ? withoutFile(claim) : claim,
      );
      const answer = {
        certificate: given,
        sharing,
        ...(publicFiles === undefined ? {} : { publicCertificates: givenPublic, ...picked }),
      };
      if (
        given === null &&
        (publicFiles === undefined || givenPublic.every(({ file }) => file === undefined))
      ) {
        return answer;
      }
      yield* update((current) => ({
        ...current,
        sharedWith: [
          ...current.sharedWith.filter((known) => known.environmentId !== environmentId),
          { environmentId, label },
        ],
      }));
      yield* Effect.logInfo("Shared a signing certificate with a linked Mac.", { label });
      return answer;
    },
    Effect.catch((cause) =>
      Effect.logWarning("Could not share the signing certificates.", { cause }).pipe(
        Effect.as({ certificate: null }),
      ),
    ),
  );

  /** Follows a decision about sharing, and about the certificate for the user's own builds. */
  const follow = Effect.fn("SigningCertificate.follow")(function* (
    from: EnvironmentId | null,
    { certificate, sharing }: PeerLinkSigningCertificateResponse,
  ) {
    const changedAt = sharing?.changedAt ?? 0;
    const before = yield* read;
    const known = decidedAt(before);
    const ours = before.shared;
    if (changedAt < known) return;
    const apply = (shared: State["shared"], changes: Partial<State> = {}) =>
      update((state) =>
        // Turned on or off here while it was being added.
        decidedAt(state) > changedAt ? state : { ...state, ...changes, shared, changedAt },
      );
    if (certificate === null) {
      // Turned on and off at the same moment ends up off everywhere.
      return sharing?.enabled === false && (changedAt > known || ours !== null)
        ? yield* apply(null)
        : undefined;
    }
    if (ours === null && changedAt === known) return;
    if (ours !== null && !takesOver(ours, certificate, changedAt > known)) {
      if (ours.fingerprint !== certificate.fingerprint) return yield* apply(ours);
    }
    const has = signing.identities.pipe(
      Effect.map((mine) => mine.some((held) => held.fingerprint === certificate.fingerprint)),
    );
    const imported = !(yield* has);
    if (imported) {
      yield* signing.importIdentity(certificate);
      if (!(yield* has)) {
        return yield* Effect.logWarning("macOS did not accept the shared signing certificate.");
      }
      yield* Effect.logInfo("Added the signing certificate a linked Mac shared.");
    }
    yield* apply(
      ours?.fingerprint === certificate.fingerprint ? ours : certificate,
      imported ? { receivedFrom: from } : {},
    );
  });

  const receive = Effect.fn("SigningCertificate.receive")(
    function* (from: EnvironmentId | null, answer: PeerLinkSigningCertificateResponse) {
      yield* follow(from, answer);
      // Only kept: adding one takes the login password, so it waits for someone to ask for it.
      const { publicCertificates: theirs, publicChoice } = answer;
      if (theirs === undefined) return;
      yield* update((state) => {
        const choice = laterChoice(state.publicChoice, publicChoice);
        return {
          ...state,
          publicCertificates: mergePublic(state.publicCertificates ?? [], theirs),
          ...(choice === undefined ? {} : { publicChoice: choice }),
        };
      });
      yield* addPublicHere;
    },
    receiving.withPermits(1),
    Effect.catch((cause) =>
      Effect.logWarning("Could not add the shared signing certificates.", { cause }),
    ),
  );

  /** What the device then keeps, or undefined when it keeps no certificate. */
  const syncDevice = Effect.fn("SigningCertificate.syncDevice")(function* (
    known: StorageDevices.KnownStorageDevice,
    codes: RecoveryCodes,
  ) {
    const { byLink, byRecoveryCode } = yield* devices.readSecrets(known, codes);
    // Unreadable counts as empty, and is replaced. An unreachable device is left alone.
    const contentsOf = (secret: StorageDevices.DeviceSecret | undefined) =>
      secret === undefined
        ? undefined
        : Option.getOrUndefined(Option.flatMap(secret.contents, decodeAnswer));
    const copies = [contentsOf(byRecoveryCode), contentsOf(byLink)];
    yield* Effect.forEach(
      copies.filter((copy) => copy?.sharing !== undefined),
      (copy) => receive(null, copy!),
      { discard: true },
    );
    const here = yield* offer;
    const { enabled, changedAt } = here.sharing;
    const newest = Math.max(...copies.map((copy) => copy?.sharing?.changedAt ?? -1));
    // Never decided, a later decision this Mac could not follow, or a certificate taken off it.
    if (changedAt < 0 || changedAt < newest || (enabled && here.certificate === null)) {
      return undefined;
    }
    const keep = Effect.fnUntraced(function* (
      secret: StorageDevices.DeviceSecret,
      contents: PeerLinkSigningCertificateResponse,
    ) {
      if (holdsAll(contentsOf(secret), contents)) return;
      yield* devices.writeSecret(known.device, secret, yield* encodeAnswer(contents));
    });
    if (byRecoveryCode !== undefined) yield* keep(byRecoveryCode, here);
    if (byLink !== undefined) {
      // One copy of the certificates is enough. This one still tells older Macs of a decision.
      const decision = {
        ...here,
        certificate: null,
        publicCertificates: here.publicCertificates.map(withoutFile),
      };
      yield* keep(byLink, byRecoveryCode === undefined ? here : decision);
    }
    if (!enabled || (byLink ?? byRecoveryCode) === undefined) return undefined;
    const { id, label } = known.device;
    return { id, label, recoverable: byRecoveryCode !== undefined };
  });

  const syncDevices = Effect.gen(function* () {
    yield* addPublicHere;
    yield* devices.ensureSealingKeys;
    const codes = yield* readRecoveryCodes().pipe(
      Effect.provideService(ServerSecretStore.ServerSecretStore, secrets),
      Effect.orElseSucceed((): RecoveryCodes => ({})),
    );
    const before = (yield* read).savedTo ?? [];
    const answers = yield* Effect.forEach(
      yield* devices.all,
      (entry) =>
        syncDevice(entry, codes).pipe(
          Effect.map((saved) => ({ saved, unreachable: undefined })),
          Effect.catch((cause) =>
            Effect.logDebug("Could not sync the signing certificates with a storage device.", {
              cause,
            }).pipe(
              Effect.as({
                saved: before.find(({ id }) => id === entry.device.id),
                unreachable: entry.device.label,
              }),
            ),
          ),
        ),
      { concurrency: 4 },
    );
    yield* update((state) => ({
      ...state,
      savedTo: answers.flatMap(({ saved }) => (saved === undefined ? [] : [saved])),
    }));
    return answers.flatMap(({ unreachable }) => (unreachable === undefined ? [] : [unreachable]));
  }).pipe(
    Effect.tapError((cause) =>
      Effect.logWarning("Could not sync signing certificates.", { cause }),
    ),
    Effect.orElseSucceed(() => []),
    Effect.withSpan("SigningCertificate.syncDevices"),
  );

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
    shareMissing,
    held,
    list,
    publicStanding,
    addHere,
    publicCertificates,
    setPublic,
    recordReleased,
    giveTo,
    receive,
    syncDevices,
    staysAfterUnlink,
  });
});

export const layer = Layer.effect(SigningCertificate, make);
