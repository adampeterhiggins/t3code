import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import type { AuthMcpClientAccess } from "@t3tools/contracts/auth";
import { RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import type {
  ThreadBackupCatchUpResult,
  ThreadBackupCompareResult,
  ThreadBackupDeleteResult,
  ThreadBackupOverview,
  ThreadBackupRestoreResult,
  ThreadBackupSettingsResult,
  StorageDevicesReadResult,
  StorageDeviceUpdateResult,
  StorageFilesCopyResult,
  StorageFilesDeleteResult,
  StorageFilesListResult,
  StorageFilesMoveResult,
} from "@t3tools/contracts/threadBackupTools";
import type { ThreadBackupLibrary } from "@t3tools/contracts/threadBackup";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Redacted from "effect/Redacted";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as Stream from "effect/Stream";
import * as Tracer from "effect/Tracer";
import * as McpSchema from "effect/ai/McpSchema";
import * as Toolkit from "effect/ai/Toolkit";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerSecretStore from "../../../auth/ServerSecretStore.ts";
import * as ServerConfig from "../../../config.ts";
import * as DesktopBuilds from "../../../desktopBuilds/DesktopBuilds.ts";
import * as SigningCertificate from "../../../desktopBuilds/SigningCertificate.ts";
import * as ServerEnvironment from "../../../environment/ServerEnvironment.ts";
import {
  carryOn,
  machine as historyMachine,
  seedProject,
  seedThread,
} from "../../../historyTransfer/HistoryMachine.testkit.ts";
import * as HistoryTransfer from "../../../historyTransfer/HistoryTransfer.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as PeerForwarding from "../../../peer/PeerForwarding.ts";
import * as PeerLinks from "../../../peer/PeerLinks.ts";
import {
  descriptorOf,
  layerLinkingEnvironment,
  linkTo,
  servePeer,
} from "../../../peer/PeerLinks.testkit.ts";
import * as SecretRequests from "../../../secrets/SecretRequests.ts";
import * as StorageDevices from "../../../storageDevices/StorageDevices.ts";
import { HOST_KEY_FILE, layerSshTo } from "../../../storageDevices/StorageDevices.testkit.ts";
import * as ThreadBackups from "../../../threadBackups/ThreadBackups.ts";
import * as BackupNotices from "../../BackupNotices.ts";
import * as McpClientInput from "../../McpClientInput.ts";
import * as McpHttpServer from "../../McpHttpServer.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { liveThreadShell } from "../../McpToolAccess.testkit.ts";
import * as userSecrets from "../../userSecrets.ts";
import * as StorageDeviceHandlers from "../storageDevice/handlers.ts";
import { StorageDeviceToolkit } from "../storageDevice/tools.ts";
import * as ThreadDeleteHandlers from "../threadDelete/handlers.ts";
import { ConfirmedThreadDeleteToolkit } from "../threadDelete/tools.ts";
import * as BackupHandlers from "./handlers.ts";
import { BackupToolkit } from "./tools.ts";

const PASSWORD = "hunter2-the-password";
const LATER = "2026-03-02T11:00:00.000Z";
const LATEST = "2026-03-04T11:00:00.000Z";
const nas = { label: "nas", host: "nas.local", username: "someone", folder: "shared" };
const MESSAGES = "orchestration_v2_projection_messages";

interface Results {
  readonly t3_backup_start: { readonly id: string };
  readonly t3_backup_status: ThreadBackupOverview;
  readonly t3_backup_catch_up: typeof ThreadBackupCatchUpResult.Type;
  readonly t3_backup_compare: ThreadBackupCompareResult;
  readonly t3_backup_settings_update: ThreadBackupSettingsResult;
  readonly t3_backup_library: ThreadBackupLibrary;
  readonly t3_backup_restore: ThreadBackupRestoreResult;
  readonly t3_backup_delete: typeof ThreadBackupDeleteResult.Type;
  readonly t3_thread_store: { readonly status: string };
  readonly t3_thread_delete: { readonly deleted: boolean };
  readonly t3_storage_devices_read: typeof StorageDevicesReadResult.Type;
  readonly t3_storage_device_update: StorageDeviceUpdateResult;
  readonly t3_storage_files_list: StorageFilesListResult;
  readonly t3_storage_files_copy: StorageFilesCopyResult;
  readonly t3_storage_files_move: typeof StorageFilesMoveResult.Type;
  readonly t3_storage_files_delete: typeof StorageFilesDeleteResult.Type;
}

type Failure = { readonly message: string };
type ToolResult = {
  readonly isFailure: boolean;
  readonly result: unknown;
  readonly encodedResult: unknown;
};

const AllTools = Toolkit.merge(BackupToolkit, StorageDeviceToolkit, ConfirmedThreadDeleteToolkit);
const layerRegistrations = Layer.mergeAll(
  McpHttpServer.toolkitRegistration(BackupToolkit, BackupHandlers.layer),
  McpHttpServer.toolkitRegistration(StorageDeviceToolkit, StorageDeviceHandlers.layer),
  McpHttpServer.toolkitRegistration(
    ConfirmedThreadDeleteToolkit,
    ThreadDeleteHandlers.layerConfirmed,
  ),
);
const instanceId = ProviderInstanceId.make("codex");

/** Everything said or kept outside the secret store, to look for secrets in. */
const makeEavesdropper = () => {
  const heard: Array<string> = [];
  const note = (value: unknown) => {
    const seen = new WeakSet<object>();
    const text = JSON.stringify(value, (_, part: unknown) => {
      if (typeof part === "bigint") return String(part);
      if (part instanceof Error) return [part.message, part.stack, part.cause];
      if (typeof part !== "object" || part === null) return part;
      if (seen.has(part)) return undefined;
      seen.add(part);
      return part;
    });
    heard.push(text ?? "");
  };
  const spans: Array<Tracer.Span> = [];
  const layer = Layer.merge(
    Logger.layer([Logger.make(({ message, cause }) => note([message, cause]))]),
    Layer.succeed(
      Tracer.Tracer,
      Tracer.make({
        span: (options) => {
          const span = new Tracer.NativeSpan(options);
          spans.push(span);
          return span;
        },
      }),
    ),
  );
  return {
    note,
    layer,
    everything: Effect.sync(() => {
      for (const span of spans) {
        const { status } = span;
        // As a trace file has it: what a span returned is not kept.
        note([
          span.name,
          [...span.attributes],
          status._tag === "Ended" && Exit.isFailure(status.exit) && Cause.pretty(status.exit.cause),
        ]);
      }
      return heard.join("\n");
    }),
  };
};

/** Changes what a thread's record says, by JSON path. */
const setThread = (threadId: string, values: Readonly<Record<string, unknown>>) =>
  Effect.flatMap(SqlClient.SqlClient, (sql) =>
    Effect.forEach(Object.entries(values), ([field, value]) =>
      sql.unsafe(
        `UPDATE orchestration_v2_projection_threads SET payload_json = json_set(payload_json, ?, ?) WHERE thread_id = ?`,
        [field, value, threadId],
      ),
    ),
  );

/** Machines that share one storage device, each with the tools an agent there has. */
const makeFleet = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-backup-tools-" });
  const home = `${root}/nas`;
  yield* fs.makeDirectory(home);
  const ears = makeEavesdropper();

  const machine = Effect.fn("test.machine")(function* (
    name: string,
    options: { readonly sharesCertificates?: boolean } = {},
  ) {
    const descriptor = descriptorOf(`environment-${name}`, name);
    const layerLinks = PeerForwarding.layer.pipe(
      Layer.provideMerge(layerLinkingEnvironment(descriptor)),
    );
    let card: object = {};
    /** How threads here differ from a live one, and which were deleted. */
    const shells = new Map<string, Partial<OrchestrationV2ThreadShell>>();
    const deleted: Array<string> = [];
    /** What T3 Code itself sent to threads here. */
    const sent = yield* Queue.unbounded<{ readonly threadId: string; readonly text: string }>();
    const shellOf = (id: ThreadId) => ({ ...liveThreadShell(id), ...shells.get(id) });
    const layerThreads = Layer.succeed(ThreadManagementService.ThreadManagementService, {
      getThreadShell: (id: ThreadId) => Effect.sync(() => shellOf(id)),
      getProjectThreadRecords: ({ threadId: id }: { readonly threadId: ThreadId }) =>
        Effect.sync(() => ({ thread: shellOf(id) })),
      getNestedThreadIds: (id: ThreadId) =>
        Effect.sync(() =>
          [...shells].filter(([, { lineage }]) => lineage?.parentThreadId === id).map(([at]) => at),
        ),
      getThreadRecords: () =>
        Effect.sync(() => ({
          thread: { projectId: "project:mcp-test" },
          runs: [{ id: "run", status: "running" }],
          turnItems: [card],
        })),
      dispatch: (
        command:
          | {
              readonly type: "thread.backup.set";
              readonly threadId: string;
              readonly backup: unknown;
            }
          | { readonly type: "thread.delete"; readonly threadId: string }
          | { readonly type: "message.dispatch"; readonly threadId: string; readonly text: string }
          | { readonly type: "other"; readonly secretStatus: string },
      ) =>
        Effect.gen(function* () {
          if (command.type === "thread.backup.set") {
            yield* Effect.provide(
              setThread(command.threadId, { "$.backup": command.backup }),
              base,
            );
          } else if (command.type === "thread.delete") deleted.push(command.threadId);
          else if (command.type === "message.dispatch") yield* Queue.offer(sent, command);
          else card = { ...card, secretStatus: command.secretStatus };
          return { sequence: 7 };
        }),
    } as never);
    const base = yield* Layer.build(
      Layer.mergeAll(
        ThreadBackups.layer,
        SecretRequests.layer.pipe(
          Layer.provide(
            Layer.succeed(SecretResolver.SecretResolver, {
              invalidate: () => Effect.void,
            } as never),
          ),
        ),
        Layer.effect(
          DesktopBuilds.DesktopBuilds,
          Effect.map(
            StorageDevices.StorageDevices,
            (devices) => ({ storageDevices: devices.list }) as never,
          ),
        ),
        Layer.succeed(SigningCertificate.SigningCertificate, {
          list: Effect.succeed(options.sharesCertificates === true ? {} : null),
        } as never),
        McpProviderSessions.layer,
      ).pipe(
        Layer.provideMerge(HistoryTransfer.layer),
        Layer.provideMerge(
          Layer.mergeAll(
            StorageDevices.layer.pipe(Layer.provide(layerSshTo(home, PASSWORD))),
            ServerSecretStore.layer,
            layerThreads,
            Layer.succeed(ServerEnvironment.ServerEnvironment, {
              getEnvironmentId: Effect.succeed(descriptor.environmentId),
              getDescriptor: Effect.succeed(descriptor),
            } as never),
          ),
        ),
        Layer.provideMerge(historyMachine(`${root}/${name}`)),
        Layer.provideMerge(ears.layer),
        Layer.fresh,
      ),
    );
    const linking = yield* Layer.build(
      layerLinks.pipe(Layer.provide(layerThreads), Layer.provideMerge(ears.layer), Layer.fresh),
    );
    const forwarding = Layer.succeed(
      PeerForwarding.PeerForwarding,
      Context.get(linking, PeerForwarding.PeerForwarding),
    );
    const context = Context.merge(
      base,
      yield* Layer.build(
        BackupNotices.layer.pipe(
          Layer.provide(forwarding),
          Layer.provide(Layer.succeedContext(base)),
          Layer.fresh,
        ),
      ),
    );
    const sessions = Context.get(context, McpProviderSessions.McpProviderSessions);
    yield* sessions.showsApprovalRequests(instanceId);
    /** What the user says when asked, and what they were asked. */
    const answer = yield* Ref.make(true);
    const questions = yield* Ref.make<ReadonlyArray<string>>([]);
    /** What happens while the question is open. */
    const whileAsked = yield* Ref.make<Effect.Effect<void>>(Effect.void);
    const handlers = yield* Layer.build(
      Layer.mergeAll(
        McpToolAccess.HandlersLayer.layer(BackupHandlers.layer),
        McpToolAccess.HandlersLayer.layer(StorageDeviceHandlers.layer),
        McpToolAccess.HandlersLayer.layer(ThreadDeleteHandlers.layerConfirmed),
      ).pipe(Layer.provide(Layer.succeedContext(context)), Layer.provide(forwarding)),
    );
    const toolkit = yield* AllTools.pipe(Effect.provideContext(handlers));
    const threadId = ThreadId.make(`thread-of-${name}`);

    /** Calls a tool as an agent in a full-access thread here. Fails as the tool says it did. */
    const call = <Name extends keyof Results>(
      tool: Name,
      args: Readonly<Record<string, unknown>> = {},
    ): Effect.Effect<Results[Name], { readonly message: string }> =>
      (
        toolkit.handle as unknown as (
          name: string,
          args: unknown,
        ) => Effect.Effect<Stream.Stream<ToolResult, Failure>, Failure>
      )(tool, args).pipe(
        Effect.flatMap(Stream.runLast),
        Effect.map(Option.getOrThrow),
        Effect.tap(({ encodedResult }) => Effect.sync(() => ears.note([args, encodedResult]))),
        Effect.flatMap(({ isFailure, result }) =>
          isFailure ? Effect.fail(result as Failure) : Effect.succeed(result),
        ),
        Effect.provideContext(context),
        Effect.provideService(McpInvocationContext.McpInvocationContext, {
          environmentId: descriptor.environmentId,
          capabilities: new Set(["orchestration"] as const),
          issuedAt: 0,
          requestNamespace: name,
          thread: {
            threadId,
            providerSessionId: `session-${name}`,
            providerInstanceId: instanceId,
          },
          client: undefined,
        } as never),
        Effect.provideService(McpClientInput.McpClientInput, {
          request: Ref.makeUnsafe(undefined),
          sessions,
        } as never),
        Effect.provideService(McpSchema.McpRequestContext, {
          clientId: 1,
          protocolVersion: "2025-06-18",
          clientCapabilities: { elicitation: { form: {} } },
        } as never),
        Effect.provideService(McpSchema.McpServerClient, {
          getClient: Effect.succeed({
            elicit: ({ message }: { readonly message: string }) =>
              Effect.gen(function* () {
                yield* Ref.update(questions, (asked) => [...asked, message]);
                yield* Effect.flatten(Ref.get(whileAsked));
                const approved = yield* Ref.get(answer);
                yield* sessions.answerApprovalRequests(threadId, message, approved);
                return { action: approved ? "accept" : "decline" };
              }),
          }),
        } as never),
      ) as never;

    const secrets = Context.get(context, ServerSecretStore.ServerSecretStore);
    let typed = 0;
    /** What `request_secret` leaves once the user typed `value` into its card. */
    const type = Effect.fn("test.type")(function* (value: string, savedAt?: number) {
      const id = String((typed += 1)).padStart(32, "0");
      const now = (yield* DateTime.now).epochMilliseconds;
      yield* secrets.set(
        `secret-request-${id}`,
        new TextEncoder().encode(
          JSON.stringify({ projectId: "project:mcp-test", value, savedAt: savedAt ?? now }),
        ),
      );
      return `secret-ref:${id}`;
    });
    /** What the agent gets for a card that asked for files its own commands can read. */
    const typeForFile = Effect.fn("test.typeForFile")(function* (value: string) {
      const turnItemId = "card" as never;
      card = {
        id: turnItemId,
        type: "secret_request",
        runId: "run",
        nodeId: "node",
        secretStatus: "pending",
        delivery: "file",
        fields: [{ name: "code", label: "Recovery code" }],
      };
      const requests = Context.get(context, SecretRequests.SecretRequests);
      yield* requests.answer({
        threadId,
        turnItemId,
        answer: { type: "save", values: { code: value } },
      });
      return yield* requests.saveToFile({ threadId, turnItemId });
    });
    const settle = call("t3_backup_status", { wait: true });
    return {
      name,
      descriptor,
      context,
      call,
      type,
      typeForFile,
      answer,
      whileAsked,
      shells,
      deleted,
      /** The next message T3 Code sent here. */
      told: Queue.take(sent),
      /** The notices of a server that starts here, and the first message it sends. */
      restartNotices: Effect.scoped(
        Layer.build(
          BackupNotices.layer.pipe(
            Layer.provide(forwarding),
            Layer.provide(Layer.succeedContext(base)),
            Layer.fresh,
          ),
        ).pipe(Effect.andThen(Queue.take(sent))),
      ),
      asked: Ref.getAndSet(questions, []),
      run: Effect.provide(context),
      links: Context.get(linking, PeerLinks.PeerLinks),
      backups: Context.get(context, ThreadBackups.ThreadBackups),
      config: Context.get(context, ServerConfig.ServerConfig),
      settle,
      addDevice: Effect.gen(function* () {
        const { device } = yield* call("t3_storage_device_update", {
          device: nas,
          passwordRef: yield* type(PASSWORD),
        });
        return device!.id;
      }),
      backUp: call("t3_backup_start").pipe(Effect.andThen(settle)),
      count: (id: string) =>
        Context.get(context, SqlClient.SqlClient)
          .unsafe<{ readonly n: number }>(
            `SELECT COUNT(*) AS n FROM ${MESSAGES} WHERE thread_id = ?`,
            [id],
          )
          .pipe(Effect.map((rows) => rows[0]!.n)),
      threadIds: Context.get(context, SqlClient.SqlClient)
        .unsafe<{ readonly id: string }>(
          `SELECT thread_id AS id FROM orchestration_v2_projection_threads WHERE deleted_at IS NULL ORDER BY thread_id`,
        )
        .pipe(Effect.map((rows) => rows.map(({ id }) => id))),
    };
  });
  type Machine = Effect.Success<ReturnType<typeof machine>>;

  /** Serves `there` and links `here` to it. */
  const link = Effect.fn("test.link")(function* (
    here: Machine,
    there: Machine,
    access: AuthMcpClientAccess,
    tools = true,
  ) {
    const NoTools = Toolkit.make();
    const peer = yield* servePeer(
      there.descriptor,
      tools
        ? layerRegistrations.pipe(Layer.provide(Layer.succeedContext(there.context)))
        : McpHttpServer.toolkitRegistration(NoTools, McpToolAccess.toLayer(NoTools, {})),
    );
    yield* linkTo(here.links, peer, access);
    return { environmentId: there.descriptor.environmentId };
  });

  const stored = (name: string) => `${home}/shared/thread-backups/machines/environment-${name}`;
  return { root, home, machine, link, stored, ears };
});

