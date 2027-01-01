import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  DesktopUpdateSetupError,
  SharedSigningCertificate,
  type DesktopUpdateSetup,
  type PeerLinkSigningCertificateRequest,
} from "@t3tools/contracts/desktopUpdateSetup";
import type { PeerLinkRemoveResult } from "@t3tools/contracts/peerLink";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as MacSigning from "./MacSigning.ts";

const SECRET = "signing-certificate";

const State = Schema.Struct({
  /** The copy linked Macs are given. Null while sharing is off. */
  shared: Schema.NullOr(SharedSigningCertificate),
  /** Who was given one. They keep it, so turning sharing off forgets nobody. */
  sharedWith: Schema.Array(Schema.Struct({ environmentId: EnvironmentId, label: Schema.String })),
  receivedFrom: Schema.NullOr(EnvironmentId),
});
type State = typeof State.Type;
const StateJson = Schema.fromJsonString(State);
const decodeState = Schema.decodeUnknownEffect(StateJson);
const encodeState = Schema.encodeEffect(StateJson);
const EMPTY: State = { shared: null, sharedWith: [], receivedFrom: null };

/**
 * The certificate this Mac signs desktop builds with, and whether linked Macs get it too. macOS
 * only lets a build replace one signed with the same certificate, so Macs that build for each
 * other need to hold one between them.
 */
export class SigningCertificate extends Context.Service<
  SigningCertificate,
  {
    readonly summary: Effect.Effect<DesktopUpdateSetup["certificate"]>;
    /** Turning it on while it is on replaces an older certificate with the one in use now. */
    readonly setSharing: (enabled: boolean) => Effect.Effect<void, DesktopUpdateSetupError>;
    /** The certificate for a linked Mac, or null when there is none it needs. */
    readonly giveTo: (
      caller: PeerLinkSigningCertificateRequest,
    ) => Effect.Effect<SharedSigningCertificate | null>;
    /** Keeps a certificate a linked Mac shared, unless this one signs with another team's. */
    readonly receive: (
      from: EnvironmentId,
      certificate: SharedSigningCertificate,
    ) => Effect.Effect<void>;
    /** Which side still holds the certificate after the link between the two is gone. */
    readonly staysAfterUnlink: (
      environmentId: EnvironmentId,
    ) => Effect.Effect<PeerLinkRemoveResult["certificateStays"]>;
  }
>()("t3/desktopBuilds/SigningCertificate") {}

const make = Effect.gen(function* () {
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const signing = yield* MacSigning.MacSigning;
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
      sharedWith: state.sharedWith.map(({ label }) => label),
    };
  }).pipe(Effect.withSpan("SigningCertificate.summary"));

  const setSharing: SigningCertificate["Service"]["setSharing"] = Effect.fn(
    "SigningCertificate.setSharing",
  )(
    function* (enabled) {
      if (!enabled) return yield* update((state) => ({ ...state, shared: null }));
      const [current] = yield* signing.identities;
      if (current === undefined) {
        return yield* new DesktopUpdateSetupError({
          message: "This Mac has no signing certificate to share.",
        });
      }
      const exported = yield* signing.exportIdentity(current.fingerprint);
      yield* update((state) => ({ ...state, shared: { ...current, ...exported } }));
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

  const giveTo: SigningCertificate["Service"]["giveTo"] = Effect.fn("SigningCertificate.giveTo")(
    function* ({ environmentId, label, fingerprints }) {
      const { shared } = yield* read;
      if (shared === null || fingerprints.includes(shared.fingerprint)) return null;
      yield* update((state) => ({
        ...state,
        sharedWith: [
          ...state.sharedWith.filter((known) => known.environmentId !== environmentId),
          { environmentId, label },
        ],
      }));
      yield* Effect.logInfo("Shared the signing certificate with a linked Mac.", { label });
      return shared;
    },
    Effect.catch((cause) =>
      Effect.logWarning("Could not share the signing certificate.", { cause }).pipe(
        Effect.as(null),
      ),
    ),
  );

  const receive: SigningCertificate["Service"]["receive"] = Effect.fn("SigningCertificate.receive")(
    function* (from, certificate) {
      const mine = yield* signing.identities;
      // Another team's would leave two to choose from, and builds from here could not be installed.
      const unwanted = mine.some(
        ({ team, expiresAt }) => team !== certificate.team || expiresAt >= certificate.expiresAt,
      );
      if (unwanted) return;
      yield* signing.importIdentity(certificate);
      if (
        (yield* signing.identities).every(
          ({ fingerprint }) => fingerprint !== certificate.fingerprint,
        )
      ) {
        return yield* Effect.logWarning("macOS did not accept the shared signing certificate.");
      }
      yield* update((state) => ({ ...state, receivedFrom: from }));
      yield* Effect.logInfo("Added the signing certificate a linked Mac shared.");
    },
    receiving.withPermits(1),
    Effect.catch((cause) =>
      Effect.logWarning("Could not add the shared signing certificate.", { cause }),
    ),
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
    giveTo,
    receive,
    staysAfterUnlink,
  });
});

export const layer = Layer.effect(SigningCertificate, make);
