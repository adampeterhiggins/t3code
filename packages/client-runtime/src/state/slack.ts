import { type SlackThreadLink } from "@t3tools/contracts/slack";
import { type ThreadId } from "@t3tools/contracts/baseSchemas";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as Atom from "effect/reactivity/Atom";

import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./runtime.ts";
import type { EnvironmentRegistry } from "../connection/registry.ts";

export function createSlackEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return {
    // The environment's Slack connection, including an in-progress login.
    connection: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:slack:connection",
      tag: WS_METHODS.slackSubscribeState,
    }),
    startLogin: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:slack:start-login",
      tag: WS_METHODS.slackStartLogin,
      concurrency: { mode: "singleFlight", key: ({ environmentId }) => environmentId },
    }),
    completeLogin: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:slack:complete-login",
      tag: WS_METHODS.slackCompleteLogin,
    }),
    cancelLogin: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:slack:cancel-login",
      tag: WS_METHODS.slackCancelLogin,
    }),
    disconnect: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:slack:disconnect",
      tag: WS_METHODS.slackDisconnect,
    }),
    // Keyed by query text. Callers debounce typing: Slack search is rate-limited per minute.
    messages: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:slack:messages",
      tag: WS_METHODS.slackSearchMessages,
      staleTimeMs: 30_000,
    }),
    // What the picker offers before anything is typed. One search per read, so it is kept a while.
    suggestions: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:slack:suggestions",
      tag: WS_METHODS.slackSuggestions,
      staleTimeMs: 2 * 60_000,
    }),
    // Fetched once when a message is attached; the result is snapshotted into the message.
    getThread: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:slack:get-thread",
      tag: WS_METHODS.slackGetThread,
    }),
    // The same read for a link's hover card, so hovering it again is instant.
    thread: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:slack:thread",
      tag: WS_METHODS.slackGetThread,
      staleTimeMs: 5 * 60_000,
    }),
    // A canvas, list, file, or person, read once when its link is attached.
    getResource: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:slack:get-resource",
      tag: WS_METHODS.slackGetResource,
    }),
    // An image file link's bytes, read once when it is attached as an image.
    getFileImage: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:slack:get-file-image",
      tag: WS_METHODS.slackGetFileImage,
    }),
    // The same read for a link's hover card.
    resource: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:slack:resource",
      tag: WS_METHODS.slackGetResource,
      staleTimeMs: 5 * 60_000,
    }),
    // Keyed by link. The server keeps each preview, so one read per session is enough.
    linkPreview: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:slack:link-preview",
      tag: WS_METHODS.slackGetLinkPreview,
      staleTimeMs: Number.POSITIVE_INFINITY,
    }),
    // Every thread group's linked Slack thread in the environment.
    threadLinks: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:slack:thread-links",
      tag: WS_METHODS.slackSubscribeThreadLinks,
    }),
    linkThread: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:slack:link-thread",
      tag: WS_METHODS.slackLinkThread,
    }),
    unlinkThread: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:slack:unlink-thread",
      tag: WS_METHODS.slackUnlinkThread,
    }),
  };
}

/** The Slack thread linked to the thread's tab group, if any. */
export function slackLinkForThread(
  links: ReadonlyArray<SlackThreadLink> | null | undefined,
  threadId: ThreadId,
): SlackThreadLink | null {
  return links?.find((link) => link.threadIds.includes(threadId)) ?? null;
}
