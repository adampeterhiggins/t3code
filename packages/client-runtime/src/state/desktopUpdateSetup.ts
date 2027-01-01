import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  DesktopBuildRequirement,
  DesktopInstallLink,
  DesktopUpdateSetup,
} from "@t3tools/contracts/desktopUpdateSetup";
import type { PeerLinkRemoveResult } from "@t3tools/contracts/peerLink";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import type { ServerConfig } from "@t3tools/contracts/server";
import { DESKTOP_INSTALL_SCRIPT } from "@t3tools/shared/desktopBuilds";
import * as Effect from "effect/Effect";
import type * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { mSource, msg, type M } from "gt-i18n";

import type { EnvironmentRegistry } from "../connection/registry.ts";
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
  return {
    status,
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
        msg`The signing certificate ${{ label }} shared stays on this Mac. To remove it, delete "Apple Development" in Keychain Access.`,
      );
    case "there":
      return resolve(
        msg`${{ label }} keeps the signing certificate it was given. To remove it, delete "Apple Development" in Keychain Access there.`,
      );
    default:
      return null;
  }
}
