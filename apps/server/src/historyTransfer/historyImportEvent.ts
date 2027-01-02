import { EventId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import { type OrchestrationV2DomainEvent } from "@t3tools/contracts/orchestrationV2";

const EVENT_PREFIX = "history-import:";

/** The id of the one event that makes an imported thread appear. */
export const historyImportEventId = (threadId: ThreadId) =>
  EventId.make(`${EVENT_PREFIX}${threadId}:created`);

/** The id of an event that files a thread already here as its source has it. */
export const historyFilingEventId = (threadId: string, unique: string) =>
  EventId.make(`${EVENT_PREFIX}${threadId}:filed:${unique}`);

/** The id of the event that adds a thread to the machine it moved to. */
export const historyMoveEventId = (threadId: ThreadId, handoffId: string) =>
  EventId.make(`${EVENT_PREFIX}${threadId}:moved:${handoffId}`);

const CAUGHT_UP = ":caught-up:";

/** The id of the event that shows what an import added to a thread already here. */
export const historyCatchUpEventId = (threadId: ThreadId, unique: string) =>
  EventId.make(`${EVENT_PREFIX}${threadId}${CAUGHT_UP}${unique}`);

/** The thread's messages and steps changed without events of their own, so a reader starts over. */
export const isHistoryCatchUpEvent = (event: Pick<OrchestrationV2DomainEvent, "id">) =>
  event.id.startsWith(EVENT_PREFIX) && event.id.includes(CAUGHT_UP);

/** A thread that arrives with its work already done, so nothing should react to it as new. */
export const isHistoryImportEvent = (event: Pick<OrchestrationV2DomainEvent, "id">) =>
  event.id.startsWith(EVENT_PREFIX);
