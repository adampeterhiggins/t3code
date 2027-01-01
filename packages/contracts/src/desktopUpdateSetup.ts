import * as Schema from "effect/Schema";

import { EnvironmentId, TrimmedNonEmptyString } from "./baseSchemas.ts";

/** What a Mac still needs before it can build updates: each is set up in a different place. */
export const DesktopBuildRequirement = Schema.Literals(["certificate", "tools", "source"]);
export type DesktopBuildRequirement = typeof DesktopBuildRequirement.Type;

/**
 * Where one Mac stands with the certificate for public releases that all of them agreed on.
 * `not_shared`: it has it, but the others were never given a copy. `not_added`: it holds a copy
 * that macOS only accepts once someone there types the login password. `different`: it has another
 * one. `undecided`: the Macs have different ones and nothing says which is right.
 */
export const PublicCertificateStanding = Schema.Literals([
  "ready",
  "not_shared",
  "not_added",
  "missing",
  "different",
  "undecided",
]);
export type PublicCertificateStanding = typeof PublicCertificateStanding.Type;

/** How one Mac's desktop app takes part in updates from the user's own machines. */
export const DesktopUpdateSetup = Schema.Struct({
  version: Schema.String,
  /**
   * Whether it installs the builds the user's machines share. `different_certificate`: macOS
   * refuses the newest one over this app. `other_source`: this app looks for updates elsewhere.
   */
  updates: Schema.Literals(["ready", "different_certificate", "other_source"]),
  /** The newest build found, or null when no machine has one. */
  newestVersion: Schema.NullOr(Schema.String),
  /** Why the last attempt to replace this app failed, in words a user can act on. */
  setUpProblem: Schema.NullOr(Schema.String),
  buildingNeeds: Schema.Array(DesktopBuildRequirement),
  /** The certificate this Mac signs builds with. */
  certificate: Schema.NullOr(
    Schema.Struct({
      expiresAt: Schema.String,
      /** `outdated`: linked Macs still get the certificate this one replaced. */
      sharing: Schema.Literals(["off", "on", "outdated"]),
      /** When that was decided, on whichever Mac. Linked Macs follow the latest decision. */
      sharingChangedAt: Schema.optionalKey(Schema.Int),
      /** Names of the Macs that got it from this one, and of storage devices keeping a copy. */
      sharedWith: Schema.Array(Schema.String),
      /**
       * Storage devices whose copy the recovery code cannot open, as no threads are saved there.
       * Empty once it opens the copy on any device.
       */
      notRecoverableFrom: Schema.optionalKey(Schema.Array(Schema.String)),
    }),
  ),
  /** Absent while certificates are not shared, or when no Mac has one for public releases. */
  publicCertificate: Schema.optionalKey(PublicCertificateStanding),
});
export type DesktopUpdateSetup = typeof DesktopUpdateSetup.Type;

/** Null `setup` is a server with no installed Mac app, such as `t3 serve`. */
export const DesktopUpdateStatusResult = Schema.Struct({
  setup: Schema.NullOr(DesktopUpdateSetup),
});
export type DesktopUpdateStatusResult = typeof DesktopUpdateStatusResult.Type;

/** A way to install the newest build on a Mac that cannot be asked to do it itself. */
export const DesktopInstallLink = Schema.Struct({
  version: Schema.String,
  /** Where this server serves the installer, holding a token that stops working after an hour. */
  path: Schema.String,
  /** The installer's hash, so a command can check it came from here over plain HTTP. */
  sha256: Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/)),
});
export type DesktopInstallLink = typeof DesktopInstallLink.Type;

export const SigningCertificateSharingInput = Schema.Struct({ enabled: Schema.Boolean });
export type SigningCertificateSharingInput = typeof SigningCertificateSharingInput.Type;

export class DesktopUpdateSetupError extends Schema.TaggedError<DesktopUpdateSetupError>()(
  "DesktopUpdateSetupError",
  { message: Schema.String, cause: Schema.optionalKey(Schema.Defect()) },
) {}

/** What a Mac has after the signing certificates its others agreed on were added to it. */
export const AddSigningCertificatesResult = Schema.Struct({
  /** Null on a server with no Mac app, which has no use for them. */
  certificates: Schema.NullOr(
    Schema.Struct({
      sharing: Schema.Boolean,
      /** `none`: the Macs and devices that answered have none to give. */
      builds: Schema.Literals(["ready", "missing", "none"]),
      releases: Schema.Union([PublicCertificateStanding, Schema.Literal("none")]),
      /** Names of linked environments and storage devices that could not be asked. */
      unreachable: Schema.Array(Schema.String),
      /** Why one could not be added or shared, in words a user can act on. */
      problem: Schema.NullOr(Schema.String),
    }),
  ),
});
export type AddSigningCertificatesResult = typeof AddSigningCertificatesResult.Type;

