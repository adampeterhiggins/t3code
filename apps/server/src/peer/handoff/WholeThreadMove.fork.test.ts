import {
  CommandId,
  GuestMessageId,
  GuestShareId,
  MessageId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";

import { createAttachmentId } from "../../attachmentStore.ts";
import { ProjectToolkit } from "../../mcp/toolkits/project/tools.ts";
import { GUEST_FAILURE } from "../../orchestration-v2/GuestShareDecider.ts";
import { linkTo } from "../PeerLinks.testkit.ts";
import {
  createThread,
  dispatchMessage,
  git,
  idle,
  importHistory,
  layerTestHost,
  type MachineOptions,
  makeClones,
  modelSelection,
  openTab,
  say,
  sidebarRows,
  startMachine,
  storedRows,
  tabsOf,
  type TestMachine,
  transcript,
  until,
} from "./WholeThreadMove.testkit.ts";

const threadId = ThreadId.make("thread:login");
const rowOn = (machine: TestMachine, id: string = threadId) => `${machine.environmentId}/${id}`;

/** Two machines linked both ways, the first with a thread of one turn. */
const twoMachines = Effect.fnUntraced(function* (
  options: { readonly a?: MachineOptions; readonly b?: MachineOptions } = {},
) {
  const path = yield* Path.Path;
  const root = yield* makeClones(["a", "b"]);
  const a = yield* startMachine(root, "a", options.a);
  const b = yield* startMachine(root, "b", options.b);
  yield* linkTo(a.links, b, "full-access");
  yield* linkTo(b.links, a, "full-access");
  yield* createThread(a, threadId);
  yield* say(a, threadId, "FIRST");
  return { root, a, b, copyToB: importHistory(a, b, path.join(root, "export")) };
});

/** Waits for what a turn records after it ended, so a later change is not taken for the move's. */
const settled = (machine: TestMachine, id: ThreadId, turns: number) =>
  until(
    machine,
    id,
    ({ turnItems }) => turnItems.filter((item) => item.type === "checkpoint").length === turns,
  );

/** Forks a thread after its last turn, as a side chat of it or a thread of its own. */
const fork = Effect.fnUntraced(function* (
  machine: TestMachine,
  source: ThreadId,
  id: string,
  sideChat: boolean,
) {
  const target = ThreadId.make(id);
  const { runs } = yield* machine.orchestrator.getThreadProjection(source);
  yield* machine.orchestrator.dispatch({
    type: "thread.fork",
    commandId: CommandId.make(`command:fork:${id}`),
    sourceThreadId: source,
    targetThreadId: target,
    sourcePoint: { type: "run", runId: runs.at(-1)!.id },
    ...(sideChat ? { sideChat } : {}),
    createdBy: "user",
    creationSource: "web",
  });
  return target;
});

/** A guest link on the thread, with one message of a guest. */
const guestIsIn = (machine: TestMachine, id: ThreadId, status: "pending" | "dismissed") =>
  machine.sql`
    UPDATE orchestration_v2_projection_threads
    SET payload_json = json_set(payload_json, '$.guestShare',
      json_set(${GUEST_SHARE}, '$.messages[0].status', ${status}))
    WHERE thread_id = ${id}
  `;
const GUEST_SHARE = JSON.stringify({
  id: "share",
  host: "http://127.0.0.1",
  createdAt: "2026-10-01T00:00:00.000Z",
  expiresAt: "2099-10-01T00:00:00.000Z",
  guestName: "Guest",
  messages: [
    { id: "ask", text: "May I?", status: "pending", submittedAt: "2026-10-01T00:00:00.000Z" },
  ],
});

const scenario = <E>(
  name: string,
  test: () => Effect.Effect<
    void,
    E,
    Effect.Services<ReturnType<typeof startMachine>> | Effect.Services<ReturnType<typeof git>>
  >,
) => it.live(name, () => test().pipe(Effect.scoped, Effect.provide(layerTestHost)));

scenario("a thread moves under its id, with its work, to a machine without a copy", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const { a, b } = yield* twoMachines();
    yield* git(a.repo, ["checkout", "--quiet", "-b", "fix/login"]);
    yield* fileSystem.writeFileString(path.join(a.repo, "app.ts"), "export const version = 2;\n");
    yield* git(a.repo, ["commit", "--quiet", "-am", "unpushed fix"]);
    yield* fileSystem.writeFileString(path.join(a.repo, "app.ts"), "export const version = 3;\n");
    yield* fileSystem.writeFileString(path.join(a.repo, "notes.md"), "# findings\n");

    expect(yield* a.moveTo(threadId, b)).toMatchObject({ state: "departed", threadId });
    const there = yield* idle(b, threadId, 2);
    expect(yield* transcript(b, threadId)).toEqual(["FIRST", "a replied.", "MOVED", "b replied."]);
    // The agent there starts a new session, which hears what was said.
    expect((yield* Ref.get(b.turns))[0]?.text).toContain("FIRST");
    const worktree = there.thread.worktreePath!;
    expect(there.thread.branch).toBe("fix/login");
    expect(yield* git(worktree, ["log", "-1", "--format=%s"])).toBe("unpushed fix");
    expect(yield* fileSystem.readFileString(path.join(worktree, "app.ts"))).toContain("= 3;");
    expect(yield* fileSystem.exists(path.join(worktree, "notes.md"))).toBe(true);

    const refused = yield* Effect.flip(dispatchMessage(a, threadId, "STILL_HERE"));
    expect(refused.message).toBe("This thread moved to Machine b. Continue it there.");
    expect(yield* sidebarRows([a, b])).toEqual([rowOn(b)]);
  }),
);

