/** An agent in a thread, whose T3 Code can show the user a question. */
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as McpSchema from "effect/ai/McpSchema";

import * as McpClientInput from "./McpClientInput.ts";
import * as McpInvocationContext from "./McpInvocationContext.ts";

const instanceId = ProviderInstanceId.make("codex");
const threadId = ThreadId.make("thread");

export type Failure = { readonly message: string };

/** `Results` is what each tool answers. `services` are what its handlers need at each call. */
export const makeAgentWithUser = Effect.fn("test.makeAgentWithUser")(function* <
  Results extends Record<string, unknown>,
  R,
>(
  environmentId: EnvironmentId,
  toolkit: { readonly handle: unknown },
  services: Context.Context<R>,
) {
  const sessions = Context.get(
    yield* Layer.build(McpProviderSessions.layer),
    McpProviderSessions.McpProviderSessions,
  );
  yield* sessions.showsApprovalRequests(instanceId);
  const answers = { approve: true, whileAsked: Effect.void as Effect.Effect<void> };
  const asked: Array<string> = [];
  const call = <Tool extends keyof Results & string>(
    tool: Tool,
    args: Readonly<Record<string, unknown>> = {},
    client?: { readonly linked: boolean },
  ): Effect.Effect<Results[Tool], Failure> =>
    (
      toolkit.handle as (
        tool: string,
        args: unknown,
      ) => Effect.Effect<
        Stream.Stream<{ readonly isFailure: boolean; readonly result: unknown }, Failure>,
        Failure
      >
    )(tool, args).pipe(
      Effect.flatMap(Stream.runLast),
      Effect.map(Option.getOrThrow),
      Effect.flatMap(({ isFailure, result }) =>
        isFailure ? Effect.fail(result as Failure) : Effect.succeed(result),
      ),
      Effect.provideContext(services),
      Effect.provideService(McpInvocationContext.McpInvocationContext, {
        environmentId,
        capabilities: new Set(["orchestration"] as const),
        issuedAt: 0,
        requestNamespace: environmentId,
        thread: client
          ? undefined
          : { threadId, providerSessionId: "session", providerInstanceId: instanceId },
        client: client && { ...client, access: "full-access" },
      } as never),
      Effect.provideService(McpClientInput.McpClientInput, {
        request: Ref.makeUnsafe(undefined),
        sessions,
      } as never),
      Effect.provideService(McpSchema.McpRequestContext, {
        clientId: 1,
        protocolVersion: "2025-06-18",
        clientCapabilities: { elicitation: { form: {} } },
      } as never),
      Effect.provideService(McpSchema.McpServerClient, {
        getClient: Effect.succeed({
          elicit: ({ message }: { readonly message: string }) =>
            Effect.gen(function* () {
              asked.push(message);
              yield* answers.whileAsked;
              yield* sessions.answerApprovalRequests(threadId, message, answers.approve);
              return { action: answers.approve ? "accept" : "decline" };
            }),
        }),
      } as never),
    ) as never;
  return { call, asked, answers };
});
