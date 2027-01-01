import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  DesktopBuildRequirement,
  DesktopInstallLink,
  AddSigningCertificatesResult,
  DesktopUpdateSetup,
  PublicCertificatesResult,
} from "@t3tools/contracts/desktopUpdateSetup";
import type { PeerLinkRemoveResult } from "@t3tools/contracts/peerLink";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import type { ServerConfig } from "@t3tools/contracts/server";
import { DESKTOP_INSTALL_SCRIPT } from "@t3tools/shared/desktopBuilds";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { mSource, msg, type M } from "gt-i18n";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import type { EnvironmentPresentation } from "../connection/presentation.ts";
import { createEnvironmentRpcCommand, createEnvironmentRpcQueryAtomFamily } from "./runtime.ts";

const DAY_MS = 86_400_000;
/** Long enough to renew it and get one more build out before it is too late. */
const EXPIRY_NOTICE_DAYS = 60;

export function createDesktopUpdateSetupEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  const status = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:desktop-updates:status",
    tag: WS_METHODS.desktopUpdatesStatus,
    staleTimeMs: 10_000,
  });
  const refreshStatus = (registry: AtomRegistry.AtomRegistry, environmentId: EnvironmentId) =>
    Effect.sync(() => registry.refresh(status({ environmentId, input: {} })));
  const publicCertificates = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:desktop-updates:public-certificates",
    tag: WS_METHODS.desktopUpdatesPublicCertificates,
    staleTimeMs: 10_000,
  });
  const ofEach = <A, E2>(
    get: Atom.AtomContext,
    environmentIds: string,
    atomOf: (environmentId: EnvironmentId) => Atom.Atom<AsyncResult.AsyncResult<A, E2>>,
  ) => {
    const answers = environmentIds
      .split(" ")
      .filter((id) => id !== "")
      .map((id) => {
        const environmentId = EnvironmentId.make(id);
        return { environmentId, answer: get(atomOf(environmentId)) };
      });
    return {
      isPending: answers.some(({ answer }) => AsyncResult.isInitial(answer)),
      known: answers.flatMap(({ environmentId, answer }) => {
        const result = Option.getOrUndefined(AsyncResult.value(answer));
        return result === undefined ? [] : [{ environmentId, result }];
      }),
    };
  };
  return {
    status,
    /** The setups known so far, keyed by environment ids with a space between. */
    setupsOf: Atom.family((environmentIds: string) =>
      Atom.make((get) =>
        ofEach(get, environmentIds, (environmentId) =>
          status({ environmentId, input: {} }),
        ).known.flatMap(({ environmentId, result: { setup } }) =>
          setup === null ? [] : [{ environmentId, setup }],
        ),
      ).pipe(Atom.withLabel(`environment-data:desktop-update-setups-of:${environmentIds}`)),
    ),
    replaceApp: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:desktop-updates:replace-app",
      tag: WS_METHODS.desktopUpdatesReplaceApp,
    }),
    createInstallLink: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:desktop-updates:create-install-link",
      tag: WS_METHODS.desktopUpdatesCreateInstallLink,
    }),
    setCertificateSharing: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:desktop-updates:set-certificate-sharing",
      tag: WS_METHODS.desktopUpdatesSetCertificateSharing,
      onSuccess: ({ environmentId }, registry) => refreshStatus(registry, environmentId),
    }),
    addCertificates: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:desktop-updates:add-certificates",
      tag: WS_METHODS.desktopUpdatesAddCertificates,
      onSuccess: ({ environmentId }, registry) => refreshStatus(registry, environmentId),
    }),
    publicCertificates,
    /** Several Macs' answers, keyed like `setupsOf`. Ones that fail are left out. */
    publicCertificatesOf: Atom.family((environmentIds: string) =>
      Atom.make((get) =>
        ofEach(get, environmentIds, (environmentId) =>
          publicCertificates({ environmentId, input: {} }),
        ),
      ).pipe(Atom.withLabel(`environment-data:public-certificates-of:${environmentIds}`)),
    ),
    setPublicCertificate: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:desktop-updates:set-public-certificate",
      tag: WS_METHODS.desktopUpdatesSetPublicCertificate,
      onSuccess: ({ environmentId }, registry) =>
        refreshStatus(registry, environmentId).pipe(
          Effect.andThen(
            Effect.sync(() => registry.refresh(publicCertificates({ environmentId, input: {} }))),
          ),
        ),
    }),
  };
}

/**
 * Whether an environment is a Mac run by the desktop app, and whether that app can be set up from
 * here. `older` may well update on its own, but is from before it could say so.
 */