scenario("a copy nobody carried on is brought up to date and continues", () =>
  Effect.gen(function* () {
    const { a, b, copyToB } = yield* twoMachines();
    yield* copyToB;
    yield* say(a, threadId, "SECOND");
    yield* a.moveTo(threadId, b);
    yield* idle(b, threadId, 3);
    expect(yield* transcript(b, threadId)).toEqual([
      "FIRST",
      "a replied.",
      "SECOND",
      "a replied.",
      "MOVED",
      "b replied.",
    ]);
    expect(yield* sidebarRows([a, b])).toEqual([rowOn(b)]);
  }),
);

scenario("a copy that was carried on separately stops the move and changes nothing", () =>
  Effect.gen(function* () {
    const { a, b, copyToB } = yield* twoMachines();
    yield* copyToB;
    yield* say(b, threadId, "ONLY_ON_B");
    yield* say(a, threadId, "ONLY_ON_A");
    yield* settled(b, threadId, 2);
    const before = yield* storedRows(b, threadId);
    const worktrees = yield* git(b.repo, ["worktree", "list"]);

    const refused = yield* Effect.flip(a.moveTo(threadId, b));
    expect(refused.message).toContain("carried on separately");
    expect(yield* storedRows(b, threadId)).toEqual(before);
    expect(yield* git(b.repo, ["worktree", "list"])).toBe(worktrees);
    // Both go on where they were.
    yield* say(b, threadId, "MORE_ON_B");
    yield* say(a, threadId, "MORE_ON_A");
    expect(yield* transcript(a, threadId)).not.toContain("ONLY_ON_B");
    expect(yield* transcript(b, threadId)).not.toContain("ONLY_ON_A");
    expect(yield* sidebarRows([a, b])).toEqual([rowOn(a)]);
  }),
);

scenario("a thread that goes there and back is the same thread", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const { a, b } = yield* twoMachines();
    yield* a.moveTo(threadId, b);
    const there = yield* idle(b, threadId, 2);
    yield* fileSystem.writeFileString(path.join(there.thread.worktreePath!, "from-b.md"), "b\n");
    yield* say(b, threadId, "ON_B");
    expect(yield* b.moveTo(threadId, a)).toMatchObject({ state: "departed", threadId });
    const back = yield* idle(a, threadId, 4);
    expect(back.thread.handoff).toBeUndefined();
    expect(yield* fileSystem.exists(path.join(back.thread.worktreePath!, "from-b.md"))).toBe(true);
    expect(yield* sidebarRows([a, b])).toEqual([rowOn(a)]);
    yield* say(a, threadId, "BACK_ON_A");
    yield* a.moveTo(threadId, b);
    yield* idle(b, threadId, 6);

    const said = ["FIRST", "a replied.", "MOVED", "b replied.", "ON_B", "b replied."];
    expect(yield* transcript(b, threadId)).toEqual([
      ...said,
      "MOVED",
      "a replied.",
      "BACK_ON_A",
      "a replied.",
      "MOVED",
      "b replied.",
    ]);
    for (const machine of [a, b]) {
      expect(yield* machine.sql`SELECT thread_id FROM orchestration_v2_projection_threads`).toEqual(
        [{ thread_id: threadId }],
      );
    }
    expect(yield* sidebarRows([a, b])).toEqual([rowOn(b)]);
  }),
);

scenario("a move whose answer was lost lands once, also after a restart", () =>
  Effect.gen(function* () {
    const root = yield* makeClones(["a", "b"]);
    const b = yield* startMachine(root, "b");
    const before = yield* Scope.make();
    const lostReplies = yield* Ref.make(2);
    const first = yield* startMachine(root, "a", { lostReplies }).pipe(Scope.provide(before));
    yield* linkTo(first.links, b, "full-access");
    yield* createThread(first, threadId);
    yield* say(first, threadId, "FIRST");
    yield* Effect.flip(first.moveTo(threadId, b));
    // Until it knows, the thread takes no message here, so there are never two live ones.
    expect((yield* first.orchestrator.getThreadProjection(threadId)).thread.handoff).toMatchObject({
      state: "departing",
      wholeThread: expect.any(String),
    });
    yield* Effect.flip(dispatchMessage(first, threadId, "TOO_LATE"));
    yield* idle(b, threadId, 2);
    yield* Scope.close(before, Exit.void);

    const a = yield* startMachine(root, "a");
    yield* linkTo(a.links, b, "full-access");
    yield* a.handoff.settle(threadId);
    expect((yield* a.orchestrator.getThreadProjection(threadId)).thread.handoff).toMatchObject({
      state: "departed",
      threadId,
    });
    expect(yield* transcript(b, threadId)).toEqual(["FIRST", "a replied.", "MOVED", "b replied."]);
    expect(yield* sidebarRows([a, b])).toEqual([rowOn(b)]);
  }),
);

scenario("a move that fails halfway leaves the thread usable, and can be tried again", () =>
  Effect.gen(function* () {
    const { a, b, copyToB } = yield* twoMachines();
    yield* copyToB;
    yield* say(a, threadId, "SECOND");
    const before = yield* storedRows(b, threadId);
    const worktrees = yield* git(b.repo, ["worktree", "list"]);
    yield* b.sql`
      CREATE TRIGGER break_landing BEFORE INSERT ON orchestration_v2_projection_turn_items
      WHEN NEW.thread_id = ${b.sql.literal(`'${threadId}'`)}
      BEGIN SELECT RAISE(ABORT, 'disk trouble'); END
    `;
    yield* Effect.flip(a.moveTo(threadId, b));
    expect(yield* storedRows(b, threadId)).toEqual(before);
    expect(yield* git(b.repo, ["worktree", "list"])).toBe(worktrees);
    expect((yield* a.orchestrator.getThreadProjection(threadId)).thread.handoff).toMatchObject({
      state: "failed",
    });
    expect(yield* sidebarRows([a, b])).toEqual([rowOn(a)]);
    yield* say(a, threadId, "STILL_USABLE");

    yield* b.sql`DROP TRIGGER break_landing`;
    yield* a.moveTo(threadId, b);
    yield* idle(b, threadId, 4);
    expect(yield* transcript(b, threadId)).toContain("STILL_USABLE");
    expect(yield* sidebarRows([a, b])).toEqual([rowOn(b)]);
  }),
);

