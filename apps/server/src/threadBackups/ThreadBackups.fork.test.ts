import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import {
  carryOn,
  machine as historyMachine,
  seedProject,
  seedThread,
} from "../historyTransfer/HistoryMachine.testkit.ts";
import * as HistoryTransfer from "../historyTransfer/HistoryTransfer.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import { descriptorOf } from "../peer/PeerLinks.testkit.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as StorageDevices from "../storageDevices/StorageDevices.ts";
import { layerSshTo, makeNetwork } from "../storageDevices/StorageDevices.testkit.ts";
import { makeBackupStore } from "./BackupStore.ts";
import * as ThreadBackups from "./ThreadBackups.ts";
import { JobPatience } from "./transferMonitor.ts";

const nas = {
  label: "nas",
  host: "nas.local",
  port: null,
  username: "someone",
  folder: "it's shared",
  password: Redacted.make("hunter2"),
};
const LATER = "2026-03-02T11:00:00.000Z";
const LATEST = "2026-03-03T11:00:00.000Z";

/** Machines that share one storage device, each with real threads in a real database. */
const makeFleet = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-backups-" });
  const home = `${root}/nas`;
  yield* fs.makeDirectory(home);
  const network = makeNetwork();

  const machine = Effect.fn("test.machine")(function* (name: string) {
    const descriptor = descriptorOf(`environment-${name}`, name);
    const context = yield* Layer.build(
      ThreadBackups.layer.pipe(
        Layer.provideMerge(HistoryTransfer.layer),
        Layer.provideMerge(
          Layer.mergeAll(
            StorageDevices.layer.pipe(Layer.provide(layerSshTo(home, "hunter2", network))),
            ServerSecretStore.layer,
            Layer.succeed(ServerEnvironment.ServerEnvironment, {
              getEnvironmentId: Effect.succeed(descriptor.environmentId),
              getDescriptor: Effect.succeed(descriptor),
            } as never),
          ),
        ),
        Layer.provideMerge(historyMachine(`${root}/${name}`)),
        Layer.fresh,
      ),
    );
    const run = Effect.provide(context);
    const backups = Context.get(context, ThreadBackups.ThreadBackups);
    const transfers = Context.get(context, HistoryTransfer.HistoryTransfer);
    const devices = Context.get(context, StorageDevices.StorageDevices);
    // Built again under the same name, it is that machine after a restart.
    const device = (yield* devices.list)[0] ?? (yield* devices.add(nas));

    /** The job that was started last, once it is over. */
    const done = <S extends { readonly job: { readonly status: string } | null }>(
      changes: Stream.Stream<S>,
    ) =>
      changes.pipe(
        Stream.filter(({ job }) => job !== null && job.status !== "running"),
        Stream.runHead,
        Effect.map((found) => Option.getOrThrow(found).job as NonNullable<S["job"]>),
      );
    const jobDone = done(backups.changes);
    const importDone = done(transfers.changes);
    return {
      environmentId: descriptor.environmentId,
      device,
      backups,
      run,
      jobDone,
      backUp: (input: Parameters<typeof backups.start>[0] = {}) =>
        backups.start(input).pipe(Effect.andThen(jobDone)),
      restore: (input: Parameters<typeof backups.restore>[0]) =>
        backups.restore(input).pipe(Effect.andThen(importDone)),
      importDone,
      /** The restore that was started last, each time it had something to say. */
      importJobs: transfers.changes.pipe(
        Stream.map(({ job }) => job),
        Stream.filter((job) => job !== null),
        Stream.takeUntil(({ status }) => status !== "running"),
      ),
      thread: (id: string) =>
        Context.get(context, ProjectionStore.ProjectionStoreV2)
          .getThreadProjection(ThreadId.make(id))
          .pipe(Effect.map(({ thread }) => thread)),
      count: (table: string, id: string) =>
        Context.get(context, SqlClient.SqlClient)
          .unsafe<{ readonly n: number }>(
            `SELECT COUNT(*) AS n FROM ${table} WHERE thread_id = ?`,
            [id],
          )
          .pipe(Effect.map((rows) => rows[0]!.n)),
      edit: (id: string, field: string, value: unknown) =>
        Context.get(context, SqlClient.SqlClient).unsafe(
          `UPDATE orchestration_v2_projection_threads SET payload_json = json_set(payload_json, ?, json(?)) WHERE thread_id = ?`,
          [`$.${field}`, JSON.stringify(value), id],
        ),
      threadIds: Context.get(context, SqlClient.SqlClient)
        .unsafe<{ readonly id: string }>(
          `SELECT thread_id AS id FROM orchestration_v2_projection_threads WHERE deleted_at IS NULL ORDER BY thread_id`,
        )
        .pipe(Effect.map((rows) => rows.map(({ id }) => id))),
    };
  });
  const stored = (name: string) =>
    `${home}/it's shared/thread-backups/machines/environment-${name}`;
  return { root, home, machine, stored, network };
});

const MESSAGES = "orchestration_v2_projection_messages";
const ITEMS = "orchestration_v2_projection_turn_items";
const services = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);

