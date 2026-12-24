// oxlint-disable effecttsgo/node-builtin-import -- workflow fixtures build transcript paths
import * as NodePath from "node:path";

import * as ClaudeSdk from "@anthropic-ai/claude-agent-sdk";
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type {
  TaskCreateInput,
  TaskCreateOutput,
  TaskListOutput,
  TaskUpdateInput,
  TaskUpdateOutput,
} from "@anthropic-ai/claude-agent-sdk/sdk-tools";
import { assert, describe, it } from "@effect/vitest";
import {
  CheckpointId,
  MessageId,
  NodeId,
  ProviderSessionId,
  RunAttemptId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { ClaudeSettings } from "@t3tools/contracts/settings";
import { type ModelSelection } from "@t3tools/contracts/modelSelection";
import {
  type OrchestrationV2AppThread,
  type OrchestrationV2PendingBackgroundTask,
  OrchestrationV2ProviderThread,
} from "@t3tools/contracts/orchestrationV2";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import type * as ProviderContinuationRequests from "@t3tools/provider-core/server/ProviderContinuationRequests";
import * as AdapterHarness from "@t3tools/provider-testing/adapterHarness";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as TestClock from "effect/testing/TestClock";

import { type ClaudeModelCatalog } from "../../provider/ClaudeModelCatalog.ts";
import * as ProviderInstallationGate from "../../provider/ProviderInstallationGate.ts";
import * as ClaudeAdapter from "./ClaudeAdapter.ts";
import {
  ClaudeSdkFrames,
  makeFakeClaudeQueryRunner,
  type FakeClaudeQueryController,
  type FakeClaudeQueryOptions,
} from "./ClaudeQueryFake.ts";

const layerAdapterTest = AdapterHarness.testLayer();

const DEFAULT_CLAUDE_SETTINGS = Schema.decodeSync(ClaudeSettings)({});
const CLAUDE_TEST_MODEL_SELECTION: ModelSelection = {
  instanceId: ClaudeAdapter.CLAUDE_DEFAULT_INSTANCE_ID,
  model: "claude-sonnet-4-6",
  options: [{ id: "effort", value: "ultrathink" }],
};
const CLAUDE_TEST_RUNTIME_POLICY = ProviderAdapter.ProviderAdapterRuntimePolicy.make({
  runtimeMode: "full-access",
  interactionMode: "default",
  cwd: "/workspace",
});
const NATIVE_SESSION = "11111111-1111-4111-8111-111111111111";

const NOOP_RESOLVE_SETTINGS: typeof ClaudeSdk.resolveSettings = async () => ({
  effective: {},
  provenance: {},
  sources: [],
});

const encodeJsonString = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const F = ClaudeSdkFrames;

interface ClaudeHarnessOptions {
  readonly checkUsageLimits?: ClaudeAdapter.ClaudeAdapterOptions["checkUsageLimits"];
  readonly subscriptionLimitGuardEnabled?: ClaudeAdapter.ClaudeAdapterOptions["subscriptionLimitGuardEnabled"];
  readonly subscriptionLimitGuardChanges?: ClaudeAdapter.ClaudeAdapterOptions["subscriptionLimitGuardChanges"];
  readonly readThreadSubscriptionLimitGuard?: ClaudeAdapter.ClaudeAdapterOptions["readThreadSubscriptionLimitGuard"];
  readonly threadSubscriptionLimitGuardChanges?: ClaudeAdapter.ClaudeAdapterOptions["threadSubscriptionLimitGuardChanges"];

  readonly settings?: ClaudeSettings;
  readonly environment?: NodeJS.ProcessEnv;
  readonly modelCatalog?: Effect.Effect<ClaudeModelCatalog>;
  readonly routeModelCatalog?: ClaudeAdapter.ClaudeAdapterOptions["routeModelCatalog"];
  readonly onSessionInit?: ClaudeAdapter.ClaudeAdapterOptions["onSessionInit"];
  readonly installationGate?: ProviderInstallationGate.ProviderInstallationGate["Service"];
  readonly resolveSettings?: typeof ClaudeSdk.resolveSettings;
  readonly fileSystem?: FileSystem.FileSystem;
  readonly query?: FakeClaudeQueryOptions;
  readonly threadId?: ThreadId;
  readonly title?: string;
  readonly modelSelection?: ModelSelection;
  readonly runtimePolicy?: Partial<ProviderAdapter.ProviderAdapterRuntimePolicy>;
  readonly promptSuggestions?: boolean;
  readonly backgroundCompaction?: boolean;
}

interface ClaudeTurnOptions {
  readonly attemptId?: RunAttemptId;
  readonly runId?: RunId;
  readonly providerTurnOrdinal?: number;
  readonly nativeThreadHasTurns?: boolean;
  readonly title?: string;
  readonly attachments?: ProviderAdapter.ProviderAdapterTurnMessage["attachments"];
  readonly modelSelection?: ModelSelection;
  readonly runtimePolicy?: Partial<ProviderAdapter.ProviderAdapterRuntimePolicy>;
  readonly providerThread?: OrchestrationV2ProviderThread;
  readonly appThread?: Partial<OrchestrationV2AppThread>;
  readonly appContext?: ProviderAdapter.ProviderAdapterTurnInput["appContext"];
  readonly inlineContextLength?: number;
  readonly createdBy?: ProviderAdapter.ProviderAdapterTurnMessage["createdBy"];
  readonly creationSource?: ProviderAdapter.ProviderAdapterTurnMessage["creationSource"];
}

const makeClaudeHarness = Effect.fn("ClaudeAdapter.test.makeHarness")(function* (
  options: ClaudeHarnessOptions = {},
) {
  const fileSystem = options.fileSystem ?? (yield* FileSystem.FileSystem);
  const path = yield* Path.Path;
  const random = yield* SecureRandom.SecureRandom;
  const idAllocator = yield* IdAllocator.IdAllocatorV2;
  const attachmentsDir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-claude-v2-" });
  const fake = yield* makeFakeClaudeQueryRunner({
    sessionId: NATIVE_SESSION,
    manual: true,
    ...options.query,
  });

  const continuationRequests: Array<ProviderContinuationRequests.ProviderContinuationRequest> = [];
  const continuationChanges = yield* PubSub.unbounded<void>();
  const adapter = yield* ClaudeAdapter.makeClaudeAdapter({
    instanceId: ClaudeAdapter.CLAUDE_DEFAULT_INSTANCE_ID,
    settings: options.settings ?? DEFAULT_CLAUDE_SETTINGS,
    environment: options.environment ?? {},
    attachmentsDir,
    fileSystem,
    path,
    random,
    idAllocator,
    queryRunner: fake.runner,
    resolveSettings: options.resolveSettings ?? NOOP_RESOLVE_SETTINGS,
    ...(options.subscriptionLimitGuardEnabled === undefined
      ? {}
      : {
          subscriptionLimitGuardEnabled: options.subscriptionLimitGuardEnabled,
        }),
    ...(options.subscriptionLimitGuardChanges === undefined
      ? {}
      : {
          subscriptionLimitGuardChanges: options.subscriptionLimitGuardChanges,
        }),
    ...(options.readThreadSubscriptionLimitGuard === undefined
      ? {}
      : {
          readThreadSubscriptionLimitGuard: options.readThreadSubscriptionLimitGuard,
        }),
    ...(options.threadSubscriptionLimitGuardChanges === undefined
      ? {}
      : {
          threadSubscriptionLimitGuardChanges: options.threadSubscriptionLimitGuardChanges,
        }),
    ...(options.checkUsageLimits === undefined
      ? {}
      : { checkUsageLimits: options.checkUsageLimits }),

    ...(options.modelCatalog === undefined ? {} : { modelCatalog: options.modelCatalog }),
    ...(options.routeModelCatalog === undefined
      ? {}
      : { routeModelCatalog: options.routeModelCatalog }),
    ...(options.onSessionInit === undefined ? {} : { onSessionInit: options.onSessionInit }),
    ...(options.installationGate === undefined
      ? {}
      : { installationGate: options.installationGate }),
    continuationRequests: {
      offer: (request) =>
        Effect.sync(() => {
          continuationRequests.push(request);
        }).pipe(Effect.andThen(PubSub.publish(continuationChanges, undefined)), Effect.asVoid),
    },
  });

  const threadId = options.threadId ?? ThreadId.make("thread-claude-test");
  const baseModelSelection = options.modelSelection ?? CLAUDE_TEST_MODEL_SELECTION;
  const baseRuntimePolicy = ProviderAdapter.ProviderAdapterRuntimePolicy.make({
    ...CLAUDE_TEST_RUNTIME_POLICY,
    ...options.runtimePolicy,
  });

  const harness = yield* AdapterHarness.open(adapter, {
    threadId,
    providerSessionId: ProviderSessionId.make("provider-session-claude-test"),
    modelSelection: baseModelSelection,
    runtimePolicy: baseRuntimePolicy,
    promptSuggestions: Effect.succeed(options.promptSuggestions === true),
    backgroundCompaction: Effect.succeed(options.backgroundCompaction === true),
  });
  const thread = yield* harness.ensureThread({
    threadId,
    title: options.title ?? "Claude test thread",
    modelSelection: baseModelSelection,
    runtimePolicy: baseRuntimePolicy,
  });

  let nextOrdinal = 0;
  const buildTurnInput = (text: string, opts: ClaudeTurnOptions = {}) =>
    Effect.gen(function* () {
      const ordinal = opts.providerTurnOrdinal ?? ++nextOrdinal;
      const attemptId = opts.attemptId ?? RunAttemptId.make(`attempt-${threadId}-${ordinal}`);
      const runId = opts.runId ?? RunId.make(`run-${attemptId}`);
      const policy = ProviderAdapter.ProviderAdapterRuntimePolicy.make({
        ...baseRuntimePolicy,
        ...opts.runtimePolicy,
      });
      const modelSelection = opts.modelSelection ?? baseModelSelection;
      const providerThread = opts.providerThread ?? thread.currentProviderThread();
      const now = yield* DateTime.now;
      const appThread: OrchestrationV2AppThread = {
        ...thread.appThread,
        title: opts.title ?? thread.appThread.title,
        runtimeMode: policy.runtimeMode,
        interactionMode: policy.interactionMode,
        modelSelection,
        activeProviderThreadId: providerThread.id,
        updatedAt: now,
        ...opts.appThread,
      };
      return {
        appThread,
        threadId: appThread.id,
        runId,
        runOrdinal: ordinal,
        providerTurnOrdinal: ordinal,
        attemptId,
        rootNodeId: NodeId.make(`node-${attemptId}`),
        providerThread,
        message: {
          createdBy: opts.createdBy ?? "user",
          creationSource: opts.creationSource ?? "web",
          messageId: MessageId.make(`message-${attemptId}`),
          text,
          attachments: opts.attachments ?? [],
        },
        modelSelection,
        runtimePolicy: policy,
        ...(opts.nativeThreadHasTurns === undefined
          ? {}
          : { nativeThreadHasTurns: opts.nativeThreadHasTurns }),
        ...(opts.appContext === undefined ? {} : { appContext: opts.appContext }),
        ...(opts.inlineContextLength === undefined
          ? {}
          : { inlineContextLength: opts.inlineContextLength }),
      } satisfies ProviderAdapter.ProviderAdapterTurnInput;
    });

  const startTurn = (text: string, opts: ClaudeTurnOptions = {}) =>
    Effect.gen(function* () {
      const input = yield* buildTurnInput(text, opts);
      yield* harness.session.startTurn(input);
      return input;
    });

  const startWakeTurn = (text = "Background task completed.", opts: ClaudeTurnOptions = {}) =>
    startTurn(text, { createdBy: "agent", creationSource: "provider", ...opts });

  const steerTurn = (
    turn: ProviderAdapter.ProviderAdapterTurnInput,
    text: string,
    opts: {
      readonly messageId?: MessageId;
      readonly attachments?: ProviderAdapter.ProviderAdapterTurnMessage["attachments"];
      readonly modelSelection?: ModelSelection;
      readonly appContext?: ProviderAdapter.ProviderAdapterTurnInput["appContext"];
    } = {},
  ) =>
    harness.session.steerTurn({
      threadId: turn.threadId,
      runId: turn.runId,
      providerThread: turn.providerThread,
      providerTurnId: idAllocator.derive.providerTurn({
        driver: ClaudeAdapter.CLAUDE_PROVIDER,
        nativeTurnId: `turn:${turn.attemptId}`,
      }),
      message: {
        createdBy: "user",
        creationSource: "web",
        messageId:
          opts.messageId ??
          MessageId.make(`steer-${turn.attemptId}-${fake.controller.offers().length}`),
        text,
        attachments: opts.attachments ?? [],
      },
      ...(opts.modelSelection === undefined ? {} : { modelSelection: opts.modelSelection }),
      ...(opts.appContext === undefined ? {} : { appContext: opts.appContext }),
    });

  const awaitTerminal = (count: number) =>
    harness
      .awaitMatchingEvent(() => harness.terminals().length >= count, `terminal #${count}`)
      .pipe(Effect.map(() => harness.terminals()[count - 1]!));

  const awaitContinuation = (count: number) =>
    Effect.scoped(
      Effect.gen(function* () {
        const sub = yield* PubSub.subscribe(continuationChanges);
        while (continuationRequests.length < count) yield* PubSub.take(sub);
        return continuationRequests[count - 1]!;
      }),
    );

  const lastProviderThread = (): OrchestrationV2ProviderThread =>
    harness.eventsOf("provider_thread.updated").at(-1)?.providerThread ??
    thread.currentProviderThread();

  const lastProviderTurn = () => {
    const event = harness.eventsOf("provider_turn.updated").at(-1);
    if (event === undefined) throw new Error("Expected a provider_turn.updated event.");
    return event.providerTurn;
  };

  const publishedRoster = (): ReadonlyArray<OrchestrationV2PendingBackgroundTask> =>
    harness.eventsOf("provider_thread.updated").at(-1)?.providerThread.pendingBackgroundTasks ?? [];

  const finishTurn = (resultText = "Done.") =>
    Effect.gen(function* () {
      const target = harness.terminals().length + 1;
      yield* fake.controller.emitAndWait(F.result({ result: resultText }));
      return yield* awaitTerminal(target);
    });

  return {
    adapter,
    harness,
    runtime: harness.session,
    thread,
    threadId,
    providerThread: thread.currentProviderThread(),
    attachmentsDir,
    claude: fake.controller as FakeClaudeQueryController,
    continuationRequests,
    hasPendingBackgroundWork: harness.session.hasPendingBackgroundWork!,
    buildTurnInput,
    startTurn,
    startWakeTurn,
    steerTurn,
    finishTurn,
    awaitTerminal,
    awaitContinuation,
    lastProviderThread,
    lastProviderTurn,
    publishedRoster,
  };
});

type ClaudeHarness = Effect.Success<ReturnType<typeof makeClaudeHarness>>;

describe("ClaudeAdapter session recovery and subscription limits", () => {
  it("resets the Bash cwd after each command and tells the agent so", () => {
    const options = ClaudeAdapter.makeClaudeQueryOptions({
      modelSelection: CLAUDE_TEST_MODEL_SELECTION,
      nativeThreadId: "native-thread-shell-cwd",
      resume: false,
      cwd: "/workspace",
      environment: { PATH: "/usr/bin" },
    });
    assert.deepEqual(options.env, {
      PATH: "/usr/bin",
      CLAUDE_BASH_MAINTAIN_PROJECT_WORKING_DIR: "1",
    });
    const systemPrompt = options.systemPrompt as { readonly append?: string };
    assert.include(systemPrompt.append ?? "", "a `cd` does not carry over");
  });
  it.effect("starts the session fresh when its resume finds no transcript", () =>
    Effect.gen(function* () {
      const retry = yield* Deferred.make<void>();
      const h = yield* makeClaudeHarness({
        query: {
          onOffer: (_, _controller, index) =>
            index === 1 ? Deferred.succeed(retry, undefined).pipe(Effect.asVoid) : Effect.void,
        },
      });
      yield* h.startTurn("Continue.", { providerTurnOrdinal: 2, nativeThreadHasTurns: true });
      assert.equal(h.claude.latestOptions()?.resume, NATIVE_SESSION);
      yield* h.claude.emit(
        F.result({
          subtype: "error_during_execution",
          numTurns: 0,
          isError: true,
          errors: [`No conversation found with session ID: ${NATIVE_SESSION}`],
        }),
      );
      yield* Deferred.await(retry);
      assert.equal(h.claude.offers()[1]?.uuid, h.claude.offers()[0]?.uuid);
      assert.equal(h.claude.latestOptions()?.sessionId, NATIVE_SESSION);
      assert.isUndefined(h.claude.latestOptions()?.resume);
      assert.isEmpty(h.harness.terminals());
    }).pipe(Effect.provide(layerAdapterTest)),
  );

  const guardedSelection = {
    ...CLAUDE_TEST_MODEL_SELECTION,
    options: [{ id: "stopAtSubscriptionLimit", value: true }],
  };

  it.effect("application guard overrides an explicit thread Off setting", () =>
    Effect.gen(function* () {
      const now = yield* DateTime.now;
      const resetAt = DateTime.formatIso(DateTime.add(now, { hours: 2 }));
      const h = yield* makeClaudeHarness({
        subscriptionLimitGuardEnabled: Effect.succeed(true),
        checkUsageLimits: Effect.succeed({
          checkedAt: DateTime.formatIso(now),
          windows: [
            {
              id: "five_hour",
              kind: "session",
              label: "Session",
              usedPercent: 100,
              resetsAt: resetAt,
            },
          ],
        }),
      });
      yield* h.startTurn("Continue.", {
        modelSelection: {
          ...guardedSelection,
          options: [{ id: "stopAtSubscriptionLimit", value: false }],
        },
      });
      const terminal = yield* h.awaitTerminal(1);
      assert.equal(terminal.status, "failed");
      assert.equal(terminal.failure?.class, "usage_limit");
      assert.equal(terminal.failure?.resetAt, resetAt);
      assert.lengthOf(h.claude.offers(), 0);
      // An opened session would be recorded as used but never saved by Claude Code.
      assert.isUndefined(h.claude.latestOptions());
    }).pipe(Effect.provide(layerAdapterTest)),
  );

  it.effect(
    "enabling the application guard rechecks and stops an already running unguarded turn",
    () =>
      Effect.gen(function* () {
        const now = yield* DateTime.now;
        const enabled = yield* Ref.make(false);
        const changes = yield* Queue.unbounded<boolean>();
        const h = yield* makeClaudeHarness({
          subscriptionLimitGuardEnabled: Ref.get(enabled),
          subscriptionLimitGuardChanges: Stream.fromQueue(changes),
          checkUsageLimits: Effect.succeed({
            checkedAt: DateTime.formatIso(now),
            windows: [
              {
                id: "five_hour",
                kind: "session",
                label: "Session",
                usedPercent: 100,
                resetsAt: DateTime.formatIso(DateTime.add(now, { hours: 2 })),
              },
            ],
          }),
        });
        yield* h.startTurn("Continue.");
        assert.lengthOf(h.claude.offers(), 1);
        yield* Ref.set(enabled, true);
        yield* Queue.offer(changes, true);
        const terminal = yield* h.awaitTerminal(1);
        assert.equal(terminal.status, "failed");
        assert.equal(terminal.failure?.class, "usage_limit");
        assert.equal(terminal.failure?.code, "subscription_limit_guard");
      }).pipe(Effect.provide(layerAdapterTest)),
  );

  it.effect("enabling the thread guard stops an already running unguarded turn", () =>
    Effect.gen(function* () {
      const now = yield* DateTime.now;
      const enabled = yield* Ref.make(false);
      const changes = yield* Queue.unbounded<boolean>();
      const h = yield* makeClaudeHarness({
        readThreadSubscriptionLimitGuard: () => Ref.get(enabled),
        threadSubscriptionLimitGuardChanges: () => Stream.fromQueue(changes),
        checkUsageLimits: Effect.succeed({
          checkedAt: DateTime.formatIso(now),
          windows: [
            {
              id: "five_hour",
              kind: "session",
              label: "Session",
              usedPercent: 100,
              resetsAt: DateTime.formatIso(DateTime.add(now, { hours: 2 })),
            },
          ],
        }),
      });
      yield* h.startTurn("Continue.", {
        modelSelection: {
          ...guardedSelection,
          options: [{ id: "stopAtSubscriptionLimit", value: false }],
        },
      });
      assert.lengthOf(h.claude.offers(), 1);
      yield* Ref.set(enabled, true);
      yield* Queue.offer(changes, true);
      const terminal = yield* h.awaitTerminal(1);
      assert.equal(terminal.status, "failed");
      assert.equal(terminal.failure?.class, "usage_limit");
      assert.equal(terminal.failure?.code, "subscription_limit_guard");
    }).pipe(Effect.provide(layerAdapterTest)),
  );

  it.effect("turning the thread guard off lets the running turn use extra usage", () =>
    Effect.gen(function* () {
      const now = yield* DateTime.now;
      const enabled = yield* Ref.make(true);
      const changes = yield* Queue.unbounded<boolean>();
      const h = yield* makeClaudeHarness({
        readThreadSubscriptionLimitGuard: () => Ref.get(enabled),
        threadSubscriptionLimitGuardChanges: () => Stream.fromQueue(changes),
        checkUsageLimits: Effect.succeed({
          checkedAt: DateTime.formatIso(now),
          windows: [{ id: "five_hour", kind: "session", label: "Session", usedPercent: 0 }],
        }),
      });
      yield* h.startTurn("Continue.", { modelSelection: guardedSelection });
      assert.lengthOf(h.claude.offers(), 1);
      yield* Ref.set(enabled, false);
      yield* Queue.offer(changes, false);
      yield* h.claude.emit(
        F.raw({
          type: "rate_limit_event",
          rate_limit_info: {
            status: "rejected",
            overageStatus: "allowed",
            rateLimitType: "five_hour",
            resetsAt: Math.floor(DateTime.toEpochMillis(now) / 1000) + 7200,
          },
          session_id: NATIVE_SESSION,
          uuid: "00000000-0000-4000-8000-000000000607",
        }),
      );
      yield* h.claude.emit(
        F.result({
          uuid: "00000000-0000-4000-8000-000000000608",
          result: "Done.",
        }),
      );
      const terminal = yield* h.awaitTerminal(1);
      assert.equal(terminal.status, "completed");
      assert.equal(terminal.failure, undefined);
    }).pipe(Effect.provide(layerAdapterTest)),
  );

  it.effect.each([
    { status: "rejected", overageStatus: "allowed" },
    { status: "rejected", overageStatus: "allowed_warning" },
    { status: "allowed", isUsingOverage: true },
    { status: "allowed", overageInUse: true },
    { status: "allowed_warning", utilization: 1 },
  ] as const)("stops guarded turns on exhausted subscription signals: %j", (info) =>
    Effect.gen(function* () {
      const closed = yield* Deferred.make<void>();
      const h = yield* makeClaudeHarness({
        checkUsageLimits: Effect.succeed({
          checkedAt: "2026-10-20T00:00:00Z",
          windows: [{ id: "five_hour", kind: "session", label: "Session", usedPercent: 0 }],
        }),
        query: { onClose: () => Deferred.succeed(closed, undefined).pipe(Effect.asVoid) },
      });
      const now = yield* DateTime.now;
      const resetsAt = Math.floor(DateTime.toEpochMillis(now) / 1000) + 7200;
      yield* h.startTurn("Continue.", { modelSelection: guardedSelection });
      yield* h.claude.emit(
        F.raw({
          type: "rate_limit_event",
          rate_limit_info: { ...info, rateLimitType: "five_hour", resetsAt },
          session_id: NATIVE_SESSION,
          uuid: "00000000-0000-4000-8000-000000000606",
        }),
      );
      const terminal = yield* h.awaitTerminal(1);
      yield* Deferred.await(closed);
      assert.equal(terminal.status, "failed");
      assert.equal(terminal.failure?.class, "usage_limit");
      assert.equal(terminal.failure?.code, "subscription_limit_guard");
      assert.equal(
        terminal.failure?.resetAt,
        DateTime.formatIso(DateTime.makeUnsafe(resetsAt * 1000)),
      );
      assert.lengthOf(h.harness.terminals(), 1);
    }).pipe(Effect.provide(layerAdapterTest)),
  );

  it.effect.each(["five_hour", "seven_day", "unavailable", "empty", "probeFailed"] as const)(
    "checks guarded turns before sending a prompt: %s",
    (kind) =>
      Effect.gen(function* () {
        const now = yield* DateTime.now;
        const resetAt = DateTime.formatIso(DateTime.add(now, { hours: 2 }));
        const exhausted = kind === "five_hour" || kind === "seven_day";
        const h = yield* makeClaudeHarness({
          checkUsageLimits: Effect.succeed(
            kind === "unavailable"
              ? undefined
              : {
                  checkedAt: DateTime.formatIso(now),
                  windows: exhausted
                    ? [
                        {
                          id: kind,
                          kind: "session",
                          label: kind,
                          usedPercent: 100,
                          resetsAt: resetAt,
                        },
                      ]
                    : [],
                  ...(kind === "probeFailed"
                    ? { unavailable: { reason: "probeFailed" as const } }
                    : {}),
                },
          ),
        });
        yield* h.startTurn("Continue.", { modelSelection: guardedSelection });
        const terminal = yield* h.awaitTerminal(1);
        assert.equal(terminal.status, "failed");
        assert.equal(terminal.failure?.class, exhausted ? "usage_limit" : "provider_error");
        assert.equal(terminal.failure?.resetAt, exhausted ? resetAt : null);
        assert.lengthOf(h.claude.offers(), 0);
      }).pipe(Effect.provide(layerAdapterTest)),
  );

  it.effect(
    "closes guarded background work after the root turn completes without a second terminal",
    () =>
      Effect.gen(function* () {
        const closed = yield* Deferred.make<void>();
        const h = yield* makeClaudeHarness({
          checkUsageLimits: Effect.succeed({
            checkedAt: "2026-10-20T00:00:00Z",
            windows: [{ id: "five_hour", kind: "session", label: "Session", usedPercent: 0 }],
          }),
          query: { onClose: () => Deferred.succeed(closed, undefined).pipe(Effect.asVoid) },
        });

        yield* h.startTurn("Continue.", { modelSelection: guardedSelection });
        yield* h.claude.emit(
          F.result({
            uuid: "00000000-0000-4000-8000-000000000610",
            result: "Root done.",
          }),
        );
        assert.equal((yield* h.awaitTerminal(1)).status, "completed");
        yield* h.claude.emit(
          F.raw({
            type: "rate_limit_event",
            rate_limit_info: { status: "allowed", isUsingOverage: true },
            session_id: NATIVE_SESSION,
            uuid: "00000000-0000-4000-8000-000000000611",
          }),
        );
        yield* Deferred.await(closed);
        assert.lengthOf(h.harness.terminals(), 1);
        assert.lengthOf(h.continuationRequests, 0);
      }).pipe(Effect.provide(layerAdapterTest)),
  );

  it.effect("can resume after disabling the guard without reusing the stopped process", () =>
    Effect.gen(function* () {
      const h = yield* makeClaudeHarness({
        checkUsageLimits: Effect.undefined,
      });

      yield* h.startTurn("Continue.", { modelSelection: guardedSelection });
      assert.equal((yield* h.awaitTerminal(1)).status, "failed");
      yield* h.startTurn("Continue.", {
        modelSelection: {
          ...guardedSelection,
          options: [{ id: "stopAtSubscriptionLimit", value: false }],
        },
      });
      yield* h.claude.emitAndWait(
        F.result({
          uuid: "00000000-0000-4000-8000-000000000609",
          result: "Resumed.",
        }),
      );
      assert.equal((yield* h.awaitTerminal(2)).status, "completed");
      // The stopped turn never opened a process.
      assert.equal(h.claude.processCount(), 1);
      assert.lengthOf(h.claude.offers(), 1);
      assert.lengthOf(h.harness.terminals(), 2);
    }).pipe(Effect.provide(layerAdapterTest)),
  );

  it.effect("allows guarded turns after reset and ignores warnings and unused overage", () =>
    Effect.gen(function* () {
      const now = yield* DateTime.now;
      const h = yield* makeClaudeHarness({
        checkUsageLimits: Effect.succeed({
          checkedAt: DateTime.formatIso(now),
          windows: [
            {
              id: "five_hour",
              kind: "session",
              label: "Session",
              usedPercent: 100,
              resetsAt: DateTime.formatIso(DateTime.subtract(now, { seconds: 1 })),
            },
          ],
        }),
      });
      yield* h.startTurn("Continue.", { modelSelection: guardedSelection });
      for (const info of [
        { status: "allowed_warning", utilization: 0.95 },
        { status: "allowed", overageStatus: "allowed" },
      ]) {
        yield* h.claude.emit(
          F.raw({
            type: "rate_limit_event",
            rate_limit_info: { ...info, rateLimitType: "five_hour" },
            session_id: NATIVE_SESSION,
            uuid: "00000000-0000-4000-8000-000000000607",
          }),
        );
      }
      yield* h.claude.emit(
        F.result({
          uuid: "00000000-0000-4000-8000-000000000608",
          result: "Done.",
        }),
      );
      const terminal = yield* h.awaitTerminal(1);
      assert.equal(terminal.status, "completed");
      assert.lengthOf(h.claude.offers(), 1);
    }).pipe(Effect.provide(layerAdapterTest)),
  );

  it.effect("keeps usage warnings and provisioned overage silent", () =>
    Effect.gen(function* () {
      const h = yield* makeClaudeHarness();

      yield* h.startTurn("Continue.");
      for (const rate_limit_info of [
        { status: "allowed_warning" },
        { status: "rejected", overageStatus: "allowed" },
        { status: "rejected", overageStatus: "allowed_warning" },
        { status: "rejected", isUsingOverage: true },
        { status: "rejected", overageInUse: true },
      ]) {
        yield* h.claude.emit(
          F.raw({
            type: "rate_limit_event",
            rate_limit_info,
            session_id: NATIVE_SESSION,
            uuid: "00000000-0000-4000-8000-000000000604",
          }),
        );
      }
      yield* h.claude.emit(
        F.result({
          uuid: "00000000-0000-4000-8000-000000000605",
          result: "Done.",
        }),
      );
      yield* h.awaitTerminal(1);
      assert.isFalse(
        h.harness
          .events()
          .some(
            (event) =>
              event.type === "turn_item.updated" && event.turnItem.type === "system_notice",
          ),
      );
    }).pipe(Effect.provide(layerAdapterTest)),
  );
});

describe("ClaudeAdapter streaming, thinking, tool outputs, errors, usage & compaction", () => {
  type TaskToolCall =
    | {
        readonly name: "TaskCreate";
        readonly input: TaskCreateInput;
        readonly output: TaskCreateOutput;
      }
    | {
        readonly name: "TaskUpdate";
        readonly input: TaskUpdateInput;
        readonly output: TaskUpdateOutput;
      }
    | {
        readonly name: "TaskList";
        readonly input: Record<string, never>;
        readonly output: TaskListOutput;
      };

  let taskToolSeq = 0;
  const emitTaskCall = (
    h: ClaudeHarness,
    tool: TaskToolCall,
    opts?: {
      readonly parentToolUseId?: string;
      readonly isError?: boolean;
      readonly nonExecutionKind?: string;
    },
  ) =>
    Effect.gen(function* () {
      const id = `tool-${tool.name}-${++taskToolSeq}`;
      const parent = opts?.parentToolUseId ?? null;
      yield* h.claude.emitAndWait(
        F.assistantToolUse(
          { id, name: tool.name, input: tool.input as Record<string, unknown> },
          { parentToolUseId: parent },
        ),
      );
      yield* h.claude.emitAndWait(
        F.toolResult(
          {
            toolUseId: id,
            ...(opts?.isError === undefined ? {} : { isError: opts.isError }),
            content:
              parent !== null && tool.name === "TaskCreate"
                ? `Task #${tool.output.task.id} created successfully: ${tool.output.task.subject}`
                : parent !== null && tool.name === "TaskUpdate"
                  ? tool.output.success
                    ? `Updated task #${tool.output.taskId} ${tool.output.updatedFields.join(", ")}`
                    : tool.output.error
                  : "Task tool finished.",
          },
          {
            parentToolUseId: parent,
            ...(parent === null ? { toolUseResult: tool.output } : {}),
            ...(opts?.nonExecutionKind === undefined
              ? {}
              : { toolResultMeta: [{ id, non_execution_kind: opts.nonExecutionKind }] }),
          },
        ),
      );
    });

  it.effect.each([
    {
      name: "parent limit then nested response",
      parentErrors: ["rate_limit", "nested-ok"],
      expectedLimit: true,
    },
    { name: "nested limit", parentErrors: ["nested-limit"], expectedLimit: false },
  ])("classifies retried terminal API failures after $name", ({ parentErrors, expectedLimit }) =>
    Effect.gen(function* () {
      const h = yield* makeClaudeHarness();
      yield* h.startTurn("Continue.");
      for (const evidence of parentErrors) {
        yield* h.claude.emit(
          F.assistantError(evidence.includes("limit") ? "rate_limit" : undefined, {
            parentToolUseId: evidence.startsWith("nested") ? "nested-tool" : null,
            ...(evidence.includes("limit")
              ? {
                  apiErrorParams: {
                    rate_limit_info: {
                      status: "rejected",
                      rateLimitType: "five_hour",
                      resetsAt: 1790298600,
                    },
                  },
                }
              : {}),
          }),
        );
      }
      yield* h.claude.emit(
        F.result({ result: "API Error", isError: true, terminalReason: "api_error" }),
      );
      const terminal = yield* h.awaitTerminal(1);
      assert.equal(terminal.status, "failed");
      if (terminal.status !== "failed") return;
      assert.equal(terminal.failure.class, expectedLimit ? "usage_limit" : "provider_error");
      assert.equal(
        terminal.failure.resetAt,
        expectedLimit ? "2026-09-25T01:10:00.000Z" : undefined,
      );
    }).pipe(Effect.provide(layerAdapterTest)),
  );

  it.effect.each(
    [
      { cooldown: " (reset after 4m 6s) (last error: rate limited)", seconds: 246 },
      {
        cooldown:
          " (last error: rate_limit_error: This request would exceed your account's rate limit. Please try again later.) (reset after 19h30m2s)",
        seconds: 70202,
      },
      {
        cooldown:
          " (last error: All credentials for model upstream are cooling down (reset after 1h)) (reset after 1m)",
        seconds: 60,
      },
      {
        cooldown:
          " via provider claude (last error: rate_limit_error: This request would exceed your account's rate limit. Please try again later.) (reset after 2h16m10s)",
        seconds: 8170,
      },
      {
        cooldown: " via provider claude (reset after 4m 6s) (last error: rate limited)",
        seconds: 246,
      },
      {
        cooldown:
          " (last error: Request rejected (429) (reset after 1h) (last error: rate limited))",
        seconds: 0,
      },
    ].map(({ cooldown, seconds }) => ({
      name: `direct gateway 429 ${cooldown}`,
      cooldown,
      seconds,
    })),
  )("recovers wrapped & direct gateway limits: $name", ({ cooldown, seconds }) =>
    Effect.gen(function* () {
      const h = yield* makeClaudeHarness();
      const now = yield* DateTime.now;
      yield* h.startTurn("Continue.");
      const resultText = `API Error: Request rejected (429) · All credentials for model claude-opus-5-5 are cooling down${cooldown}`;
      yield* h.claude.emitAll([
        F.assistantError("rate_limit", { text: resultText }),
        F.result({
          result: resultText,
          terminalReason: "api_error",
          isError: true,
          apiErrorStatus: 429,
        }),
      ]);
      const terminal = yield* h.awaitTerminal(1);
      assert.equal(terminal.status, "failed");
      if (terminal.status !== "failed") return;
      assert.equal(terminal.failure.class, "usage_limit");
      assert.equal(
        terminal.failure.resetAt,
        seconds > 0
          ? DateTime.formatIso(DateTime.makeUnsafe(DateTime.toEpochMillis(now) + seconds * 1_000))
          : null,
      );
    }).pipe(Effect.provide(layerAdapterTest)),
  );

  it.effect("projects WebFetch as a question and answer and WebSearch as hits and summary", () =>
    Effect.gen(function* () {
      const h = yield* makeClaudeHarness();

      yield* h.startTurn("Look it up");
      const tools = [
        {
          id: "fetch",
          name: "WebFetch",
          input: { url: "https://docs.example.com/guide", prompt: "What does it say about OIDC?" },
          output: {
            bytes: 47943,
            code: 200,
            codeText: "OK",
            result: "**OIDC** is supported.",
            durationMs: 10597,
            url: "https://docs.example.com/guide/",
          },
        },
        {
          id: "search",
          name: "WebSearch",
          input: { query: "dependabot oidc" },
          output: {
            query: "dependabot oidc",
            results: [
              {
                tool_use_id: "srvtoolu_1",
                content: [{ title: "Dependabot OIDC", url: "https://github.blog/oidc" }],
              },
              "GitHub added OIDC support in March.",
            ],
            durationSeconds: 1.2,
          },
        },
      ];
      let sequence = 700;
      const nextUuid = () => `00000000-0000-4000-8000-${String(++sequence).padStart(12, "0")}`;
      for (const tool of tools) {
        yield* h.claude.emitAndWait(
          F.raw({
            type: "assistant",
            uuid: nextUuid(),
            session_id: NATIVE_SESSION,
            parent_tool_use_id: null,
            message: {
              id: `msg_${tool.id}`,
              model: "claude-sonnet-4-6",
              type: "message",
              role: "assistant",
              content: [{ type: "tool_use", id: tool.id, name: tool.name, input: tool.input }],
              stop_reason: "tool_use",
              stop_sequence: null,
              usage: {
                input_tokens: 1,
                output_tokens: 1,
                cache_creation_input_tokens: 0,
                cache_read_input_tokens: 0,
              },
            },
          }),
        );
        yield* h.claude.emitAndWait(
          F.raw({
            type: "user",
            uuid: nextUuid(),
            session_id: NATIVE_SESSION,
            parent_tool_use_id: null,
            message: {
              role: "user",
              content: [{ type: "tool_result", tool_use_id: tool.id, content: "done" }],
            },
            tool_use_result: tool.output,
          }),
        );
      }
      yield* h.claude.emitAndWait(F.result({ uuid: nextUuid(), result: "Looked it up" }));
      yield* h.awaitTerminal(1);
      const completed = (nativeId: string) =>
        h.harness
          .events()
          .flatMap((event) =>
            event.type === "turn_item.updated" &&
            event.turnItem.status === "completed" &&
            event.turnItem.type === "web_search" &&
            event.turnItem.nativeItemRef?.nativeId === nativeId
              ? [event.turnItem]
              : [],
          )[0];
      const fetch = completed("fetch");
      assert.equal(fetch?.action, "fetch");
      assert.equal(fetch?.url, "https://docs.example.com/guide/");
      assert.equal(fetch?.prompt, "What does it say about OIDC?");
      assert.equal(fetch?.answer, "**OIDC** is supported.");
      assert.equal(fetch?.statusCode, 200);
      assert.isUndefined(fetch?.results);
      const search = completed("search");
      assert.equal(search?.action, "search");
      assert.deepEqual(search?.patterns, ["dependabot oidc"]);
      assert.deepEqual(search?.results, [
        { title: "Dependabot OIDC", url: "https://github.blog/oidc" },
      ]);
      assert.equal(search?.answer, "GitHub added OIDC support in March.");
    }).pipe(Effect.scoped, Effect.provide(layerAdapterTest)),
  );

  it.effect("keeps a WebFetch answer valid Unicode when cut", () =>
    Effect.gen(function* () {
      const h = yield* makeClaudeHarness();
      yield* h.startTurn("Fetch the page");
      yield* h.claude.emit(
        F.raw({
          type: "assistant",
          uuid: "00000000-0000-4000-8000-000000000704",
          session_id: NATIVE_SESSION,
          parent_tool_use_id: null,
          message: {
            id: "msg_webfetch",
            model: "claude-sonnet-4-6",
            type: "message",
            role: "assistant",
            content: [
              {
                type: "tool_use",
                id: "fetch1",
                name: "WebFetch",
                input: { url: "https://acme.test/page", prompt: "Summarize" },
              },
            ],
            stop_reason: "tool_use",
            stop_sequence: null,
            usage: {
              input_tokens: 1,
              output_tokens: 1,
              cache_creation_input_tokens: 0,
              cache_read_input_tokens: 0,
            },
          },
        }),
      );
      // The 8,000-unit snippet cut lands between the rocket's two surrogates.
      yield* h.claude.emit(
        F.raw({
          type: "user",
          uuid: "00000000-0000-4000-8000-000000000705",
          session_id: NATIVE_SESSION,
          parent_tool_use_id: null,
          message: {
            role: "user",
            content: [
              {
                type: "tool_result",
                tool_use_id: "fetch1",
                content: `${"x".repeat(7999)}\u{1F680} page body`,
              },
            ],
          },
        }),
      );
      yield* h.claude.emit(
        F.result({ uuid: "00000000-0000-4000-8000-000000000706", result: "Done" }),
      );
      yield* h.awaitTerminal(1);
      const item = h.harness
        .events()
        .flatMap((event) =>
          event.type === "turn_item.updated" && event.turnItem.nativeItemRef?.nativeId === "fetch1"
            ? [event.turnItem]
            : [],
        )
        .at(-1);
      assert.equal(item?.type, "web_search");
      if (item?.type !== "web_search") return;
      assert.equal(item.action, "fetch");
      assert.equal(item.url, "https://acme.test/page");
      assert.equal(item.answer, "x".repeat(7999));
    }).pipe(Effect.scoped, Effect.provide(layerAdapterTest)),
  );

  it.effect("recovers persisted tasks when a subagent's TaskList comes first", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const configDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-claude-tasks-" });
      const h = yield* makeClaudeHarness({ environment: { CLAUDE_CONFIG_DIR: configDir } });
      const tasksDir = `${configDir}/tasks/${h.threadId}`;
      yield* fs.makeDirectory(tasksDir, { recursive: true });
      yield* fs.writeFileString(
        `${tasksDir}/1.json`,
        encodeJsonString({ id: "1", subject: "Inspect", status: "pending", blockedBy: [] }),
      );
      yield* h.startTurn("Work on tasks.");
      yield* h.claude.emitAndWait(
        F.taskStarted({
          taskId: "task-agent",
          toolUseId: "tool-parent-agent",
          taskType: "local_agent",
        }),
      );
      yield* emitTaskCall(
        h,
        { name: "TaskList", input: {}, output: { tasks: [] } },
        { parentToolUseId: "tool-parent-agent" },
      );
      yield* emitTaskCall(h, {
        name: "TaskUpdate",
        input: { taskId: "1", status: "completed" },
        output: { success: true, taskId: "1", updatedFields: ["status"] },
      });
      yield* h.finishTurn();
      assert.deepEqual(
        h.harness
          .eventsOf("plan.updated")
          .flatMap((e) => (e.plan.kind === "todo_list" ? [e.plan] : []))
          .at(-1)?.steps,
        [{ id: "task-1", text: "Inspect", status: "completed" }],
      );
    }).pipe(Effect.provide(layerAdapterTest)),
  );
});

