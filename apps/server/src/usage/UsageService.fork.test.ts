// oxlint-disable effecttsgo/node-builtin-import -- the suite seeds and grows real
// transcript trees on disk, outside the service's Effect FileSystem.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

import { assert, describe, it } from "@effect/vitest";
import { vi } from "vite-plus/test";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { UsageDay, type UsageSource, type UsageSummaryInput } from "@t3tools/contracts/usage";
import * as Duration from "effect/Duration";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Context from "effect/Context";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import * as ServerConfig from "../config.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as CodexUsageHistory from "./CodexUsageHistory.ts";
import * as CursorAccountReader from "@t3tools/provider-cursor/server/CursorAccountReader";
import * as CursorKeychain from "@t3tools/provider-cursor/server/CursorKeychain";
import * as CursorUsageAccounts from "@t3tools/provider-cursor/server/CursorUsageAccounts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as BackgroundPolicy from "../background/BackgroundPolicy.ts";
import * as AntigravityUsage from "../provider/Drivers/AntigravityUsage.ts";
import * as ProviderCredentialStore from "../provider/ProviderCredentialStore.ts";
import * as ProviderHostLive from "../provider/ProviderHostLive.ts";
import { type UsageRecord } from "@t3tools/provider-core/server/usage";
import * as UsageService from "./UsageService.ts";
import * as MuseSdk from "../../../../packages/provider-muse/src/server/sdk.ts";
import { MuseUsageHome } from "@t3tools/provider-muse/server";

function cursorSources(summary: { readonly sources: readonly UsageSource[] }) {
  return summary.sources.filter((source) => source.fingerprint.provider === "cursor");
}

vi.mock("node:fs/promises", { spy: true });

vi.mock("../../../../packages/provider-muse/src/server/sdk.ts", async (importOriginal) => {
  const original = await importOriginal<typeof MuseSdk>();
  return {
    ...original,
    createMuseSdkHostEffect: vi.fn(() =>
      Effect.fail(
        new original.MuseSdkError({
          operation: "start",
          cause: new Error("Muse is not installed in this test"),
        }),
      ),
    ),
  };
});

const encodeUnknownJsonString = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

function claudeLine(
  id: number,
  outputTokens: number,
  model = "claude-fable-5",
  sessionId = "session-1",
): string {
  return `${JSON.stringify({
    type: "assistant",
    timestamp: "2026-08-01T10:00:00Z",
    requestId: `req_${id}`,
    sessionId,
    message: {
      id: `msg_${id}`,
      model,
      usage: { input_tokens: 10, output_tokens: outputTokens },
    },
  })}\n`;
}

const WINDOW: UsageSummaryInput = {
  timeZone: "UTC",
  sinceDay: UsageDay.make("2026-07-31"),
  untilDay: UsageDay.make("2026-08-02"),
};

const setup = Effect.gen(function* () {
  // Resolved because the service reports real paths; macOS's tmpdir is behind a symlink.
  const home = yield* Effect.promise(() =>
    NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "usage-service-test-")).then((dir) =>
      NodeFSP.realpath(dir),
    ),
  );
  yield* Effect.addFinalizer(() =>
    Effect.promise(() => NodeFSP.rm(home, { recursive: true, force: true })),
  );
  const transcriptDir = NodePath.join(home, "claude", "projects", "proj");
  yield* Effect.promise(() => NodeFSP.mkdir(transcriptDir, { recursive: true }));
  return {
    home,
    transcript: NodePath.join(transcriptDir, "session.jsonl"),
    settings: {
      providerInstances: {
        [ProviderInstanceId.make("claudeAgent")]: {
          driver: ProviderDriverKind.make("claudeAgent"),
          config: { homePath: NodePath.join(home, "claude") },
        },
        [ProviderInstanceId.make("codex")]: {
          driver: ProviderDriverKind.make("codex"),
          config: { homePath: NodePath.join(home, "codex") },
        },
      },
    },
  };
});

const layerCursorUsageAccounts = <E, R>(
  reader: Layer.Layer<CursorAccountReader.CursorAccountReader, E, R>,
) => Layer.fresh(CursorUsageAccounts.layer).pipe(Layer.provide(reader));

const makeWithCursor = (read: CursorAccountReader.CursorAccountReader["Service"]["read"]) =>
  Effect.gen(function* () {
    const context = yield* Layer.build(
      layerCursorUsageAccounts(Layer.succeed(CursorAccountReader.CursorAccountReader, { read })),
    );
    const accounts = Context.get(context, CursorUsageAccounts.CursorUsageAccounts);
    const service = yield* UsageService.make.pipe(Effect.provideContext(context));
    return {
      ...service,
      awaitPersisted: Effect.andThen(service.awaitPersisted, accounts.awaitPersisted),
    };
  });

// Usage reads only enabled instances the user allowed; most cases test reading, so they grant both.
const grantUsageAccess = (
  settings: Parameters<typeof ServerSettings.layerTest>[0],
): Parameters<typeof ServerSettings.layerTest>[0] =>
  settings?.providerInstances === undefined
    ? settings
    : {
        ...settings,
        providerInstances: Object.fromEntries(
          Object.entries(settings.providerInstances).map(([id, instance]) => [
            id,
            { enabled: true, usageAccess: "allowed", ...instance },
          ]),
        ),
      };