export function macDesktopApp(
  config: Pick<ServerConfig, "environment"> | null | undefined,
): "can_set_up" | "older" | "needs_command" | null {
  if (config?.environment.platform.os !== "darwin") return null;
  const { serverSelfUpdate, desktopUpdateSetup, desktopBuilds } = config.environment.capabilities;
  if (serverSelfUpdate !== "desktop-managed") return null;
  if (desktopUpdateSetup === true) return "can_set_up";
  return desktopBuilds === true ? "older" : "needs_command";
}

/** Whether replacing the app would start it getting updates from the user's machines. */
export const canReplaceMacApp = (setup: DesktopUpdateSetup): boolean =>
  setup.updates !== "ready" && setup.newestVersion !== null;

export function macUpdatesText(setup: DesktopUpdateSetup, resolve: M = mSource): string {
  switch (setup.updates) {
    case "ready":
      return resolve(msg("Gets updates from your machines"));
    case "different_certificate":
      return resolve(
        msg`Cannot update to ${{ version: setup.newestVersion ?? "" }}, which is signed with a different certificate`,
      );
    case "other_source":
      return resolve(msg("Gets updates from somewhere else, not from your machines"));
  }
}

function requirementText(requirement: DesktopBuildRequirement, resolve: M) {
  switch (requirement) {
    case "certificate":
      return resolve(msg("the signing certificate"));
    case "tools":
      return resolve(msg("Apple's developer tools"));
    case "source":
      return resolve(msg("a project with the T3 Code source"));
  }
}

export const macBuildingText = (setup: DesktopUpdateSetup, resolve: M = mSource): string =>
  setup.buildingNeeds.length === 0
    ? resolve(msg("Can build updates"))
    : resolve(
        msg`To build updates it needs: ${{
          requirements: setup.buildingNeeds
            .map((requirement) => requirementText(requirement, resolve))
            .join(", "),
        }}`,
      );

/** What to do about a certificate close to expiry, or null while there is time. */
export function certificateExpiryNotice(
  setup: DesktopUpdateSetup,
  nowMs: number,
  resolve: M = mSource,
): string | null {
  if (setup.certificate === null) return null;
  const days = Math.ceil((Date.parse(setup.certificate.expiresAt) - nowMs) / DAY_MS);
  if (days > EXPIRY_NOTICE_DAYS) return null;
  return days > 0
    ? resolve(
        msg`Days until the signing certificate expires: ${{ days }}. Renew it in Xcode before then to keep building updates.`,
      )
    : resolve(msg("The signing certificate has expired. Renew it in Xcode to build updates."));
}

export function certificateSharingText(
  certificate: NonNullable<DesktopUpdateSetup["certificate"]>,
  resolve: M = mSource,
): string {
  if (certificate.sharing === "outdated") {
    return resolve(msg("Linked Macs still get the certificate this one replaced."));
  }
  if (certificate.sharing === "off") {
    return resolve(
      msg(
        "Every Mac linked to yours with full access then gets it, can build updates, and passes it on. Storage devices keep a locked copy. Anyone who has it can sign apps as you.",
      ),
    );
  }
  return certificate.sharedWith.length === 0
    ? resolve(msg("Macs linked with full access get it the next time they look for updates."))
    : resolve(msg`Shared with ${{ machines: certificate.sharedWith.join(", ") }}`);
}

interface MacCertificate {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly certificate: DesktopUpdateSetup["certificate"];
}

/**
 * The one sharing setting connected Macs have between them. Each hears of a change only when it
 * next looks for updates, so the latest decision any of them knows is the one that counts. Null
 * when none has a certificate to share.
 */
export function fleetCertificateSharing<Mac extends MacCertificate>(macs: ReadonlyArray<Mac>) {
  const holders = macs.flatMap(({ certificate, ...mac }) =>
    certificate === null ? [] : [{ ...mac, certificate }],
  );
  const [first] = holders;
  if (first === undefined) return null;
  const decidedAt = ({ certificate }: (typeof holders)[number]) =>
    certificate.sharingChangedAt ?? (certificate.sharing === "off" ? -1 : 0);
  const latest = holders.reduce((a, b) => (decidedAt(b) > decidedAt(a) ? b : a));
  const outdated = holders.find(({ certificate }) => certificate.sharing === "outdated");
  const sharing =
    latest.certificate.sharing !== "off" && outdated !== undefined
      ? "outdated"
      : latest.certificate.sharing;
  return {
    certificate: {
      ...latest.certificate,
      sharing,
      sharedWith: [...new Set(holders.flatMap(({ certificate }) => certificate.sharedWith))],
    },
    /** Turning it on exports the key, which can ask for a password, so only one Mac does it. */
    turnOnAt: outdated ?? first,
    /** Turning it off needs no password, so every Mac stops at once. */
    turnOffAt: holders,
  };
}

