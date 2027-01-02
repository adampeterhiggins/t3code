import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Effect from "effect/Effect";

import * as ServerEnvironment from "../../../environment/ServerEnvironment.ts";
import * as ThreadBackups from "../../../threadBackups/ThreadBackups.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { dispatchFailure, newCommandId, readThread, unavailable } from "../../threadAccess.ts";
import * as UserConfirmations from "../../UserConfirmations.ts";
import { ConfirmedThreadDeleteToolkit, ThreadDeleteToolkit } from "./tools.ts";

/** The same command the app sends, so running work and children end the same way. */
const deleteThread = Effect.fn("threadDelete.deleteThread")(function* (threadId: ThreadId) {
  const { threads, projection } = yield* readThread(threadId);
  return yield* threads
    .dispatch({
      type: "thread.delete",
      commandId: yield* newCommandId(),
      threadId: projection.thread.id,
    })
    .pipe(Effect.mapError(dispatchFailure));
});

export const ThreadDeleteToolkitHandlersLive = McpToolAccess.toLayer(ThreadDeleteToolkit, {
  t3_thread_delete: McpToolAccess.writesThreads(
    (input) => [input.threadId],
    (input) =>
      Effect.gen(function* () {
        const { client } = yield* McpInvocationContext.McpInvocationContext;
        // Only an agent access token acts as the user.
        if (client === undefined) {
          return yield* new OrchestratorMcpFailure({
            code: "capability_denied",
            message: "Only an agent access token can delete threads here.",
          });
        }
        const { sequence } = yield* deleteThread(input.threadId);
        return { sequence };
      }),
  ),
});

const KEY = "thread-delete";
const BY_HAND = "They can delete the thread in T3 Code, from its menu.";

/** On one line, so a title cannot pass for another part of the question. */
const quoted = (title: string) => {
  const line = title.replace(/[\s\p{Cc}]+/gu, " ").trim();
  return `“${line.length > 80 ? `${line.slice(0, 79)}…` : line}”`;
};
const counted = (count: number, one: string) => `${count} ${count === 1 ? one : `${one}s`}`;
const listed = (names: ReadonlyArray<string>) =>
  names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

const isWorking = (shell: OrchestrationV2ThreadShell) =>
  shell.activeRunId !== null ||
  shell.pendingRuntimeRequest !== null ||
  (shell.pendingBackgroundTasks?.length ?? 0) > 0;

const copyLines = Effect.fn("threadDelete.copyLines")(function* (
  thread: OrchestrationV2ThreadShell,
  machine: string,
) {
  const backups = yield* ThreadBackups.ThreadBackups;
  const moved = thread.handoff?.state === "departed" ? [thread.handoff.label] : [];
  const lost = "Unless another machine still has it, it is gone for good.";
  return yield* backups.copies(thread.id).pipe(
    Effect.map(({ device, backup, keepDeletedDays, machines }) => {
      const others = [...new Set([...moved, ...machines])];
      const lines = [];
      if (backup === null && others.length === 0) {
        lines.push(
          `WARNING: no other copy of it was found. ${lost}${device === null ? ` Thread backups are off on ${machine}.` : ""}`,
        );
      }
      if (backup !== null) {
        lines.push(
          `${thread.storedOn == null ? `${device} has a backup of it from ${backup.savedAt.slice(0, 10)}.` : `It lives on ${device}, and goes from there too.`} It can be restored for ${counted(keepDeletedDays, "day")}.`,
        );
        if (!backup.isComplete) lines.push("That backup does not have its latest messages.");
      }
      if (others.length > 0) lines.push(`Its copy on ${listed(others)} stays.`);
      return lines;
    }),
    Effect.catch(({ detail }) =>
      Effect.succeed([
        `WARNING: T3 Code could not check for a backup of it. ${detail} ${moved.length > 0 ? `Its copy on ${listed(moved)} stays.` : "Unless there is one, or another machine still has the thread, it is gone for good."}`,
      ]),
    ),
  );
});

/** What the user is asked, and refused again once anything it rests on changed. */
const planDeletion = Effect.fn("threadDelete.planDeletion")(function* (threadId: ThreadId) {
  const { threads, projection } = yield* readThread(threadId);
  const { id } = projection.thread;
  const environment = yield* ServerEnvironment.ServerEnvironment;
  const { label: machine } = yield* environment.getDescriptor;
  const nestedIds = yield* threads.getNestedThreadIds(id).pipe(Effect.mapError(unavailable));
  const shells = (yield* Effect.forEach([id, ...nestedIds], threads.getThreadShell).pipe(
    Effect.mapError(unavailable),
  )).filter((shell) => shell !== null);
  const [thread, ...nested] = shells;
  if (thread === undefined) return yield* unavailable();
  const sideChats = nested.filter(({ lineage }) => lineage.sideChat === true).length;
  const subagents = nested.length - sideChats;
  const working = nested.filter(isWorking).length;
  const question = [
    `Delete the thread ${quoted(thread.title)} on ${machine}?`,
    ...(yield* copyLines(thread, machine)),
    ...(isWorking(thread) ? ["It is still working, and that stops."] : []),
    ...(nested.length === 0
      ? []
      : [
          `${listed([
            ...(subagents === 0 ? [] : [counted(subagents, "subagent")]),
            ...(sideChats === 0 ? [] : [counted(sideChats, "side chat")]),
          ])} ${nested.length === 1 ? "goes" : "go"} with it${working === 0 ? "" : `, ${working} still working`}.`,
        ]),
  ].join("\n");
  return UserConfirmations.makeConfirmation(
    question,
    shells.map(({ id: shellId, latestRunId }) => [shellId, latestRunId]),
  );
});

export const layerConfirmed = McpToolAccess.toLayer(ConfirmedThreadDeleteToolkit, {
  t3_thread_delete: McpToolAccess.beforeForwarding(
    McpToolAccess.writesEnvironment(({ threadId, approved }, check) =>
      Effect.gen(function* () {
        const { client } = yield* McpInvocationContext.McpInvocationContext;
        const confirmation = yield* planDeletion(threadId);
        if (client?.linked === true && approved === undefined) {
          return { deleted: false, confirmation };
        }
        const again = planDeletion(threadId);
        yield* UserConfirmations.require(KEY, confirmation, approved, again, BY_HAND);
        yield* check;
        const { sequence } = yield* deleteThread(threadId);
        return { deleted: true, sequence };
      }),
    ),
    (params, ask) =>
      Effect.gen(function* () {
        const { confirmation } = yield* ask(params);
        if (confirmation === undefined) return yield* unavailable();
        yield* UserConfirmations.ask(KEY, confirmation, BY_HAND);
        return { approved: confirmation.id };
      }),
  ),
});