describe("ClaudeAdapter rollback", () => {
  it.effect.each([{ kind: "fork without recorded head", fork: true, headMessageId: undefined }])(
    "rolls back the first run of a $kind and cleans removed auto-memory notes",
    ({ fork, headMessageId }) =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const configDir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-claude-rb-" });
        let allocations = 0;
        const h = yield* makeClaudeHarness({
          environment: { CLAUDE_CONFIG_DIR: configDir },
          query: {
            allocateSessionId: Effect.sync(() =>
              allocations++ === 0 ? NATIVE_SESSION : "fresh-native-session",
            ),
            onForkSession: () =>
              Effect.succeed({
                sessionId: NATIVE_SESSION,
                ...(headMessageId === undefined ? {} : { headMessageId }),
              }),
          },
        });
        const providerThread = fork
          ? yield* h.runtime.forkThread({
              sourceProviderThread: {
                ...h.providerThread,
                nativeThreadRef: {
                  driver: ClaudeAdapter.CLAUDE_PROVIDER,
                  nativeId: "source-native-session",
                  strength: "strong",
                },
              },
              targetThreadId: h.threadId,
            })
          : h.providerThread;

        yield* h.startTurn("This run will be rolled back.", {
          providerThread,
          nativeThreadHasTurns: false,
        });
        yield* h.claude.emitAndWait(
          F.assistantText("Discard this answer.", { uuid: "own-run-message" }),
        );
        yield* h.finishTurn("Discard this answer.");
        const completed = h.lastProviderThread();
        assert.equal(completed.firstRunOrdinal, 1);

        // Verify rollbackThread wires auto-memory undo for removed turns (core logic covered by claudeAutoMemoryRollback.test.ts).
        const projectDir = path.join(configDir, "projects", "-repo");
        const memoryDir = path.join(projectDir, "memory");
        yield* fileSystem.makeDirectory(memoryDir, { recursive: true });
        const note = path.join(memoryDir, "secret-word.md");
        yield* fileSystem.writeFileString(note, "pineapple");
        yield* fileSystem.writeFileString(
          path.join(projectDir, `${NATIVE_SESSION}.jsonl`),
          [
            ...(headMessageId === undefined
              ? []
              : [encodeJsonString({ type: "assistant", uuid: headMessageId, parentUuid: null })]),
            encodeJsonString({
              type: "user",
              uuid: "removed-note",
              parentUuid: headMessageId ?? null,
              isSidechain: false,
              toolUseResult: {
                type: "create",
                filePath: note,
                content: "pineapple",
                originalFile: null,
              },
            }),
          ].join("\n"),
        );

        const rolledBack = yield* h.runtime.rollbackThread({
          providerThread: completed,
          target: {
            type: "thread_start",
            checkpointId: CheckpointId.make("cp-0"),
            appRunOrdinal: 0,
          },
          providerThreadTurns: [h.lastProviderTurn()],
        });
        assert.isFalse(yield* fileSystem.exists(note));
        assert.equal(
          rolledBack.providerThread.forkedFrom?.providerThreadId,
          providerThread.forkedFrom?.providerThreadId,
        );

        yield* h.startTurn("After rollback.", {
          providerThread: rolledBack.providerThread,
          nativeThreadHasTurns: false,
        });
        assert.equal(h.claude.processCount(), 2);
        const opts = h.claude.latestOptions();
        if (headMessageId !== undefined) {
          assert.equal(rolledBack.providerThread.nativeThreadRef?.nativeId, NATIVE_SESSION);
          assert.equal(
            rolledBack.providerThread.nativeConversationHeadRef?.nativeId,
            headMessageId,
          );
          assert.equal(opts?.resume, NATIVE_SESSION);
          assert.equal(opts?.resumeSessionAt, headMessageId);
          assert.isUndefined(opts?.sessionId);
        } else {
          assert.equal(rolledBack.providerThread.nativeThreadRef?.nativeId, "fresh-native-session");
          assert.isNull(rolledBack.providerThread.nativeConversationHeadRef);
          assert.equal(opts?.sessionId, "fresh-native-session");
          assert.isUndefined(opts?.resume);
          assert.isUndefined(opts?.resumeSessionAt);
        }
      }).pipe(Effect.provide(layerAdapterTest)),
  );
});