/** Connected Macs whose desktop app can be set up for updates. */
export const connectedUpdatingMacs = (
  presentations: ReadonlyMap<EnvironmentId, EnvironmentPresentation>,
) =>
  [...presentations].flatMap(([environmentId, { connection, serverConfig, entry }]) =>
    connection.phase === "connected" && macDesktopApp(serverConfig) === "can_set_up"
      ? [{ environmentId, label: serverConfig?.environment.label ?? entry.target.label }]
      : [],
  );

interface MacSetup {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly setup: DesktopUpdateSetup;
}

/**
 * Where the shared certificates stand across the Macs, in one line, and what gets the first Mac
 * that lacks something further. Null while sharing is off or a Mac has yet to hear of it.
 * `share`: that Mac has one the others were not given. `add`: it has yet to be added there.
 */
export function fleetCertificatesStanding<Mac extends MacSetup>(
  macs: ReadonlyArray<Mac>,
  resolve: M = mSource,
): {
  readonly text: string;
  readonly step: { readonly kind: "share" | "add"; readonly mac: Mac } | null;
} | null {
  const sharing = macs.filter(({ setup }) => setup.certificate?.sharing === "on");
  if (macs.length === 0 || sharing.length === 0) return null;
  const standing = (...wanted: ReadonlyArray<DesktopUpdateSetup["publicCertificate"]>) =>
    macs.filter(({ setup }) => wanted.includes(setup.publicCertificate));
  const names = (some: ReadonlyArray<Mac>) => some.map(({ label }) => label).join(", ");
  const withoutOwn = macs.filter(({ setup }) => setup.buildingNeeds.includes("certificate"));
  if (withoutOwn.length > 0) {
    return {
      text: resolve(
        msg`Not on ${{ machines: names(withoutOwn) }} yet. Macs linked with full access get it the next time they look for updates.`,
      ),
      step: null,
    };
  }
  const undecided = standing("undecided");
  if (undecided.length > 0) {
    return {
      text: resolve(
        msg`These Macs have different certificates for public releases: ${{ machines: names(undecided) }}. Choose which one to use.`,
      ),
      step: null,
    };
  }
  const notShared = standing("not_shared");
  const ready = standing("ready");
  if (ready.length === 0 && notShared[0] !== undefined) {
    return {
      text: resolve(
        msg`The certificate for public releases is only on ${{ machines: names(notShared) }}.`,
      ),
      step: { kind: "share", mac: notShared[0] },
    };
  }
  const notAdded = standing("not_added", "different");
  if (notAdded[0] !== undefined) {
    return {
      text: resolve(
        msg`The certificate for public releases still has to be added to ${{ machines: names(notAdded) }}.`,
      ),
      step: { kind: "add", mac: notAdded[0] },
    };
  }
  const missing = standing("missing");
  if (missing.length > 0) {
    return {
      text: resolve(
        msg`The certificate for public releases is not on ${{ machines: names(missing) }}. Wake a Mac that has it.`,
      ),
      step: null,
    };
  }
  const notRecoverable = [
    ...new Set(sharing.flatMap(({ setup }) => setup.certificate?.notRecoverableFrom ?? [])),
  ];
  const both = ready.length > 0;
  const text =
    macs.length > 2
      ? both
        ? resolve(msg`Both certificates are on all ${{ count: macs.length }} Macs.`)
        : resolve(msg`On all ${{ count: macs.length }} Macs.`)
      : both
        ? resolve(msg`Both certificates are on ${{ machine: names(macs) }}.`)
        : resolve(msg`On ${{ machine: names(macs) }}.`);
  return {
    text:
      notRecoverable.length === 0
        ? text
        : `${text} ${resolve(
            msg`Your recovery code cannot bring them back from ${{ devices: notRecoverable.join(", ") }}, because no threads are backed up there.`,
          )}`,
    step: null,
  };
}

/** A certificate public releases can be signed with, and the Mac that would see to it. */
export interface PublicCertificateOption {
  readonly key: string;
  /** Null makes a new one. */
  readonly fingerprint: string | null;
  readonly madeAt: string | null;
  readonly environmentId: EnvironmentId;
  readonly machine: string;
  /** Names of the Macs that have it. */
  readonly macs: ReadonlyArray<string>;
  readonly inUse: boolean;
  readonly signedLatestRelease: boolean;
  /** Whether people who installed a release would have to download the next one by hand. */
  readonly leavesPeopleBehind: boolean;
}