// Usage never reads an unconfigured default instance, so cases that read one add it explicitly.
const withDefaultInstances = <S extends { readonly providerInstances: object }>(
  settings: S,
  ...drivers: ReadonlyArray<string>
): S => ({
  ...settings,
  providerInstances: {
    ...Object.fromEntries(
      drivers.map((driver) => [
        ProviderInstanceId.make(driver),
        { driver: ProviderDriverKind.make(driver) },
      ]),
    ),
    ...settings.providerInstances,
  },
});

const layerService = (input: {
  readonly prefix: string;
  readonly home: string;
  readonly settings: Parameters<typeof ServerSettings.layerTest>[0];
  readonly onRatesFetch?: (request: HttpClientRequest.HttpClientRequest) => void;
  readonly ratesDocument?: unknown;
  readonly ratesStatus?: () => number;
  readonly ratesResponse?: (
    request: HttpClientRequest.HttpClientRequest,
  ) => Effect.Effect<Response, HttpClientError.HttpClientError>;
  readonly environment?: NodeJS.ProcessEnv;
  readonly platform?: NodeJS.Platform;
  /** Answers Cursor's key exchange and dashboard; the default refuses every request. */
  readonly onCursorRequest?: (request: HttpClientRequest.HttpClientRequest) => Response | undefined;
  readonly hostname?: string;
  readonly secretStore?: Partial<ServerSecretStore.ServerSecretStore["Service"]>;
}) =>
  layerCursorUsageAccounts(
    CursorAccountReader.layer.pipe(Layer.provide(CursorKeychain.layer)),
  ).pipe(
    Layer.provideMerge(AntigravityUsage.layer),
    Layer.provideMerge(MuseUsageHome.layer),
    Layer.provideMerge(ProviderHostLive.layer),
    Layer.provideMerge(CodexUsageHistory.layer.pipe(Layer.provideMerge(Sqlite.layerMemory))),
    Layer.provideMerge(Layer.mock(BackgroundPolicy.BackgroundPolicy)({})),
    Layer.provideMerge(
      input.secretStore === undefined
        ? ServerSecretStore.layer
        : Layer.mock(ServerSecretStore.ServerSecretStore)({
            get: () => Effect.succeedNone,
            ...input.secretStore,
          }),
    ),
    Layer.provideMerge(
      ServerConfig.layerTest(process.cwd(), NodePath.join(input.home, input.prefix)),
    ),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
    Layer.provideMerge(Layer.succeed(HostProcess.Platform, input.platform ?? "linux")),
    Layer.provideMerge(Layer.succeed(HostProcess.Hostname, input.hostname ?? "usage-test-host")),
    Layer.provideMerge(Layer.succeed(HostProcess.HomeDirectory, input.home)),
    Layer.provideMerge(ServerSettings.layerTest(grantUsageAccess(input.settings))),
    Layer.provideMerge(
      Layer.succeed(
        HttpClient.HttpClient,
        HttpClient.make((request) =>
          Effect.suspend(() => {
            if (request.url.includes("cursor")) {
              return Effect.succeed(
                HttpClientResponse.fromWeb(
                  request,
                  input.onCursorRequest?.(request) ?? new Response("{}", { status: 401 }),
                ),
              );
            }
            input.onRatesFetch?.(request);
            const response = input.ratesResponse
              ? input.ratesResponse(request)
              : Effect.succeed(
                  Response.json(input.ratesDocument ?? {}, {
                    status: input.ratesStatus?.() ?? 200,
                  }),
                );
            return response.pipe(
              Effect.map((response) => HttpClientResponse.fromWeb(request, response)),
            );
          }),
        ),
      ),
    ),
    Layer.provideMerge(
      Layer.succeed(HostProcess.Environment, {
        HOME: input.home,
        GROK_HOME: NodePath.join(input.home, "grok"),
        PI_CODING_AGENT_DIR: NodePath.join(input.home, "pi"),
        OPENCODE_DATA_DIR: NodePath.join(input.home, "opencode"),
        ANTIGRAVITY_DATA_DIR: NodePath.join(input.home, "antigravity"),
        XDG_CONFIG_HOME: NodePath.join(input.home, "config"),
        APPDATA: NodePath.join(input.home, "config"),
        ...input.environment,
      }),
    ),
  );

function totalOutputTokens(summary: { buckets: readonly { totals: { outputTokens: number } }[] }) {
  return summary.buckets.reduce((sum, bucket) => sum + bucket.totals.outputTokens, 0);
}

const CURSOR_NOW = Date.parse("2026-08-02T12:00:00Z");

const HOUR_MS = 60 * 60 * 1000;