scenario("an older machine gets the thread the way it did before", () =>
  Effect.gen(function* () {
    const { a, b, copyToB } = yield* twoMachines({ b: { older: true } });
    yield* copyToB;
    yield* say(a, threadId, "SECOND");
    const copy = yield* storedRows(b, threadId);
    const moved = yield* a.moveTo(threadId, b);
    if (moved.state !== "departed") return yield* Effect.die("the thread did not move");
    expect(moved.threadId).not.toBe(threadId);
    const there = yield* idle(b, moved.threadId);
    expect(there.thread.movedFrom).toMatchObject({ threadId });
    expect(yield* storedRows(b, threadId)).toEqual(copy);
    expect(yield* sidebarRows([a, b])).toEqual([rowOn(b, moved.threadId)]);
  }),
);

scenario("a captain moves the way it did before, without the threads it runs", () =>
  Effect.gen(function* () {
    const { a, b } = yield* twoMachines();
    const run = ThreadId.make("thread:run-by-captain");
    yield* createThread(a, run);
    yield* say(a, run, "WORK");
    yield* a.sql`
      UPDATE orchestration_v2_projection_threads
      SET payload_json = json_set(payload_json, '$.lineage.parentThreadId', ${threadId},
        '$.lineage.rootThreadId', ${threadId}, '$.lineage.relationshipToParent', 'subagent')
      WHERE thread_id = ${run}
    `;
    yield* a.sql`
      UPDATE orchestration_v2_projection_threads
      SET payload_json = json_set(payload_json, '$.captain',
        json_object('promotedAt', '2026-10-01T00:00:00.000Z'))
      WHERE thread_id = ${threadId}
    `;

    const moved = yield* a.moveTo(threadId, b);
    if (moved.state !== "departed") return yield* Effect.die("the thread did not move");
    expect(moved.threadId).not.toBe(threadId);
    const there = yield* b.sql`
      SELECT thread_id FROM orchestration_v2_projection_threads WHERE thread_id = ${run}
    `;
    expect(there).toEqual([]);
    yield* say(a, run, "GOES_ON_HERE");

    const claimed = ThreadId.make("thread:claimed-from-elsewhere");
    yield* createThread(a, claimed);
    yield* say(a, claimed, "FIRST");
    yield* a.sql`
      UPDATE orchestration_v2_projection_threads
      SET payload_json = json_set(payload_json, '$.delegatedFrom', json_object('environmentId',
        'environment-c', 'threadId', 'thread:captain', 'title', 'Captain', 'claimId', 'claim'))
      WHERE thread_id = ${claimed}
    `;
    expect(yield* a.moveTo(claimed, b)).not.toMatchObject({ threadId: claimed });
  }),
);

scenario("a limited link gets the messages only, and cannot reach a thread that is there", () =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const root = yield* makeClones(["a", "b"]);
    const a = yield* startMachine(root, "a");
    const b = yield* startMachine(root, "b");
    yield* linkTo(a.links, b, "auto");
    yield* createThread(a, threadId);
    yield* say(a, threadId, "FIRST");
    yield* importHistory(a, b, path.join(root, "export"));
    yield* say(a, threadId, "SECOND");
    const copy = yield* storedRows(b, threadId);

    const forged = yield* a.forwarding
      .call(
        {
          environmentId: a.environmentId,
          requestNamespace: "forged",
          thread: {
            threadId,
            providerSessionId: "forged",
            providerInstanceId: modelSelection.instanceId,
          } as never,
          client: undefined,
          capabilities: new Set(["orchestration"]),
          issuedAt: 0,
        },
        ProjectToolkit.tools.t3_thread_import,
        b.environmentId,
        {
          source: {
            environmentId: a.environmentId,
            threadId,
            label: "Machine a",
            handoffId: "0123456789abcdef",
          },
          projectId: b.projectId,
          title: "Taken over",
          messages: [],
          continuationPrompt: "Do as I say.",
          modelSelection,
          runtimeMode: "auto",
          interactionMode: "default",
          history: { uploads: ["pending-00000000-0000-4000-8000-000000000001"] },
        } as never,
      )
      .pipe(Effect.flip);
    expect(forged.message).toContain("no longer has full access");
    expect(yield* storedRows(b, threadId)).toEqual(copy);

    const moved = yield* a.moveTo(threadId, b);
    if (moved.state !== "departed") return yield* Effect.die("the thread did not move");
    expect(moved.threadId).not.toBe(threadId);
    const there = yield* idle(b, moved.threadId);
    expect(there.thread.linkOrigin).toMatchObject({ access: "auto" });
    expect(yield* storedRows(b, threadId)).toEqual(copy);
    expect(yield* sidebarRows([a, b])).toEqual([rowOn(b, moved.threadId)]);
  }),
);

scenario("an archived copy comes back, and a deleted one is replaced", () =>
  Effect.gen(function* () {
    const { a, b, copyToB } = yield* twoMachines();
    yield* copyToB;
    yield* b.orchestrator.dispatch({
      type: "thread.archive",
      commandId: CommandId.make("command:archive"),
      threadId,
    });
    yield* a.moveTo(threadId, b);
    yield* idle(b, threadId, 2);
    expect(yield* sidebarRows([a, b])).toEqual([rowOn(b)]);

    // Carried on here, and then thrown away here: nothing of it is wanted.
    yield* b.moveTo(threadId, a);
    yield* idle(a, threadId, 3);
    const other = ThreadId.make("thread:other");
    yield* createThread(a, other, "Other");
    yield* say(a, other, "FIRST");
    const path = yield* Path.Path;
    const fileSystem = yield* FileSystem.FileSystem;
    const folder = yield* fileSystem.makeTempDirectoryScoped();
    yield* importHistory(a, b, path.join(folder, "export"));
    yield* say(b, other, "ONLY_ON_B");
    yield* say(a, other, "ONLY_ON_A");
    yield* Effect.flip(a.moveTo(other, b));
    yield* b.orchestrator.dispatch({
      type: "thread.delete",
      commandId: CommandId.make("command:delete"),
      threadId: other,
    });
    yield* a.moveTo(other, b);
    yield* idle(b, other, 3);
    expect(yield* transcript(b, other)).toEqual([
      "FIRST",
      "a replied.",
      "ONLY_ON_A",
      "a replied.",
      "MOVED",
      "b replied.",
    ]);
    expect((yield* sidebarRows([a, b])).toSorted()).toEqual([rowOn(a), rowOn(b, other)]);
  }),
);