/** Every Mac's answer as one list of choices. The first Mac that can do it is the one to ask. */
export function publicCertificateOptions(
  macs: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly label: string;
    readonly result: PublicCertificatesResult;
  }>,
): ReadonlyArray<PublicCertificateOption> {
  const entries = macs.flatMap(({ environmentId, label, result }) =>
    result.certificates.map((certificate) => ({ ...certificate, environmentId, label })),
  );
  const latestRelease = Math.max(-1, ...entries.map(({ releasedAt }) => releasedAt ?? -1));
  // A Mac that has yet to hear of a change still has the old one in use.
  const informed = macs.reduce<(typeof macs)[number] | undefined>(
    (a, b) => (a === undefined || (b.result.chosenAt ?? -1) > (a.result.chosenAt ?? -1) ? b : a),
    undefined,
  );
  const inUse = informed?.result.certificates.find((certificate) => certificate.inUse)?.fingerprint;
  const published =
    macs.some(({ result }) => result.published === "yes") ||
    !macs.some(({ result }) => result.published === "no");
  const existing = [...new Set(entries.map(({ fingerprint }) => fingerprint))].flatMap(
    (fingerprint): ReadonlyArray<PublicCertificateOption> => {
      const same = entries.filter((entry) => entry.fingerprint === fingerprint);
      const at = same.find(({ onThisMac }) => onThisMac) ?? same.find(({ hasCopy }) => hasCopy);
      if (at === undefined) return [];
      const signedLatestRelease =
        latestRelease >= 0 && same.some(({ releasedAt }) => releasedAt === latestRelease);
      return [
        {
          key: fingerprint,
          fingerprint,
          madeAt: at.madeAt,
          environmentId: at.environmentId,
          machine: at.label,
          macs: same.filter(({ onThisMac }) => onThisMac).map(({ label }) => label),
          inUse: fingerprint === inUse,
          signedLatestRelease,
          leavesPeopleBehind: published && !signedLatestRelease && fingerprint !== inUse,
        },
      ];
    },
  );
  return [
    ...existing.sort(
      (a, b) => Number(b.inUse) - Number(a.inUse) || (b.madeAt ?? "").localeCompare(a.madeAt ?? ""),
    ),
    ...macs.map(({ environmentId, label }) => ({
      key: `new:${environmentId}`,
      fingerprint: null,
      madeAt: null,
      environmentId,
      machine: label,
      macs: [],
      inUse: false,
      signedLatestRelease: false,
      leavesPeopleBehind: published,
    })),
  ];
}

/** `madeOn` is the day it was made, as this client writes dates. */
export const publicCertificateTitle = (
  option: PublicCertificateOption,
  madeOn: string,
  resolve: M = mSource,
) =>
  option.fingerprint === null
    ? resolve(msg`A new one, made on ${{ machine: option.machine }}`)
    : resolve(msg`Made on ${{ date: madeOn }}`);

export function publicCertificateDetail(
  option: PublicCertificateOption,
  resolve: M = mSource,
): string | null {
  if (option.fingerprint === null) return null;
  return [
    ...(option.inUse ? [resolve(msg("In use"))] : []),
    ...(option.signedLatestRelease ? [resolve(msg("Signed the latest release"))] : []),
    option.macs.length === 0
      ? resolve(msg("No Mac has it, but a copy is kept"))
      : resolve(msg`On ${{ machines: option.macs.join(", ") }}`),
  ].join(" · ");
}

/** What changing to it means, before it is confirmed. */
export const publicCertificateChangeText = (
  option: PublicCertificateOption,
  resolve: M = mSource,
) =>
  [
    ...(option.leavesPeopleBehind
      ? [
          resolve(
            msg(
              "Anyone who installed T3 Code from GitHub cannot update to releases signed with this one. They have to download the app again, once.",
            ),
          ),
        ]
      : []),
    resolve(
      msg`macOS may ask for the login password on the screen of ${{ machine: option.machine }}. Nothing changes until that is done.`,
    ),
  ].join(" ");

