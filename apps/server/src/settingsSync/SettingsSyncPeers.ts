/** The machines this one is linked to, as settings sync reaches them. */
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  PEER_LINK_SETTINGS_SYNC_ROUTE,
  PeerLinkSettingsSyncRequest,
  PeerLinkSettingsSyncResponse,
} from "@t3tools/contracts/settingsSync";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as PeerLinks from "../peer/PeerLinks.ts";

/** Why a machine cannot be asked. */
export type PeerProblem = "offline" | "no_link" | "limited" | "expired" | "old";

export type PeerAnswer =
  | PeerLinkSettingsSyncResponse
  | { readonly status: "problem"; readonly problem: PeerProblem };

const REQUEST_TIMEOUT = "20 seconds";

const encodeRequest = Schema.encodeEffect(Schema.toCodecJson(PeerLinkSettingsSyncRequest));
const decodeResponse = Schema.decodeUnknownEffect(Schema.toCodecJson(PeerLinkSettingsSyncResponse));

const problem = (kind: PeerProblem): PeerAnswer => ({ status: "problem", problem: kind });

export class SettingsSyncPeers extends Context.Service<
  SettingsSyncPeers,
  {
    /** Every link, with what already rules it out. */
    readonly links: Effect.Effect<
      ReadonlyArray<{
        readonly environmentId: EnvironmentId;
        readonly label: string;
        readonly problem: PeerProblem | null;
      }>
    >;
    readonly send: (
      environmentId: EnvironmentId,
      request: PeerLinkSettingsSyncRequest,
    ) => Effect.Effect<PeerAnswer>;
  }
>()("t3/settingsSync/SettingsSyncPeers") {}

const make = Effect.gen(function* () {
  const links = yield* PeerLinks.PeerLinks;
  const httpClient = yield* HttpClient.HttpClient;

  /** What the stored link says without asking the machine. */
  const ruledOut = Effect.fn("SettingsSyncPeers.ruledOut")(function* (
    environmentId: EnvironmentId,
  ) {
    if (links.disabled !== undefined) return "no_link" as const;
    const link = yield* links.get(environmentId).pipe(Effect.orElseSucceed(() => Option.none()));
    if (Option.isNone(link)) return "no_link" as const;
    if (!DateTime.isGreaterThan(link.value.expiresAt, yield* DateTime.now)) {
      return "expired" as const;
    }
    return link.value.access === "full-access" ? null : ("limited" as const);
  });

  const send: SettingsSyncPeers["Service"]["send"] = Effect.fn("SettingsSyncPeers.send")(
    function* (environmentId, request) {
      const out = yield* ruledOut(environmentId);
      if (out !== null) return problem(out);
      return yield* Effect.gen(function* () {
        const peer = yield* links.resolve(environmentId);
        // One from before the route existed would answer with the web app.
        if (peer.capabilities.settingsSync !== true) return problem("old");
        const response = yield* HttpClient.withScope(httpClient).execute(
          HttpClientRequest.post(`${peer.url}${PEER_LINK_SETTINGS_SYNC_ROUTE}`).pipe(
            HttpClientRequest.setHeaders({ authorization: `Bearer ${peer.token}` }),
            HttpClientRequest.bodyJsonUnsafe(yield* encodeRequest(request)),
          ),
        );
        if (response.status === 401) return problem("expired");
        if (response.status === 403) return problem("limited");
        if (response.status !== 200) return problem("offline");
        return yield* decodeResponse(yield* response.json);
      }).pipe(
        Effect.scoped,
        Effect.timeout(REQUEST_TIMEOUT),
        Effect.catch((error) =>
          Effect.logDebug("A linked machine did not answer about settings.", {
            environmentId,
            cause: error,
          }).pipe(Effect.as(problem("offline"))),
        ),
      );
    },
  );

  return SettingsSyncPeers.of({
    links: links.linked.pipe(
      Effect.map((all) =>
        links.disabled === undefined
          ? all.map((link) => ({
              environmentId: link.environmentId,
              label: link.label,
              problem: link.expired
                ? ("expired" as const)
                : link.access === "full-access"
                  ? null
                  : ("limited" as const),
            }))
          : [],
      ),
      Effect.orElseSucceed(() => []),
    ),
    send,
  });
});

export const layer = Layer.effect(SettingsSyncPeers, make);