/** One machine with two threads backed up, and the code that opens them. */
const backedUp = Effect.gen(function* () {
  const fleet = yield* makeFleet;
  const old = yield* fleet.machine("old");
  yield* old.run(
    Effect.gen(function* () {
      yield* seedProject("widgets", `${fleet.root}/widgets`);
      yield* seedThread("one");
      yield* seedThread("two");
    }),
  );
  const { newRecoveryCode } = yield* old.backups.setUp({ deviceId: old.device.id });
  expect(yield* old.backUp()).toMatchObject({ status: "completed", threadsDone: 2, error: null });
  return { ...fleet, old, code: newRecoveryCode! };
});

describe("thread backups", () => {
  it.live("restores everything on a new machine with only the device and the code", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { old, code, home, machine } = yield* backedUp;
      expect(yield* old.backups.recoveryCode).toBe(code);
      const files = yield* fs.readDirectory(home, { recursive: true });
      for (const name of files) expect(name).not.toMatch(/one|two|widgets/);

      const fresh = yield* machine("fresh");
      const asked = yield* fresh.backups.setUp({ deviceId: fresh.device.id }).pipe(Effect.flip);
      expect(asked.reason).toBe("needs-code");
      const other = code.startsWith("A") ? code.replace("A", "B") : `A${code.slice(1)}`;
      const wrong = yield* fresh.backups
        .setUp({ deviceId: fresh.device.id, recoveryCode: Redacted.make(other) })
        .pipe(Effect.flip);
      expect(wrong.reason).toBe("wrong-code");
      expect((yield* fresh.backups.status).state).toBe("off");

      const typed = Redacted.make(code.toLowerCase().replaceAll("-", " "));
      expect(
        yield* fresh.backups.setUp({ deviceId: fresh.device.id, recoveryCode: typed }),
      ).toEqual({ newRecoveryCode: null });
      const library = yield* fresh.backups.library({});
      expect(library.machines).toMatchObject([{ label: "old", threads: 2, own: false }]);
      expect(library.threads.map(({ here }) => here)).toEqual(["absent", "absent"]);
      const from = { environmentId: library.machines[0]!.environmentId };
      expect(yield* fresh.backups.previewRestore(from)).toMatchObject({
        source: "nas",
        newThreads: 2,
        existingThreads: 0,
        projects: [{ title: "widgets", match: "create", newThreads: 2 }],
      });
      expect(yield* fresh.restore({ ...from, mode: "merge" })).toMatchObject({
        status: "completed",
        threadsDone: 2,
        attachmentsCopied: 2,
        failedThreadCount: 0,
      });
      expect(yield* fresh.threadIds).toEqual(["one", "two"]);
      expect(yield* fresh.count(ITEMS, "one")).toBe(1);
      expect((yield* fresh.backups.library({})).threads.map(({ here }) => here)).toEqual([
        "same",
        "same",
      ]);
      // Asked again, there is nothing left to do.
      expect(yield* fresh.restore({ ...from, mode: "merge" })).toMatchObject({
        threadsTotal: 0,
        existingThreads: 2,
      });
    }).pipe(Effect.provide(services)),
  );

  it.live("keeps one copy for two machines, and catches the other up on what one did", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { old, code, machine, stored } = yield* backedUp;
      const other = yield* machine("other");
      yield* other.backups.setUp({ deviceId: other.device.id, recoveryCode: Redacted.make(code) });
      yield* other.restore({ mode: "merge" });
      yield* other.backUp();
      // The same threads, so nothing of them was sent again.
      expect(yield* fs.exists(`${stored("other")}/manifest`)).toBe(true);
      expect(yield* fs.exists(`${stored("other")}/objects`)).toBe(false);

      yield* other.run(carryOn("one", LATER));
      yield* old.run(carryOn("two", LATER, "here"));
      yield* other.run(carryOn("two", LATEST));
      yield* Effect.all([other.backUp(), old.backUp()], { concurrency: 2 });
      yield* old.backUp();
      expect((yield* old.backups.status).behindThreads).toBe(2);
      yield* old.backups.catchUp();
      expect(yield* old.importDone).toMatchObject({
        status: "completed",
        caughtUpThreads: 1,
        behindThreadCount: 1,
        behindThreads: [{ threadId: "two" }],
      });
      expect(yield* old.count(MESSAGES, "one")).toBe(2);
      expect(yield* old.count(MESSAGES, "two")).toBe(2);
    }).pipe(Effect.provide(services)),
  );

  it.live("leaves threads carried on in both places out of what is behind", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { root, old, code, machine } = yield* backedUp;
      yield* old.run(seedThread("three"));
      yield* old.backUp();
      const other = yield* machine("other");
      yield* other.backups.setUp({ deviceId: other.device.id, recoveryCode: Redacted.make(code) });
      yield* other.restore({ mode: "merge" });
      for (const { run } of [old, other]) {
        yield* run(
          Effect.flatMap(ServerSettings.ServerSettingsService, (settings) =>
            settings.updateSettings({ threadBackups: { catchUp: true } }),
          ),
        );
      }
      const behind = Effect.map(old.backups.status, ({ behindThreads }) => behindThreads);
      /** The daily backup, this many days from now, and the catch-up it started, if any. */
      const daily = Effect.fn("test.daily")(function* (
        { backups, importDone }: typeof old,
        days: number,
      ) {
        const before = yield* backups.transfer;
        const clock = yield* Clock.Clock;
        const ahead = days * 86_400_000;
        yield* backups.runDue.pipe(
          Effect.provideService(
            Clock.Clock,
            Object.assign(Object.create(clock) as Clock.Clock, {
              currentTimeMillisUnsafe: () => clock.currentTimeMillisUnsafe() + ahead,
              currentTimeMillis: Effect.map(clock.currentTimeMillis, (now) => now + ahead),
            }),
          ),
        );
        const started = yield* backups.transfer;
        return started === null || started.id === before?.id ? null : yield* importDone;
      });

      // Each of them went on in both places. The other machine imported "two", so it knows that by
      // itself. "one" started on the old one, where only an import can tell.
      yield* other.run(carryOn("two", "2100-01-01T00:00:00.000Z", "here"));
      yield* old.run(carryOn("two", "2100-01-02T00:00:00.000Z"));
      yield* old.run(carryOn("one", "2100-01-01T00:00:00.000Z", "here"));
      yield* other.run(carryOn("one", "2100-01-02T00:00:00.000Z"));
      yield* old.backUp();
      expect(yield* daily(other, 2)).toBeNull();
      expect((yield* other.backups.status).behindThreads).toBe(0);
      expect(yield* daily(old, 2)).toMatchObject({ caughtUpThreads: 0, behindThreadCount: 1 });
      expect(yield* behind).toBe(0);
      yield* old.backUp();
      expect(yield* behind).toBe(0);
      expect(yield* old.backups.behind()).toMatchObject({ updated: 0, leftAlone: 1 });
      expect(yield* daily(old, 4)).toBeNull();

      // One that is only behind still counts, and is caught up.
      yield* other.run(carryOn("three", "2100-01-04T00:00:00.000Z"));
      yield* other.backUp();
      yield* old.backUp();
      expect(yield* behind).toBe(1);
      expect(yield* daily(old, 6)).toMatchObject({ caughtUpThreads: 1, behindThreadCount: 1 });
      expect(yield* old.count(MESSAGES, "three")).toBe(2);
      expect(yield* behind).toBe(0);

      // The other copy changed, so it may now be one to catch up with.
      yield* other.run(
        Effect.flatMap(SqlClient.SqlClient, (sql) =>
          Effect.forEach([MESSAGES, "orchestration_v2_projection_threads"], (table) =>
            sql.unsafe(`UPDATE ${table} SET updated_at = ? WHERE thread_id = 'one'`, [
              "2100-01-05T00:00:00.000Z",
            ]),
          ),
        ),
      );
      yield* other.backUp();
      yield* old.backUp();
      expect(yield* behind).toBe(1);

      // What an earlier T3 Code remembered is still understood.
      const file = `${root}/old/userdata/thread-backups/state.json`;
      const { leftAlone, ...earlier } = JSON.parse(yield* fs.readFileString(file));
      expect(leftAlone).toEqual({});
      yield* fs.writeFileString(file, JSON.stringify(earlier));
      const restarted = yield* machine("old");
      yield* restarted.run(
        Effect.flatMap(ServerSettings.ServerSettingsService, (settings) =>
          settings.updateSettings({ threadBackups: { deviceId: restarted.device.id } }),
        ),
      );
      expect((yield* restarted.backups.status).state).toBe("ready");
    }).pipe(Effect.provide(services)),
  );

  it.live("moves a thread to the device and back with everything it had", () =>
    Effect.gen(function* () {
      const { old } = yield* backedUp;
      const one = ThreadId.make("one");
      yield* old.backups.storeThreads([one]);
      expect(yield* old.jobDone).toMatchObject({ kind: "store", status: "completed" });
      expect((yield* old.thread("one")).storedOn).toMatchObject({ label: "nas" });
      expect(yield* old.count(ITEMS, "one")).toBe(0);
      expect(yield* old.count(MESSAGES, "one")).toBe(1);
      const kept = yield* old.backups.removeDevice(old.device.id).pipe(Effect.flip);
      expect(kept).toMatchObject({ reason: "in_use" });
      // A later backup leaves it alone, however few versions are kept.
      yield* old.run(
        Effect.flatMap(ServerSettings.ServerSettingsService, (settings) =>
          settings.updateSettings({ threadBackups: { keepVersions: 1 } }),
        ),
      );
      yield* old.backUp();
      const { threads } = yield* old.backups.library({});
      expect(threads.find(({ threadId }) => threadId === "one")).toMatchObject({
        stored: true,
        here: "stored",
      });

      yield* old.backups.bringBackThreads([one]);
      expect(yield* old.jobDone).toMatchObject({ kind: "bring-back", status: "completed" });
      expect((yield* old.thread("one")).storedOn ?? null).toBeNull();
      expect(yield* old.count(ITEMS, "one")).toBe(1);
      yield* old.backUp();
      expect((yield* old.backups.status).storedThreads).toBe(0);
    }).pipe(Effect.provide(services)),
  );

  it.live("lets another machine take a stored thread over", () =>
    Effect.gen(function* () {
      const { old, code, machine } = yield* backedUp;
      const one = ThreadId.make("one");
      yield* old.backups.storeThreads([one]);
      yield* old.jobDone;
      const other = yield* machine("other");
      yield* other.backups.setUp({ deviceId: other.device.id, recoveryCode: Redacted.make(code) });
      yield* other.backups.bringBackThreads([one]);
      expect(yield* other.jobDone).toMatchObject({ status: "completed" });
      expect((yield* other.thread("one")).storedOn ?? null).toBeNull();

      yield* old.backups.bringBackThreads([one]);
      expect((yield* old.jobDone).error).toContain("continued on other");
      const left = yield* old.thread("one");
      expect(left.storedOn ?? null).toBeNull();
      expect(left.handoff).toMatchObject({ state: "departed", label: "other", threadId: "one" });
    }).pipe(Effect.provide(services)),
  );

  it.live("keeps a thread on the device while another machine has an equal copy", () =>
    Effect.gen(function* () {
      const { old, code, machine } = yield* backedUp;
      const one = ThreadId.make("one");
      const other = yield* machine("other");
      yield* other.backups.setUp({ deviceId: other.device.id, recoveryCode: Redacted.make(code) });
      yield* other.restore({ mode: "merge" });
      yield* other.backUp();
      yield* other.backups.bringBackThreads([one]);
      expect((yield* other.jobDone).error).toContain("already on this machine");

      yield* old.backups.storeThreads([one]);
      yield* old.jobDone;
      yield* other.backUp();
      yield* old.backUp();
      expect((yield* old.thread("one")).storedOn).toMatchObject({ label: "nas" });

      // Moving it there takes the copy it has for the thread, also one that was archived.
      yield* other.edit("one", "archivedAt", LATER);
      yield* other.backups.bringBackThreads([one]);
      expect(yield* other.jobDone).toMatchObject({ status: "completed" });
      const moved = yield* other.thread("one");
      expect(moved.archivedAt).toBeNull();
      expect(moved.movedHereAt! > (yield* old.thread("one")).storedOn!.at).toBe(true);
      yield* old.backUp();
      expect((yield* old.thread("one")).handoff).toMatchObject({
        state: "departed",
        label: "other",
      });
    }).pipe(Effect.provide(services)),
  );

  it.live("moves a thread back from the device it is on after backups went to another", () =>
    Effect.gen(function* () {
      const { old, code, machine } = yield* backedUp;
      const one = ThreadId.make("one");
      yield* old.backups.storeThreads([one]);
      yield* old.jobDone;
      const attic = yield* old.run(
        StorageDevices.StorageDevices.pipe(
          Effect.flatMap((devices) => devices.add({ ...nas, label: "attic", folder: "attic" })),
        ),
      );
      expect((yield* old.backups.setUp({ deviceId: attic.id })).newRecoveryCode).toBeNull();
      yield* old.backUp();

      yield* old.backups.bringBackThreads([one]);
      expect(yield* old.jobDone).toMatchObject({ status: "completed", error: null });
      expect((yield* old.thread("one")).storedOn).toBeUndefined();
      expect(yield* old.backups.status).toMatchObject({
        device: { label: "attic" },
        storedThreads: 0,
      });

      // A machine that still backs up to the first device no longer finds it living there.
      const other = yield* machine("other");
      yield* other.backups.setUp({ deviceId: other.device.id, recoveryCode: Redacted.make(code) });
      const { threads } = yield* other.backups.library({ refresh: true });
      expect(threads.find(({ threadId }) => threadId === one)).toMatchObject({ stored: false });
    }).pipe(Effect.provide(services)),
  );

  it.live("does not take a thread that was carried on here, is not stored, or lost files", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { old, code, machine, stored } = yield* backedUp;
      const one = ThreadId.make("one");
      const other = yield* machine("other");
      yield* other.backups.setUp({ deviceId: other.device.id, recoveryCode: Redacted.make(code) });
      yield* other.backups.bringBackThreads([one]);
      expect((yield* other.jobDone).error).toContain("does not live on the storage device");
      expect(yield* other.threadIds).toEqual([]);

      yield* other.restore({ threadIds: [one], mode: "merge" });
      yield* other.run(carryOn("one", LATER));
      yield* fs.copy(stored("old"), `${stored("old")}.before`);
      yield* old.backups.storeThreads([one]);
      yield* old.jobDone;
      yield* other.backups.bringBackThreads([one]);
      expect((yield* other.jobDone).error).toContain("also carried on here");
      expect((yield* other.thread("one")).movedHereAt ?? null).toBeNull();

      // The device was put back to the day before.
      yield* fs.rename(stored("old"), `${stored("old")}.after`);
      yield* fs.rename(`${stored("old")}.before`, stored("old"));
      yield* old.backups.bringBackThreads([one]);
      expect((yield* old.jobDone).error).toContain("no longer has everything");
      expect((yield* old.thread("one")).storedOn).toMatchObject({ label: "nas" });
    }).pipe(Effect.provide(services)),
  );

  it.live("keeps what another machine relies on, and deletes only what it looked at", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { old, code, machine, stored } = yield* backedUp;
      const one = ThreadId.make("one");
      const other = yield* machine("other");
      yield* other.backups.setUp({ deviceId: other.device.id, recoveryCode: Redacted.make(code) });
      yield* other.restore({ mode: "merge" });
      yield* other.backUp();
      yield* old.run(
        Effect.flatMap(ServerSettings.ServerSettingsService, (settings) =>
          settings.updateSettings({ threadBackups: { keepVersions: 1 } }),
        ),
      );
      yield* old.run(carryOn("one", LATER));
      yield* old.backUp();
      // The newest one, and the one that is also the other machine's.
      const { versions } = yield* old.backups.thread(one, true);
      expect(versions.map(({ messages }) => messages)).toEqual([2, 1]);
      expect(yield* other.backUp()).toMatchObject({ threadsDone: 0 });

      const store = yield* makeBackupStore(old.device, other.environmentId).pipe(old.run);
      const looked = yield* store.machineChecksum(old.environmentId);
      const shown = yield* other.backups.previewDelete(old.environmentId);
      yield* old.run(carryOn("two", LATER));
      yield* old.backUp();
      expect(yield* store.deleteMachine(old.environmentId, looked)).toBe(false);
      expect(yield* old.restore({ threadIds: [one], mode: "copy" })).toMatchObject({
        threadsDone: 1,
      });
      // Nor for someone who was shown what was there before that backup.
      const changed = yield* other.backups
        .deleteMachine(old.environmentId, shown.id)
        .pipe(Effect.flip);
      expect(changed.detail).toContain("changed since they were shown");
      expect(yield* fs.exists(`${stored("old")}/manifest`)).toBe(true);
      const { id } = yield* other.backups.previewDelete(old.environmentId);
      yield* other.backups.deleteMachine(old.environmentId, id);
      expect(yield* fs.exists(stored("old"))).toBe(false);
      // With that gone, the other machine saves its own.
      expect(yield* other.backUp()).toMatchObject({ threadsDone: 2 });

      yield* fs.truncate(`${stored("other")}/manifest`, 20);
      const unread = yield* old.backups.deleteMachine(other.environmentId).pipe(Effect.flip);
      expect(unread.detail).toContain("nothing was deleted");
      expect(yield* fs.exists(`${stored("other")}/objects`)).toBe(true);
    }).pipe(Effect.provide(services)),
  );

  it.live("puts an older version back, or beside the thread, without losing what is here", () =>
    Effect.gen(function* () {
      const { old } = yield* backedUp;
      const one = ThreadId.make("one");
      const { versions: before } = yield* old.backups.thread(one, false);
      yield* old.run(carryOn("one", LATER));
      expect((yield* old.backups.thread(one, false)).changedSince).toBe(true);

      const version = { threadIds: [one], versionId: before[0]!.id };
      expect(yield* old.restore({ ...version, mode: "copy" })).toMatchObject({ threadsDone: 1 });
      const copy = (yield* old.threadIds).find((id) => id.startsWith("one-"))!;
      expect(yield* old.count(MESSAGES, copy)).toBe(1);
      const { title } = yield* old.thread("one");
      expect((yield* old.thread(copy)).title).toBe(`${title} (restored)`);
      expect(yield* old.count(MESSAGES, "one")).toBe(2);

      expect(yield* old.restore({ ...version, mode: "replace" })).toMatchObject({
        status: "completed",
        threadsDone: 1,
      });
      expect(yield* old.count(MESSAGES, "one")).toBe(1);
      const { versions } = yield* old.backups.thread(one, true);
      expect(versions.map(({ messages }) => messages)).toEqual([2, 1]);
      yield* old.restore({ threadIds: [one], versionId: versions[0]!.id, mode: "replace" });
      expect(yield* old.count(MESSAGES, "one")).toBe(2);
    }).pipe(Effect.provide(services)),
  );

  it.live("leaves a running thread and a newer T3 Code's backups alone", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { home, old } = yield* backedUp;
      const one = ThreadId.make("one");
      const { versions } = yield* old.backups.thread(one, true);
      yield* old.run(carryOn("one", LATER, "later", true));
      expect(yield* old.backups.storeThreads([one]).pipe(Effect.flip)).toMatchObject({
        reason: "running",
      });
      yield* old
        .restore({ threadIds: [one], versionId: versions[0]!.id, mode: "replace" })
        .pipe(Effect.catch(() => Effect.void));
      expect(yield* old.count(MESSAGES, "one")).toBe(2);

      const vault = `${home}/it's shared/thread-backups/vault.json`;
      yield* fs.writeFileString(
        vault,
        (yield* fs.readFileString(vault)).replace('"version":1', '"version":2'),
      );
      expect((yield* old.backUp()).error).toContain("newer T3 Code");
    }).pipe(Effect.provide(services)),
  );

  it.live("keeps the last good backup when one is cut off, and repairs damage it finds", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { old, stored } = yield* backedUp;
      const objects = `${stored("old")}/objects`;
      const manifest = yield* fs.readFile(`${stored("old")}/manifest`);
      yield* old.run(carryOn("one", LATER));
      // The disk stops taking files halfway.
      yield* fs.chmod(objects, 0o500);
      expect(yield* old.backUp()).toMatchObject({ status: "failed" });
      expect((yield* old.backups.status).error).not.toBeNull();
      yield* fs.chmod(objects, 0o700);
      expect(yield* fs.readFile(`${stored("old")}/manifest`)).toEqual(manifest);

      expect(yield* old.backUp()).toMatchObject({ status: "completed", threadsDone: 1 });
      expect((yield* old.backups.status).error).toBeNull();
      for (const name of yield* fs.readDirectory(objects)) {
        yield* fs.truncate(`${objects}/${name}`, 20);
      }
      expect(yield* old.backUp()).toMatchObject({ status: "completed", threadsDone: 2 });
      const { versions } = yield* old.backups.thread(ThreadId.make("one"), true);
      expect(versions).toMatchObject([{ messages: 2 }]);
      expect(
        yield* old.restore({
          threadIds: [ThreadId.make("one")],
          versionId: versions[0]!.id,
          mode: "copy",
        }),
      ).toMatchObject({ status: "completed", threadsDone: 1 });
    }).pipe(Effect.provide(services)),
  );

  it.live(
    "follows each thread's own choice, and keeps a deleted thread's backups for a while",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const { old, stored } = yield* backedUp;
        const write = (id: string, change: Record<string, unknown>) =>
          old.run(
            Effect.gen(function* () {
              const sink = yield* EventSink.EventSinkV2;
              const thread = yield* old.thread(id);
              yield* sink.write({
                events: [
                  {
                    id: `change:${id}:${Object.keys(change)[0]}` as never,
                    type: "thread.metadata-updated",
                    threadId: thread.id,
                    providerInstanceId: thread.providerInstanceId,
                    occurredAt: DateTime.makeUnsafe(LATEST),
                    payload: { ...thread, ...change, updatedAt: DateTime.makeUnsafe(LATEST) },
                  },
                ],
              });
            }),
          );
        yield* old.run(carryOn("one", LATER));
        yield* write("one", { backup: "off" });
        expect(yield* old.backUp()).toMatchObject({ threadsDone: 0 });
        // Asked for by name, it is saved all the same.
        expect(yield* old.backUp({ threadIds: [ThreadId.make("one")] })).toMatchObject({
          threadsDone: 1,
        });

        const size = (yield* fs.readDirectory(`${stored("old")}/objects`)).length;
        const now = yield* DateTime.now;
        yield* write("two", { deletedAt: DateTime.subtract(now, { days: 29 }) });
        yield* old.backUp();
        expect((yield* old.backups.thread(ThreadId.make("two"), true)).versions).toHaveLength(1);
        yield* old.run(
          Effect.flatMap(ServerSettings.ServerSettingsService, (settings) =>
            settings.updateSettings({ threadBackups: { keepDeletedDays: 28 } }),
          ),
        );
        yield* old.backUp();
        expect((yield* old.backups.thread(ThreadId.make("two"), true)).versions).toHaveLength(0);
        expect((yield* fs.readDirectory(`${stored("old")}/objects`)).length).toBeLessThan(size);
      }).pipe(Effect.provide(services)),
  );

  describe("two copies of a thread", () => {
    const ONE = ThreadId.make("one");
    const TWO = ThreadId.make("two");
    /** Another machine with the same two threads, before either went on. */
    const shared = Effect.gen(function* () {
      const fleet = yield* backedUp;
      const other = yield* fleet.machine("other");
      yield* other.backups.setUp({
        deviceId: other.device.id,
        recoveryCode: Redacted.make(fleet.code),
      });
      yield* other.restore({ mode: "merge" });
      yield* other.backUp();
      return { ...fleet, other };
    });

    it.live("says what both have, what only one has, and which forks start after that", () =>
      Effect.gen(function* () {
        const { old, other, machine, code } = yield* shared;
        const compare = (threadId = ONE, machineId?: typeof other.environmentId) =>
          old.backups
            .compare({ threadId, ...(machineId === undefined ? {} : { machineId }) })
            .pipe(Effect.map(({ comparison }) => comparison!));
        expect((yield* compare()).difference).toMatchObject({
          relation: "same",
          shared: { runs: 1 },
          onlyHere: { runs: 0, messages: 0 },
          onlyThere: { runs: 0, messages: 0 },
          forks: [],
        });

        expect(yield* compare()).toMatchObject({ comparedWith: { sameAsHere: true } });

        // Runs are numbered, so each machine gave its own next one the same id.
        yield* old.run(carryOn("one", LATER));
        yield* other.run(carryOn("one", LATEST));
        yield* other.run(carryOn("two", LATEST));
        for (const [{ run, edit }, fork] of [
          [old, "fork-here"],
          [other, "fork-there"],
        ] as const) {
          yield* run(seedThread(fork));
          yield* edit(fork, "forkedFrom", { type: "run", threadId: "one", runId: "run:one-later" });
        }
        yield* other.backUp();
        const before = yield* old.count(MESSAGES, "one");
        const diverged = yield* compare();
        expect(diverged).toMatchObject({
          threadId: "one",
          here: { messages: 2 },
          comparedWith: { machineLabel: "other", messages: 2, sameAsHere: false },
          difference: {
            relation: "diverged",
            shared: { runs: 1, lastRunId: "run:one", lastMessage: { text: "findable one" } },
            onlyHere: { runs: 1, messages: 1, firstAt: LATER },
            onlyThere: { runs: 1, messages: 1, firstAt: LATEST },
            forks: [
              { threadId: "fork-here", on: "here", startsFrom: "only-here" },
              { threadId: "fork-there", on: "there" },
            ],
          },
        });
        expect(diverged.copies.map(({ machineLabel }) => machineLabel).toSorted()).toEqual([
          "old",
          "other",
        ]);
        expect((yield* compare(TWO)).difference).toMatchObject({
          relation: "there-ahead",
          onlyHere: { runs: 0 },
          onlyThere: { runs: 1 },
        });
        expect((yield* compare(ONE, old.environmentId)).difference).toMatchObject({
          relation: "here-ahead",
        });
        expect(yield* old.count(MESSAGES, "one")).toBe(before);

        const fresh = yield* machine("fresh");
        yield* fresh.backups.setUp({
          deviceId: fresh.device.id,
          recoveryCode: Redacted.make(code),
        });
        expect((yield* fresh.backups.compare({ threadId: ONE })).comparison).toMatchObject({
          here: null,
          difference: null,
          comparedWith: { machineLabel: "other" },
        });
        const unknown = yield* old.backups
          .compare({ threadId: ThreadId.make("nowhere") })
          .pipe(Effect.flip);
        expect(unknown).toMatchObject({ reason: "selection" });
      }).pipe(Effect.provide(services)),
    );

    it.live("catches up only the threads that were named, and says why one is not behind", () =>
      Effect.gen(function* () {
        const { old, other } = yield* shared;
        yield* other.run(carryOn("one", LATER));
        yield* other.run(carryOn("two", LATER));
        yield* other.run(seedThread("three"));
        yield* other.backUp();
        expect(yield* old.backups.behind([ONE])).toMatchObject({
          threads: [{ threadId: "one" }],
          updated: 1,
          notBehind: [],
        });
        yield* old.backups.catchUp([ONE]);
        expect(yield* old.importDone).toMatchObject({ status: "completed", caughtUpThreads: 1 });
        expect(yield* old.count(MESSAGES, "one")).toBe(2);
        expect(yield* old.count(MESSAGES, "two")).toBe(1);
        expect((yield* old.backups.status).behindThreads).toBe(1);

        yield* old.run(seedThread("ahead"));
        yield* old.backUp();
        yield* old.run(carryOn("ahead", LATEST, "here"));
        const before = yield* old.backups.transfer;
        const named = [ThreadId.make("ahead"), ThreadId.make("three"), ThreadId.make("nowhere")];
        const because = (yield* old.backups.behind(named)).notBehind!.map(
          (thread) => thread.because,
        );
        expect(because).toEqual([
          expect.stringContaining("went further than every saved one"),
          expect.stringContaining("not on this machine, so there is nothing to catch up"),
          expect.stringContaining("no copy of it"),
        ]);
        const refused = yield* old.backups.catchUp(named).pipe(Effect.flip);
        expect(refused).toMatchObject({ reason: "selection" });
        expect(refused.message).toContain("Nothing was changed.");
        expect(yield* old.backups.transfer).toEqual(before);
      }).pipe(Effect.provide(services)),
    );
  });

  describe("over a slow connection that drops", () => {
    const SIZE = 2_000_000;
    const ONE = [ThreadId.make("one")];
    const isConnectionLost = "The connection to the storage device was lost";

    /** Another machine with both threads, and "one" went on with something large on the old one. */
    const behind = Effect.gen(function* () {
      const fleet = yield* backedUp;
      const other = yield* fleet.machine("other");
      yield* other.backups.setUp({
        deviceId: other.device.id,
        recoveryCode: Redacted.make(fleet.code),
      });
      yield* other.restore({ mode: "merge" });
      yield* fleet.old.run(carryOn("one", LATER, "later", false, SIZE));
      return { ...fleet, other };
    });

    it.live("sends a backup on from where it dropped, and keeps the last one meanwhile", () =>
      Effect.gen(function* () {
        const { old, network } = yield* behind;
        network.carried = 0;
        network.bytesPerSecond = 700_000;
        network.drops = [700_000, 700_000];
        yield* old.backups.start({});
        const jobs = yield* old.backups.changes.pipe(
          Stream.map(({ job }) => job!),
          Stream.takeUntil(({ status }) => status !== "running"),
          Stream.runCollect,
        );
        expect(jobs.at(-1)).toMatchObject({
          status: "completed",
          threadsDone: 1,
          error: null,
          progress: { state: "moving", reconnect: null },
        });
        const sent = jobs.flatMap(({ progress }) =>
          progress?.step === "uploading" ? [progress.bytesDone] : [],
        );
        expect(sent.some((bytes) => bytes > SIZE * 0.2 && bytes < SIZE * 0.9)).toBe(true);
        expect(sent).toEqual(sent.toSorted((a, b) => a - b));
        expect(network.drops).toEqual([]);
        expect(network.carried).toBeLessThan(SIZE * 1.3);
        const { versions } = yield* old.backups.thread(ThreadId.make("one"), true);
        expect(versions[0]).toMatchObject({ messages: 2 });
      }).pipe(Effect.provide(services)),
    );

    it.live("fetches a catch-up on from where it dropped, and says so", () =>
      Effect.gen(function* () {
        const { old, other, network } = yield* behind;
        yield* old.backUp();
        network.carried = 0;
        network.bytesPerSecond = 700_000;
        network.drops = [700_000, 700_000];
        // ssh can report such a cut as a success, which must not pass for the whole file.
        network.isSuccessFirst = true;
        yield* other.backups.catchUp();
        const jobs = yield* Stream.runCollect(other.importJobs);
        expect(jobs.at(-1)).toMatchObject({
          status: "completed",
          purpose: "catch-up",
          caughtUpThreads: 1,
        });
        expect(network.drops).toEqual([]);
        expect(network.carried).toBeLessThan(SIZE * 1.3);
        expect(yield* other.count(MESSAGES, "one")).toBe(2);
        const progress = jobs.flatMap((job) => job.progress ?? []);
        const downloading = progress.filter(({ step }) => step === "downloading");
        expect(downloading.some(({ state }) => state === "moving")).toBe(true);
        expect(downloading.find(({ state }) => state === "reconnecting")).toMatchObject({
          bytesTotal: expect.any(Number),
          reconnect: { attempts: 1, reason: expect.stringContaining(isConnectionLost) },
        });
        const done = downloading.map(({ bytesDone }) => bytesDone);
        expect(done).toEqual(done.toSorted((a, b) => a - b));
      }).pipe(Effect.provide(services)),
    );

    it.live("leaves the thread as it was when the connection does not come back", () =>
      Effect.gen(function* () {
        const { old, other, network } = yield* behind;
        yield* old.backUp();
        network.bytesPerSecond = 700_000;
        for (const restore of [
          other.backups.catchUp(),
          other.backups.restore({ threadIds: ONE, mode: "replace" }),
        ]) {
          network.isDown = false;
          yield* restore.pipe(Effect.provideService(JobPatience, Duration.seconds(2)));
          const failed = yield* other.importJobs.pipe(
            Stream.tap(({ progress }) =>
              Effect.sync(() => {
                if (progress?.step === "downloading" && progress.bytesDone > 500_000) {
                  network.isDown = true;
                }
              }),
            ),
            Stream.runLast,
            Effect.map(Option.getOrThrow),
          );
          expect(failed).toMatchObject({ status: "failed", updatedThreads: 0 });
          expect(failed.error).toContain("No thread here was changed.");
          expect(yield* other.count(MESSAGES, "one")).toBe(1);
        }
        network.isDown = false;
        yield* other.backups.catchUp();
        expect(yield* other.importDone).toMatchObject({ status: "completed", caughtUpThreads: 1 });
      }).pipe(Effect.provide(services)),
    );

    it.live("compares two copies however long the download takes, and through drops", () =>
      Effect.gen(function* () {
        const { old, other, network } = yield* behind;
        yield* old.backUp();
        network.bytesPerSecond = 700_000;
        network.drops = [300_000];
        // What it compares has no attachments, so the thread's own content has to be large.
        const ask = other.backups
          .compare({ threadId: ONE[0]! })
          .pipe(Effect.provideService(ThreadBackups.ComparisonWait, "50 millis"));
        const answers: Array<Effect.Success<typeof ask>> = [];
        while (answers.at(-1)?.comparison === undefined) answers.push(yield* ask);
        expect(answers.length).toBeGreaterThan(1);
        expect(answers.some(({ stillDownloading }) => stillDownloading !== undefined)).toBe(true);
        expect(answers.at(-1)!.comparison!.difference).toMatchObject({ relation: "there-ahead" });
        expect(yield* other.count(MESSAGES, "one")).toBe(1);
      }).pipe(Effect.provide(services)),
    );

    it.live("says that a restart cut a catch-up short, and leaves the thread as it was", () =>
      Effect.gen(function* () {
        const { old, code, machine, network } = yield* behind;
        yield* old.backUp();
        const started = yield* Effect.scoped(
          Effect.gen(function* () {
            const other = yield* machine("other");
            yield* other.backups.setUp({
              deviceId: other.device.id,
              recoveryCode: Redacted.make(code),
            });
            network.bytesPerSecond = 700_000;
            const job = yield* other.backups.catchUp();
            yield* other.importJobs.pipe(
              Stream.filter(({ progress }) => (progress?.bytesDone ?? 0) > 500_000),
              Stream.runHead,
            );
            return job;
          }),
        );
        network.bytesPerSecond = Number.POSITIVE_INFINITY;
        const restarted = yield* machine("other");
        expect(yield* restarted.backups.transfer).toMatchObject({
          id: started.id,
          status: "failed",
          error: expect.stringContaining("closed or restarted before this was done"),
        });
        expect(yield* restarted.count(MESSAGES, "one")).toBe(1);

        yield* restarted.backups.setUp({
          deviceId: restarted.device.id,
          recoveryCode: Redacted.make(code),
        });
        network.bytesPerSecond = 700_000;
        yield* restarted.backups.catchUp();
        yield* restarted.run(
          Effect.flatMap(HistoryTransfer.HistoryTransfer, (transfers) => transfers.cancel),
        );
        expect(yield* restarted.backups.transfer).toMatchObject({ status: "cancelled" });
      }).pipe(Effect.provide(services)),
    );

    it.live("moves a thread there and back through drops with everything it had", () =>
      Effect.gen(function* () {
        const { old, network } = yield* behind;
        network.drops = [700_000];
        yield* old.backups.storeThreads(ONE);
        expect(yield* old.jobDone).toMatchObject({ status: "completed", error: null });
        expect(network.drops).toEqual([]);
        network.drops = [700_000];
        yield* old.backups.bringBackThreads(ONE);
        expect(yield* old.jobDone).toMatchObject({ status: "completed", error: null });
        expect(yield* old.count(ITEMS, "one")).toBe(2);
      }).pipe(Effect.provide(services)),
    );

    it.live("says soon that the device is away, and what stays as it was", () =>
      Effect.gen(function* () {
        const { old, network } = yield* backedUp;
        network.isDown = true;
        const startedAt = yield* Clock.currentTimeMillis;
        const failed = yield* old.backUp();
        expect(failed.status).toBe("failed");
        expect(failed.error).toContain("What was saved before is still there.");
        expect((yield* Clock.currentTimeMillis) - startedAt).toBeLessThan(10_000);
      }).pipe(Effect.provide(services)),
    );
  });
});
