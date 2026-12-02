import * as Option from "effect/Option";

/**
 * The loopback default only works from a browser on the server's machine. An
 * https-reachable server can name `<origin>/oauth/<integration>/callback` in an
 * env var so any device can finish OAuth; the provider's app must allow it.
 */
export type IntegrationRedirect =
  | { readonly _tag: "Loopback"; readonly uri: string }
  | { readonly _tag: "Server"; readonly uri: string }
  | { readonly _tag: "Invalid"; readonly reason: string };

export function resolveIntegrationRedirect(input: {
  readonly configured: Option.Option<string>;
  readonly variable: string;
  readonly loopbackUri: string;
  readonly callbackPath: string;
}): IntegrationRedirect {
  const configured = Option.getOrElse(input.configured, () => "").trim();
  if (configured === "") return { _tag: "Loopback", uri: input.loopbackUri };
  const invalid = {
    _tag: "Invalid",
    reason: `${input.variable} must be an https URL ending in ${input.callbackPath}.`,
  } as const;
  let url: URL;
  try {
    url = new URL(configured);
  } catch {
    return invalid;
  }
  if (
    url.protocol !== "https:" ||
    url.pathname !== input.callbackPath ||
    url.search ||
    url.hash ||
    url.username ||
    url.password
  ) {
    return invalid;
  }
  return { _tag: "Server", uri: url.toString() };
}

/** What the browser sees after an OAuth redirect reaches the server. */
export interface CallbackReply {
  readonly status: number;
  readonly message: string;
}
