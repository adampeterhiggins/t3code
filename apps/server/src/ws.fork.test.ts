import { assert, it } from "@effect/vitest";
import { MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2StoredEvent } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import {
  makeMessage,
  makeThread,
  messageUpdatedEvent,
  threadCreatedEvent,
} from "../testkit/PersistenceFixtures.ts";
import { historyCatchUpEventId } from "./historyTransfer/historyImportEvent.ts";
import { emptyProjection } from "./orchestration-v2/ProjectionStore.ts";
import * as ThreadManagement from "./orchestration-v2/ThreadManagementService.ts";
import * as OrchestrationEventStore from "./persistence/OrchestrationEventStore.ts";
import * as SqlitePersistence from "./persistence/Sqlite.ts";
import { subscribeOrchestrationV2Thread } from "./ws.ts";

it.effect("an open thread starts over when an import catches it up", () =>
  Effect.gen(function* () {
    const threadId = ThreadId.make("thread:caught-up");
    const at = DateTime.makeUnsafe("2026-03-01T10:00:00.000Z");
    const thread = makeThread(threadId, at);
    const live: ReadonlyArray<OrchestrationV2StoredEvent> = [
      {
        sequence: 2,
        commandId: null,
        event: threadCreatedEvent(historyCatchUpEventId(threadId, "1"), thread),
      },
      {
        sequence: 3,
        commandId: null,
        event: messageUpdatedEvent("next", makeMessage(threadId, MessageId.make("next"), at)),
      },
    ];
    let reads = 0;
    const services = Layer.succeed(ThreadManagement.ThreadManagementService, {
      ensureLegacyTranscript: () => Effect.void,
      getThreadSnapshot: () =>
        Effect.sync(() => ({
          snapshotSequence: ++reads,
          projection: emptyProjection({ payload: thread, occurredAt: at }),
        })),
      streamStoredEventsFrom: () => Stream.fromIterable(live),
    } as unknown as ThreadManagement.ThreadManagementService["Service"]);
    const items = yield* subscribeOrchestrationV2Thread({ threadId }).pipe(
      Effect.flatMap(Stream.runCollect),
      Effect.provide(services),
    );
    assert.deepEqual(
      Array.from(items, (item) => [
        item.kind,
        item.kind === "snapshot" ? item.snapshotSequence : undefined,
      ]),
      [
        ["snapshot", 1],
        ["snapshot", 2],
        ["event", undefined],
      ],
    );
  }).pipe(
    Effect.scoped,
    Effect.provide(
      OrchestrationEventStore.layer.pipe(Layer.provideMerge(SqlitePersistence.layerMemory)),
    ),
  ),
);
