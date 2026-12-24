import { type NotionThreadLink } from "@t3tools/contracts/notion";
import { type ThreadId } from "@t3tools/contracts/baseSchemas";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as Atom from "effect/reactivity/Atom";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./runtime.ts";
import type { EnvironmentRegistry } from "../connection/registry.ts";

export { notionPageContextRecord } from "@t3tools/source-control-definitions/integrationContextRecords";

export function createNotionEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return {
    connection: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:notion:connection",
      tag: WS_METHODS.notionSubscribeState,
    }),
    startLogin: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:notion:start-login",
      tag: WS_METHODS.notionStartLogin,
      concurrency: { mode: "singleFlight", key: ({ environmentId }) => environmentId },
    }),
    completeLogin: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:notion:complete-login",
      tag: WS_METHODS.notionCompleteLogin,
    }),
    cancelLogin: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:notion:cancel-login",
      tag: WS_METHODS.notionCancelLogin,
    }),
    disconnect: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:notion:disconnect",
      tag: WS_METHODS.notionDisconnect,
    }),
    pages: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:notion:pages",
      tag: WS_METHODS.notionSearchPages,
      staleTimeMs: 30_000,
    }),
    getPage: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:notion:get-page",
      tag: WS_METHODS.notionGetPage,
    }),
    // The same read for a link's hover card, so hovering it again is instant.
    page: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:notion:page",
      tag: WS_METHODS.notionGetPage,
      staleTimeMs: 5 * 60_000,
    }),
    // Every thread group's linked Notion page in the environment.
    threadLinks: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:notion:thread-links",
      tag: WS_METHODS.notionSubscribeThreadLinks,
    }),
    linkThread: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:notion:link-thread",
      tag: WS_METHODS.notionLinkThread,
    }),
    unlinkThread: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:notion:unlink-thread",
      tag: WS_METHODS.notionUnlinkThread,
    }),
  };
}
/** The Notion page linked to the thread's tab group, if any. */
export function notionLinkForThread(
  links: ReadonlyArray<NotionThreadLink> | null | undefined,
  threadId: ThreadId,
): NotionThreadLink | null {
  return links?.find((link) => link.threadIds.includes(threadId)) ?? null;
}