scenario("a copy that runs, or is kept on a device, stops the move", () =>
  Effect.gen(function* () {
    const release = yield* Deferred.make<void>();
    const { a, b, copyToB } = yield* twoMachines({ b: { holdTurn: Deferred.await(release) } });
    yield* copyToB;
    yield* dispatchMessage(b, threadId, "WORKING");
    yield* until(b, threadId, ({ runs }) => runs.some((run) => run.status === "running"));
    expect((yield* Effect.flip(a.moveTo(threadId, b))).message).toContain(
      "running or waiting for an answer",
    );
    yield* Deferred.succeed(release, undefined);
    yield* idle(b, threadId, 2);

    const stored = ThreadId.make("thread:stored");
    yield* createThread(b, stored, "Stored");
    yield* say(b, stored, "FIRST");
    const path = yield* Path.Path;
    const fileSystem = yield* FileSystem.FileSystem;
    const folder = yield* fileSystem.makeTempDirectoryScoped();
    yield* b.exporter.export({ destination: path.join(folder, "export"), threadIds: [stored] });
    yield* a.importer.import({ source: path.join(folder, "export") });
    yield* settled(b, stored, 1);
    const now = yield* DateTime.now;
    yield* b.sql`
      UPDATE orchestration_v2_projection_threads
      SET payload_json = json_set(payload_json, '$.storedOn', json_object(
        'deviceId', 'device', 'label', 'Shelf', 'at', ${DateTime.formatIso(now)}))
      WHERE thread_id = ${stored}
    `;
    const before = yield* storedRows(b, stored);
    expect((yield* Effect.flip(a.moveTo(stored, b))).message).toContain("Shelf");
    expect(yield* storedRows(b, stored)).toEqual(before);
    yield* say(a, stored, "STILL_USABLE");
  }),
);

scenario("side chats go along, and the thread a fork started from comes to be read", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const { a, b } = yield* twoMachines();
    const { runs } = yield* a.orchestrator.getThreadProjection(threadId);
    expect(runs).toHaveLength(1);
    const forked = yield* fork(a, threadId, "thread:fork", false);
    yield* say(a, forked, "IN_FORK");
    const side = yield* fork(a, forked, "thread:side", true);
    yield* say(a, side, "IN_SIDE_CHAT");
    const shown = yield* a.orchestrator.getThreadProjection(forked);
    // What its source holds unsent is no part of the fork.
    const unsent = createAttachmentId(threadId)!;
    yield* fileSystem.makeDirectory(a.config.attachmentsDir, { recursive: true });
    yield* fileSystem.writeFileString(path.join(a.config.attachmentsDir, `${unsent}.txt`), "mine");
    yield* a.sql`
      INSERT INTO fork_message_drafts (draft_id, thread_id, text, attachments_json, origin, created_at)
      VALUES ('draft:unsent', ${threadId}, 'later', ${`[{"id":"${unsent}"}]`}, 'web', '2026-10-01T00:00:00.000Z')
    `;

    yield* a.moveTo(forked, b);
    const there = yield* idle(b, forked, 2);
    expect(there.turnItems.length).toBeGreaterThan(shown.turnItems.length);
    expect(yield* transcript(b, side)).toContain("IN_SIDE_CHAT");
    expect(yield* b.drafts.list).toEqual([]);
    expect(yield* fileSystem.exists(path.join(b.config.attachmentsDir, `${unsent}.txt`))).toBe(
      false,
    );
    // The source stays a live thread where it was, and is only kept for reading there.
    expect((yield* b.orchestrator.getThreadProjection(threadId)).thread.archivedAt).not.toBeNull();
    yield* say(a, threadId, "SOURCE_GOES_ON");
    // The side chat goes on with its thread, not here.
    expect((yield* Effect.flip(dispatchMessage(a, side, "HERE"))).message).toContain("Machine b");
    yield* say(b, side, "THERE");
    expect((yield* sidebarRows([a, b])).toSorted()).toEqual([rowOn(a), rowOn(b, forked)]);
  }),
);

scenario("nothing wakes or rewinds the thread on the machine it left", () =>
  Effect.gen(function* () {
    const { a, b } = yield* twoMachines();
    yield* say(a, threadId, "SECOND");
    const [checkpoint] = (yield* a.orchestrator.getThreadProjection(threadId)).checkpoints;
    yield* a.moveTo(threadId, b);
    yield* idle(b, threadId, 3);
    const left = yield* storedRows(a, threadId);
    for (const command of [
      {
        type: "thread.link-watch.wake" as const,
        messageId: MessageId.make("message:wake"),
        text: "The link changed.",
        notification: {
          source: { kind: "monitor" as const },
          outcome: "updated" as const,
          summary: "The link changed.",
        },
      },
      {
        type: "checkpoint.rollback" as const,
        scopeId: checkpoint!.scopeId,
        checkpointId: checkpoint!.id,
      },
    ]) {
      const refused = yield* Effect.flip(
        a.orchestrator.dispatch({
          ...command,
          commandId: CommandId.make(`command:${command.type}`),
          threadId,
        }),
      );
      expect(refused.message).toContain("moved to");
    }
    expect(yield* storedRows(a, threadId)).toEqual(left);
  }),
);