/** Where an environment gives its signing certificate to one linked to it at full access. */
export const PEER_LINK_SIGNING_CERTIFICATE_ROUTE = "/api/links/signing-certificate";

const Fingerprint = Schema.String.check(Schema.isPattern(/^[0-9A-F]{40}$/));

export const SharedSigningCertificate = Schema.Struct({
  fingerprint: Fingerprint,
  team: Schema.String,
  expiresAt: Schema.String,
  /** A PKCS #12 file in base64, holding the certificate, its key and its issuer. */
  p12: Schema.String,
  password: Schema.String,
});
export type SharedSigningCertificate = typeof SharedSigningCertificate.Type;

/**
 * A certificate for public releases some Mac has. Each Mac adds the one it finds and none is ever
 * taken off, so all of them end up with the same list in whatever order they hear of each other.
 */
export const PublicSigningCertificate = Schema.Struct({
  fingerprint: Fingerprint,
  madeAt: Schema.String,
  /** When the last published release it signed came out. Installed copies only take updates from it. */
  releasedAt: Schema.optionalKey(Schema.Int),
  /** Absent while sharing is off, and until a Mac that has it has exported it. */
  file: Schema.optionalKey(Schema.Struct({ p12: Schema.String, password: Schema.String })),
});
export type PublicSigningCertificate = typeof PublicSigningCertificate.Type;

/** Which of them someone picked. The latest pick holds on every Mac, and nothing else changes it. */
export const PublicCertificateChoice = Schema.Struct({
  fingerprint: Fingerprint,
  decidedAt: Schema.Int,
});
export type PublicCertificateChoice = typeof PublicCertificateChoice.Type;

/** What one Mac knows of the certificates public releases can be signed with. */
export const PublicCertificatesResult = Schema.Struct({
  certificates: Schema.Array(
    Schema.Struct({
      fingerprint: Fingerprint,
      madeAt: Schema.String,
      /** Whether this Mac's keychain has it. */
      onThisMac: Schema.Boolean,
      /** Whether this Mac can add it, to itself and to others. */
      hasCopy: Schema.Boolean,
      inUse: Schema.Boolean,
      releasedAt: Schema.NullOr(Schema.Int),
    }),
  ),
  /** When someone last picked one. Of several Macs, the latest knows which is in use. */
  chosenAt: Schema.NullOr(Schema.Int),
  /** Whether anything was published, and so can be running on other people's Macs. */
  published: Schema.Literals(["yes", "no", "unknown"]),
});
export type PublicCertificatesResult = typeof PublicCertificatesResult.Type;

/** Null makes a new certificate on the Mac that is asked. */
export const SetPublicCertificateInput = Schema.Struct({
  fingerprint: Schema.NullOr(Fingerprint),
});
export type SetPublicCertificateInput = typeof SetPublicCertificateInput.Type;

export const PeerLinkSigningCertificateRequest = Schema.Struct({
  environmentId: EnvironmentId,
  label: TrimmedNonEmptyString,
  /** The certificates it already has, so the key only crosses the network when it is needed. */
  fingerprints: Schema.Array(Fingerprint),
  /** The sharing decision it follows now. Absent from a Mac that only takes the certificate. */
  sharingChangedAt: Schema.optionalKey(Schema.Int),
  /** The one it passes on now, which may not be the newest in its keychain. */
  sharedFingerprint: Schema.optionalKey(Schema.NullOr(Fingerprint)),
  /** Public certificates it has a copy of. Absent from a Mac that knows nothing of them. */
  publicFiles: Schema.optionalKey(Schema.Array(Fingerprint)),
});
export type PeerLinkSigningCertificateRequest = typeof PeerLinkSigningCertificateRequest.Type;

export const PeerLinkSigningCertificateResponse = Schema.Struct({
  /** Null when this environment shares none, or the caller already has it to pass on. */
  certificate: Schema.NullOr(SharedSigningCertificate),
  sharing: Schema.optionalKey(Schema.Struct({ enabled: Schema.Boolean, changedAt: Schema.Int })),
  publicCertificates: Schema.optionalKey(Schema.Array(PublicSigningCertificate)),
  publicChoice: Schema.optionalKey(PublicCertificateChoice),
});
export type PeerLinkSigningCertificateResponse = typeof PeerLinkSigningCertificateResponse.Type;
