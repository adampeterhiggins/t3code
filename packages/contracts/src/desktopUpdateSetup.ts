import * as Schema from "effect/Schema";

import { EnvironmentId, TrimmedNonEmptyString } from "./baseSchemas.ts";

/** What a Mac still needs before it can build updates: each is set up in a different place. */
export const DesktopBuildRequirement = Schema.Literals(["certificate", "tools", "source"]);
export type DesktopBuildRequirement = typeof DesktopBuildRequirement.Type;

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
    }),
  ),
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

export const PeerLinkSigningCertificateRequest = Schema.Struct({
  environmentId: EnvironmentId,
  label: TrimmedNonEmptyString,
  /** The certificates it already has, so the key only crosses the network when it is needed. */
  fingerprints: Schema.Array(Fingerprint),
  /** The sharing decision it follows now. Absent from a Mac that only takes the certificate. */
  sharingChangedAt: Schema.optionalKey(Schema.Int),
});
export type PeerLinkSigningCertificateRequest = typeof PeerLinkSigningCertificateRequest.Type;

export const PeerLinkSigningCertificateResponse = Schema.Struct({
  /** Null when this environment shares none, or the caller already has it to pass on. */
  certificate: Schema.NullOr(SharedSigningCertificate),
  sharing: Schema.optionalKey(Schema.Struct({ enabled: Schema.Boolean, changedAt: Schema.Int })),
});
export type PeerLinkSigningCertificateResponse = typeof PeerLinkSigningCertificateResponse.Type;