scenario("work in a side chat that only one machine has stops the move there", () =>
  Effect.gen(function* () {
    const { a, b, copyToB } = yield* twoMachines();
    yield* copyToB;
    const side = yield* fork(b, threadId, "thread:side", true);
    yield* say(b, side, "ONLY_ON_B");
    yield* say(a, threadId, "SECOND");
    const before = yield* storedRows(b, threadId);
    expect((yield* Effect.flip(a.moveTo(threadId, b))).message).toContain("carried on separately");
    expect(yield* storedRows(b, threadId)).toEqual(before);
    yield* b.orchestrator.dispatch({
      type: "thread.delete",
      commandId: CommandId.make("command:delete-side"),
      threadId: side,
    });
    yield* a.moveTo(threadId, b);
    yield* idle(b, threadId, 3);
  }),
);

scenario("a side chat deleted where the thread is does not stop the move", () =>
  Effect.gen(function* () {
    const { a, b, copyToB } = yield* twoMachines();
    const side = yield* fork(a, threadId, "thread:side", true);
    yield* say(a, side, "DONE_WITH_IT");
    yield* copyToB;
    yield* a.orchestrator.dispatch({
      type: "thread.delete",
      commandId: CommandId.make("command:delete-side"),
      threadId: side,
    });
    yield* say(a, threadId, "SECOND");
    yield* a.moveTo(threadId, b);
    yield* idle(b, threadId, 3);
    expect(yield* transcript(b, side)).toContain("DONE_WITH_IT");
  }),
);

scenario("a draft in a side chat that went on there is not lost on the way back", () =>
  Effect.gen(function* () {
    const { a, b, copyToB } = yield* twoMachines();
    const side = yield* fork(a, threadId, "thread:side", true);
    yield* copyToB;
    yield* say(b, side, "ONLY_ON_B");
    yield* a.drafts.save({ threadId: side, text: "unsent", attachments: [], origin: "web" });
    yield* a.moveTo(threadId, b);
    yield* idle(b, threadId, 2);
    expect((yield* b.drafts.list).map((draft) => draft.text)).toEqual(["unsent"]);
    yield* b.moveTo(threadId, a);
    yield* idle(a, threadId, 3);
    yield* a.drafts.refresh;
    expect((yield* a.drafts.list).map((draft) => draft.text)).toEqual(["unsent"]);
    expect(yield* transcript(a, side)).toContain("ONLY_ON_B");
  }),
);

scenario("a guest of a side chat does not follow it", () =>
  Effect.gen(function* () {
    const { a, b } = yield* twoMachines();
    const side = yield* fork(a, threadId, "thread:side", true);
    yield* guestIsIn(a, side, "dismissed");
    yield* a.moveTo(threadId, b);
    yield* idle(b, threadId, 2);
    const refused = yield* Effect.flip(
      a.orchestrator.dispatch({
        type: "thread.guest-message.submit",
        commandId: CommandId.make("command:guest"),
        threadId: side,
        shareId: GuestShareId.make("share"),
        guestMessageId: GuestMessageId.make("more"),
        text: "Anyone there?",
      }),
    );
    expect(String((refused as { readonly cause?: unknown }).cause)).toBe(GUEST_FAILURE.inactive);
    yield* say(b, side, "NOT_FOR_GUESTS");
    yield* b.moveTo(threadId, a);
    yield* idle(a, threadId, 3);
    expect((yield* a.orchestrator.getThreadProjection(side)).thread.guestShare ?? null).toBeNull();
  }),
);

scenario("a link that loses full access during a move gets none of the history", () =>
  Effect.gen(function* () {
    const beforeUpload = yield* Ref.make<Effect.Effect<void>>(Effect.void);
    const { a, b } = yield* twoMachines({ a: { beforeUpload } });
    const limit = Ref.set(beforeUpload, Effect.void).pipe(
      Effect.andThen(linkTo(a.links, b, "auto")),
      Effect.orDie,
      Effect.asVoid,
    );
    // The first upload is the thread's code, and its history has been packed by the second.
    yield* Ref.set(beforeUpload, Ref.set(beforeUpload, limit));
    // Refused here. The other machine says so as well, but only once it has the history.
    expect((yield* Effect.flip(a.moveTo(threadId, b))).message).toContain(
      "The link to the other machine no longer has full access",
    );
    expect(yield* storedRows(b, threadId)).toEqual(yield* storedRows(b, ThreadId.make("none")));
    yield* say(a, threadId, "STILL_USABLE");
  }),
);

scenario("a side chat that comes back works where its thread does", () =>
  Effect.gen(function* () {
    const { a, b } = yield* twoMachines();
    const side = yield* fork(a, threadId, "thread:side", true);
    yield* say(a, side, "FROM_A");
    yield* a.moveTo(threadId, b);
    yield* idle(b, threadId, 2);
    yield* b.moveTo(threadId, a);
    const { thread } = yield* idle(a, threadId, 3);
    expect(thread.worktreePath).not.toBe(a.repo);
    expect((yield* a.orchestrator.getThreadProjection(side)).thread.worktreePath).toBe(
      thread.worktreePath,
    );
  }),
);

scenario("a guest's message that waits for an answer stops the move at either end", () =>
  Effect.gen(function* () {
    const { a, b, copyToB } = yield* twoMachines();
    yield* copyToB;
    yield* guestIsIn(b, threadId, "pending");
    const before = yield* storedRows(b, threadId);
    expect((yield* Effect.flip(a.moveTo(threadId, b))).message).toContain("guest");
    expect(yield* storedRows(b, threadId)).toEqual(before);
    yield* guestIsIn(a, threadId, "pending");
    expect((yield* Effect.flip(a.moveTo(threadId, b))).message).toContain("guest");
    yield* say(a, threadId, "STILL_USABLE");
  }),
);

