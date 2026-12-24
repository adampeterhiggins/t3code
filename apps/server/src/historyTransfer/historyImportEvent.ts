import { EventId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import { type OrchestrationV2DomainEvent } from "@t3tools/contracts/orchestrationV2";

const EVENT_PREFIX = "history-import:";

/** The id of the one event that makes an imported thread appear. */
export const historyImportEventId = (threadId: ThreadId) =>
  EventId.make(`${EVENT_PREFIX}${threadId}:created`);

/** The id of an event that files a thread already here as its source has it. */
export const historyFilingEventId = (threadId: string, unique: string) =>
  EventId.make(`${EVENT_PREFIX}${threadId}:filed:${unique}`);

/** A thread that arrives with its work already done, so nothing should react to it as new. */
export const isHistoryImportEvent = (event: Pick<OrchestrationV2DomainEvent, "id">) =>
  event.id.startsWith(EVENT_PREFIX);
