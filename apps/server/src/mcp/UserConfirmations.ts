// oxlint-disable-next-line effecttsgo/node-builtin-import -- a digest of a plain value
import * as NodeCrypto from "node:crypto";

import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { UserConfirmation } from "@t3tools/contracts/threadBackupTools";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";

import * as McpClientInput from "./McpClientInput.ts";
import * as McpInvocationContext from "./McpInvocationContext.ts";

/**
 * Tool calls only the user may let through. T3 Code asks in the calling thread, where no agent can
 * answer. A linked machine's T3 Code asks on its own side and sends what was approved with the
 * call. `t3` asks in the terminal and reports the answer here first.
 */

const TTL_MS = 5 * 60_000;

/** What was approved in a terminal, with when that stops counting. */
const Approved = Context.Reference<Ref.Ref<ReadonlyMap<string, number>>>(
  "t3/mcp/UserConfirmations/Approved",
  { defaultValue: () => Ref.makeUnsafe<ReadonlyMap<string, number>>(new Map()) },
);

/** What was asked in which thread, so that no tool answers it in the user's place. */
export const Asked = Context.Reference<Ref.Ref<ReadonlySet<string>>>(
  "t3/mcp/UserConfirmations/Asked",
  {
    defaultValue: () => Ref.makeUnsafe<ReadonlySet<string>>(new Set()),
  },
);
const askedKey = (threadId: ThreadId, question: string) => `${threadId}\n${question}`;

/** Whether `prompt`, which a thread waits on, is one of these. While unknown, it may be. */
export const isForUser = Effect.fn("UserConfirmations.isForUser")(function* (
  threadId: ThreadId,
  prompt: string | undefined,
) {
  const asked = yield* Ref.get(yield* Asked);
  return prompt === undefined
    ? [...asked].some((key) => key.startsWith(askedKey(threadId, "")))
    : asked.has(askedKey(threadId, prompt));
});

export const approveFromTerminal = Effect.fn("UserConfirmations.approveFromTerminal")(function* (
  id: string,
) {
  const now = yield* Clock.currentTimeMillis;
  yield* Ref.update(
    yield* Approved,
    (current) => new Map([...[...current].filter(([, until]) => until > now), [id, now + TTL_MS]]),
  );
});

/** Whether the user approved this in a terminal. It counts once. */
export const takeFromTerminal = Effect.fn("UserConfirmations.takeFromTerminal")(function* (
  id: string,
) {
  const now = yield* Clock.currentTimeMillis;
  return yield* Ref.modify(yield* Approved, (current) => {
    const left = new Map(current);
    left.delete(id);
    return [(current.get(id) ?? 0) > now, left] as const;
  });
});

/** `state` is anything else the answer depends on and the question does not say. */
export const makeConfirmation = (question: string, state: unknown = null): UserConfirmation => ({
  id: NodeCrypto.createHash("sha256")
    .update(JSON.stringify([question, state]))
    .digest("hex"),
  question,
});

const denied = (message: string) =>
  new OrchestratorMcpFailure({ code: "capability_denied", message });

const BY_HAND = "They can do it in T3 Code's Settings.";

/** Ends the call unless the user approved exactly this. `byHand` says where they can do it instead. */
export const ask = Effect.fn("UserConfirmations.ask")(function* (
  key: string,
  { id, question }: UserConfirmation,
  byHand = BY_HAND,
) {
  if (yield* takeFromTerminal(id)) return;
  const { thread } = yield* McpInvocationContext.McpInvocationContext;
  const sessions = Option.getOrUndefined(
    yield* Effect.serviceOption(McpClientInput.McpClientInput),
  )?.sessions;
  if (thread !== undefined) {
    yield* Ref.update(yield* Asked, (asked) =>
      new Set(asked).add(askedKey(thread.threadId, question)),
    );
  }
  // Any other client could answer for the user, so what it replies proves nothing.
  const answer =
    thread !== undefined &&
    sessions !== undefined &&
    (yield* sessions.areApprovalRequestsShown(thread.providerInstanceId))
      ? yield* McpClientInput.askApproval({ key, state: id, message: question })
      : "unavailable";
  if (answer === "accepted") return;
  return yield* denied(
    answer === "unavailable"
      ? `Nothing was changed. Only the user can confirm this, and T3 Code cannot ask them from here. ${byHand}`
      : // "asked" is never read: the question is this call's answer.
        "Nothing was changed: the user did not confirm it. Do not ask again unless they bring it up.",
  );
});

const changedSince = denied(
  "Nothing was changed: it is no longer what the user confirmed. Look again.",
);

/**
 * As `ask`, for a tool a linked machine can call. `approved` is what it says the user approved.
 * `again` plans anew after the user answered, which can be much later.
 */
export const require = Effect.fn("UserConfirmations.require")(function* <R = never>(
  key: string,
  confirmation: UserConfirmation | null,
  approved: string | undefined,
  again?: Effect.Effect<UserConfirmation | null, OrchestratorMcpFailure, R>,
  byHand?: string,
) {
  const { client } = yield* McpInvocationContext.McpInvocationContext;
  if (approved !== undefined && client?.linked !== true) {
    return yield* denied("`approved` is set by T3 Code itself. Leave it out.");
  }
  if (confirmation === null) return;
  if (client?.linked !== true) {
    yield* ask(key, confirmation, byHand);
    if (again !== undefined && (yield* again)?.id !== confirmation.id) return yield* changedSince;
    return;
  }
  if (approved === confirmation.id) return;
  if (approved !== undefined) return yield* changedSince;
  return yield* denied("Nothing was changed. The user has to confirm this first.");
});