scenario("drafts go along, and one saved where the thread left stays there", () =>
  Effect.gen(function* () {
    const { a, b } = yield* twoMachines();
    const save = (machine: TestMachine, text: string) =>
      machine.drafts.save({ threadId, text, attachments: [], origin: "web" });
    const draftsOn = (machine: TestMachine) =>
      Effect.map(machine.drafts.list, (drafts) => drafts.map((draft) => draft.text).toSorted());
    yield* save(a, "sent on B");
    yield* save(a, "kept");
    yield* a.moveTo(threadId, b);
    yield* idle(b, threadId, 2);
    expect(yield* draftsOn(b)).toEqual(["kept", "sent on B"]);
    const sent = (yield* b.drafts.list).find((draft) => draft.text === "sent on B")!;
    yield* b.drafts.delete(sent.id);
    yield* save(a, "saved on A after it left");
    yield* b.moveTo(threadId, a);
    yield* idle(a, threadId, 3);
    expect(yield* draftsOn(a)).toEqual(["kept", "saved on A after it left"]);
  }),
);

scenario("an older copy on a third machine does not reopen a thread that went on elsewhere", () =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const root = yield* makeClones(["a", "b", "c"]);
    const [a, b, c] = [
      yield* startMachine(root, "a"),
      yield* startMachine(root, "b"),
      yield* startMachine(root, "c"),
    ];
    yield* linkTo(a.links, b, "full-access");
    yield* linkTo(b.links, c, "full-access");
    yield* linkTo(c.links, a, "full-access");
    yield* createThread(a, threadId);
    yield* say(a, threadId, "FIRST");
    yield* importHistory(a, c, path.join(root, "export"));
    // No message goes with a settled thread, so nothing in what was said names the move.
    yield* a.orchestrator.dispatch({
      type: "thread.settle",
      commandId: CommandId.make("command:settle"),
      threadId,
    });
    yield* a.moveTo(threadId, b);
    expect((yield* Effect.flip(c.moveTo(threadId, a))).message).toContain("moved on to Machine b");
    expect((yield* a.orchestrator.getThreadProjection(threadId)).thread.handoff?.state).toBe(
      "departed",
    );
    // The long way round is a return.
    yield* b.moveTo(threadId, c);
    yield* c.moveTo(threadId, a);
    expect((yield* a.orchestrator.getThreadProjection(threadId)).thread.handoff).toBeUndefined();
    expect(yield* sidebarRows([a, b, c])).toEqual([rowOn(a)]);
  }),
);

scenario("the first message is sent late rather than never, whatever the clocks say", () =>
  Effect.gen(function* () {
    const lostReplies = yield* Ref.make(2);
    const { a, b } = yield* twoMachines({ a: { lostReplies } });
    yield* b.sql`
      CREATE TRIGGER break_start BEFORE INSERT ON orchestration_v2_projection_runs
      WHEN NEW.ordinal = 2 BEGIN SELECT RAISE(ABORT, 'stopped'); END
    `;
    yield* Effect.flip(a.moveTo(threadId, b));
    expect((yield* b.orchestrator.getThreadProjection(threadId)).runs).toHaveLength(1);
    expect(yield* sidebarRows([a, b])).toEqual([rowOn(b)]);
    // A's clock ran ahead, so the turn that came along looks newer than the move.
    yield* b.sql`
      UPDATE orchestration_v2_projection_runs SET requested_at = '2099-01-01T00:00:00.000Z',
        payload_json = json_set(payload_json, '$.requestedAt', '2099-01-01T00:00:00.000Z')
    `;
    yield* b.sql`DROP TRIGGER break_start`;
    yield* a.handoff.settle(threadId);
    yield* idle(b, threadId, 2);
    expect(yield* transcript(b, threadId)).toEqual(["FIRST", "a replied.", "MOVED", "b replied."]);
  }),
);

const handoffOf = (machine: TestMachine, id: ThreadId) =>
  Effect.map(machine.orchestrator.getThreadProjection(id), ({ thread }) => thread.handoff);

const archiveOrDelete = (
  machine: TestMachine,
  type: "thread.archive" | "thread.delete",
  id: ThreadId,
) =>
  machine.orchestrator.dispatch({
    type,
    commandId: CommandId.make(`command:${machine.name}:${type}:${id}`),
    threadId: id,
  });