/** What came back after a recovery code was entered on a Mac. Null when there is nothing to say. */
export function addedCertificatesText(
  { certificates }: AddSigningCertificatesResult,
  label: string,
  resolve: M = mSource,
): { readonly text: string; readonly complete: boolean } | null {
  if (certificates === null) return null;
  const { sharing, builds, releases, problem } = certificates;
  if (!sharing) {
    return {
      text: resolve(msg("No signing certificates were stored there, so none came back.")),
      complete: true,
    };
  }
  if (builds !== "ready") {
    return {
      text: resolve(
        msg`The certificate for your own builds could not be added to ${{ machine: label }}.`,
      ),
      complete: false,
    };
  }
  switch (releases) {
    case "ready":
    case "not_shared":
      return {
        text: resolve(msg`Both signing certificates are on ${{ machine: label }} again.`),
        complete: true,
      };
    case "none":
      return {
        text: resolve(
          msg`The certificate for your own builds is on ${{ machine: label }} again. None for public releases was stored.`,
        ),
        complete: true,
      };
    default:
      return {
        text: [
          resolve(
            msg`The certificate for your own builds is on ${{ machine: label }} again, but not the one for public releases.`,
          ),
          ...(problem === null ? [] : [problem]),
        ].join(" "),
        complete: false,
      };
  }
}

/** Shown with a recovery code that opens more than the backups. */
export const recoveryCodeOpensCertificatesText = (resolve: M = mSource) =>
  resolve(
    msg(
      "It also unlocks your signing certificates. Anyone with this code and the storage device can sign apps as you, including public releases, so do not keep it on the device.",
    ),
  );

/** What to confirm before replacing a Mac's app, since everything running on it stops. */
export const replaceMacAppPrompt = (label: string, version: string, resolve: M = mSource) => ({
  title: resolve(msg`Install ${{ version }} on ${{ label }}?`),
  detail: resolve(
    msg(
      "T3 Code quits there and opens again, which stops anything running on that Mac. macOS may ask for its login password once.",
    ),
  ),
});

export const replacingMacAppText = (label: string, version: string, resolve: M = mSource) =>
  resolve(msg`${{ label }} is installing ${{ version }} and comes back in a minute`);

/** Shown while sharing turns on: nothing else says why it takes so long. */
export const sharingCertificateText = (label: string, resolve: M = mSource) =>
  resolve(msg`macOS may be asking for a password on the screen of ${{ label }}.`);

/** A Mac whose app cannot be replaced from here. */
export const macNeedsCommandText = (app: "older" | "needs_command", resolve: M = mSource) =>
  app === "older"
    ? resolve(
        msg("On an older version. Check for updates there, or install your build with a command."),
      )
    : resolve(msg("Does not update from your machines. Install your build there with a command."));

export const macInstallCommandHint = (version: string, resolve: M = mSource) =>
  resolve(
    msg`Paste this into Terminal on the other Mac. It installs ${{ version }} in place of any T3 Code app there, and works for an hour.`,
  );

export const noMacInstallAddressText = (label: string, resolve: M = mSource) =>
  resolve(
    msg`Other Macs cannot reach ${{ label }}. Turn on network access or Tailscale HTTPS there first.`,
  );

/**
 * One line for Terminal on a Mac that is not linked yet. It tries each address in turn, and runs
 * only the installer this server made. Null when no other machine can reach it.
 */
export function macInstallCommand(
  link: DesktopInstallLink,
  config: Pick<ServerConfig, "directEndpoints"> | null | undefined,
): string | null {
  // A tailnet address works from anywhere, so it goes first.
  const addresses = [...(config?.directEndpoints ?? [])]
    .sort((a, b) => Number(b.kind === "tailnet") - Number(a.kind === "tailnet"))
    .map(({ httpBaseUrl }) => `'${new URL(link.path, httpBaseUrl).href}'`);
  if (addresses.length === 0) return null;
  return [
    `f=$(mktemp)`,
    `for u in ${addresses.join(" ")}; do curl -fsS --connect-timeout 5 "$u/${DESKTOP_INSTALL_SCRIPT}" -o "$f" && break; done`,
    `echo "${link.sha256}  $f" | shasum -a 256 -c - >/dev/null && bash "$f" "$u"`,
  ].join("; ");
}

/** What to add after unlinking a machine when one of the two keeps the other's certificate. */
export function certificateStaysNotice(
  label: string,
  result: PeerLinkRemoveResult,
  resolve: M = mSource,
): string | null {
  switch (result.certificateStays) {
    case "here":
      return resolve(
        msg`The signing certificates ${{ label }} shared stay on this Mac. To remove them, delete "Apple Development" and "T3 Code Local Signing" in Keychain Access.`,
      );
    case "there":
      return resolve(
        msg`${{ label }} keeps the signing certificates it was given. To remove them, delete "Apple Development" and "T3 Code Local Signing" in Keychain Access there.`,
      );
    default:
      return null;
  }
}