/** One machine with two threads backed up. */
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
  const deviceId = yield* old.addDevice;
  const setUp = yield* old.call("t3_backup_settings_update", { deviceId });
  yield* old.backUp;
  const code = yield* old.backups.recoveryCode;
  yield* old.asked;
  return { ...fleet, old, deviceId, setUp, code };
});
type BackedUp = Effect.Success<typeof backedUp>;

/** Another machine that uses the same backups. */
const join = Effect.fn("test.join")(function* ({ machine, code }: BackedUp, name: string) {
  const other = yield* machine(name);
  const deviceId = yield* other.addDevice;
  yield* other.call("t3_backup_settings_update", {
    deviceId,
    recoveryCodeRef: yield* other.type(code),
  });
  yield* other.asked;
  return { ...other, deviceId };
});

/** What `here` learns when it next asks `there`, over their link, for its storage devices. */
const learnDevices = Effect.fn("test.learnDevices")(function* (
  here: BackedUp["old"],
  there: BackedUp["old"],
) {
  const devices = Context.get(here.context, StorageDevices.StorageDevices);
  const theirs = Context.get(there.context, StorageDevices.StorageDevices);
  yield* devices.keepShared({
    environmentId: there.descriptor.environmentId,
    label: there.name,
    shared: yield* theirs.shareWith(yield* devices.publicKey),
  });
  return devices;
});