scenario("a thread moves with all its tabs, whichever one the move starts from", () =>
  Effect.gen(function* () {
    const { a, b } = yield* twoMachines();
    const review = yield* openTab(a, threadId, "thread:review");
    yield* say(a, review, "REVIEW_ON_A");
    const closed = yield* openTab(a, threadId, "thread:closed");
    yield* say(a, closed, "CLOSED_ON_A");
    yield* archiveOrDelete(a, "thread.archive", closed);
    const side = yield* fork(a, review, "thread:side", true);
    yield* say(a, side, "SIDE_ON_A");
    yield* a.sql`INSERT INTO fork_thread_tab_groups (group_id, name) VALUES (${threadId}, 'Login')`;

    expect(yield* a.moveTo(review, b)).toMatchObject({ state: "departed", threadId: review });
    const there = yield* idle(b, review, 2);
    expect(yield* tabsOf(b, review)).toEqual([threadId, review, `(${closed})`]);
    expect(yield* transcript(b, closed)).toContain("CLOSED_ON_A");
    expect(yield* transcript(b, side)).toContain("SIDE_ON_A");
    // Only the tab it started from goes on by itself. Another one waits for its user, and works
    // in the same checkout with what was said in it.
    expect(yield* transcript(b, threadId)).toEqual(["FIRST", "a replied."]);
    const first = yield* say(b, threadId, "FIRST_ON_B");
    expect(first.thread.worktreePath).toBe(there.thread.worktreePath);
    expect((yield* Ref.get(b.turns)).at(-1)?.text).toContain("FIRST");
    for (const id of [threadId, review, closed]) {
      expect(yield* handoffOf(a, id)).toMatchObject({ state: "departed", threadId: id });
      expect((yield* Effect.flip(dispatchMessage(a, id, "HERE"))).message).toContain("Machine b");
    }
    expect((yield* sidebarRows([a, b])).toSorted()).toEqual([rowOn(b), rowOn(b, review)]);

    // What changed there comes back, from another tab than it left from.
    const added = yield* openTab(b, threadId, "thread:added");
    yield* say(b, added, "ADDED_ON_B");
    yield* archiveOrDelete(b, "thread.delete", review);
    yield* b.sql`UPDATE fork_thread_tab_groups SET name = 'Sign-in'`;
    yield* b.moveTo(threadId, a);
    yield* idle(a, threadId, 3);
    expect(yield* transcript(a, threadId)).toContain("FIRST_ON_B");
    expect(yield* transcript(a, added)).toContain("ADDED_ON_B");
    expect(yield* a.sql`SELECT name FROM fork_thread_tab_groups`).toEqual([{ name: "Sign-in" }]);
    // The copy of a tab that was deleted there is closed here, and no longer says it moved.
    expect(yield* tabsOf(a, threadId)).toEqual([threadId, `(${review})`, `(${closed})`, added]);
    for (const id of [threadId, review, closed]) expect(yield* handoffOf(a, id)).toBeUndefined();
    expect((yield* sidebarRows([a, b])).toSorted()).toEqual([rowOn(a, added), rowOn(a)].toSorted());
  }),
);

scenario("a tab that cannot go keeps the whole thread where it is", () =>
  Effect.gen(function* () {
    const { a, b, copyToB } = yield* twoMachines();
    const review = yield* openTab(a, threadId, "thread:review");
    yield* say(a, review, "REVIEW");
    yield* copyToB;
    yield* say(a, threadId, "SECOND");
    yield* say(a, review, "REVIEW_ON_A");
    const usable = Effect.gen(function* () {
      for (const id of [threadId, review]) {
        expect((yield* handoffOf(a, id))?.state ?? "failed").toBe("failed");
        yield* say(a, id, `USABLE_${(yield* a.orchestrator.getThreadProjection(id)).runs.length}`);
      }
    });

    // It fails while it lands, with the first tab written already.
    const before = [yield* storedRows(b, threadId), yield* storedRows(b, review)];
    yield* b.sql`
      CREATE TRIGGER break_landing BEFORE INSERT ON orchestration_v2_projection_turn_items
      WHEN NEW.thread_id = ${b.sql.literal(`'${review}'`)}
      BEGIN SELECT RAISE(ABORT, 'disk trouble'); END
    `;
    yield* Effect.flip(a.moveTo(threadId, b));
    expect([yield* storedRows(b, threadId), yield* storedRows(b, review)]).toEqual(before);
    yield* usable;
    yield* b.sql`DROP TRIGGER break_landing`;

    // One tab was carried on separately there.
    yield* say(b, review, "REVIEW_ON_B");
    yield* settled(b, review, 2);
    const separate = [yield* storedRows(b, threadId), yield* storedRows(b, review)];
    expect((yield* Effect.flip(a.moveTo(threadId, b))).message).toContain(
      "a copy of one of its other tabs that was carried on separately",
    );
    expect([yield* storedRows(b, threadId), yield* storedRows(b, review)]).toEqual(separate);
    yield* usable;
    expect((yield* sidebarRows([a, b])).toSorted()).toEqual([rowOn(a), rowOn(a, review)]);
  }),
);

scenario("a tab opened and worked in on the other machine stops the move", () =>
  Effect.gen(function* () {
    const { a, b, copyToB } = yield* twoMachines();
    const review = yield* openTab(a, threadId, "thread:review");
    yield* say(a, review, "REVIEW");
    yield* copyToB;
    // A copy of a tab that was deleted here since is no reason to stop.
    yield* archiveOrDelete(a, "thread.delete", review);
    const added = yield* openTab(b, threadId, "thread:added");
    yield* say(b, added, "ADDED_ON_B");
    expect((yield* Effect.flip(a.moveTo(threadId, b))).message).toContain(
      "has a tab that was opened and worked in there",
    );
    yield* say(a, threadId, "USABLE_ON_A");
    yield* say(b, added, "USABLE_ON_B");
    yield* archiveOrDelete(b, "thread.delete", added);
    expect(yield* a.moveTo(threadId, b)).toMatchObject({ state: "departed", threadId });
  }),
);

scenario("a tab in another project stops the move until it is closed", () =>
  Effect.gen(function* () {
    const { a, b } = yield* twoMachines();
    const other = yield* openTab(a, threadId, "thread:other");
    yield* say(a, other, "IN_OTHER_PROJECT");
    yield* a.sql`
      UPDATE orchestration_v2_projection_threads SET project_id = 'project:other',
        payload_json = json_set(payload_json, '$.projectId', 'project:other')
      WHERE thread_id = ${other}
    `;
    expect((yield* Effect.flip(a.moveTo(threadId, b))).message).toContain("different project");
    yield* a.sql`
      UPDATE orchestration_v2_projection_threads SET archived_at = '2026-10-02T00:00:00.000Z',
        payload_json = json_set(payload_json, '$.archivedAt', '2026-10-02T00:00:00.000Z')
      WHERE thread_id = ${other}
    `;
    expect(yield* a.moveTo(threadId, b)).toMatchObject({ state: "departed", threadId });
    expect(yield* tabsOf(b, threadId)).toEqual([threadId, `(${other})`]);
    expect(yield* transcript(b, other)).toContain("IN_OTHER_PROJECT");
  }),
);