describe("ClaudeAdapter subagents, workflows & native goals", () => {
  const subagentStarted = (input: {
    readonly taskId: string;
    readonly toolUseId?: string;
    readonly description?: string;
    readonly isBackgrounded?: boolean;
    readonly spawnDepth?: number;
    readonly prompt?: string;
    readonly runId?: string;
    readonly skipTranscript?: boolean;
    readonly ambient?: boolean;
  }) =>
    F.taskStarted({
      taskId: input.taskId,
      ...(input.toolUseId === undefined ? {} : { toolUseId: input.toolUseId }),
      description: input.description ?? "Audit recent commits",
      subagentType: "general-purpose",
      isBackgrounded: input.isBackgrounded ?? true,
      taskType: "local_agent",
      prompt: input.prompt ?? "Audit the last five commits.",
      ...(input.spawnDepth === undefined ? {} : { spawnDepth: input.spawnDepth }),
      ...(input.runId === undefined ? {} : { runId: input.runId }),
      ...(input.skipTranscript === undefined ? {} : { skipTranscript: input.skipTranscript }),
      ...(input.ambient === undefined ? {} : { ambient: input.ambient }),
    });

  const subagentToolResult = (parentToolUseId: string, toolUseId: string, content = "ok") =>
    F.toolResult({ toolUseId, content }, { parentToolUseId });

  const subagentAssistant = (input: {
    readonly parentToolUseId: string;
    readonly text?: string;
    readonly bashToolUseId?: string;
    readonly messageId?: string;
    readonly model?: string;
  }): ReadonlyArray<SDKMessage> => {
    const frames: Array<SDKMessage> = [];
    if (input.text !== undefined) {
      frames.push(
        F.assistantText(input.text, {
          parentToolUseId: input.parentToolUseId,
          ...(input.messageId === undefined ? {} : { messageId: input.messageId }),
          ...(input.model === undefined ? {} : { model: input.model }),
        }),
      );
    }
    if (input.bashToolUseId !== undefined) {
      frames.push(
        F.assistantToolUse(
          { id: input.bashToolUseId, name: "Bash", input: { command: "git log -5" } },
          { parentToolUseId: input.parentToolUseId },
        ),
      );
    }
    return frames;
  };

  // Workflows & member transcript streaming
  const WORKFLOW_TASK_ID = "task-workflow-run";
  const WORKFLOW_TOOL_USE_ID = "toolu-workflow-run";

  const makeWorkflowHarness = (options: ClaudeHarnessOptions = {}) =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const configDir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-claude-wf-" });
      const transcriptDir = NodePath.join(configDir, "projects", "workflow");
      yield* fileSystem.makeDirectory(transcriptDir, { recursive: true });
      yield* fileSystem.writeFileString(
        NodePath.join(transcriptDir, "agent-a1.jsonl"),
        '{"type":"assistant","effort":"xhigh","uuid":"wf-line-1","message":{"role":"assistant","stop_reason":"end_turn","id":"msg_a1","usage":{"speed":"standard"},"content":[{"type":"text","text":"A1 from the transcript"}]}}\n',
      );
      const h = yield* makeClaudeHarness({
        ...options,
        environment: { ...options.environment, CLAUDE_CONFIG_DIR: configDir },
      });
      return { ...h, transcriptDir };
    });

  const workflowToolUse = F.assistantToolUse({
    id: WORKFLOW_TOOL_USE_ID,
    name: "Workflow",
    input: { script: "alpha.js" },
  });
  const workflowTaskStarted = F.taskStarted({
    taskId: WORKFLOW_TASK_ID,
    toolUseId: WORKFLOW_TOOL_USE_ID,
    description: "Run the alpha workflow",
    taskType: "local_workflow",
    workflowName: "probe-wf",
  });
  const workflowLaunchAck = (transcriptDir: string) =>
    F.toolResult(
      { toolUseId: WORKFLOW_TOOL_USE_ID, content: "Workflow launched." },
      { toolUseResult: { taskType: "local_workflow", runId: "wf_probe", transcriptDir } },
    );
  const workflowSnapshot = (input: {
    readonly state: "queued" | "start" | "done" | "error";
    readonly secondState?: "queued" | "start" | "done" | "error";
    readonly startedAt?: number;
    readonly lastProgressAt?: number;
    readonly durationMs?: number;
    readonly label?: string;
    readonly prompt?: string;
    readonly model?: string;
    readonly attempt?: number;
    readonly omitResult?: boolean;
    readonly tokens?: number;
    readonly toolCalls?: number;
  }) =>
    F.taskProgress({
      taskId: WORKFLOW_TASK_ID,
      toolUseId: WORKFLOW_TOOL_USE_ID,
      description: "Alpha: alpha:one",
      workflowProgress: [
        { type: "workflow_phase", index: 1, title: "Alpha" },
        {
          type: "workflow_agent",
          index: 1,
          label: input.label ?? "alpha:one",
          agentId: "a1",
          state: input.state,
          phaseIndex: 1,
          phaseTitle: "Alpha",
          model: input.model ?? "claude-opus-5[1m]",
          promptPreview: input.prompt ?? "Reply with exactly: A1",
          ...(input.startedAt === undefined && input.state !== "start"
            ? {}
            : { startedAt: input.startedAt ?? 0 }),
          ...(input.lastProgressAt === undefined ? {} : { lastProgressAt: input.lastProgressAt }),
          ...(input.durationMs === undefined ? {} : { durationMs: input.durationMs }),
          ...(input.tokens === undefined ? {} : { tokens: input.tokens }),
          ...(input.toolCalls === undefined ? {} : { toolCalls: input.toolCalls }),
          ...(input.attempt === undefined ? {} : { attempt: input.attempt }),
          ...(input.state === "done" && input.omitResult !== true
            ? { resultPreview: "A1 excerpt" }
            : {}),
        },
        {
          type: "workflow_agent",
          index: 2,
          label: "alpha:two",
          agentId: "a2",
          state: input.secondState ?? input.state,
          phaseIndex: 1,
          phaseTitle: "Alpha",
          promptPreview: "Reply with exactly: A2",
          ...((input.secondState ?? input.state) === "start" ? { startedAt: 0 } : {}),
          ...(input.state === "done" ? { resultPreview: "A2 excerpt" } : {}),
        },
      ],
    });
  const wfMemberEvents = (h: ClaudeHarness, index: number) =>
    h.harness
      .eventsOf("subagent.updated")
      .filter((e) => e.subagent.nativeTaskRef?.nativeId?.endsWith(`:agent:${index}`) === true);
  const launchWorkflow = Effect.fnUntraced(function* (
    h: Effect.Success<ReturnType<typeof makeWorkflowHarness>>,
    state: "queued" | "start" = "start",
  ) {
    yield* h.claude.emitAndWait(workflowToolUse);
    yield* h.claude.emitAndWait(workflowTaskStarted);
    yield* h.claude.emitAndWait(workflowLaunchAck(h.transcriptDir));
    yield* h.claude.emitAndWait(workflowSnapshot({ state }));
    yield* h.harness.awaitMatchingEvent(() => wfMemberEvents(h, 2).length === 1);
  });

  it.effect.each(["completed", "failed", "stopped"] as const)(
    "applies idle %s once, preserves a genuine resume, and only confirms native outcomes",
    (status) =>
      Effect.gen(function* () {
        const stopRequested = yield* Deferred.make<void>();
        const h = yield* makeClaudeHarness({
          query: {
            onStopTask: () => Deferred.succeed(stopRequested, undefined).pipe(Effect.asVoid),
          },
        });
        const taskId = "stop-agent";
        const toolUseId = "toolu-stop-agent";
        const stop = (requestedAt?: DateTime.Utc) =>
          h.runtime.stopSubagent!({
            providerThread: h.providerThread,
            nativeTaskId: taskId,
            ...(requestedAt === undefined ? {} : { requestedAt }),
          });
        yield* h.startTurn("Run an audit.");
        yield* h.claude.emitAndWait(subagentStarted({ taskId, toolUseId }));
        yield* h.harness.awaitEventOf("subagent.updated");
        yield* h.finishTurn("Launched.");
        yield* TestClock.adjust("1 second");
        yield* h.claude.emitAndWait(
          F.raw({
            ...F.taskNotification({ taskId, toolUseId, summary: "Native outcome.", status }),
            usage: { total_tokens: 1200, tool_uses: 2, duration_ms: 3400 },
          }),
        );
        const completed = yield* h.harness.awaitEventOf(
          "subagent.updated",
          (e) => e.subagent.status !== "running",
        );
        assert.deepEqual(completed.subagent.usage, {
          totalTokens: 1200,
          toolUses: 2,
          durationMs: 3400,
        });
        assert.equal(completed.subagent.outputFile, "/tmp/stop-agent.output");
        const expected = status === "stopped" ? "cancelled" : status;
        assert.equal(completed.subagent.status, expected);
        assert.lengthOf(h.claude.offers(), 1);
        assert.isFalse(yield* h.hasPendingBackgroundWork);
        assert.deepEqual(yield* stop(), {
          status: expected,
          completedAt: completed.subagent.completedAt!,
          result: "Native outcome.",
        });
        assert.isEmpty(h.claude.stoppedTaskIds());
        yield* TestClock.adjust("1 second");
        yield* h.claude.emitAndWait(subagentStarted({ taskId, toolUseId: "toolu-resume" }));
        assert.isUndefined(yield* stop(completed.subagent.completedAt!));
        assert.isEmpty(h.claude.stoppedTaskIds());
        const stopping = yield* stop().pipe(Effect.exit, Effect.forkScoped);
        yield* Deferred.await(stopRequested);
        const beforeReplay = h.harness.events().length;
        yield* h.startWakeTurn("Run an audit.");
        yield* h.harness.awaitMatchingEvent(
          () => h.harness.eventsOf("subagent.updated").length >= 3,
        );
        const reopened = h.harness.eventsOf("subagent.updated").at(-1)!;
        assert.equal(reopened.subagent.status, "running");
        assert.isNull(reopened.subagent.completedAt);
        assert.isFalse(
          h.harness
            .events()
            .slice(beforeReplay)
            .some(
              (event) => event.type === "subagent.updated" && event.subagent.status !== "running",
            ),
        );
        yield* TestClock.adjust("2 seconds");
        assert.isTrue(Exit.isFailure(yield* Fiber.join(stopping)));
        assert.deepEqual(h.claude.stoppedTaskIds(), [taskId]);
        yield* h.claude.emitAndWait(
          F.taskNotification({
            taskId,
            toolUseId: "toolu-resume",
            summary: "Resumed outcome.",
          }),
        );
        const resumed = yield* h.harness.awaitEventOf(
          "subagent.updated",
          (e) => e.subagent.result === "Resumed outcome.",
        );
        assert.isAbove(
          DateTime.toEpochMillis(resumed.subagent.completedAt!),
          DateTime.toEpochMillis(completed.subagent.completedAt!),
        );
      }).pipe(Effect.provide(layerAdapterTest)),
  );

  it.effect("keeps every parallel tool call in a subagent message", () =>
    Effect.gen(function* () {
      const h = yield* makeClaudeHarness();
      let sequence = 900;
      const nextUuid = () => `00000000-0000-4000-8000-${String(++sequence).padStart(12, "0")}`;
      yield* h.startTurn("Research this.");
      yield* h.claude.emitAndWait(
        F.raw({
          type: "system",
          subtype: "task_started",
          task_id: "task-parallel-agent",
          tool_use_id: "tool-parallel-agent",
          description: "Research",
          task_type: "local_agent",
          uuid: nextUuid(),
          session_id: NATIVE_SESSION,
        }),
      );
      const calls = [
        { id: "tool-parallel-1", name: "mcp__notion__notion-fetch", input: { id: "page-1" } },
        {
          id: "tool-parallel-2",
          name: "mcp__slack__slack_read_channel",
          input: { channel_id: "C1" },
        },
        { id: "tool-parallel-3", name: "mcp__linear__get_issue", input: { id: "PSET-1" } },
      ];
      yield* h.claude.emitAndWait(
        F.raw({
          type: "assistant",
          message: {
            id: "msg_parallel_subagent_tools",
            model: "claude-sonnet-4-6",
            type: "message",
            role: "assistant",
            content: calls.map((call) => ({ type: "tool_use", ...call })),
            stop_reason: "tool_use",
            stop_sequence: null,
            usage: {
              input_tokens: 1,
              output_tokens: 1,
              cache_creation_input_tokens: 0,
              cache_read_input_tokens: 0,
            },
          },
          parent_tool_use_id: "tool-parallel-agent",
          uuid: nextUuid(),
          session_id: NATIVE_SESSION,
        }),
      );
      yield* h.claude.emitAndWait(
        F.raw({
          type: "user",
          message: {
            role: "user",
            content: calls.map((call) => ({
              type: "tool_result",
              tool_use_id: call.id,
              content: `${call.name} finished.`,
            })),
          },
          parent_tool_use_id: "tool-parallel-agent",
          uuid: nextUuid(),
          session_id: NATIVE_SESSION,
        }),
      );
      yield* h.claude.emitAndWait(F.result({ uuid: nextUuid(), result: "Done." }));
      yield* h.awaitTerminal(1);

      const toolItems = h.harness
        .events()
        .flatMap((event) =>
          event.type === "turn_item.updated" && event.turnItem.type === "dynamic_tool"
            ? [event.turnItem]
            : [],
        );
      const latest = new Map(toolItems.map((item) => [item.nativeItemRef?.nativeId, item]));
      for (const call of calls) {
        const item = latest.get(call.id);
        assert.equal(item?.toolName, call.name);
        assert.deepEqual(item?.input, call.input);
        assert.equal(item?.status, "completed");
      }
      assert.isFalse(toolItems.some((item) => item.toolName === "tool"));
    }).pipe(Effect.scoped, Effect.provide(layerAdapterTest)),
  );

  it.effect(
    "attributes tool calls to their model call, with final output only after message_delta",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const h = yield* makeClaudeHarness();

          const mainMessageId = "msg_01StepMain";
          const subMessageId = "msg_01StepSub";
          const toolA = "toolu_step_a";
          const toolB = "toolu_step_b";
          const subToolA = "toolu_step_sub_a";
          const subToolB = "toolu_step_sub_b";
          const openingUsage = {
            input_tokens: 2,
            cache_creation_input_tokens: 100,
            cache_read_input_tokens: 50,
            output_tokens: 6,
          };
          // Same shape as a subagent snapshot in fixtures/subagent: input is the
          // request, output_tokens is the opening count (stop_reason stays null).
          const subagentUsage = {
            input_tokens: 3,
            cache_creation_input_tokens: 1139,
            cache_read_input_tokens: 7492,
            output_tokens: 8,
          };
          const assistantTool = (input: {
            readonly id: string;
            readonly toolUseId: string;
            readonly command: string;
            readonly uuid: string;
            readonly parentToolUseId: string | null;
            readonly usage: typeof openingUsage;
          }) =>
            F.raw({
              type: "assistant",
              message: {
                model: "claude-sonnet-4-6",
                id: input.id,
                type: "message",
                role: "assistant",
                content: [
                  {
                    type: "tool_use",
                    id: input.toolUseId,
                    name: "Bash",
                    input: { command: input.command },
                  },
                ],
                stop_reason: null,
                stop_sequence: null,
                usage: input.usage,
              },
              parent_tool_use_id: input.parentToolUseId,
              uuid: input.uuid,
              session_id: NATIVE_SESSION,
            });

          yield* h.startTurn("Run both.");
          yield* h.claude.emitAndWait(
            assistantTool({
              id: mainMessageId,
              toolUseId: toolA,
              command: "echo a",
              uuid: "00000000-0000-4000-8000-0000000007a0",
              parentToolUseId: null,
              usage: openingUsage,
            }),
          );
          yield* h.claude.emitAndWait(
            assistantTool({
              id: mainMessageId,
              toolUseId: toolB,
              command: "echo b",
              uuid: "00000000-0000-4000-8000-0000000007a1",
              parentToolUseId: null,
              usage: openingUsage,
            }),
          );
          yield* h.claude.emitAndWait(
            F.raw({
              type: "user",
              message: {
                role: "user",
                content: [{ type: "tool_result", tool_use_id: toolA, content: "a" }],
              },
              parent_tool_use_id: null,
              uuid: "00000000-0000-4000-8000-0000000007a2",
              session_id: NATIVE_SESSION,
              tool_use_result: {
                stdout: "step-a-out",
                stderr: "",
                interrupted: false,
                isImage: false,
              },
            }),
          );
          yield* h.claude.emitAndWait(
            F.raw({
              type: "stream_event",
              event: {
                type: "message_delta",
                delta: { stop_reason: "tool_use", stop_sequence: null },
                usage: {
                  input_tokens: 2,
                  cache_creation_input_tokens: 100,
                  cache_read_input_tokens: 50,
                  output_tokens: 229,
                  output_tokens_details: { thinking_tokens: 88 },
                },
              },
              parent_tool_use_id: null,
              uuid: "00000000-0000-4000-8000-0000000007a3",
              session_id: NATIVE_SESSION,
            }),
          );
          yield* h.claude.emitAndWait(
            subagentStarted({
              taskId: "task-step-usage",
              toolUseId: "toolu_step_agent",
            }),
          );
          yield* h.claude.emitAndWait(
            assistantTool({
              id: subMessageId,
              toolUseId: subToolA,
              command: "echo sub-a",
              uuid: "00000000-0000-4000-8000-0000000007a5",
              parentToolUseId: "toolu_step_agent",
              usage: subagentUsage,
            }),
          );
          yield* h.claude.emitAndWait(
            assistantTool({
              id: subMessageId,
              toolUseId: subToolB,
              command: "echo sub-b",
              uuid: "00000000-0000-4000-8000-0000000007a6",
              parentToolUseId: "toolu_step_agent",
              usage: subagentUsage,
            }),
          );
          yield* h.claude.emitAndWait(
            F.result({
              uuid: "00000000-0000-4000-8000-0000000007a7",
              result: "Done.",
            }),
          );
          yield* h.awaitTerminal(1);

          const toolItems = (nativeId: string) =>
            h.harness
              .events()
              .flatMap((event) =>
                event.type === "turn_item.updated" &&
                event.turnItem.nativeItemRef?.nativeId === nativeId
                  ? [event.turnItem]
                  : [],
              );
          const mainA = toolItems(toolA);
          const mainB = toolItems(toolB);
          const settledBeforeDelta = mainA.find(
            (item) =>
              item.status === "completed" && item.modelCallUsage?.outputTokens === undefined,
          );
          const finalized = mainA.findLast((item) => item.modelCallUsage?.outputTokens === 229);
          if (settledBeforeDelta === undefined || finalized === undefined) {
            return yield* Effect.die("expected a settled model call and its finalized usage");
          }
          assert.isTrue(mainA.indexOf(finalized) > mainA.indexOf(settledBeforeDelta));
          assert.equal(finalized.modelCallId, mainMessageId);
          assert.deepEqual(finalized.modelCallUsage, {
            inputTokens: 152,
            cachedInputTokens: 50,
            outputTokens: 229,
            reasoningOutputTokens: 88,
          });
          assert.equal(
            finalized.type === "command_execution" ? finalized.output : undefined,
            "step-a-out",
          );
          assert.isTrue(mainA.every((item) => item.modelCallId === mainMessageId));
          assert.isTrue(mainB.every((item) => item.modelCallId === mainMessageId));
          assert.isTrue(mainB.every((item) => item.modelCallUsage === undefined));
          const mainAOrdinal = mainA[0]?.ordinal;
          const mainBOrdinal = mainB[0]?.ordinal;
          assert.isDefined(mainAOrdinal);
          assert.isDefined(mainBOrdinal);
          assert.isTrue(
            mainAOrdinal !== undefined && mainBOrdinal !== undefined && mainAOrdinal < mainBOrdinal,
          );

          const childThreadId = h.harness
            .events()
            .find((event) => event.type === "subagent.updated")?.subagent.childThreadId;
          assert.isDefined(childThreadId);
          const subA = toolItems(subToolA);
          const subB = toolItems(subToolB);
          assert.isNotEmpty(subA);
          assert.isNotEmpty(subB);
          assert.isTrue(subA.every((item) => item.threadId === childThreadId));
          assert.isTrue(subB.every((item) => item.threadId === childThreadId));
          assert.deepEqual(subA.at(-1)?.modelCallUsage, {
            inputTokens: 8634,
            cachedInputTokens: 7492,
          });
          assert.equal(subA.at(-1)?.modelCallId, subMessageId);
          assert.isUndefined(subA.at(-1)?.modelCallUsage?.outputTokens);
          assert.isTrue(subB.every((item) => item.modelCallId === subMessageId));
          assert.isTrue(subB.every((item) => item.modelCallUsage === undefined));
          const subAOrdinal = subA[0]?.ordinal;
          const subBOrdinal = subB[0]?.ordinal;
          assert.isDefined(subAOrdinal);
          assert.isDefined(subBOrdinal);
          assert.isTrue(
            subAOrdinal !== undefined && subBOrdinal !== undefined && subAOrdinal < subBOrdinal,
          );
        }).pipe(Effect.provide(layerAdapterTest)),
      ),
  );

  it.effect(
    "a model call whose turn settles before message_delta stays without output, and the next turn's call is unaffected",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const h = yield* makeClaudeHarness();

          const usage = {
            input_tokens: 4,
            cache_creation_input_tokens: 0,
            cache_read_input_tokens: 10,
            output_tokens: 1,
          };
          const assistantTool = (input: {
            readonly id: string;
            readonly toolUseId: string;
            readonly uuid: string;
          }) =>
            F.raw({
              type: "assistant",
              message: {
                model: "claude-sonnet-4-6",
                id: input.id,
                type: "message",
                role: "assistant",
                content: [
                  { type: "tool_use", id: input.toolUseId, name: "Bash", input: { command: "ls" } },
                ],
                stop_reason: null,
                stop_sequence: null,
                usage,
              },
              parent_tool_use_id: null,
              uuid: input.uuid,
              session_id: NATIVE_SESSION,
            });
          const messageDelta = (uuid: string) =>
            F.raw({
              type: "stream_event",
              event: {
                type: "message_delta",
                delta: { stop_reason: "tool_use", stop_sequence: null },
                usage: {
                  ...usage,
                  output_tokens: 40,
                  output_tokens_details: { thinking_tokens: 7 },
                },
              },
              parent_tool_use_id: null,
              uuid,
              session_id: NATIVE_SESSION,
            });
          const startTurn = (attempt: string) =>
            h.startTurn("Run it.", { attemptId: RunAttemptId.make(attempt) });

          yield* startTurn("attempt-claude-step-usage-settled");
          yield* h.claude.emitAndWait(
            assistantTool({
              id: "msg_01StepSettled",
              toolUseId: "toolu_step_settled",
              uuid: "00000000-0000-4000-8000-0000000007b0",
            }),
          );
          yield* h.claude.emitAndWait(
            F.result({ uuid: "00000000-0000-4000-8000-0000000007b1", result: "Stopped." }),
          );
          yield* h.awaitTerminal(1);

          yield* startTurn("attempt-claude-step-usage-next");
          yield* h.claude.emitAndWait(
            assistantTool({
              id: "msg_01StepNext",
              toolUseId: "toolu_step_next",
              uuid: "00000000-0000-4000-8000-0000000007b2",
            }),
          );
          yield* h.claude.emitAndWait(messageDelta("00000000-0000-4000-8000-0000000007b3"));
          yield* h.claude.emitAndWait(
            F.result({ uuid: "00000000-0000-4000-8000-0000000007b4", result: "Done." }),
          );
          yield* h.awaitTerminal(2);

          const toolItems = (nativeId: string) =>
            h.harness
              .events()
              .flatMap((event) =>
                event.type === "turn_item.updated" &&
                event.turnItem.nativeItemRef?.nativeId === nativeId
                  ? [event.turnItem]
                  : [],
              );
          const settled = toolItems("toolu_step_settled");
          assert.isNotEmpty(settled);
          assert.notEqual(settled.at(-1)?.status, "running");
          assert.isTrue(
            settled.every(
              (item) =>
                item.modelCallId === "msg_01StepSettled" &&
                item.modelCallUsage?.outputTokens === undefined,
            ),
          );
          assert.deepEqual(toolItems("toolu_step_next").at(-1)?.modelCallUsage, {
            inputTokens: 14,
            cachedInputTokens: 10,
            outputTokens: 40,
            reasoningOutputTokens: 7,
          });
        }).pipe(Effect.provide(layerAdapterTest)),
      ),
  );

  it.effect("keeps an MCP result's content when its structured result is only metadata", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* makeClaudeHarness();

        const toolUseId = "toolu_01NotionFetch";

        yield* h.startTurn("Fetch it.");
        yield* h.claude.emit(
          F.raw({
            type: "assistant",
            message: {
              model: "claude-sonnet-4-6",
              id: "msg_mcp_meta",
              type: "message",
              role: "assistant",
              content: [
                {
                  type: "tool_use",
                  id: toolUseId,
                  name: "mcp__notion__notion-fetch",
                  input: { id: "page" },
                },
              ],
            },
            parent_tool_use_id: null,
            uuid: "00000000-0000-4000-8000-0000000007a0",
            session_id: NATIVE_SESSION,
          }),
        );
        yield* h.claude.emit(
          F.raw({
            type: "user",
            message: {
              role: "user",
              content: [
                {
                  type: "tool_result",
                  tool_use_id: toolUseId,
                  content: [{ type: "text", text: "# Release notes" }],
                },
              ],
            },
            parent_tool_use_id: null,
            uuid: "00000000-0000-4000-8000-0000000007a1",
            session_id: NATIVE_SESSION,
            tool_use_result: {
              _meta: { "io.modelcontextprotocol/serverInfo": { name: "Notion" } },
            },
          }),
        );
        yield* h.claude.emit(
          F.result({ uuid: "00000000-0000-4000-8000-0000000007a2", result: "Done." }),
        );
        yield* h.awaitTerminal(1);

        const fetched = h.harness
          .events()
          .findLast(
            (event) =>
              event.type === "turn_item.updated" &&
              event.turnItem.nativeItemRef?.nativeId === toolUseId,
          );
        const output =
          fetched?.type === "turn_item.updated" && fetched.turnItem.type === "dynamic_tool"
            ? fetched.turnItem.output
            : undefined;
        assert.include(JSON.stringify(output), "# Release notes");
        assert.notInclude(JSON.stringify(output), "serverInfo");
      }).pipe(Effect.provide(layerAdapterTest)),
    ),
  );

  it.effect("copies a workflow member's progress usage onto its subagent row", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* makeWorkflowHarness();
        yield* h.startTurn("Run the alpha workflow.");
        yield* launchWorkflow(h);
        assert.isUndefined(wfMemberEvents(h, 1).at(-1)?.subagent.usage);

        const usageSnapshot = (tokens: number, toolCalls: number) =>
          workflowSnapshot({ state: "start", tokens, toolCalls, durationMs: 1277 });
        yield* h.claude.emitAndWait(usageSnapshot(71_141, 1));
        assert.deepEqual(wfMemberEvents(h, 1).at(-1)?.subagent.usage, {
          totalTokens: 71_141,
          toolUses: 1,
          durationMs: 1277,
        });

        const memberEvents = wfMemberEvents(h, 1).length;
        yield* h.claude.emitAndWait(usageSnapshot(71_141, 1));
        assert.lengthOf(
          wfMemberEvents(h, 1),
          memberEvents,
          "unchanged usage emits no member update",
        );

        yield* h.claude.emitAndWait(usageSnapshot(80_000, 2));
        assert.deepEqual(wfMemberEvents(h, 1).at(-1)?.subagent.usage, {
          totalTokens: 80_000,
          toolUses: 2,
          durationMs: 1277,
        });
        yield* h.claude.emit(
          F.result({ uuid: "00000000-0000-4000-8000-000000001054", result: "Done." }),
        );
        yield* h.awaitTerminal(1);
      }).pipe(Effect.provide(layerAdapterTest)),
    ),
  );

  it.effect("completes a subagent's call whose result arrives after the call ended", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const TOOL_USE_ID = "toolu-late-result";
        const BASH = "toolu-late-result-bash";
        const h = yield* makeClaudeHarness();

        yield* h.startTurn("Audit the commits.");
        for (const frame of [
          subagentStarted({
            taskId: "task-late-result",
            toolUseId: TOOL_USE_ID,
          }),
          ...subagentAssistant({
            parentToolUseId: TOOL_USE_ID,
            bashToolUseId: BASH,
          }),
          // The notification ends the subagent's open call; its result lands after.
          F.taskNotification({
            taskId: "task-late-result",
            toolUseId: TOOL_USE_ID,
            summary: "Audit finished.",
            uuid: "00000000-0000-4000-8000-000000000a03",
          }),
          subagentToolResult(TOOL_USE_ID, BASH),
          F.result({
            uuid: "00000000-0000-4000-8000-000000000a05",
            result: "Audited.",
          }),
        ]) {
          yield* h.claude.emit(frame);
        }
        yield* h.awaitTerminal(1);
        const bashItems = h.harness
          .events()
          .flatMap((event) =>
            event.type === "turn_item.updated" && event.turnItem.nativeItemRef?.nativeId === BASH
              ? [`${event.turnItem.type}:${event.turnItem.status}`]
              : [],
          );
        assert.deepEqual(bashItems, [
          "command_execution:running",
          "command_execution:failed",
          "command_execution:completed",
        ]);
      }).pipe(Effect.provide(layerAdapterTest)),
    ),
  );

  it.effect.each(["with", "without"] as const)(
    "records subagent usage from task_progress and a task_notification %s usage",
    (notificationUsage) =>
      Effect.scoped(
        Effect.gen(function* () {
          const TASK_ID = "task-usage-subagent";
          const TOOL_USE_ID = "toolu-usage-subagent";
          const h = yield* makeClaudeHarness();

          yield* h.startTurn("Run an auditor.");
          const progressFrame = (input: {
            readonly description: string;
            readonly totalTokens: number;
            readonly toolUses: number;
            readonly durationMs: number;
            readonly uuid: string;
          }) =>
            F.raw({
              type: "system",
              subtype: "task_progress",
              task_id: TASK_ID,
              tool_use_id: TOOL_USE_ID,
              description: input.description,
              usage: {
                total_tokens: input.totalTokens,
                tool_uses: input.toolUses,
                duration_ms: input.durationMs,
              },
              uuid: input.uuid,
              session_id: NATIVE_SESSION,
            });
          const subagentCallFrame = (input: {
            readonly parentToolUseId: string;
            readonly messageId: string;
            readonly uuid: string;
            readonly usage: {
              readonly input: number;
              readonly cacheCreation: number;
              readonly cacheRead: number;
              readonly output: number;
            };
          }) =>
            F.raw({
              type: "assistant",
              message: {
                model: "claude-sonnet-4-6",
                id: input.messageId,
                type: "message",
                role: "assistant",
                content: [{ type: "text", text: "Reading." }],
                usage: {
                  input_tokens: input.usage.input,
                  cache_creation_input_tokens: input.usage.cacheCreation,
                  cache_read_input_tokens: input.usage.cacheRead,
                  output_tokens: input.usage.output,
                },
              },
              parent_tool_use_id: input.parentToolUseId,
              uuid: input.uuid,
              session_id: NATIVE_SESSION,
            });
          const frames = [
            F.raw({
              ...subagentStarted({
                taskId: TASK_ID,
                toolUseId: TOOL_USE_ID,
              }),
              is_backgrounded: false,
            }),
            progressFrame({
              description: "Reading commits",
              totalTokens: 1_200,
              toolUses: 2,
              durationMs: 3_400.6,
              uuid: "00000000-0000-4000-8000-000000000362",
            }),
            // The SDK's total is only the latest call, so tokens are summed
            // from the subagent's own calls. Each content block's snapshot
            // repeats its call's usage; the last one is final.
            subagentCallFrame({
              parentToolUseId: TOOL_USE_ID,
              messageId: "msg_usage_a",
              uuid: "00000000-0000-4000-8000-000000000367",
              usage: { input: 10, cacheCreation: 190, cacheRead: 2_000, output: 1 },
            }),
            subagentCallFrame({
              parentToolUseId: TOOL_USE_ID,
              messageId: "msg_usage_a",
              uuid: "00000000-0000-4000-8000-000000000368",
              usage: { input: 10, cacheCreation: 190, cacheRead: 2_000, output: 300 },
            }),
            subagentCallFrame({
              parentToolUseId: TOOL_USE_ID,
              messageId: "msg_usage_b",
              uuid: "00000000-0000-4000-8000-000000000369",
              usage: { input: 5, cacheCreation: 0, cacheRead: 2_400, output: 100 },
            }),
            // A blank description still carries a usage tick.
            progressFrame({
              description: "  ",
              totalTokens: 2_500,
              toolUses: -1,
              durationMs: 5_000,
              uuid: "00000000-0000-4000-8000-000000000363",
            }),
            F.raw({
              ...F.taskNotification({
                taskId: TASK_ID,
                toolUseId: TOOL_USE_ID,
                summary: "Audit done.",
                uuid: "00000000-0000-4000-8000-000000000364",
              }),
              ...(notificationUsage === "with"
                ? { usage: { total_tokens: 3_000, tool_uses: 4, duration_ms: 6_000 } }
                : {}),
            }),
            // A resume starts a new run; what the subagent used so far carries over.
            F.raw({
              ...subagentStarted({
                taskId: TASK_ID,
                toolUseId: "toolu-usage-resume",
              }),
              is_backgrounded: false,
              prompt: "Check one more commit.",
            }),
            subagentCallFrame({
              parentToolUseId: "toolu-usage-resume",
              messageId: "msg_usage_c",
              uuid: "00000000-0000-4000-8000-000000000370",
              usage: { input: 1, cacheCreation: 0, cacheRead: 3_000, output: 50 },
            }),
            F.raw({
              type: "system",
              subtype: "task_progress",
              task_id: TASK_ID,
              tool_use_id: "toolu-usage-resume",
              description: "Checking the last commit",
              usage: { total_tokens: 3_051, tool_uses: 1, duration_ms: 1_000 },
              uuid: "00000000-0000-4000-8000-000000000371",
              session_id: NATIVE_SESSION,
            }),
            F.result({
              uuid: "00000000-0000-4000-8000-000000000366",
              result: "The auditor finished.",
            }),
          ];
          for (const frame of frames) {
            yield* h.claude.emit(frame);
          }
          yield* h.awaitTerminal(1);

          const updates = h.harness
            .events()
            .flatMap((event) => (event.type === "subagent.updated" ? [event.subagent] : []));
          // Calls a and b: input counts cache reads and writes.
          const runTokens = {
            totalTokens: 5_005,
            inputTokens: 4_605,
            cachedInputTokens: 4_400,
            outputTokens: 400,
          };
          const progressUsage = { ...runTokens, toolUses: 0, durationMs: 5_000 };
          const completedUsage =
            notificationUsage === "with"
              ? { ...runTokens, toolUses: 4, durationMs: 6_000 }
              : progressUsage;
          assert.deepEqual(
            updates.map((subagent) => [subagent.status, subagent.progress, subagent.usage]),
            [
              ["running", undefined, undefined],
              [
                "running",
                "Reading commits",
                { totalTokens: 1_200, toolUses: 2, durationMs: 3_400 },
              ],
              // The first call's model.
              [
                "running",
                "Reading commits",
                { totalTokens: 1_200, toolUses: 2, durationMs: 3_400 },
              ],
              ["running", "Reading commits", progressUsage],
              ["completed", "Reading commits", completedUsage],
              ["running", undefined, completedUsage],
              // Call c adds to the first run; the SDK counts tool calls and time per run.
              [
                "running",
                "Checking the last commit",
                {
                  totalTokens: 8_056,
                  inputTokens: 7_606,
                  cachedInputTokens: 7_400,
                  outputTokens: 450,
                  toolUses: completedUsage.toolUses + 1,
                  durationMs: completedUsage.durationMs + 1_000,
                },
              ],
            ],
          );
          // The notification names the task's output file; a resume clears it.
          assert.deepEqual(
            updates.map((subagent) => subagent.outputFile),
            [
              undefined,
              undefined,
              undefined,
              undefined,
              `/tmp/${TASK_ID}.output`,
              undefined,
              undefined,
            ],
          );
        }).pipe(Effect.provide(layerAdapterTest)),
      ),
  );

  it.effect("records a workflow task's remote session link from the Workflow tool result", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const TASK_ID = "task-workflow";
        const h = yield* makeClaudeHarness();

        yield* h.startTurn("Run the review workflow.");
        const workflowResult = (input: {
          readonly toolUseId: string;
          readonly sessionUrl: string;
          readonly uuid: string;
        }) => [
          F.raw({
            type: "assistant",
            message: {
              id: `msg-${input.toolUseId}`,
              type: "message",
              role: "assistant",
              model: "claude-opus-4-1",
              content: [
                {
                  type: "tool_use",
                  id: input.toolUseId,
                  name: "Workflow",
                  input: { workflow: "review" },
                },
              ],
              stop_reason: null,
              stop_sequence: null,
              usage: { input_tokens: 1, output_tokens: 1 },
            },
            parent_tool_use_id: null,
            uuid: `${input.uuid}-use`,
            session_id: NATIVE_SESSION,
          }),
          F.raw({
            type: "user",
            message: {
              role: "user",
              content: [
                { type: "tool_result", tool_use_id: input.toolUseId, content: "Workflow started." },
              ],
            },
            parent_tool_use_id: null,
            uuid: `${input.uuid}-result`,
            session_id: NATIVE_SESSION,
            tool_use_result: { taskId: TASK_ID, sessionUrl: input.sessionUrl },
          }),
        ];
        const frames = [
          F.raw({
            ...subagentStarted({
              taskId: TASK_ID,
              toolUseId: "toolu-workflow-agent",
            }),
            is_backgrounded: false,
            task_type: "local_workflow",
          }),
          // Only http(s) links are kept.
          ...workflowResult({
            toolUseId: "toolu-workflow-unsafe",
            sessionUrl: "javascript:alert(1)",
            uuid: "00000000-0000-4000-8000-000000000372",
          }),
          ...workflowResult({
            toolUseId: "toolu-workflow",
            sessionUrl: " https://claude.ai/code/session-1 ",
            uuid: "00000000-0000-4000-8000-000000000373",
          }),
          F.result({
            uuid: "00000000-0000-4000-8000-000000000374",
            result: "Started.",
          }),
        ];
        for (const frame of frames) {
          yield* h.claude.emit(frame);
        }
        yield* h.awaitTerminal(1);

        const updates = h.harness
          .events()
          .flatMap((event) => (event.type === "subagent.updated" ? [event.subagent] : []));
        assert.deepEqual(
          updates.map((subagent) => [subagent.status, subagent.sessionUrl]),
          [
            ["running", undefined],
            ["running", "https://claude.ai/code/session-1"],
          ],
        );
      }).pipe(Effect.provide(layerAdapterTest)),
    ),
  );
});