function makeFakeCursor() {
  const state = {
    accountKey: "account-a",
    events: [] as { readonly timestampMs: number; readonly outputTokens: number }[],
    error: null as string | null,
    gate: undefined as Deferred.Deferred<void> | undefined,
    started: undefined as Deferred.Deferred<void> | undefined,
    calls: [] as { readonly sinceMs: number; readonly untilMs: number }[],
    credentials: [] as unknown[],
  };
  const read = (credential: unknown, sinceMs: number, untilMs: number) =>
    Effect.gen(function* () {
      state.calls.push({ sinceMs, untilMs });
      if (state.started !== undefined) yield* Deferred.succeed(state.started, undefined);
      state.credentials.push(credential);
      if (state.gate !== undefined) yield* Deferred.await(state.gate);
      const { accountKey, error } = state;
      if (error !== null) return { accountKey, records: [], missing: false, error };
      const occurrences = new Map<string, number>();
      const records = state.events
        .filter(({ timestampMs }) => timestampMs >= sinceMs && timestampMs <= untilMs)
        .map(({ timestampMs, outputTokens }): UsageRecord => {
          const key = `${timestampMs}:${outputTokens}`;
          const occurrence = occurrences.get(key) ?? 0;
          occurrences.set(key, occurrence + 1);
          return {
            provider: "cursor",
            timestampMs,
            model: "claude-fable-5",
            sessionId: "conversation-1",
            totals: {
              uncachedInputTokens: 0,
              cachedInputTokens: 0,
              cacheCreationTokens: 0,
              outputTokens,
              reasoningTokens: 0,
            },
            reportedCostUsd: null,
            speed: "standard",
            dedupeKey: `cursor-account:${accountKey}:${key}:${occurrence}`,
          };
        });
      return { accountKey, records, missing: false, error: null };
    });
  return { state, read };
}

const writeCursorLogin = (home: string) =>
  Effect.promise(async () => {
    const authPath = NodePath.join(home, "config", "cursor", "auth.json");
    await NodeFSP.mkdir(NodePath.dirname(authPath), { recursive: true });
    await NodeFSP.writeFile(authPath, "{}");
  });

function cursorSource(summary: { readonly sources: readonly UsageSource[] }) {
  return summary.sources.find((source) => source.fingerprint.provider === "cursor");
}