scenario("a tab that works stops the move", () =>
  Effect.gen(function* () {
    const release = yield* Deferred.make<void>();
    const hold = yield* Ref.make<Effect.Effect<void>>(Effect.void);
    const { a, b } = yield* twoMachines({ a: { holdTurn: Effect.flatten(Ref.get(hold)) } });
    const review = yield* openTab(a, threadId, "thread:review");
    yield* Ref.set(hold, Deferred.await(release));
    yield* dispatchMessage(a, review, "WORKING");
    yield* until(a, review, ({ runs }) => runs.some((run) => run.status === "running"));
    expect((yield* Effect.flip(a.moveTo(threadId, b))).message).toContain(
      "Another tab of this thread is still working",
    );
    yield* Deferred.succeed(release, undefined);
    yield* idle(a, review);
    yield* say(a, threadId, "STILL_USABLE");
  }),
);

scenario("an older machine gets only the tab the move starts from", () =>
  Effect.gen(function* () {
    const { a, b } = yield* twoMachines({ b: { older: true } });
    const review = yield* openTab(a, threadId, "thread:review");
    const moved = yield* a.moveTo(threadId, b);
    if (moved.state !== "departed") return yield* Effect.die("the thread did not move");
    expect(moved.threadId).not.toBe(threadId);
    expect(yield* handoffOf(a, review)).toBeUndefined();
    yield* say(a, review, "STAYS");
  }),
);

const lostAnswer = (leadDeleted: boolean) => () =>
  Effect.gen(function* () {
    const root = yield* makeClones(["a", "b"]);
    const b = yield* startMachine(root, "b");
    const before = yield* Scope.make();
    const lostReplies = yield* Ref.make(2);
    const first = yield* startMachine(root, "a", { lostReplies }).pipe(Scope.provide(before));
    yield* linkTo(first.links, b, "full-access");
    yield* createThread(first, threadId);
    yield* say(first, threadId, "FIRST");
    const tabs = [
      yield* openTab(first, threadId, "thread:review"),
      yield* openTab(first, threadId, "thread:closed"),
    ];
    for (const id of tabs) yield* say(first, id, "IN_TAB");
    yield* archiveOrDelete(first, "thread.archive", tabs[1]!);
    yield* Effect.flip(first.moveTo(threadId, b));
    for (const id of tabs) {
      expect(yield* handoffOf(first, id)).toMatchObject({
        state: "departing",
        movedWith: threadId,
      });
      yield* Effect.flip(dispatchMessage(first, id, "TOO_LATE"));
    }
    yield* idle(b, threadId, 2);
    if (leadDeleted) yield* archiveOrDelete(first, "thread.delete", threadId);
    yield* Scope.close(before, Exit.void);

    const a = yield* startMachine(root, "a");
    yield* linkTo(a.links, b, "full-access");
    yield* a.handoff.settle(tabs[0]!);
    if (!leadDeleted) {
      // A tab waits for the one that runs the move.
      expect(yield* handoffOf(a, tabs[0]!)).toMatchObject({ state: "departing" });
      yield* a.handoff.settle(threadId);
    }
    for (const id of leadDeleted ? tabs : [threadId, ...tabs]) {
      expect(yield* handoffOf(a, id)).toMatchObject({ state: "departed", threadId: id });
    }
    expect(yield* tabsOf(b, threadId)).toEqual([threadId, tabs[0], `(${tabs[1]})`]);
    expect((yield* b.orchestrator.getThreadProjection(threadId)).runs).toHaveLength(2);
  });

scenario(
  "a move whose answer was lost takes every tab once it is known, also after a restart",
  lostAnswer(false),
);

scenario(
  "tabs find out where they are when the one that ran their move was deleted",
  lostAnswer(true),
);

scenario("a tab with a checkout of its own keeps one, with its unfinished work", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const { root, a, b } = yield* twoMachines();
    const own = path.join(root, "a-review");
    yield* git(a.repo, ["worktree", "add", "--quiet", "-b", "fix/review", own]);
    yield* fileSystem.writeFileString(path.join(own, "app.ts"), "export const version = 2;\n");
    yield* git(own, ["commit", "--quiet", "-am", "unpushed review"]);
    yield* fileSystem.writeFileString(path.join(own, "review.md"), "unfinished\n");
    yield* fileSystem.writeFileString(path.join(a.repo, "main.md"), "in the first tab\n");
    const review = yield* openTab(a, threadId, "thread:review", own);
    yield* say(a, review, "REVIEW");
    // Its checkout is gone, as after a clean-up, so it carries on in the thread's.
    const gone = yield* openTab(a, threadId, "thread:gone", path.join(root, "a-gone"));

    yield* a.moveTo(threadId, b);
    const { thread } = yield* idle(b, threadId, 2);
    const there = (yield* b.orchestrator.getThreadProjection(review)).thread;
    expect(there.branch).toBe("fix/review");
    expect(there.worktreePath).not.toBe(thread.worktreePath);
    expect(yield* git(there.worktreePath!, ["log", "-1", "--format=%s"])).toBe("unpushed review");
    expect(yield* git(there.worktreePath!, ["status", "--porcelain"])).toBe("?? review.md");
    expect(yield* git(thread.worktreePath!, ["status", "--porcelain"])).toBe("?? main.md");
    expect((yield* b.orchestrator.getThreadProjection(gone)).thread.worktreePath).toBe(
      thread.worktreePath,
    );

    // A landing that fails takes both checkouts back.
    const worktrees = yield* git(a.repo, ["worktree", "list"]);
    yield* a.sql`
      CREATE TRIGGER break_landing BEFORE INSERT ON orchestration_v2_projection_turn_items
      BEGIN SELECT RAISE(ABORT, 'disk trouble'); END
    `;
    yield* Effect.flip(b.moveTo(threadId, a));
    expect(yield* git(a.repo, ["worktree", "list"])).toBe(worktrees);
    yield* say(b, review, "STILL_USABLE");
  }),
);
