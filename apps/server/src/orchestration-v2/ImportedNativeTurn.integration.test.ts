import { assert, it } from "@effect/vitest";
import { CommandId, MessageId, ProjectId, ThreadId } from "@t3tools/contracts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { makeController } from "@t3tools/shared/Quiescence";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";

import {
  CLAUDE_DEFAULT_INSTANCE_ID,
  CLAUDE_PROVIDER,
  ClaudeProviderCapabilitiesV2,
} from "./Adapters/ClaudeAdapterV2.ts";
import * as EffectWorker from "./EffectWorker.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as Calls from "../../testkit/story/Calls.ts";
import * as StubAdapter from "../../testkit/story/StubAdapter.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";

it.effect.each([true, false])(
  "starts the first T3 turn with native history matching the import marker (%s)",
  (marked) =>
    Effect.gen(function* () {
      const name = "imported-native-first-turn";
      const threadId = ThreadId.make(`thread:${name}`);
      const nativeId = "imported-claude-session";
      const modelSelection = { instanceId: CLAUDE_DEFAULT_INSTANCE_ID, model: "claude-sonnet-4-6" };
      const started = yield* Ref.make<ReadonlyArray<ProviderAdapter.ProviderAdapterV2TurnInput>>(
        [],
      );
      const baseAdapter = StubAdapter.make({
        key: CLAUDE_DEFAULT_INSTANCE_ID,
        config: { driver: CLAUDE_PROVIDER, capabilities: ClaudeProviderCapabilitiesV2 },
        calls: Calls.make(makeController().tracker),
        turns: new Map(),
      });
      const registry = ProviderAdapterRegistry.layerSingle({
        ...baseAdapter,
        openSession: (input) =>
          baseAdapter.openSession(input).pipe(
            Effect.map((session) => ({
              ...session,
              startTurn: (turn) => Ref.update(started, (previous) => [...previous, turn]),
            })),
          ),
      });

      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
        yield* orchestrator.dispatch({
          type: "thread.create",
          commandId: CommandId.make(`command:${name}:create`),
          threadId,
          projectId: ProjectId.make(`project:${name}`),
          title: "Imported native conversation",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          createdBy: "user",
          creationSource: "web",
          importedNativeThread: {
            ref: { driver: CLAUDE_PROVIDER, nativeId, strength: "strong" },
            ...(marked ? { metadata: { importedNativeId: nativeId } } : {}),
          },
        });
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make(`command:${name}:submit`),
          threadId,
          messageId: MessageId.make(`message:${name}:continue`),
          text: "Continue",
          attachments: [],
          dispatchMode: { type: "start_immediately" },
          createdBy: "user",
          creationSource: "web",
        });
        yield* worker.drain();
      }).pipe(
        Effect.provide(
          ProviderReplayHarness.layerWithRegistry({ name }, registry, {
            runEffectWorker: false,
            settings: ProviderReplayHarness.enabledInstanceSettings({
              driver: CLAUDE_PROVIDER,
              modelSelection,
            }),
          }),
        ),
      );

      const turns = yield* Ref.get(started);
      assert.lengthOf(turns, 1);
      assert.equal(turns[0]?.providerThread.nativeThreadRef?.nativeId, nativeId);
      assert.equal(turns[0]?.providerTurnOrdinal, 1);
      assert.equal(turns[0]?.nativeThreadHasTurns, marked);
    }),
);