describe("UsageService", () => {
  it.live("reads a second Cursor instance's CLI login from its own home", () =>
    Effect.gen(function* () {
      const { settings, home } = yield* setup;
      const personalHome = NodePath.join(home, "cursor-personal");
      const writeInvalidLogin = (authPath: string) =>
        Effect.promise(async () => {
          await NodeFSP.mkdir(NodePath.dirname(authPath), { recursive: true });
          await NodeFSP.writeFile(authPath, "invalid json");
        });
      yield* writeInvalidLogin(NodePath.join(home, "config", "cursor", "auth.json"));
      yield* writeInvalidLogin(NodePath.join(personalHome, ".config", "cursor", "auth.json"));
      const service = yield* UsageService.make.pipe(
        Effect.provide(
          layerService({
            prefix: "usage-service-cursor-shadow-home",
            home,
            settings: {
              ...settings,
              providerInstances: {
                ...settings.providerInstances,
                [ProviderInstanceId.make("cursor-personal")]: {
                  driver: ProviderDriverKind.make("cursor"),
                  enabled: true,
                  config: { homePath: personalHome },
                },
              },
            },
          }),
        ),
      );
      const summary = yield* service.readSummary({ ...WINDOW, awaitRefresh: true });
      const cursor = summary.sources.filter((source) => source.fingerprint.provider === "cursor");
      assert.strictEqual(cursor.length, 2);
      assert.isTrue(
        cursor.every((source) => source.message === "Cursor credentials could not be read."),
      );
    }).pipe(Effect.scoped),
  );

  it.live("keeps Cursor credential errors visible when a saved login cannot be read", () =>
    Effect.gen(function* () {
      const { settings, home } = yield* setup;
      const authPath = NodePath.join(home, "config", "cursor", "auth.json");
      yield* Effect.promise(async () => {
        await NodeFSP.mkdir(NodePath.dirname(authPath), { recursive: true });
        await NodeFSP.writeFile(authPath, "invalid json");
      });
      const service = yield* UsageService.make.pipe(
        Effect.provide(
          layerService({ prefix: "usage-service-cursor-invalid-login", home, settings }),
        ),
      );
      const summary = yield* service.readSummary({ ...WINDOW, awaitRefresh: true });
      const cursor = summary.sources.find((source) => source.fingerprint.provider === "cursor");
      assert.strictEqual(cursor?.message, "Cursor credentials could not be read.");
    }).pipe(Effect.scoped),
  );

  it.effect.each([{ label: "36500 days", retention: 36500, cutoff: 0 }])(
    "propagates the $label cutoff and restores the Cursor account cache after a restart",
    ({ retention, cutoff }) =>
      Effect.gen(function* () {
        const { settings, home } = yield* setup;
        yield* writeCursorLogin(home);
        yield* TestClock.setTime(CURSOR_NOW);
        const before = makeFakeCursor();
        before.state.events = [
          { timestampMs: CURSOR_NOW - 30 * HOUR_MS, outputTokens: 5 },
          { timestampMs: CURSOR_NOW - 3 * HOUR_MS, outputTokens: 7 },
        ];
        yield* Effect.gen(function* () {
          const first = yield* makeWithCursor(before.read);
          const original = yield* first.readSummary({ ...WINDOW, awaitRefresh: true });
          assert.deepStrictEqual(before.state.calls, [{ sinceMs: cutoff, untilMs: CURSOR_NOW }]);
          yield* first.awaitPersisted;

          const after = makeFakeCursor();
          after.state.events = before.state.events;
          const restarted = yield* makeWithCursor(after.read);
          const restored = yield* restarted.readSummary(WINDOW);
          assert.isUndefined(cursorSource(restored)?.refreshing);
          assert.deepStrictEqual(restored.buckets, original.buckets);
          assert.deepStrictEqual(cursorSource(restored), cursorSource(original));
          assert.strictEqual(after.state.calls.length, 0);

          yield* TestClock.adjust(Duration.minutes(2));
          const refreshed = yield* restarted.readSummary({ ...WINDOW, awaitRefresh: true });
          assert.deepStrictEqual(refreshed.buckets, original.buckets);
          assert.deepStrictEqual(after.state.calls, [
            { sinceMs: CURSOR_NOW - HOUR_MS, untilMs: CURSOR_NOW + 2 * 60 * 1000 },
          ]);
        }).pipe(
          Effect.provide(
            layerService({
              prefix: "usage-service-cursor-restart",
              environment: {},
              home,
              settings: {
                ...withDefaultInstances(settings, "cursor"),
                ...(retention === undefined ? {} : { usageHistoryRetentionDays: retention }),
              },
            }),
          ),
        );
      }),
  );

  it.effect("widens Cursor history after awaiting a shared narrower refresh", () =>
    Effect.gen(function* () {
      const { settings, home } = yield* setup;
      yield* writeCursorLogin(home);
      yield* TestClock.setTime(CURSOR_NOW);
      const cursor = makeFakeCursor();
      cursor.state.gate = yield* Deferred.make<void>();
      cursor.state.started = yield* Deferred.make<void>();
      cursor.state.events = [
        { timestampMs: CURSOR_NOW - 120 * 24 * HOUR_MS, outputTokens: 5 },
        { timestampMs: CURSOR_NOW - 3 * HOUR_MS, outputTokens: 7 },
      ];
      const context = yield* Layer.build(
        layerCursorUsageAccounts(
          Layer.succeed(CursorAccountReader.CursorAccountReader, { read: cursor.read }),
        ).pipe(
          Layer.provide(
            layerService({
              prefix: "usage-service-cursor-shared-refresh",
              home,
              settings,
              platform: "linux",
            }),
          ),
        ),
      );
      const accounts = Context.get(context, CursorUsageAccounts.CursorUsageAccounts);
      const input = {
        instances: [
          {
            instanceId: ProviderInstanceId.make("cursor"),
            environment: {},
            homePath: home,
            configuredEnvironment: undefined,
          },
        ],
        keychainUsageEnabled: false,
        windowStartMs: 0,
        retentionCutoffMs: CURSOR_NOW - 92 * 24 * HOUR_MS,
        awaitRefresh: false,
      };
      const narrow = yield* accounts.scan(input);
      assert.isTrue(narrow[0]?.refreshing);
      yield* Deferred.await(cursor.state.started);
      const wider = yield* accounts
        .scan({ ...input, retentionCutoffMs: 0, awaitRefresh: true })
        .pipe(Effect.forkChild({ startImmediately: true }));
      assert.strictEqual(cursor.state.calls.length, 1);
      yield* Deferred.succeed(cursor.state.gate, undefined);
      const sources = yield* Fiber.join(wider);
      assert.deepStrictEqual(cursor.state.calls, [
        { sinceMs: input.retentionCutoffMs, untilMs: CURSOR_NOW },
        { sinceMs: 0, untilMs: input.retentionCutoffMs },
      ]);
      assert.strictEqual(sources[0]?.status, "ok");
      assert.deepStrictEqual(
        sources[0]?.files?.flatMap((file) =>
          file.records.map(({ timestampMs, totals }) => ({
            timestampMs,
            outputTokens: totals.outputTokens,
          })),
        ),
        cursor.state.events,
      );
      yield* accounts.awaitPersisted;
    }),
  );

  it.live("does not read the macOS Cursor Keychain before account usage is enabled", () =>
    Effect.gen(function* () {
      const { settings, home } = yield* setup;
      const service = yield* UsageService.make.pipe(
        Effect.provide(
          layerService({
            prefix: "usage-service-cursor-keychain-disabled",
            home,
            settings,
            platform: "darwin",
            environment: {},
          }),
        ),
      );
      const summary = yield* service.readSummary(WINDOW);
      const cursor = summary.sources.find((source) => source.fingerprint.provider === "cursor");
      assert.strictEqual(cursor?.status, "missing");
      assert.strictEqual(cursor?.action, "enableCursorKeychain");
    }).pipe(Effect.scoped),
  );

  it.effect("ignores a stale macOS Keychain login when Cursor is not installed", () =>
    Effect.gen(function* () {
      const { settings, home } = yield* setup;
      const cursor = makeFakeCursor();
      cursor.state.error = "Sign in to Cursor again to read account usage.";
      const readCursorSource = Effect.gen(function* () {
        const service = yield* makeWithCursor(cursor.read);
        const summary = yield* service.readSummary({ ...WINDOW, awaitRefresh: true });
        return cursorSource(summary);
      }).pipe(
        Effect.provide(
          layerService({
            prefix: "usage-service-cursor-keychain-uninstalled",
            home,
            settings: { ...settings, cursorKeychainUsageEnabled: true },
            platform: "darwin",
            environment: {},
          }),
        ),
      );

      assert.isUndefined(yield* readCursorSource);
      assert.lengthOf(cursor.state.calls, 0);

      yield* Effect.promise(() => NodeFSP.mkdir(NodePath.join(home, ".cursor")));
      const installed = yield* readCursorSource;
      assert.strictEqual(installed?.message, "Sign in to Cursor again to read account usage.");
      assert.lengthOf(cursor.state.calls, 1);
    }).pipe(Effect.scoped),
  );

  it.live("ignores stale Cursor file logins when the active credential store differs", () =>
    Effect.gen(function* () {
      const { settings, home } = yield* setup;
      for (const [index, testCase] of [
        {
          platform: "darwin" as const,
          environment: { AGENT_CLI_CREDENTIAL_STORE: "memory" },
          authPath: [".cursor", "auth.json"],
        },
        {
          platform: "linux" as const,
          environment: { AGENT_CLI_CREDENTIAL_STORE: "memory" },
          authPath: ["config", "cursor", "auth.json"],
        },
      ].entries()) {
        const authPath = NodePath.join(home, ...testCase.authPath);
        yield* Effect.promise(async () => {
          await NodeFSP.mkdir(NodePath.dirname(authPath), { recursive: true });
          await NodeFSP.writeFile(
            authPath,
            encodeUnknownJsonString({ accessToken: "stale-token" }),
          );
        });
        const service = yield* UsageService.make.pipe(
          Effect.provide(
            layerService({
              prefix: `usage-service-cursor-store-${index}`,
              home,
              settings,
              platform: testCase.platform,
              environment: testCase.environment,
            }),
          ),
        );
        const summary = yield* service.readSummary(WINDOW);
        // An explicit API key is also tried as the default instance's own sign-in; here the
        // exchange refuses it, so it adds a notice of its own and no history.
        const cursor = summary.sources.filter((source) => source.fingerprint.provider === "cursor");
        assert.isTrue(cursor.every((source) => source.status === "missing"));
        assert.isTrue(cursor.some((source) => source.message?.includes("Cursor CLI login")));
        assert.isFalse(summary.buckets.some((bucket) => bucket.provider === "cursor"));
      }
    }).pipe(Effect.scoped),
  );

  it.effect("does not show a previous Cursor account's history after the API key changes", () =>
    Effect.gen(function* () {
      const { settings, home } = yield* setup;
      yield* TestClock.setTime(CURSOR_NOW);
      let apiKey = "first-account-key";
      const signIn = () =>
        Option.some(
          new TextEncoder().encode(
            encodeUnknownJsonString({
              version: 1,
              backendUrl: "https://api2.cursor.sh",
              apiKey,
              createdAtMs: 0,
            }),
          ),
        );
      const cursor = makeFakeCursor();
      cursor.state.events = [{ timestampMs: CURSOR_NOW - 3 * HOUR_MS, outputTokens: 7 }];
      yield* Effect.gen(function* () {
        const service = yield* makeWithCursor(cursor.read);
        const first = yield* service.readSummary({ ...WINDOW, awaitRefresh: true });
        assert.isTrue(first.buckets.some((bucket) => bucket.provider === "cursor"));

        apiKey = "second-account-key";
        cursor.state.error = "Cursor account usage could not be read.";
        const second = yield* service.readSummary({ ...WINDOW, awaitRefresh: true });
        assert.isFalse(second.buckets.some((bucket) => bucket.provider === "cursor"));
      }).pipe(
        Effect.provide(
          layerService({
            prefix: "usage-service-cursor-key-change",
            home,
            settings: withDefaultInstances(settings, "cursor"),
            platform: "darwin",
            environment: {},
            secretStore: { get: () => Effect.sync(signIn) },
            onCursorRequest: (request) =>
              Response.json({ accessToken: request.headers.authorization?.replace("Bearer ", "") }),
          }),
        ),
      );
    }),
  );

  it.effect("loads Cursor history that cannot be read in one request within the deadline", () =>
    Effect.gen(function* () {
      const { settings, home } = yield* setup;
      yield* TestClock.setTime(CURSOR_NOW);
      const cursor = makeFakeCursor();
      cursor.state.events = [
        { timestampMs: CURSOR_NOW - 40 * HOUR_MS, outputTokens: 7 },
        { timestampMs: CURSOR_NOW - 3 * HOUR_MS, outputTokens: 5 },
      ];
      // A large account: a window wider than half a day has too many pages for the read deadlines.
      const read: CursorAccountReader.CursorAccountReader["Service"]["read"] = (
        credential,
        sinceMs,
        untilMs,
      ) =>
        untilMs - sinceMs > 12 * HOUR_MS
          ? Effect.succeed({
              accountKey: cursor.state.accountKey,
              records: [],
              missing: false,
              error: "Cursor account usage could not be read.",
            })
          : cursor.read(credential, sinceMs, untilMs);
      yield* Effect.gen(function* () {
        const service = yield* makeWithCursor(read);
        let summary = yield* service.readSummary({ ...WINDOW, awaitRefresh: true });
        for (let attempt = 1; attempt < 10 && totalOutputTokens(summary) < 12; attempt++) {
          yield* TestClock.adjust("2 minutes");
          summary = yield* service.readSummary({ ...WINDOW, awaitRefresh: true });
        }
        assert.strictEqual(totalOutputTokens(summary), 12);

        // Failed reads during an outage narrow the span; it widens back once reads work again.
        cursor.state.error = "Cursor account usage could not be read.";
        for (let attempt = 0; attempt < 20; attempt++) {
          yield* TestClock.adjust("2 minutes");
          yield* service.readSummary({ ...WINDOW, awaitRefresh: true });
        }
        cursor.state.error = null;
        yield* TestClock.adjust("10 hours");
        cursor.state.events.push({ timestampMs: CURSOR_NOW + 10 * HOUR_MS, outputTokens: 3 });
        const callsBeforeRecovery = cursor.state.calls.length;
        summary = yield* service.readSummary({ ...WINDOW, awaitRefresh: true });
        assert.strictEqual(totalOutputTokens(summary), 15);
        assert.isBelow(cursor.state.calls.length - callsBeforeRecovery, 20);
      }).pipe(
        Effect.provide(
          layerService({
            prefix: "usage-service-cursor-large-account",
            home,
            settings: withDefaultInstances(settings, "cursor"),
            platform: "darwin",
            environment: {},
            secretStore: {
              get: () =>
                Effect.succeedSome(
                  new TextEncoder().encode(
                    encodeUnknownJsonString({
                      version: 1,
                      backendUrl: "https://api2.cursor.sh",
                      apiKey: "large-account-key",
                      createdAtMs: 0,
                    }),
                  ),
                ),
            },
            onCursorRequest: (request) =>
              Response.json({ accessToken: request.headers.authorization?.replace("Bearer ", "") }),
          }),
        ),
      );
    }),
  );

  it.effect("keeps a new Cursor key's refresh visible beside a failing key", () =>
    Effect.gen(function* () {
      const { settings, home } = yield* setup;
      const cursor = makeFakeCursor();
      let inFlight = 0;
      let mostInFlight = 0;
      const started = yield* Deferred.make<void>();
      const gate = yield* Deferred.make<void>();
      yield* Effect.gen(function* () {
        const context = yield* Layer.build(
          layerCursorUsageAccounts(
            Layer.succeed(CursorAccountReader.CursorAccountReader, {
              read: (credential, sinceMs, untilMs) =>
                Effect.gen(function* () {
                  inFlight++;
                  mostInFlight = Math.max(mostInFlight, inFlight);
                  if ((credential as { accessToken?: string }).accessToken === "failing-key") {
                    yield* Deferred.await(started);
                    return {
                      accountKey: null,
                      records: [],
                      missing: false,
                      error: "Cursor account usage could not be read.",
                    };
                  }
                  yield* Deferred.succeed(started, undefined);
                  yield* Deferred.await(gate);
                  return yield* cursor.read(credential, sinceMs, untilMs);
                }).pipe(
                  Effect.ensuring(
                    Effect.sync(() => {
                      inFlight--;
                    }),
                  ),
                ),
            }),
          ),
        );
        const accounts = Context.get(context, CursorUsageAccounts.CursorUsageAccounts);
        const scan = (awaitRefresh: boolean) =>
          accounts.scan({
            instances: [
              {
                instanceId: ProviderInstanceId.make("cursor"),
                environment: { CURSOR_API_KEY: "failing-key" },
                homePath: "/home/test",
                configuredEnvironment: undefined,
              },
              {
                instanceId: ProviderInstanceId.make("cursor-work"),
                environment: { CURSOR_API_KEY: "new-key" },
                homePath: "/home/test",
                configuredEnvironment: undefined,
              },
              {
                instanceId: ProviderInstanceId.make("cursor-third"),
                homePath: "/home/test",
                configuredEnvironment: undefined,
                environment: { CURSOR_API_KEY: "third-key" },
              },
              {
                instanceId: ProviderInstanceId.make("cursor-fourth"),
                homePath: "/home/test",
                configuredEnvironment: undefined,
                environment: { CURSOR_API_KEY: "fourth-key" },
              },
            ],
            keychainUsageEnabled: false,
            windowStartMs: 0,
            retentionCutoffMs: 0,
            awaitRefresh,
          });
        const first = yield* Effect.forkChild(scan(true));
        yield* Deferred.await(started);
        const sources = yield* scan(false);
        assert.isTrue(sources.some((source) => source.refreshing === true));
        yield* Deferred.succeed(gate, undefined);
        yield* Fiber.join(first);
        assert.strictEqual(mostInFlight, 2);
        assert.strictEqual(inFlight, 0);
      }).pipe(
        Effect.provide(
          layerService({
            prefix: "usage-service-cursor-new-key",
            home,
            settings,
            platform: "linux",
            environment: {},
            onCursorRequest: (request) =>
              Response.json({ accessToken: request.headers.authorization?.replace("Bearer ", "") }),
          }),
        ),
      );
    }),
  );

  it.effect("reports one Cursor source when two API keys belong to the same account", () =>
    Effect.gen(function* () {
      const { settings, home } = yield* setup;
      yield* TestClock.setTime(CURSOR_NOW);
      const cursor = makeFakeCursor();
      cursor.state.events = [{ timestampMs: CURSOR_NOW - 3 * HOUR_MS, outputTokens: 7 }];
      let revoked = false;
      yield* Effect.gen(function* () {
        const service = yield* makeWithCursor((credential, sinceMs, untilMs) =>
          revoked && (credential as { accessToken?: string }).accessToken === "second-key"
            ? Effect.succeed({
                accountKey: null,
                records: [],
                missing: false,
                error: "Cursor account usage could not be read.",
              })
            : cursor.read(credential, sinceMs, untilMs),
        );
        const first = yield* service.readSummary({ ...WINDOW, awaitRefresh: true });
        assert.strictEqual(cursor.state.credentials.length, 2);
        assert.deepStrictEqual(
          cursorSources(first).map((source) => source.distinctSessions),
          [1],
        );

        // The revoked key keeps its stale cache, which must not replace the working key's history.
        revoked = true;
        cursor.state.events.push({ timestampMs: CURSOR_NOW + 60 * 1000, outputTokens: 5 });
        yield* TestClock.adjust(Duration.minutes(2));
        const second = yield* service.readSummary({ ...WINDOW, awaitRefresh: true });
        assert.deepStrictEqual(
          cursorSources(second).map((source) => source.status),
          ["ok"],
        );
        assert.strictEqual(totalOutputTokens(second), 12);
      }).pipe(
        Effect.provide(
          layerService({
            prefix: "usage-service-cursor-shared-account",
            home,
            settings: {
              ...settings,
              providerInstances: {
                ...settings.providerInstances,
                [ProviderInstanceId.make("cursor")]: {
                  driver: ProviderDriverKind.make("cursor"),
                  environment: [{ name: "CURSOR_API_KEY", value: "first-key", sensitive: true }],
                },
                [ProviderInstanceId.make("cursor-work")]: {
                  driver: ProviderDriverKind.make("cursor"),
                  environment: [{ name: "CURSOR_API_KEY", value: "second-key", sensitive: true }],
                },
              },
            },
            platform: "darwin",
            environment: {},
            onCursorRequest: (request) =>
              Response.json({ accessToken: request.headers.authorization?.replace("Bearer ", "") }),
          }),
        ),
      );
    }),
  );

  it.live("scopes catalog rates to Devin when provider model names collide", () =>
    Effect.gen(function* () {
      const { transcript, settings, home } = yield* setup;
      yield* Effect.promise(() => NodeFSP.writeFile(transcript, claudeLine(1, 5, "shared-model")));
      yield* Effect.gen(function* () {
        const config = yield* ServerConfig.ServerConfig;
        for (const [driver, inputPerMillion] of [
          ["devin", 2],
          ["codex", 999],
        ] as const) {
          yield* Effect.promise(() =>
            NodeFSP.writeFile(
              NodePath.join(config.providerStatusCacheDir, `${driver}.json`),
              encodeUnknownJsonString({
                driver,
                models: [
                  {
                    slug: "shared-model",
                    pricing: { inputPerMillion, outputPerMillion: inputPerMillion * 4 },
                  },
                ],
              }),
            ),
          );
        }
        const devinCliDir = NodePath.join(home, ".local", "share", "devin", "cli");
        yield* Effect.promise(() => NodeFSP.mkdir(devinCliDir, { recursive: true }));
        const devinDb = new NodeSqlite.DatabaseSync(NodePath.join(devinCliDir, "sessions.db"));
        try {
          devinDb.exec(
            "CREATE TABLE message_nodes (row_id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT, chat_message TEXT, created_at INTEGER)",
          );
          devinDb
            .prepare(
              "INSERT INTO message_nodes (session_id, chat_message, created_at) VALUES (?, ?, ?)",
            )
            .run(
              "devin-session",
              encodeUnknownJsonString({
                message_id: "usage-collision",
                role: "assistant",
                metadata: {
                  created_at: "2026-08-01T10:00:00Z",
                  generation_model: "shared-model",
                  metrics: { input_tokens: 10, output_tokens: 5 },
                },
              }),
              Date.parse("2026-08-01T10:00:00Z") / 1000,
            );
        } finally {
          devinDb.close();
        }
        const service = yield* UsageService.make;
        const summary = yield* service.readSummary(WINDOW);
        const claude = summary.buckets.find((bucket) => bucket.provider === "claude");
        const devin = summary.buckets.find((bucket) => bucket.provider === "devin");
        assert.closeTo(claude?.costUsd ?? -1, 0.00035, 1e-12);
        assert.closeTo(devin?.costUsd ?? -1, 0.00006, 1e-12);
        yield* Effect.promise(() =>
          NodeFSP.rm(NodePath.join(config.providerStatusCacheDir, "devin.json")),
        );
        const withoutDevin = yield* service.readSummary(WINDOW);
        assert.isFalse(withoutDevin.pricing.source.includes("Devin provider snapshot pricing"));
        for (const bucket of withoutDevin.buckets) assert.closeTo(bucket.costUsd, 0.00035, 1e-12);
      }).pipe(
        Effect.provide(
          layerService({
            prefix: "usage-service-provider-collision",
            home,
            settings: withDefaultInstances(settings, "devin"),
            ratesDocument: {
              "shared-model": { input_cost_per_token: 1e-5, output_cost_per_token: 5e-5 },
            },
          }),
        ),
      );
    }).pipe(Effect.scoped),
  );

  it.live("reads each Cursor instance's own sign-in and counts one account once", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(CURSOR_NOW);
      const { settings, home } = yield* setup;
      const jwt = (subject: string) =>
        `header.${Buffer.from(JSON.stringify({ sub: subject })).toString("base64url")}.signature`;
      const accounts: Record<string, string> = {
        "key-work": "auth0|user_shared",
        "key-work-again": "auth0|user_shared",
        "key-personal": "auth0|user_personal",
      };
      const dashboardCookies: Array<string> = [];
      const summary = yield* Effect.gen(function* () {
        for (const [instanceId, apiKey] of [
          ["cursor", "key-work"],
          ["cursor-again", "key-work-again"],
          ["cursor-personal", "key-personal"],
        ] as const) {
          const store = yield* ProviderCredentialStore.make("cursor", instanceId);
          yield* store.set(
            new TextEncoder().encode(
              encodeUnknownJsonString({
                version: 1,
                backendUrl: "https://api2.cursor.sh",
                apiKey,
                createdAtMs: 0,
              }),
            ),
          );
        }
        const service = yield* UsageService.make;
        return yield* service.readSummary({ ...WINDOW, awaitRefresh: true });
      }).pipe(
        Effect.provide(
          layerService({
            prefix: "usage-service-cursor-instances",
            home,
            settings: {
              ...settings,
              providerInstances: Object.fromEntries(
                ["cursor-again", "cursor-personal", "cursor-signed-out"].map((id) => [
                  ProviderInstanceId.make(id),
                  { driver: ProviderDriverKind.make("cursor"), config: {} },
                ]),
              ),
            },
            onCursorRequest: (request) => {
              if (request.url.endsWith("/GetTeams")) return Response.json({ teams: [] });
              if (request.url.endsWith("/GetMe")) {
                const token = request.headers.authorization?.replace("Bearer ", "") ?? "";
                const subject = JSON.parse(
                  Buffer.from(token.split(".")[1] ?? "", "base64url").toString(),
                ).sub as string;
                return Response.json({ userId: subject.endsWith("user_shared") ? 1 : 2 });
              }
              if (request.url.includes("/aiserver.v1.DashboardService/GetFilteredUsageEvents")) {
                const token = request.headers.authorization?.replace("Bearer ", "") ?? "";
                const subject = JSON.parse(
                  Buffer.from(token.split(".")[1] ?? "", "base64url").toString(),
                ).sub as string;
                const userId = subject.split("|").at(-1) ?? "";
                dashboardCookies.push(userId);
                const output = userId === "user_shared" ? 7 : 11;
                return Response.json({
                  totalUsageEventsCount: 1,
                  usageEventsDisplay: [
                    {
                      timestamp: String(Date.parse("2026-08-01T10:00:00Z")),
                      model: "claude-4-sonnet",
                      tokenUsage: { inputTokens: 1, outputTokens: output },
                    },
                  ],
                });
              }
              assert.equal(request.url, "https://api2.cursor.sh/auth/exchange_user_api_key");
              const key = request.headers.authorization?.replace("Bearer ", "") ?? "";
              const subject = accounts[key];
              return subject === undefined
                ? undefined
                : Response.json({ accessToken: jwt(subject) });
            },
          }),
        ),
      );
      const cursor = summary.sources.filter((source) => source.fingerprint.provider === "cursor");
      assert.deepEqual(
        cursor.map((source) => source.status),
        ["ok", "ok"],
      );
      // The second sign-in to the shared account is recognised before its history is read.
      assert.deepEqual(dashboardCookies.toSorted(), ["user_personal", "user_shared"]);
      const output = summary.buckets
        .filter((bucket) => bucket.provider === "cursor")
        .reduce((sum, bucket) => sum + bucket.totals.outputTokens, 0);
      assert.equal(output, 7 + 11);
    }).pipe(Effect.scoped, Effect.provide(TestClock.layer())),
  );

  it.live("keeps Devin catalog rates when LiteLLM loads on the first scan", () =>
    Effect.gen(function* () {
      const { transcript, settings, home } = yield* setup;
      yield* Effect.promise(() => NodeFSP.writeFile(transcript, claudeLine(1, 5)));

      yield* Effect.gen(function* () {
        const config = yield* ServerConfig.ServerConfig;
        const devinCachePath = NodePath.join(config.providerStatusCacheDir, "devin.json");
        yield* Effect.promise(() =>
          NodeFSP.writeFile(
            devinCachePath,
            encodeUnknownJsonString({
              driver: "devin",
              models: [
                {
                  slug: "devin-exclusive-model",
                  pricing: {
                    inputPerMillion: 0.5,
                    cachedInputPerMillion: 0.1,
                    outputPerMillion: 2,
                  },
                },
              ],
            }),
          ),
        );

        const service = yield* UsageService.make;
        const first = yield* service.readSummary(WINDOW);
        assert.strictEqual(first.pricing.knownModels, 2);
        assert.include(first.pricing.source, "Devin provider snapshot pricing");

        yield* TestClock.adjust(Duration.minutes(2));
        const refreshed = yield* service.refreshRates;
        assert.strictEqual(refreshed.knownModels, 2);
        assert.include(refreshed.source, "Devin provider snapshot pricing");

        yield* Effect.promise(() => NodeFSP.rm(devinCachePath));
        const withoutDevinCatalog = yield* service.readSummary(WINDOW);
        assert.strictEqual(withoutDevinCatalog.pricing.knownModels, 1);
        assert.isFalse(
          withoutDevinCatalog.pricing.source.includes("Devin provider snapshot pricing"),
        );
      }).pipe(
        Effect.provide(
          layerService({
            prefix: "usage-service-devin-rates-test",
            home,
            settings,
            ratesDocument: {
              "claude-fable-5": {
                input_cost_per_token: 1e-5,
                output_cost_per_token: 5e-5,
              },
            },
          }),
        ),
      );
    }).pipe(Effect.scoped, Effect.provide(TestClock.layer())),
  );
});
