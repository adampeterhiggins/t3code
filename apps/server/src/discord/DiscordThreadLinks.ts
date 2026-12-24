import {
  DiscordError,
  type DiscordLinkThreadInput,
  type DiscordThreadLink,
  type DiscordThreadLinks as DiscordThreadLinksList,
  type DiscordUnlinkThreadInput,
} from "@t3tools/contracts/discord";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as SqlClient from "effect/sql/SqlClient";

import { DiscordApi } from "./DiscordApi.ts";

interface LinkRow {
  readonly groupId: string;
  readonly guildId: string;
  readonly channelId: string;
  readonly messageId: string;
  readonly channelLabel: string;
  readonly authorName: string;
  readonly title: string;
  readonly url: string;
  readonly linkedAt: string;
  readonly threadId: string | null;
}

/** Folds the joined rows into one link per group; the group's own id is always a member. */
function groupLinkRows(rows: ReadonlyArray<LinkRow>): DiscordThreadLinksList {
  const links = new Map<string, DiscordThreadLink & { threadIds: ThreadId[] }>();
  for (const row of rows) {
    let link = links.get(row.groupId);
    if (link === undefined) {
      link = {
        groupId: ThreadId.make(row.groupId),
        threadIds: [ThreadId.make(row.groupId)],
        guildId: row.guildId,
        channelId: row.channelId,
        messageId: row.messageId,
        channelLabel: row.channelLabel,
        authorName: row.authorName,
        title: row.title,
        url: row.url,
        linkedAt: row.linkedAt,
      };
      links.set(row.groupId, link);
    }
    if (row.threadId !== null && !link.threadIds.includes(row.threadId as ThreadId)) {
      link.threadIds.push(ThreadId.make(row.threadId));
    }
  }
  return [...links.values()];
}

const storageError = (cause: unknown) =>
  new DiscordError({ reason: "api", detail: "Could not save the Discord thread link.", cause });

export class DiscordThreadLinks extends Context.Service<
  DiscordThreadLinks,
  {
    /** Every link in the environment, re-emitted whenever a link or tab group changes. */
    readonly links: Stream.Stream<DiscordThreadLinksList>;
    readonly link: (
      input: DiscordLinkThreadInput,
    ) => Effect.Effect<DiscordThreadLink, DiscordError>;
    readonly unlink: (input: DiscordUnlinkThreadInput) => Effect.Effect<void, DiscordError>;
    /** Re-reads group membership after a tab joins a group. */
    readonly forThread: (threadId: ThreadId) => Effect.Effect<DiscordThreadLink | undefined>;
    readonly refresh: Effect.Effect<void>;
  }
>()("t3/discord/DiscordThreadLinks") {}

/** @public */
export const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const api = yield* DiscordApi;

  const read = sql<LinkRow>`
    SELECT l.group_id AS "groupId", l.guild_id AS "guildId", l.channel_id AS "channelId",
      l.message_id AS "messageId", l.channel_label AS "channelLabel",
      l.author_name AS "authorName", l.title, l.url, l.linked_at AS "linkedAt",
      t.thread_id AS "threadId"
    FROM fork_discord_thread_links l
    LEFT JOIN fork_thread_tabs t ON t.group_id = l.group_id
    ORDER BY l.linked_at, t.position, t.created_at
  `.pipe(Effect.map(groupLinkRows));

  const state = yield* SubscriptionRef.make(yield* read.pipe(Effect.orDie));
  const refresh = read.pipe(
    Effect.flatMap((links) => SubscriptionRef.set(state, links)),
    Effect.catch((cause) => Effect.logWarning("Could not re-read Discord thread links", cause)),
  );

  const groupIdFor = (threadId: ThreadId) =>
    sql<{ readonly groupId: string }>`
      SELECT group_id AS "groupId" FROM fork_thread_tabs WHERE thread_id = ${threadId}
    `.pipe(Effect.map((rows) => rows[0]?.groupId ?? threadId));

  const link = Effect.fn("discord.link_thread")(function* (input: DiscordLinkThreadInput) {
    // Validates that the bot can read the message and copies what identifies it.
    const message = yield* api.getThread({
      guildId: input.guildId,
      channelId: input.channelId,
      messageId: input.messageId,
      url: input.url,
      scope: "message",
    });
    const groupId = yield* groupIdFor(input.threadId).pipe(Effect.mapError(storageError));
    const linkedAt = DateTime.formatIso(yield* DateTime.now);
    yield* sql`
      INSERT INTO fork_discord_thread_links
        (group_id, guild_id, channel_id, message_id, channel_label, author_name, title, url,
          linked_at)
      VALUES (${groupId}, ${message.guildId}, ${message.channelId}, ${message.messageId},
        ${message.channelLabel}, ${message.authorName}, ${message.title}, ${message.url},
        ${linkedAt})
      ON CONFLICT (group_id) DO UPDATE SET guild_id = excluded.guild_id,
        channel_id = excluded.channel_id, message_id = excluded.message_id,
        channel_label = excluded.channel_label, author_name = excluded.author_name,
        title = excluded.title, url = excluded.url, linked_at = excluded.linked_at
    `.pipe(Effect.mapError(storageError));
    yield* refresh;
    const links = yield* SubscriptionRef.get(state);
    const linked = links.find((entry) => entry.groupId === groupId);
    if (linked === undefined) return yield* storageError("The link was not saved");
    return linked;
  });

  const unlink = Effect.fn("discord.unlink_thread")(function* (input: DiscordUnlinkThreadInput) {
    const groupId = yield* groupIdFor(input.threadId).pipe(Effect.mapError(storageError));
    yield* sql`DELETE FROM fork_discord_thread_links WHERE group_id = ${groupId}`.pipe(
      Effect.mapError(storageError),
    );
    yield* refresh;
  });

  return DiscordThreadLinks.of({
    links: SubscriptionRef.changes(state),
    forThread: Effect.fn("DiscordThreadLinks.forThread")((threadId) =>
      SubscriptionRef.get(state).pipe(
        Effect.map((links) => links.find((entry) => entry.threadIds.includes(threadId))),
      ),
    ),
    link,
    unlink,
    refresh,
  });
});

export const layer = Layer.effect(DiscordThreadLinks, make);