const services = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer, NodeHttpServer.layerTest);
const messageOf = <A>(effect: Effect.Effect<A, { readonly message: string }>) =>
  effect.pipe(
    Effect.flip,
    Effect.map(({ message }) => message),
  );

describe.concurrent("backup tools", () => {
  it.live("catches threads up, and says which were left alone", () =>
    Effect.gen(function* () {
      const fleet = yield* backedUp;
      const { old } = fleet;
      const other = yield* join(fleet, "other");
      yield* other.call("t3_backup_restore", { dryRun: false });
      yield* other.settle;
      expect((yield* old.call("t3_backup_catch_up", { dryRun: true })).behind).toEqual({
        threads: [],
        updated: 0,
        leftAlone: 0,
      });
      yield* old.call("t3_backup_catch_up");
      expect((yield* old.settle).transfer).toMatchObject({
        status: "completed",
        caughtUpThreads: 0,
        behindThreadCount: 0,
      });

      yield* old.run(carryOn("one", LATER));
      yield* old.run(carryOn("two", LATEST));
      yield* old.backUp;
      yield* other.run(carryOn("two", LATER, "here"));
      const { behind } = yield* other.call("t3_backup_catch_up", { dryRun: true });
      // Only the messages themselves tell that "two" went on in both places.
      expect(
        behind?.threads.toSorted((a, b) => a.threadId.localeCompare(b.threadId)),
      ).toMatchObject([
        { threadId: "one", machineLabel: "old" },
        { threadId: "two", machineLabel: "old" },
      ]);
      expect(yield* other.count("one")).toBe(1);

      yield* other.call("t3_backup_catch_up");
      expect((yield* other.settle).transfer).toMatchObject({
        status: "completed",
        caughtUpThreads: 1,
        behindThreads: [{ threadId: "two" }],
      });
      expect(yield* other.count("one")).toBe(2);
      expect(yield* other.count("two")).toBe(2);
    }).pipe(Effect.scoped, Effect.provide(services)),
  );

  it.live("follows, compares and catches up named threads, here and on a linked machine", () =>
    Effect.gen(function* () {
      const fleet = yield* backedUp;
      const { old } = fleet;
      const other = yield* join(fleet, "other");
      yield* other.call("t3_backup_restore", { dryRun: false });
      yield* other.settle;
      yield* old.run(carryOn("one", LATER));
      yield* old.run(carryOn("two", LATER));
      yield* old.backUp;
      const onOther = yield* fleet.link(old, other, "full-access");
      const named = { ...onOther, threadIds: ["one"] };

      const { comparison } = yield* old.call("t3_backup_compare", { ...onOther, threadId: "one" });
      expect(comparison).toMatchObject({
        comparedWith: { machineLabel: "old" },
        difference: { relation: "there-ahead", onlyThere: { runs: 1, messages: 1 } },
      });
      expect(yield* old.asked).toEqual([]);

      expect((yield* old.call("t3_backup_catch_up", { ...named, dryRun: true })).behind).toEqual({
        threads: [
          { threadId: "one", title: expect.any(String), machineLabel: "old", leftAlone: null },
        ],
        updated: 1,
        leftAlone: 0,
        notBehind: [],
      });
      yield* old.call("t3_backup_catch_up", named);
      const asked = yield* old.call("t3_backup_status", { ...onOther, notifyOnCompletion: true });
      // Over in between, it is not promised, and the answer says how it went.
      if (asked.willNotify === true) {
        const told = yield* old.told;
        expect(told).toMatchObject({ threadId: "thread-of-old" });
        expect(told.text).toContain("catch-up you asked to hear about completed. 1 thread updated");
        expect(told.text).toContain(onOther.environmentId);
      }
      expect((yield* other.settle).transfer).toMatchObject({ status: "completed" });
      expect(yield* other.count("one")).toBe(2);
      expect(yield* other.count("two")).toBe(1);
      expect(yield* messageOf(old.call("t3_backup_catch_up", named))).toMatch(
        /Nothing was changed\..*has what the newest saved copy has/,
      );
      expect(
        yield* old.call("t3_backup_status", { ...onOther, notifyOnCompletion: true }),
      ).toMatchObject({ willNotify: false });
    }).pipe(Effect.scoped, Effect.provide(services)),
  );

  it.live("tells an agent once that work it asked about has ended, across a restart", () =>
    Effect.gen(function* () {
      const { old } = yield* backedUp;
      const fs = yield* FileSystem.FileSystem;
      yield* old.run(carryOn("one", LATER));
      yield* old.call("t3_backup_start");
      for (const _ of [1, 2]) {
        expect(yield* old.call("t3_backup_status", { notifyOnCompletion: true })).toMatchObject({
          willNotify: true,
        });
      }
      const told = yield* old.told;
      expect(told.text).toContain("The backup you asked to hear about completed. 1 thread done.");
      const file = `${old.config.stateDir}/thread-backups/notices.json`;
      yield* Effect.repeat(fs.readFileString(file), { until: (text) => text === "[]" });

      // A notice kept from before a restart, about a job this server never saw.
      yield* fs.writeFileString(
        file,
        JSON.stringify([
          {
            callerId: "thread-of-old",
            environmentId: null,
            jobId: "gone",
            expiresAt: LATER,
          },
        ]),
      );
      expect((yield* old.restartNotices).text).toContain("no longer knows how it went");
    }).pipe(Effect.scoped, Effect.provide(services)),
  );

  it.live("says why it cannot catch up: off, busy, or no device", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { old, home, machine } = yield* backedUp;
      const off = yield* machine("off");
      expect(yield* messageOf(off.call("t3_backup_catch_up"))).toContain("Thread backups are off");

      yield* old.run(carryOn("one", LATER));
      yield* old.call("t3_backup_start");
      expect(yield* messageOf(old.call("t3_backup_catch_up"))).toContain("is running");
      yield* old.settle;
      yield* fs.rename(`${home}/.ssh`, `${home}/.ssh-away`);
      expect(yield* messageOf(old.call("t3_backup_catch_up"))).toContain("storage device");
    }).pipe(Effect.scoped, Effect.provide(services)),
  );

  it.live("changes settings, and asks the user before anything is lost", () =>
    Effect.gen(function* () {
      const { old } = yield* backedUp;
      const changed = yield* old.call("t3_backup_settings_update", {
        automatic: false,
        catchUp: true,
        keepVersions: 3,
      });
      expect(changed.settings).toMatchObject({ automatic: false, catchUp: true, keepVersions: 3 });
      expect(changed.effects.join(" ")).toContain("no longer backed up by themselves");
      expect(yield* old.asked).toEqual([expect.stringContaining("Stop backing up old automatic")]);

      yield* old.run(carryOn("one", LATER));
      yield* old.backUp;
      yield* Ref.set(old.answer, false);
      const declined = yield* messageOf(old.call("t3_backup_settings_update", { keepVersions: 1 }));
      expect(declined).toContain("the user did not confirm");
      expect(yield* old.asked).toEqual([expect.stringContaining("deletes 1 saved version")]);
      expect((yield* old.settle).settings?.keepVersions).toBe(3);

      // Said by the agent, a confirmation is none.
      const { confirmation } = yield* old.call("t3_backup_settings_update", {
        deviceId: null,
        dryRun: true,
      });
      expect(
        yield* messageOf(
          old.call("t3_backup_settings_update", { deviceId: null, approved: confirmation!.id }),
        ),
      ).toContain("set by T3 Code itself");
      yield* Ref.set(old.answer, true);
      const off = yield* old.call("t3_backup_settings_update", { deviceId: null });
      expect(off.settings.deviceId).toBeNull();
      expect(yield* old.asked).toEqual([expect.stringContaining("Stop backing up old?")]);
    }).pipe(Effect.scoped, Effect.provide(services)),
  );

  it.live("counts what a change loses at the device it goes to, and threads deleted since", () =>
    Effect.gen(function* () {
      const { old, deviceId } = yield* backedUp;
      yield* old.run(carryOn("one", LATER));
      yield* old.backUp;
      const spare = yield* old.call("t3_storage_device_update", {
        device: { ...nas, label: "spare", folder: "spare" },
      });
      yield* old.call("t3_backup_settings_update", { deviceId: spare.device!.id });
      yield* old.settle;
      yield* old.call("t3_backup_settings_update", { keepVersions: 1 });
      yield* old.asked;
      yield* Ref.set(old.answer, false);
      const back = old.call("t3_backup_settings_update", { deviceId });
      expect(yield* messageOf(back)).toContain("did not confirm");
      expect(yield* old.asked).toEqual([
        expect.stringMatching(/deletes 1 saved version .* on nas/),
      ]);

      yield* old.call("t3_backup_settings_update", { keepVersions: 5 });
      yield* back;
      expect(yield* old.asked).toEqual([]);
      const tenDaysAgo = DateTime.formatIso(DateTime.subtract(yield* DateTime.now, { days: 10 }));
      yield* old.run(
        Effect.flatMap(SqlClient.SqlClient, (sql) =>
          sql.unsafe(
            `UPDATE orchestration_v2_projection_threads SET deleted_at = ? WHERE thread_id = 'two'`,
            [tenDaysAgo],
          ),
        ),
      );
      yield* messageOf(old.call("t3_backup_settings_update", { keepDeletedDays: 7 }));
      expect(yield* old.asked).toEqual([expect.stringContaining("everything of 1 thread deleted")]);
      // What one limit keeps does not hide what the other loses.
      yield* old.call("t3_backup_settings_update", { keepDeletedDays: 11 });
      yield* old.run(
        Effect.flatMap(SqlClient.SqlClient, (sql) =>
          sql.unsafe(
            `UPDATE orchestration_v2_projection_threads SET deleted_at = '2026-01-01T00:00:00.000Z' WHERE thread_id = 'two'`,
          ),
        ),
      );
      const both = { keepVersions: 1, keepDeletedDays: 3650 };
      yield* messageOf(old.call("t3_backup_settings_update", both));
      expect(yield* old.asked).toEqual([expect.stringContaining("deletes 1 saved version ")]);
    }).pipe(Effect.scoped, Effect.provide(services)),
  );

  it.live(
    "leaves one thread out of backups without losing what is saved, and says what applies",
    () =>
      Effect.gen(function* () {
        const { old } = yield* backedUp;
        yield* old.run(
          Effect.gen(function* () {
            yield* seedThread("helper", { projectId: "widgets" });
            yield* setThread("helper", {
              "$.lineage.parentThreadId": "one",
              "$.lineage.relationshipToParent": "subagent",
            });
          }),
        );
        const read = (threadId: string) =>
          Effect.map(old.call("t3_backup_status", { threadId }), ({ thread }) => thread!);
        const set = (threadId: string, behavior: string) =>
          old.call("t3_backup_settings_update", { thread: { threadId, behavior } });
        expect((yield* read("helper")).behavior).toEqual({
          threadId: "helper",
          behavior: "follow",
          applies: "follow",
          decidedBy: "one",
          daily: true,
        });

        const thread = { threadId: "one", behavior: "off" };
        const planned = yield* old.call("t3_backup_settings_update", { thread, dryRun: true });
        expect(planned).toMatchObject({ changed: false, thread: { applies: "off", daily: false } });
        expect((yield* read("one")).behavior).toMatchObject({ behavior: "follow" });
        const off = yield* set("one", "off");
        expect(off).toMatchObject({ changed: true, thread: { behavior: "off", daily: false } });
        expect(off.effects).toEqual([expect.stringContaining("already saved stay")]);
        expect((yield* read("helper")).behavior).toMatchObject({
          behavior: "follow",
          applies: "off",
          decidedBy: "one",
          daily: false,
        });
        expect((yield* set("helper", "on")).thread).toMatchObject({
          applies: "on",
          decidedBy: null,
          daily: true,
        });

        yield* old.run(carryOn("one", LATER));
        yield* old.backUp;
        expect(yield* read("one")).toMatchObject({ versions: [{}], changedSince: true });
        // Asked for by name, as "Back up now" in its menu does.
        yield* old.call("t3_backup_start", { threadIds: ["one"] });
        yield* old.settle;
        expect(yield* read("one")).toMatchObject({ versions: [{}, {}], changedSince: false });
        expect(yield* old.asked).toEqual([]);

        yield* old.call("t3_backup_settings_update", { automatic: false });
        expect((yield* set("one", "on")).thread).toMatchObject({ applies: "on", daily: true });
        expect((yield* set("one", "follow")).thread).toEqual({
          threadId: "one",
          behavior: "follow",
          applies: "follow",
          decidedBy: null,
          daily: false,
        });
        expect(
          yield* messageOf(old.call("t3_backup_settings_update", { thread, keepVersions: 1 })),
        ).toContain("Make two calls");
        expect(yield* messageOf(set("nowhere", "off"))).toContain("no thread nowhere");
        expect((yield* read("nowhere")).behavior).toBeNull();
        expect((yield* read("one")).behavior).toMatchObject({ behavior: "follow" });
      }).pipe(Effect.scoped, Effect.provide(services)),
  );

  it.live("restores a missing thread, and an earlier version both ways", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const fleet = yield* backedUp;
      const { old, stored } = fleet;
      const fresh = yield* join(fleet, "fresh");
      const { machines, threads } = yield* fresh.call("t3_backup_library");
      expect(machines).toMatchObject([{ label: "old", threads: 2, own: false }]);
      expect(threads.map(({ here }) => here)).toEqual(["absent", "absent"]);
      const only = { threadIds: ["one"], machineId: machines[0]!.environmentId };
      expect(
        (yield* fresh.call("t3_backup_restore", { ...only, dryRun: true })).preview,
      ).toMatchObject({ newThreads: 1 });
      expect(yield* fresh.threadIds).toEqual([]);
      yield* fresh.call("t3_backup_restore", { ...only, dryRun: false });
      expect((yield* fresh.settle).transfer).toMatchObject({ status: "completed", threadsDone: 1 });
      expect(yield* fresh.threadIds).toEqual(["one"]);

      yield* old.run(carryOn("one", LATER));
      yield* old.backUp;
      const { thread } = yield* old.call("t3_backup_status", { threadId: "one" });
      const version = { threadIds: ["one"], versionId: thread!.versions[1]!.id };
      expect(
        yield* messageOf(old.call("t3_backup_restore", { ...version, dryRun: true })),
      ).toContain("Ask the user which");
      yield* old.call("t3_backup_restore", { ...version, mode: "copy", dryRun: false });
      yield* old.settle;
      const copy = (yield* old.threadIds).find((id) => id.startsWith("one-"))!;
      expect(yield* old.count(copy)).toBe(1);

      const replace = { ...version, mode: "replace" };
      const preview = yield* old.call("t3_backup_restore", { ...replace, dryRun: true });
      expect(preview.exact?.threads).toMatchObject([{ threadId: "one", messagesHere: 2 }]);
      expect(preview.effects?.[0]).toContain("backed up first");

      yield* old.call("t3_backup_restore", { ...replace, dryRun: false });
      expect((yield* old.settle).transfer).toMatchObject({ status: "completed" });
      expect(yield* old.count("one")).toBe(1);

      // The copy made first does not arrive, so the thread stays.
      yield* old.run(carryOn("one", LATEST, "again"));
      yield* fs.chmod(`${stored("old")}/objects`, 0o500);
      yield* old.call("t3_backup_restore", { ...replace, dryRun: false });
      expect((yield* old.settle).transfer).toMatchObject({ status: "failed" });
      expect(yield* old.count("one")).toBe(2);
      yield* fs.chmod(`${stored("old")}/objects`, 0o700);
    }).pipe(Effect.scoped, Effect.provide(services)),
  );

  it.live(
    "deletes one machine's backups only when the user says so, and warns about the only copy",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const fleet = yield* backedUp;
        const { old, stored } = fleet;
        const other = yield* join(fleet, "other");
        const target = { machineId: old.descriptor.environmentId };
        const addAgent = (id: string) =>
          old.run(
            Effect.andThen(
              seedThread(id),
              Effect.flatMap(
                SqlClient.SqlClient,
                (sql) =>
                  sql`UPDATE orchestration_v2_projection_threads
                    SET payload_json = json_set(payload_json, '$.lineage.parentThreadId', 'one',
                      '$.lineage.relationshipToParent', 'subagent')
                    WHERE thread_id = ${id}`,
              ),
            ),
          );
        yield* addAgent("agent");
        yield* old.backUp;
        const only = yield* other.call("t3_backup_delete", { ...target, dryRun: true });
        expect(only.preview).toMatchObject({ refusal: null, onlyCopyCount: 2 });
        yield* Ref.set(other.answer, false);
        yield* other.asked;
        expect(
          yield* messageOf(other.call("t3_backup_delete", { ...target, dryRun: false })),
        ).toContain("did not confirm");
        expect(yield* other.asked).toEqual([
          expect.stringContaining("no other copy was found of 2 threads"),
        ]);
        expect(yield* fs.exists(`${stored("old")}/manifest`)).toBe(true);

        yield* other.call("t3_backup_restore", { dryRun: false });
        yield* other.settle;
        yield* other.backUp;
        const { preview, confirmation } = yield* other.call("t3_backup_delete", {
          ...target,
          dryRun: true,
        });
        expect(preview).toMatchObject({ refusal: null, threads: 2, versions: 3, onlyCopyCount: 0 });
        expect(confirmation!.question).not.toContain("no other copy was found");
        expect(
          yield* messageOf(
            other.call("t3_backup_delete", {
              ...target,
              dryRun: false,
              approved: confirmation!.id,
            }),
          ),
        ).toContain("set by T3 Code itself");
        yield* Ref.set(other.answer, false);
        expect(
          yield* messageOf(other.call("t3_backup_delete", { ...target, dryRun: false })),
        ).toContain("did not confirm");
        expect(yield* fs.exists(`${stored("old")}/manifest`)).toBe(true);

        // Its thread has another copy, so only the agent's own thread is lost.
        yield* addAgent("newer-agent");
        yield* old.backUp;
        yield* Ref.set(other.answer, true);
        yield* other.asked;
        expect(yield* other.call("t3_backup_delete", { ...target, dryRun: false })).toMatchObject({
          deleted: true,
          preview: { onlyCopies: [{ threadId: "newer-agent" }], onlyCopyCount: 1 },
        });
        expect(yield* other.asked).toEqual([
          expect.stringContaining("Delete all backups of old from nas?"),
        ]);
        expect(yield* fs.exists(stored("old"))).toBe(false);
        expect(yield* fs.exists(`${stored("other")}/manifest`)).toBe(true);

        yield* other.backUp;
        const fresh = yield* join(fleet, "fresh");
        const last = { machineId: other.descriptor.environmentId, dryRun: false };
        // One that lives on the device is not a backup, so nobody can delete it this way.
        yield* other.backups.storeThreads([ThreadId.make("one")]);
        yield* other.settle;
        expect(yield* messageOf(fresh.call("t3_backup_delete", last))).toContain("on no machine");
        yield* other.backups.bringBackThreads([ThreadId.make("one")]);
        yield* other.settle;
        expect(yield* fresh.asked).toEqual([]);

        expect(yield* fresh.call("t3_backup_delete", last)).toMatchObject({
          deleted: true,
          preview: { onlyCopyCount: 2 },
        });
        expect(yield* fresh.asked).toEqual([
          expect.stringContaining("no other copy was found of 2 threads"),
        ]);
        expect(yield* fs.exists(stored("other"))).toBe(false);
      }).pipe(Effect.scoped, Effect.provide(services)),
  );

  it.live("never lets an agent have or send a recovery code or a password", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { old, setUp, code, machine, ears } = yield* backedUp;
      expect(setUp.changed).toBe(true);
      expect(setUp.effects[0]).toContain("Recovery code → Show…");

      const fresh = yield* machine("fresh");
      const deviceId = yield* fresh.addDevice;
      expect(yield* messageOf(fresh.call("t3_backup_settings_update", { deviceId }))).toContain(
        "request_secret",
      );
      const use = (recoveryCodeRef: string) =>
        fresh.call("t3_backup_settings_update", { deviceId, recoveryCodeRef });
      // Not through `call`, which notes what was sent.
      const other = code.startsWith("A") ? code.replace("A", "B") : `A${code.slice(1)}`;
      const wrong = yield* fresh.type(other);
      expect(yield* messageOf(use(wrong))).toContain("doesn't open these backups");
      expect(yield* messageOf(use(wrong))).not.toContain("doesn't open");
      expect(yield* messageOf(use(yield* fresh.type(code, 0)))).toMatch(/expired|no longer/);
      expect((yield* fresh.settle).settings?.deviceId).toBeNull();
      // Asked for as a file, it is not written to one.
      const given = yield* fresh.typeForFile(`Recovery code: ${code}`);
      expect(given).toEqual({ secretRef: expect.stringMatching(/^secret-ref:/) });
      expect(yield* fs.exists(`${fresh.config.secretsDir}/files`)).toBe(false);
      const right = yield* fresh.type(code);
      expect((yield* use(right)).settings.deviceId).toBe(deviceId);
      expect(yield* fresh.backups.recoveryCode).toBe(code);
      expect(yield* messageOf(use(right))).not.toBe("");

      const heard = yield* ears.everything;
      const files = yield* Effect.forEach([old, fresh], ({ config }) =>
        Effect.gen(function* () {
          const names = yield* fs.readDirectory(config.stateDir, { recursive: true });
          const texts = yield* Effect.forEach(
            names.map((name) => `${config.stateDir}/${name}`),
            (file) =>
              file.startsWith(config.secretsDir)
                ? Effect.succeed("")
                : fs.readFileString(file, "latin1").pipe(Effect.orElseSucceed(() => "")),
          );
          expect(texts.length).toBeGreaterThan(3);
          return texts.join("\n");
        }),
      );
      expect(heard).toContain("request_secret");
      for (const [where, text] of [heard, ...files].entries()) {
        for (const [which, secret] of [code, code.replaceAll("-", ""), other, PASSWORD].entries()) {
          const at = text.indexOf(secret);
          expect([where, which, at < 0 ? "" : text.slice(Math.max(0, at - 300), at)]).toEqual([
            where,
            which,
            "",
          ]);
        }
      }
    }).pipe(Effect.scoped, Effect.provide(services)),
  );

  it.live("refuses a plain code without repeating it", () =>
    Effect.gen(function* () {
      const { old, code, deviceId } = yield* backedUp;
      for (const args of [{ recoveryCodeRef: code }, { recoveryCode: code }]) {
        const message = yield* messageOf(
          old.call("t3_backup_settings_update", { deviceId, ...args }),
        );
        expect(message).toContain("not used");
        expect(message).not.toContain(code);
      }
      const message = yield* messageOf(
        old.call("t3_storage_device_update", {
          device: { ...nas, folder: "else" },
          passwordRef: PASSWORD,
        }),
      );
      expect(message).not.toContain(PASSWORD);
    }).pipe(Effect.scoped, Effect.provide(services)),
  );

  it.live("adds a device only with a host key the user trusts, and its password", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { home, machine } = yield* makeFleet;
      const mac = yield* machine("mac", { sharesCertificates: true });
      const add = { device: nas };
      const planned = yield* mac.call("t3_storage_device_update", { ...add, dryRun: true });
      expect(planned).toMatchObject({ needsPassword: true, changed: false });
      expect(planned.confirmation?.question).toMatch(/SHA256:/);
      expect(planned.effects.join(" ")).toMatch(/signing certificates/);
      expect(yield* messageOf(mac.call("t3_storage_device_update", add))).toContain(
        "request_secret",
      );

      yield* Ref.set(mac.answer, false);
      const passwordRef = yield* mac.type(PASSWORD);
      expect(
        yield* messageOf(mac.call("t3_storage_device_update", { ...add, passwordRef })),
      ).toContain("did not confirm");
      expect(yield* fs.exists(`${home}/.ssh`)).toBe(false);
      yield* Ref.set(mac.answer, true);
      yield* mac.asked;
      const { device } = yield* mac.call("t3_storage_device_update", { ...add, passwordRef });
      expect(yield* mac.asked).toHaveLength(1);
      expect(device).toMatchObject({ label: "nas", host: "nas.local" });
      const deviceId = device!.id;
      const wrong = yield* mac.type("wrong");
      yield* fs.remove(`${home}/.ssh`, { recursive: true });
      expect(
        yield* messageOf(
          mac.call("t3_storage_device_update", { deviceId, device: {}, passwordRef: wrong }),
        ),
      ).toContain("did not accept");

      // Another key answers: nothing goes there until the user trusts that one too.
      yield* fs.writeFileString(`${home}/${HOST_KEY_FILE}`, "YW5vdGhlciBrZXk=");
      expect((yield* mac.call("t3_storage_devices_read")).devices[0]).toMatchObject({
        status: "unreachable",
      });
      const again = { deviceId, device: {}, passwordRef: yield* mac.type(PASSWORD) };
      yield* Ref.set(mac.answer, false);
      yield* messageOf(mac.call("t3_storage_device_update", again));
      expect(yield* mac.asked).toEqual([expect.stringContaining("not the one trusted before")]);
      expect(yield* fs.exists(`${home}/.ssh`)).toBe(false);
      yield* Ref.set(mac.answer, true);
      yield* mac.call("t3_storage_device_update", again);
      expect((yield* mac.call("t3_storage_devices_read")).devices[0]).toMatchObject({
        id: deviceId,
        status: "reachable",
      });
    }).pipe(Effect.scoped, Effect.provide(services)),
  );

  it.live("changes and removes a device without losing what lives on it", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { home, old, deviceId } = yield* backedUp;
      const change = (device: unknown) =>
        old.call("t3_storage_device_update", { deviceId, device });
      expect((yield* change({ label: "attic nas" })).device).toMatchObject({ label: "attic nas" });
      expect(yield* messageOf(change({ folder: "elsewhere" }))).toContain("not at that place");
      yield* fs.copy(`${home}/shared`, `${home}/stale`);
      yield* old.run(carryOn("two", LATER));
      yield* old.backUp;
      expect(yield* messageOf(change({ folder: "stale" }))).toContain("not at that place");
      yield* fs.copy(`${home}/shared`, `${home}/moved`);
      expect((yield* change({ folder: "moved" })).device).toMatchObject({ folder: "moved" });
      expect((yield* old.backUp).status).toMatchObject({ error: null, state: "ready" });

      yield* old.backups.storeThreads([ThreadId.make("one")]);
      yield* old.settle;
      expect(yield* messageOf(change(null))).toContain("t3_thread_store");
      yield* old.backups.bringBackThreads([ThreadId.make("one")]);
      yield* old.settle;
      yield* old.asked;
      const removed = yield* change(null);
      expect(yield* old.asked).toEqual([expect.stringContaining("Remove the storage device")]);
      expect(removed).toMatchObject({ device: null, changed: true });
      expect((yield* old.settle).settings?.deviceId).toBeNull();
      expect(yield* fs.exists(`${home}/moved/thread-backups/vault.json`)).toBe(true);
    }).pipe(Effect.scoped, Effect.provide(services)),
  );

  it.live("asks before a device that other machines use moves, and adds no place twice", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { home, old, deviceId, machine } = yield* backedUp;
      const other = yield* machine("other");
      yield* learnDevices(other, old);
      expect(
        yield* messageOf(other.call("t3_storage_device_update", { device: nas, dryRun: true })),
      ).toContain("through a linked machine");

      yield* fs.copy(`${home}/shared`, `${home}/moved`);
      yield* Ref.set(old.answer, false);
      const move = { deviceId, device: { folder: "moved" } };
      expect(yield* messageOf(old.call("t3_storage_device_update", move))).toContain(
        "did not confirm",
      );
      expect(yield* old.asked).toEqual([expect.stringContaining("for other machines too?")]);

      // Connecting again, such as after a reinstall, does not make it forget who uses it.
      yield* Ref.set(old.answer, true);
      yield* fs.remove(`${home}/.ssh`, { recursive: true });
      const passwordRef = yield* old.type(PASSWORD);
      yield* old.call("t3_storage_device_update", { deviceId, device: {}, passwordRef });
      expect((yield* other.call("t3_storage_devices_read")).devices[0]).toMatchObject({
        status: "reachable",
      });
      yield* Ref.set(old.answer, false);
      yield* messageOf(old.call("t3_storage_device_update", { deviceId, device: null }));
      expect(yield* old.asked).toEqual([
        expect.stringContaining("1 linked machine uses it through old"),
      ]);
    }).pipe(Effect.scoped, Effect.provide(services)),
  );

  it.live("keeps backups on when Settings adds a place that a linked machine shares", () =>
    Effect.gen(function* () {
      const { old, deviceId, code, machine } = yield* backedUp;
      const other = yield* machine("other");
      const devices = yield* learnDevices(other, old);
      yield* other.call("t3_backup_settings_update", {
        deviceId,
        recoveryCodeRef: yield* other.type(code),
      });
      const password = Redacted.make(PASSWORD);
      const added = yield* Effect.result(devices.add({ ...nas, port: null, password }));
      expect((yield* other.backUp).status).toMatchObject({ error: null, state: "ready" });
      expect(Result.isFailure(added) && added.failure.reason).toBe("already_added");

      // Nor may another device take its place.
      const spare = yield* devices.add({ ...nas, port: null, folder: "spare" });
      const moved = yield* Effect.result(
        other.backups.changeDevice(spare.id, { folder: nas.folder }),
      );
      expect(Result.isFailure(moved) && moved.failure.reason).toBe("already_added");
      yield* other.call("t3_storage_device_update", {
        deviceId: spare.id,
        device: { folder: "attic" },
      });
      expect((yield* other.backUp).status).toMatchObject({ error: null, state: "ready" });
    }).pipe(Effect.scoped, Effect.provide(services)),
  );

  it.live("keeps working when two machines that each added a place are linked", () =>
    Effect.gen(function* () {
      const fleet = yield* backedUp;
      const { old } = fleet;
      const other = yield* join(fleet, "other");
      const devices = yield* learnDevices(other, old);
      expect((yield* other.backUp).status).toMatchObject({ error: null, state: "ready" });
      const again = { deviceId: other.deviceId, device: {} };
      yield* other.call("t3_storage_device_update", again);

      // Without its own, it goes on with the linked machine's, which needs the same key.
      yield* other.backups.removeDevice(other.deviceId);
      expect(yield* devices.list).toMatchObject([
        { id: fleet.deviceId, status: "reachable", sharedBy: { label: "old" } },
      ]);
    }).pipe(Effect.scoped, Effect.provide(services)),
  );

  it.live("does all of it on a linked machine with full access, asking the user here", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const fleet = yield* backedUp;
      const { old, code, link, stored, ears } = fleet;
      const there = yield* fleet.machine("there");
      const on = yield* link(old, there, "full-access");

      const passwordRef = yield* old.type(PASSWORD);
      const { device } = yield* old.call("t3_storage_device_update", {
        ...on,
        device: nas,
        passwordRef,
      });
      expect(yield* old.asked).toEqual([expect.stringContaining("Trust the storage device")]);
      const deviceId = device!.id;
      expect(
        yield* messageOf(old.call("t3_backup_settings_update", { ...on, deviceId })),
      ).toContain("request_secret");
      expect(
        yield* messageOf(
          old.call("t3_backup_settings_update", {
            ...on,
            deviceId,
            recoveryCodeRef: yield* old.type(`${code}A`),
          }),
        ),
      ).toContain("doesn't open these backups");
      const set = yield* old.call("t3_backup_settings_update", {
        ...on,
        deviceId,
        recoveryCodeRef: yield* old.type(code),
      });
      expect(set.settings.deviceId).toBe(deviceId);
      expect(yield* there.backups.recoveryCode).toBe(code);

      yield* old.call("t3_backup_restore", { ...on, dryRun: false });
      expect((yield* old.call("t3_backup_status", { ...on, wait: true })).transfer).toMatchObject({
        status: "completed",
        threadsDone: 2,
      });
      yield* old.call("t3_backup_start", on);
      yield* old.call("t3_backup_status", { ...on, wait: true });
      yield* old.run(carryOn("one", LATER));
      yield* old.backUp;
      yield* old.call("t3_backup_catch_up", on);
      expect((yield* old.call("t3_backup_status", { ...on, wait: true })).transfer).toMatchObject({
        caughtUpThreads: 1,
      });
      expect(yield* there.count("one")).toBe(2);
      expect((yield* old.call("t3_backup_library", on)).machines).toHaveLength(2);
      for (const behavior of ["off", "on", "follow"]) {
        const thread = { threadId: "one", behavior };
        yield* old.call("t3_backup_settings_update", { ...on, thread });
        const expected = { thread: { behavior: { behavior, daily: behavior !== "off" } } };
        expect(yield* old.call("t3_backup_status", { ...on, threadId: "one" })).toMatchObject(
          expected,
        );
        expect(yield* there.call("t3_backup_status", { threadId: "one" })).toMatchObject(expected);
        expect((yield* old.backups.behavior(ThreadId.make("one"))).behavior).toBe("follow");
      }

      const target = { ...on, machineId: there.descriptor.environmentId, dryRun: false };
      yield* Ref.set(old.answer, false);
      expect(yield* messageOf(old.call("t3_backup_delete", target))).toContain("did not confirm");
      expect(yield* fs.exists(stored("there"))).toBe(true);
      yield* Ref.set(old.answer, true);
      expect(yield* old.call("t3_backup_delete", target)).toMatchObject({ deleted: true });
      expect(yield* fs.exists(stored("there"))).toBe(false);
      expect(yield* fs.exists(`${stored("old")}/manifest`)).toBe(true);

      yield* old.asked;
      yield* old.call("t3_storage_device_update", { ...on, deviceId, device: null });
      expect(yield* old.asked).toEqual([expect.stringContaining("there then has no backups")]);
      expect(yield* there.asked).toEqual([]);
      const heard = yield* ears.everything;
      for (const secret of [code, code.replaceAll("-", ""), PASSWORD]) {
        expect(heard.includes(secret)).toBe(false);
      }
    }).pipe(Effect.scoped, Effect.provide(services)),
  );

  it.live("moves a linked machine's threads to the storage device and back", () =>
    Effect.gen(function* () {
      const fleet = yield* backedUp;
      const { old } = fleet;
      const laptop = yield* fleet.machine("laptop");
      const on = yield* fleet.link(laptop, old, "full-access");
      const one = { ...on, threadIds: ["one"] };
      const settled = laptop.call("t3_backup_status", { ...on, wait: true });
      const livesOn = (id: string) =>
        Context.get(old.context, SqlClient.SqlClient)
          .unsafe<{ readonly storedOn: string | null }>(
            `SELECT payload_json ->> '$.storedOn.label' AS storedOn
             FROM orchestration_v2_projection_threads WHERE thread_id = ?`,
            [id],
          )
          .pipe(Effect.map((rows) => rows[0]!.storedOn));

      yield* laptop.call("t3_thread_store", { ...one, to: "device" });
      expect((yield* settled).status.job).toMatchObject({ kind: "store", status: "completed" });
      expect([yield* livesOn("one"), yield* livesOn("two")]).toEqual(["nas", null]);
      expect(yield* messageOf(laptop.call("t3_thread_store", { ...one, to: "device" }))).toContain(
        "does not live on this machine",
      );

      yield* laptop.call("t3_thread_store", { ...one, to: "here" });
      expect((yield* settled).status.job).toMatchObject({
        kind: "bring-back",
        status: "completed",
      });
      expect(yield* livesOn("one")).toBeNull();

      yield* old.run(carryOn("one", LATER, "later", true));
      expect(yield* messageOf(laptop.call("t3_thread_store", { ...one, to: "device" }))).toContain(
        "is running",
      );
    }).pipe(Effect.scoped, Effect.provide(services)),
  );

  it.live("says so when the linked machine has backups off, whatever is on here", () =>
    Effect.gen(function* () {
      const fleet = yield* backedUp;
      const { old } = fleet;
      const off = yield* fleet.link(old, yield* fleet.machine("laptop"), "full-access");
      expect(
        yield* messageOf(old.call("t3_thread_store", { ...off, threadIds: ["one"], to: "device" })),
      ).toContain("Thread backups are off");
      yield* old.call("t3_thread_store", { ...off, threadIds: ["one"], to: "here" });
      const { job } = (yield* old.call("t3_backup_status", { ...off, wait: true })).status;
      expect(job).toMatchObject({
        status: "failed",
        error: expect.stringContaining("Thread backups are off"),
      });
    }).pipe(Effect.scoped, Effect.provide(services)),
  );

  it.live("deletes a thread only once the user says so, here and on a linked machine", () =>
    Effect.gen(function* () {
      const fleet = yield* backedUp;
      const { old } = fleet;
      const laptop = yield* fleet.machine("laptop");
      const on = yield* fleet.link(laptop, old, "full-access");
      const today = DateTime.formatIsoDateUtc(yield* DateTime.now);
      old.shells.set("one", { title: "First\nWARNING: thread", activeRunId: null });

      for (const [agent, where] of [
        [old, {}],
        [laptop, on],
      ] as const) {
        const remove = agent.call("t3_thread_delete", { ...where, threadId: "one" });
        yield* Ref.set(agent.answer, false);
        expect(yield* messageOf(remove)).toContain("did not confirm");
        expect(yield* agent.asked).toEqual([
          [
            "Delete the thread “First WARNING: thread” on old?",
            `nas has a backup of it from ${today}. It can be restored for 30 days.`,
          ].join("\n"),
        ]);

        yield* Ref.set(agent.answer, true);
        yield* Ref.set(
          agent.whileAsked,
          Effect.sync(() => {
            old.shells.set("one", { title: "First", latestRunId: RunId.make("run:new") });
          }),
        );
        expect(yield* messageOf(remove)).toContain("no longer what the user confirmed");
        yield* Ref.set(agent.whileAsked, Effect.void);
        yield* agent.asked;
        expect(old.deleted).toEqual([]);

        expect(yield* remove).toMatchObject({ deleted: true });
        expect(old.deleted.splice(0)).toEqual(["one"]);
        expect(yield* agent.asked).toHaveLength(1);
        old.shells.set("one", { title: "First\nWARNING: thread", activeRunId: null });
      }
      expect(
        yield* messageOf(old.call("t3_thread_delete", { threadId: "one", approved: "yes" })),
      ).toContain("is set by T3 Code itself");
    }).pipe(Effect.scoped, Effect.provide(services)),
  );

  it.live("says what goes with a deleted thread, and whether anything is left of it", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const fleet = yield* backedUp;
      const { old } = fleet;
      const other = yield* join(fleet, "other");
      yield* Ref.set(old.answer, false);
      yield* Ref.set(other.answer, false);
      const question = Effect.fn("test.question")(function* (machine: typeof old, id: string) {
        yield* messageOf(machine.call("t3_thread_delete", { threadId: id }));
        return (yield* machine.asked)[0]!.split("\n").slice(1);
      });
      const idle = { activeRunId: null };
      const child = (parentThreadId: string, sideChat: boolean) => ({
        lineage: {
          rootThreadId: ThreadId.make(parentThreadId),
          parentThreadId: ThreadId.make(parentThreadId),
          relationshipToParent: sideChat ? ("fork" as const) : ("subagent" as const),
          sideChat,
        },
      });
      old.shells.set("two-a", child("two", false));
      old.shells.set("two-b", { ...child("two", false), ...idle });
      old.shells.set("two-c", { ...child("two", true), ...idle });
      yield* old.run(carryOn("two", LATER));
      expect((yield* question(old, "two")).slice(1)).toEqual([
        "That backup does not have its latest messages.",
        "It is still working, and that stops.",
        "2 subagents and 1 side chat go with it, 1 still working.",
      ]);

      // Nothing saved yet, then saved by another machine only.
      yield* old.run(seedThread("new"));
      for (const id of ["one", "new"]) old.shells.set(id, idle);
      const lost = "no other copy of it was found. Unless another machine still has it, it is gone";
      expect(yield* question(old, "new")).toEqual([expect.stringContaining(`WARNING: ${lost}`)]);
      other.shells.set("one", idle);
      expect(yield* question(other, "one")).toEqual(["Its copy on old stays."]);

      yield* old.call("t3_thread_store", { threadIds: ["one"], to: "device" });
      yield* old.settle;
      old.shells.set("one", { ...idle, storedOn: { deviceId: "x", label: "nas" } as never });
      expect(yield* question(old, "one")).toEqual([
        "It lives on nas, and goes from there too. It can be restored for 30 days.",
      ]);

      const off = yield* fleet.machine("off");
      yield* off.run(
        seedProject("widgets", `${fleet.root}/w`).pipe(Effect.andThen(seedThread("one"))),
      );
      yield* Ref.set(off.answer, false);
      off.shells.set("one", idle);
      expect(yield* question(off, "one")).toEqual([
        `WARNING: ${lost} for good. Thread backups are off on off.`,
      ]);

      yield* fs.rename(`${fleet.home}/shared`, `${fleet.home}/away`);
      expect(yield* question(old, "one")).toEqual([
        expect.stringMatching(
          /^WARNING: T3 Code could not check for a backup of it\. .*for good\.$/,
        ),
      ]);
      expect([...old.deleted, ...other.deleted, ...off.deleted]).toEqual([]);
    }).pipe(Effect.scoped, Effect.provide(services)),
  );

  it.live("keeps the user's own files on a device: finds, copies, moves and deletes them", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { home: link, machine } = yield* makeFleet;
      const mac = yield* machine("mac");
      const deviceId = yield* mac.addDevice;
      const home = yield* fs.realPath(link);
      const work = yield* fs.makeTempDirectoryScoped({ prefix: "t3-storage-files-" });
      const copy = (to: "device" | "here", localPath: string, devicePath: string, more = {}) =>
        mac.call("t3_storage_files_copy", {
          deviceId,
          to,
          localPath: `${work}/${localPath}`,
          devicePath,
          ...more,
        });
      const list = (args = {}) => mac.call("t3_storage_files_list", { deviceId, ...args });
      // Agents look for a name among the linked machines first.
      expect(PeerForwarding.notListedHint("mac")).toContain("t3_storage_devices_read");
      const page = "-it's a $(page) `here`.html";
      const bytes = Buffer.from(Array.from({ length: 300_000 }, (_, index) => (index * 7) % 256));
      yield* fs.writeFile(`${work}/${page}`, bytes);
      yield* fs.makeDirectory(`${work}/site/img`, { recursive: true });
      yield* fs.writeFileString(`${work}/site/index.html`, "home");
      yield* fs.writeFileString(`${work}/site/img/a.svg`, "<svg/>");

      // Into an existing folder, and to a name in folders that are not there yet.
      yield* fs.makeDirectory(`${home}/Documents`);
      const documents = `${home}/Documents`;
      expect(yield* copy("device", page, "~/Documents")).toEqual({
        path: `${documents}/${page}`,
        type: "file",
      });
      expect(yield* copy("device", "site", "Documents/web/my site")).toEqual({
        path: `${documents}/web/my site`,
        type: "folder",
      });
      expect(yield* fs.readFile(`${documents}/${page}`)).toEqual(bytes);
      expect(yield* fs.readFileString(`${documents}/web/my site/img/a.svg`)).toBe("<svg/>");
      expect(yield* list({ path: documents })).toMatchObject({
        path: documents,
        entries: [
          { name: page, type: "file", bytes: bytes.length },
          { name: "web", type: "folder", bytes: null },
        ],
        more: 0,
        freeBytes: expect.any(Number),
      });
      expect((yield* list({ query: "*.SVG" })).entries.map(({ name }) => name)).toEqual([
        "Documents/web/my site/img/a.svg",
      ]);
      expect(yield* messageOf(list({ path: "nowhere" }))).toContain("There is no nowhere");

      // What is there stays, unless it is a file the call may replace.
      yield* fs.writeFileString(`${work}/${page}`, "second");
      expect(yield* messageOf(copy("device", page, "Documents"))).toContain("already exists");
      expect(
        yield* messageOf(
          copy("device", "site", "Documents/web/my site/index.html", { replace: true }),
        ),
      ).toContain("already exists");
      expect(yield* fs.readFile(`${documents}/${page}`)).toEqual(bytes);
      yield* copy("device", page, "Documents", { replace: true });
      expect(yield* fs.readFileString(`${documents}/${page}`)).toBe("second");

      // One unreadable file fails the whole copy.
      yield* fs.chmod(`${work}/site/img/a.svg`, 0o000);
      expect(yield* messageOf(copy("device", "site", "Documents/partial"))).toContain("a.svg");
      expect(yield* fs.exists(`${documents}/partial`)).toBe(false);

      // And back.
      expect(yield* copy("here", "back/", "Documents/web/my site")).toEqual({
        path: `${work}/back/my site`,
        type: "folder",
      });
      expect(yield* fs.readFileString(`${work}/back/my site/img/a.svg`)).toBe("<svg/>");
      expect(yield* messageOf(copy("here", page, `Documents/${page}`))).toContain("already exists");
      yield* copy("here", "renamed.html", `Documents/${page}`);
      expect(yield* fs.readFileString(`${work}/renamed.html`)).toBe("second");

      expect(
        yield* mac.call("t3_storage_files_move", {
          deviceId,
          from: `Documents/${page}`,
          to: "Archive/2027/page.html",
        }),
      ).toEqual({ path: `${home}/Archive/2027/page.html` });
      expect(
        yield* messageOf(
          mac.call("t3_storage_files_move", {
            deviceId,
            from: "Archive/2027/page.html",
            to: "Documents/web/my site/index.html",
          }),
        ),
      ).toContain("already exists");

      const paths = ["Archive/2027/page.html", "Documents/web"];
      yield* Ref.set(mac.answer, false);
      yield* mac.asked;
      expect(yield* messageOf(mac.call("t3_storage_files_delete", { deviceId, paths }))).toContain(
        "did not confirm",
      );
      expect(yield* mac.asked).toEqual([
        `Delete these 2 from nas?\n- ${home}/Archive/2027/page.html\n- ${documents}/web (folder with 2 files)\nThis cannot be undone.`,
      ]);
      expect(yield* fs.exists(`${documents}/web`)).toBe(true);
      yield* Ref.set(mac.answer, true);
      // More went in while the user was asked: that is not what they confirmed.
      yield* Ref.set(
        mac.whileAsked,
        fs.writeFileString(`${documents}/web/new.txt`, "new").pipe(Effect.orDie),
      );
      expect(yield* messageOf(mac.call("t3_storage_files_delete", { deviceId, paths }))).toContain(
        "no longer what the user confirmed",
      );
      yield* Ref.set(mac.whileAsked, Effect.void);
      yield* mac.call("t3_storage_files_delete", { deviceId, paths });
      expect(yield* fs.readDirectory(documents)).toEqual([]);

      // No half copies anywhere.
      const left = [
        ...(yield* fs.readDirectory(home, { recursive: true })),
        ...(yield* fs.readDirectory(work, { recursive: true })),
      ];
      expect(left.filter((name) => name.includes(".t3code-copy"))).toEqual([]);
    }).pipe(Effect.scoped, Effect.provide(services)),
  );

  it.live("leaves T3 Code's own files and the login on a device alone", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { old, home, deviceId } = yield* backedUp;
      const before = (yield* fs.readDirectory(home, { recursive: true })).toSorted();
      const work = yield* fs.makeTempDirectoryScoped({ prefix: "t3-storage-files-" });
      yield* fs.writeFileString(`${work}/file`, "file");
      yield* fs.symlink(`${home}/shared`, `${home}/alias`);
      yield* old.asked;
      const own = [
        ".ssh/authorized_keys",
        ".ssh",
        "shared/thread-backups/vault.json",
        "shared/thread-backups",
        "shared",
        "alias/thread-backups",
        "shared/../shared/thread-backups",
        ".",
        "/",
      ];
      for (const path of own) {
        expect(
          yield* messageOf(old.call("t3_storage_files_delete", { deviceId, paths: [path] })),
        ).toContain("T3 Code keeps");
        expect(
          yield* messageOf(
            old.call("t3_storage_files_move", { deviceId, from: path, to: "elsewhere" }),
          ),
        ).toContain("T3 Code keeps");
      }
      for (const devicePath of [".ssh/authorized_keys", "shared/thread-backups/vault.json"]) {
        expect(
          yield* messageOf(
            old.call("t3_storage_files_copy", {
              deviceId,
              to: "device",
              localPath: `${work}/file`,
              devicePath,
              replace: true,
            }),
          ),
        ).toContain("T3 Code keeps");
      }
      expect(yield* old.asked).toEqual([]);
      yield* fs.remove(`${home}/alias`);
      expect((yield* fs.readDirectory(home, { recursive: true })).toSorted()).toEqual(before);
      // The user's own files in the same folder are theirs to change.
      yield* fs.writeFileString(`${home}/shared/notes.txt`, "notes");
      yield* old.call("t3_storage_files_delete", { deviceId, paths: ["shared/notes.txt"] });
      expect(yield* fs.exists(`${home}/shared/notes.txt`)).toBe(false);
    }).pipe(Effect.scoped, Effect.provide(services)),
  );

  it.live("does none of it over a link below full access, or with an older T3 Code", () =>
    Effect.gen(function* () {
      const fleet = yield* backedUp;
      const { old, code, deviceId } = fleet;
      const limited = yield* fleet.machine("limited");
      yield* limited.addDevice;
      const on = yield* fleet.link(limited, old, "auto");
      const secrets = {
        recoveryCodeRef: yield* limited.type(code),
        passwordRef: yield* limited.type(PASSWORD),
      };
      const before = yield* old.call("t3_backup_status", { threadId: "one" });
      const calls = [
        limited.call("t3_backup_start", on),
        limited.call("t3_backup_status", on),
        limited.call("t3_backup_catch_up", on),
        limited.call("t3_backup_catch_up", { ...on, dryRun: true }),
        limited.call("t3_backup_settings_update", { ...on, automatic: false }),
        limited.call("t3_backup_status", { ...on, threadId: "one" }),
        ...["off", "on", "follow"].map((behavior) =>
          limited.call("t3_backup_settings_update", {
            ...on,
            thread: { threadId: "one", behavior },
          }),
        ),
        limited.call("t3_backup_settings_update", {
          ...on,
          deviceId,
          recoveryCodeRef: secrets.recoveryCodeRef,
        }),
        limited.call("t3_backup_library", on),
        limited.call("t3_backup_restore", { ...on, dryRun: false }),
        limited.call("t3_backup_delete", {
          ...on,
          machineId: old.descriptor.environmentId,
          dryRun: false,
        }),
        limited.call("t3_thread_store", { ...on, threadIds: ["one"], to: "device" }),
        limited.call("t3_thread_store", { ...on, threadIds: ["one"], to: "here" }),
        limited.call("t3_thread_delete", { ...on, threadId: "one" }),
        limited.call("t3_storage_devices_read", on),
        limited.call("t3_storage_device_update", {
          ...on,
          device: { ...nas, folder: "else" },
          passwordRef: secrets.passwordRef,
        }),
        limited.call("t3_storage_device_update", { ...on, deviceId, device: null }),
        limited.call("t3_storage_files_copy", {
          ...on,
          deviceId,
          to: "here",
          localPath: "/tmp/never",
          devicePath: "shared",
        }),
      ];
      for (const made of calls) {
        expect(
          Result.isFailure(yield* Effect.result(made as Effect.Effect<unknown, Failure>)),
        ).toBe(true);
      }
      expect(yield* old.call("t3_backup_status", { threadId: "one" })).toEqual(before);
      expect(yield* limited.asked).toHaveLength(1);
      // Refused before it was read, the secret can still be used.
      expect(
        Redacted.value(
          (yield* userSecrets.read("recoveryCodeRef", secrets.recoveryCodeRef).pipe(
            Effect.provideContext(limited.context),
            Effect.provideService(McpInvocationContext.McpInvocationContext, {
              capabilities: new Set(["orchestration"]),
              thread: { threadId: ThreadId.make("thread-of-limited") },
            } as never),
          ))!,
        ),
      ).toBe(code);
    }).pipe(Effect.scoped, Effect.provide(services)),
  );

  it.live("says so when the linked machine's T3 Code is too old", () =>
    Effect.gen(function* () {
      const fleet = yield* makeFleet;
      const here = yield* fleet.machine("here");
      const dated = yield* fleet.machine("dated");
      const there = yield* fleet.link(here, dated, "full-access", false);
      expect(yield* messageOf(here.call("t3_backup_catch_up", there))).toContain("too old");
    }).pipe(Effect.scoped, Effect.provide(services)),
  );
});
