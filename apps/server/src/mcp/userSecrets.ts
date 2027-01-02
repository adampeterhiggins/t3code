import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import { SecretRef } from "@t3tools/contracts/baseSchemas";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import type { UserAnswersSendInput } from "@t3tools/contracts/threadBackupTools";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Ref from "effect/Ref";

import * as SecretRequests from "../secrets/SecretRequests.ts";
import * as McpInvocationContext from "./McpInvocationContext.ts";
import * as UserConfirmations from "./UserConfirmations.ts";
import { readCaller } from "./threadAccess.ts";

/**
 * Secrets the user types for a tool. Agents only ever hold a `secretRef`: what it stands for is
 * read on the machine it was typed on, and goes to a linked one with the call itself.
 */

const TTL_MS = 5 * 60_000;
const TERMINAL_PREFIX = "terminal-secret:";
// Kept here and not in SecretRequests, whose pattern is private: it only tells a ref from a code.
const LOOKS_LIKE_A_REF = /^(?:secret-ref:[0-9a-f]{32}|terminal-secret:[0-9a-f-]{36})$/;

interface TypedSecret {
  readonly value: Redacted.Redacted<string>;
  readonly until: number;
}
const Typed = Context.Reference<Ref.Ref<ReadonlyMap<string, TypedSecret>>>(
  "t3/mcp/userSecrets/Typed",
  { defaultValue: () => Ref.makeUnsafe<ReadonlyMap<string, TypedSecret>>(new Map()) },
);

/** Keeps what was typed for the one call that follows, in memory only. */
const keepFromTerminal = Effect.fn("userSecrets.keepFromTerminal")(function* (
  value: Redacted.Redacted<string>,
) {
  const now = yield* Clock.currentTimeMillis;
  const ref = `${TERMINAL_PREFIX}${yield* (yield* SecureRandom.SecureRandom).uuidV4().pipe(Effect.orDie)}`;
  yield* Ref.update(
    yield* Typed,
    (current) =>
      new Map([
        ...[...current].filter(([, { until }]) => until > now),
        [ref, { value, until: now + TTL_MS }],
      ]),
  );
  return ref;
});

/** What `t3` passes on for its next tool call. */
export const answerFromTerminal = Effect.fn("userSecrets.answerFromTerminal")(function* ({
  approved,
  secret,
}: typeof UserAnswersSendInput.Type) {
  if (approved !== undefined) yield* UserConfirmations.approveFromTerminal(approved);
  return { secretRef: secret === undefined ? null : yield* keepFromTerminal(secret) };
});

const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });

/** `ref` as a `secretRef`. Anything else may be the secret itself, so it is never repeated. */
export const requireRef = (param: string, ref: string) =>
  LOOKS_LIKE_A_REF.test(ref)
    ? Effect.void
    : Effect.fail(
        invalid(
          `\`${param}\` takes only the \`secretRef\` that \`request_secret\` gives. What was sent is not one, and was not used. Never ask for a secret in chat.`,
        ),
      );

/** Takes the value behind `ref`, which then works no more. */
const take = Effect.fn("userSecrets.take")(function* (param: string, ref: string) {
  yield* requireRef(param, ref);
  const now = yield* Clock.currentTimeMillis;
  if (ref.startsWith(TERMINAL_PREFIX)) {
    const typed = yield* Ref.modify(yield* Typed, (current) => {
      const left = new Map(current);
      left.delete(ref);
      return [current.get(ref), left] as const;
    });
    if (typed !== undefined && typed.until > now) return typed.value;
    return yield* invalid("What was typed is no longer kept. Run the command again.");
  }
  const projectId: ProjectId | undefined = (yield* readCaller()).caller?.projectId;
  if (projectId === undefined) {
    return yield* invalid("A `secretRef` can only be used from the thread that asked for it.");
  }
  const secrets = yield* SecretRequests.SecretRequests;
  return yield* secrets
    .consume({ ref: SecretRef.make(ref), projectId })
    .pipe(
      Effect.mapBoth({ onFailure: (error) => invalid(error.message), onSuccess: Redacted.make }),
    );
});

/**
 * The secret a call comes with: `sent` by the linked machine the user typed it on, or behind
 * `ref` here. Read it only once nothing else can stop the call, as a ref works once.
 */
export const read = Effect.fn("userSecrets.read")(function* (
  param: string,
  ref: string | undefined,
  sent?: Redacted.Redacted<string>,
) {
  return sent ?? (ref === undefined ? undefined : yield* take(param, ref));
});

/** Refuses a secret sent as a plain value by anyone but a linked machine, and refs that are none. */
export const check = Effect.fn("userSecrets.check")(function* (
  param: string,
  ref: string | undefined,
  sent: Redacted.Redacted<string> | undefined,
) {
  const { client } = yield* McpInvocationContext.McpInvocationContext;
  if (sent !== undefined && client?.linked !== true) {
    return yield* invalid(
      `Secrets are not taken as plain values, and this one was not used. Call \`request_secret\` and pass its \`secretRef\` as \`${param}\`.`,
    );
  }
  if (ref !== undefined) yield* requireRef(param, ref);
});
