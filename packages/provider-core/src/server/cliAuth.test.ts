// oxlint-disable effecttsgo/node-builtin-import -- This Node integration uses native APIs for its process, filesystem, or test boundary.
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, it } from "@effect/vitest";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { type ProviderAuthState } from "@t3tools/contracts/providerSetup";
import { type ServerProviderAuth } from "@t3tools/contracts/server";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { applyServerSettingsPatch } from "@t3tools/shared/serverSettings";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import {
  cliOutputProbe,
  makeCliProviderAuth,
  providerAuthMethodPersistence,
  providerEnvVarCredential,
  type CliAuthMethodSpec,
  type CliProviderAuthOptions,
} from "./cliAuth.ts";
import type { ProviderHost } from "./ProviderHost.ts";

const instanceId = ProviderInstanceId.make("cli-auth-test");
const layerTest = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);

// An in-memory stand-in for the provider host's settings handle.
const makeTestSettings = Effect.gen(function* () {
  const ref = yield* Ref.make(DEFAULT_SERVER_SETTINGS);
  const settings: ProviderHost["Service"]["settings"] = {
    get: Ref.get(ref),
    update: (patch) => Ref.updateAndGet(ref, (current) => applyServerSettingsPatch(current, patch)),
    withSnapshot: (use) => Ref.get(ref).pipe(Effect.flatMap(use)),
    changes: Stream.empty,
    subscribe: Effect.succeed(Stream.empty),
  };
  return settings;
});

// `#!/bin/sh` stubs cannot be resolved as executables on Windows.
const windowsHost = HostProcess.Platform.defaultValue() === "win32";

const authenticated: ServerProviderAuth = { status: "authenticated" };
const unauthenticated: ServerProviderAuth = { status: "unauthenticated" };

const makeScript = (body: string) =>
  Effect.gen(function* () {
    const dir = yield* Effect.promise(() =>
      NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "cli-auth-test-")),
    );
    const scriptPath = NodePath.join(dir, "fake-provider.sh");
    yield* Effect.promise(() => NodeFSP.writeFile(scriptPath, `#!/bin/sh\n${body}\n`, "utf8"));
    yield* Effect.promise(() => NodeFSP.chmod(scriptPath, 0o755));
    return scriptPath;
  });

// The returned controller's flows fork into the ambient scope — `it.effect`
// supplies one that outlives the test, so this must not be `Effect.scoped`.
const makeAuth = (options: Partial<CliProviderAuthOptions>) =>
  makeCliProviderAuth({
    instanceId,
    providerLabel: "Test",
    command: "unused-provider",
    processEnv: {},
    methods: [],
    probeAuth: Effect.succeed(unauthenticated),
    ...options,
  });

/** First state matching `phase`, or dies on stream end. */
const awaitPhase = (
  controller: { subscribe: (owner: string) => Stream.Stream<ProviderAuthState> },
  owner: string,
  phases: ReadonlyArray<ProviderAuthState["phase"]>,
) =>
  controller.subscribe(owner).pipe(
    Stream.filter((state) => phases.includes(state.phase)),
    Stream.runHead,
    Effect.flatMap((state) =>
      Option.match(state, {
        onNone: () => Effect.die("auth stream ended before reaching the phase"),
        onSome: Effect.succeed,
      }),
    ),
  );

const collectUntil = (
  controller: { subscribe: (owner: string) => Stream.Stream<ProviderAuthState> },
  owner: string,
  terminal: ReadonlyArray<ProviderAuthState["phase"]>,
) =>
  controller.subscribe(owner).pipe(
    Stream.takeUntil((state) => terminal.includes(state.phase)),
    Stream.runCollect,
    Effect.map((chunk) => Array.from(chunk)),
  );

it.layer(layerTest)("CliProviderAuth", (it) => {
  it.effect("saved-credentials succeeds when the probe reports authentication", () =>
    Effect.gen(function* () {
      const controller = yield* makeAuth({
        methods: [
          {
            kind: "saved-credentials",
            id: "saved",
            label: "Use saved login",
            missingMessage: "No saved login.",
          },
        ],
        probeAuth: Effect.succeed(authenticated),
      });
      const collector = yield* collectUntil(controller, "owner", ["succeeded", "failed"]).pipe(
        Effect.forkChild,
      );
      const started = yield* controller.start("owner", { methodId: "saved" });
      expect(started.phase).toBe("starting");
      const done = yield* Fiber.join(collector);
      expect(done.at(-1)?.phase).toBe("succeeded");
    }),
  );

  it.effect("saved-credentials reports the missing message when no credentials exist", () =>
    Effect.gen(function* () {
      const controller = yield* makeAuth({
        methods: [
          {
            kind: "saved-credentials",
            id: "saved",
            label: "Use saved login",
            missingMessage: "No saved login on this machine.",
          },
        ],
        probeAuth: Effect.succeed(unauthenticated),
      });
      const final = yield* awaitPhase(controller, "owner", ["succeeded", "failed"]).pipe(
        Effect.forkChild,
      );
      yield* controller.start("owner", { methodId: "saved" });
      const state = yield* Fiber.join(final);
      expect(state.phase).toBe("failed");
      expect(state.message).toBe("No saved login on this machine.");
    }),
  );

  it.effect("paste-credential requires the credential", () =>
    Effect.gen(function* () {
      const applied: Array<string> = [];
      const controller = yield* makeAuth({
        methods: [
          {
            kind: "paste-credential",
            id: "api-key",
            label: "Paste a key",
            credentialLabel: "API key",
            probeAfterApply: false,
            appliedMessage: "Key saved.",
            apply: (secret) =>
              Effect.sync(() => {
                applied.push(secret);
              }),
          },
        ],
      });
      const final = yield* awaitPhase(controller, "owner", ["succeeded", "failed"]).pipe(
        Effect.forkChild,
      );
      yield* controller.start("owner", { methodId: "api-key" });
      const state = yield* Fiber.join(final);
      expect(state.phase).toBe("failed");
      expect(applied).toEqual([]);

      const started2 = yield* controller.start("owner", {
        methodId: "api-key",
        credential: " sk-secret ",
      });
      // Skip the previous flow's terminal state — `subscribe` replays it first.
      const state2 = yield* controller.subscribe("owner").pipe(
        Stream.filter(
          (state) =>
            state.flowId === started2.flowId &&
            (state.phase === "succeeded" || state.phase === "failed"),
        ),
        Stream.runHead,
        Effect.map(Option.getOrThrow),
      );
      expect(state2.phase).toBe("succeeded");
      expect(state2.message).toBe("Key saved.");
      expect(applied).toEqual([" sk-secret "]);
    }),
  );

  it.effect.skipIf(windowsHost)("cli flow publishes the sign-in URL, then verifies on exit", () =>
    Effect.gen(function* () {
      const script = yield* makeScript(
        `echo "Visit https://auth.example.com/device to sign in"\nexit 0`,
      );
      const controller = yield* makeAuth({
        command: script,
        methods: [
          {
            kind: "cli",
            id: "device",
            label: "Sign in with device code",
            args: [],
            urlPattern: /(https:\/\/auth\.example\.com\/\S+)/,
          },
        ],
        probeAuth: Effect.succeed(authenticated),
      });
      const states = yield* collectUntil(controller, "owner", ["succeeded", "failed"]).pipe(
        Effect.forkChild,
      );
      yield* controller.start("owner", { methodId: "device" });
      const seen = yield* Fiber.join(states);
      const waiting = seen.find((state) => state.phase === "waiting");
      expect(waiting?.authorizationUrl).toBe("https://auth.example.com/device");
      expect(seen.at(-1)?.phase).toBe("succeeded");
    }),
  );

  it.effect.skipIf(windowsHost)(
    "cli flow fails with the command's output tail on non-zero exit",
    () =>
      Effect.gen(function* () {
        const script = yield* makeScript(`echo "login exploded" >&2\nexit 3`);
        const controller = yield* makeAuth({
          command: script,
          methods: [
            {
              kind: "cli",
              id: "browser",
              label: "Sign in with browser",
              args: [],
              urlPattern: /(https:\/\/\S+)/,
            },
          ],
        });
        const final = yield* awaitPhase(controller, "owner", ["succeeded", "failed"]).pipe(
          Effect.forkChild,
        );
        yield* controller.start("owner", { methodId: "browser" });
        const state = yield* Fiber.join(final);
        expect(state.phase).toBe("failed");
        expect(state.message).toContain("login exploded");
      }),
  );

  it.effect.skipIf(windowsHost)(
    "complete writes the pasted response to the login command's stdin",
    () =>
      Effect.gen(function* () {
        const dir = yield* Effect.promise(() =>
          NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "cli-auth-stdin-")),
        );
        const outPath = NodePath.join(dir, "received.txt");
        const script = yield* makeScript(
          `read -r code\nprintf '%s' "$code" > '${outPath}'\nexit 0`,
        );
        const controller = yield* makeAuth({
          command: script,
          methods: [
            {
              kind: "cli",
              id: "browser",
              label: "Sign in",
              args: [],
              inputPrompt: "Paste the code",
            },
          ],
          probeAuth: Effect.succeed(authenticated),
        });
        const final = yield* awaitPhase(controller, "owner", ["succeeded", "failed"]).pipe(
          Effect.forkChild,
        );
        yield* controller.start("owner", { methodId: "browser" });
        // No urlPattern, so the flow publishes `waiting` with the prompt at once.
        const waiting = yield* awaitPhase(controller, "owner", ["waiting"]);
        expect(waiting.inputPrompt).toBe("Paste the code");
        const accepted = yield* controller.complete("owner", {
          flowId: waiting.flowId!,
          callbackUrl: "pasted-code-123",
        });
        expect(accepted.phase).toBe("verifying");
        const done = yield* Fiber.join(final);
        expect(done.phase).toBe("succeeded");
        const received = yield* Effect.promise(() => NodeFSP.readFile(outPath, "utf8"));
        expect(received).toBe("pasted-code-123");
      }),
  );

  it.effect.skipIf(windowsHost)(
    "hides the URL and flow id from clients that do not own the flow",
    () =>
      Effect.gen(function* () {
        const script = yield* makeScript(`echo "https://auth.example.com/login"\nsleep 30`);
        const controller = yield* makeAuth({
          command: script,
          methods: [
            {
              kind: "cli",
              id: "browser",
              label: "Sign in",
              args: [],
              urlPattern: /(https:\/\/\S+)/,
            },
          ],
          probeAuth: Effect.succeed(authenticated),
        });
        yield* controller.start("owner", { methodId: "browser" });
        const waiting = yield* awaitPhase(controller, "owner", ["waiting"]);
        expect(waiting.authorizationUrl).toBe("https://auth.example.com/login");

        const other = yield* awaitPhase(controller, "other-client", ["waiting"]);
        expect(other.flowId).toBeNull();
        expect(other.authorizationUrl).toBeNull();
        expect(other.message).toBe("Sign-in is in progress in another client.");

        // The other client cannot complete a flow it cannot see.
        const completed = yield* controller
          .complete("other-client", {
            flowId: waiting.flowId!,
            callbackUrl: "x",
          })
          .pipe(Effect.result);
        expect(completed._tag).toBe("Failure");

        const cancelled = yield* controller.cancel("owner", waiting.flowId!);
        expect(cancelled.phase).toBe("cancelled");
      }),
  );

  it.effect("records the sign-in method on success and clears it on sign-out", () =>
    Effect.gen(function* () {
      const recorded: Array<string | undefined> = [];
      const controller = yield* makeAuth({
        methods: [
          {
            kind: "saved-credentials",
            id: "saved",
            label: "Use saved login",
            missingMessage: "No saved login.",
          },
        ],
        probeAuth: Effect.succeed(authenticated),
        recordAuthMethod: (methodId) =>
          Effect.sync(() => {
            recorded.push(methodId);
          }),
      });
      const final = yield* awaitPhase(controller, "owner", ["succeeded", "failed"]).pipe(
        Effect.forkChild,
      );
      yield* controller.start("owner", { methodId: "saved" });
      yield* Fiber.join(final);
      expect(recorded).toEqual(["saved"]);

      yield* controller.logout(Effect.void);
      expect(recorded).toEqual(["saved", undefined]);
    }),
  );

  it.effect("does not record the sign-in method when verification fails", () =>
    Effect.gen(function* () {
      const recorded: Array<string | undefined> = [];
      const controller = yield* makeAuth({
        methods: [
          {
            kind: "saved-credentials",
            id: "saved",
            label: "Use saved login",
            missingMessage: "No saved login.",
          },
        ],
        probeAuth: Effect.succeed(unauthenticated),
        recordAuthMethod: (methodId) =>
          Effect.sync(() => {
            recorded.push(methodId);
          }),
      });
      const final = yield* awaitPhase(controller, "owner", ["succeeded", "failed"]).pipe(
        Effect.forkChild,
      );
      yield* controller.start("owner", { methodId: "saved" });
      yield* Fiber.join(final);
      expect(recorded).toEqual([]);
    }),
  );

  it.effect("providerAuthMethodPersistence stamps the method while it matches the credential", () =>
    Effect.gen(function* () {
      const serverSettings = yield* makeTestSettings;
      const methods: ReadonlyArray<CliAuthMethodSpec> = [
        {
          kind: "saved-credentials",
          id: "saved",
          label: "Use saved login",
          missingMessage: "none",
        },
        {
          kind: "paste-credential",
          id: "api-key",
          label: "Paste a key",
          credentialLabel: "API key",
          apply: () => Effect.void,
        },
      ];
      const persistence = providerAuthMethodPersistence({
        serverSettings,
        instanceId,
        methods,
      });
      const provider = (auth: ServerProviderAuth) => ({ auth });
      const stampedMethodId = (auth: ServerProviderAuth) =>
        persistence.stamp(provider(auth)).pipe(Effect.map((next) => next.auth.methodId));

      yield* persistence.record("saved");
      expect(yield* stampedMethodId(authenticated)).toBe("saved");
      // An API-key credential cannot come from an account sign-in — the
      // credential was replaced out-of-band, so the record is dropped.
      expect(yield* stampedMethodId({ status: "authenticated", type: "apiKey" })).toBeUndefined();
      expect(yield* stampedMethodId(unauthenticated)).toBeUndefined();

      yield* persistence.record("api-key");
      expect(yield* stampedMethodId({ status: "authenticated", type: "apiKey" })).toBe("api-key");
      // An out-of-band account login discards the key record.
      expect(yield* stampedMethodId({ status: "authenticated", type: "chatgpt" })).toBeUndefined();
      // An environment-supplied credential never came from a T3 method —
      // the record is dropped even when the key record would otherwise fit.
      expect(
        yield* stampedMethodId({ status: "authenticated", type: "apiKey", external: true }),
      ).toBeUndefined();

      yield* persistence.record(undefined);
      expect(yield* stampedMethodId(authenticated)).toBeUndefined();
    }),
  );

  it.effect.skipIf(windowsHost)("logout runs the logout command and the extra teardown", () =>
    Effect.gen(function* () {
      const dir = yield* Effect.promise(() =>
        NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "cli-auth-logout-")),
      );
      const markerPath = NodePath.join(dir, "logout-ran");
      const script = yield* makeScript(`touch '${markerPath}'\nexit 0`);
      let tornDown = false;
      const controller = yield* makeAuth({
        command: script,
        methods: [
          {
            kind: "saved-credentials",
            id: "saved",
            label: "Use saved login",
            missingMessage: "none",
          },
        ],
        probeAuth: Effect.succeed(authenticated),
        logoutCommand: [],
        onLogout: Effect.sync(() => {
          tornDown = true;
        }),
      });
      const state = yield* controller.logout(Effect.void);
      expect(state.phase).toBe("idle");
      expect(tornDown).toBe(true);
      yield* Effect.promise(() => NodeFSP.access(markerPath));
    }),
  );

  it.effect("stores a pasted env credential as a sensitive variable", () =>
    Effect.gen(function* () {
      const serverSettings = yield* makeTestSettings;
      const credential = providerEnvVarCredential({
        serverSettings,
        instanceId,
        driverKind: ProviderDriverKind.make("devin"),
        envName: "WINDSURF_API_KEY",
      });
      yield* credential.apply("devin-secret-key");
      const settings = yield* serverSettings.get;
      const env = settings.providerInstances[instanceId]?.environment ?? [];
      expect(env).toEqual([
        { name: "WINDSURF_API_KEY", value: "devin-secret-key", sensitive: true },
      ]);

      yield* credential.remove;
      const cleared = yield* serverSettings.get;
      expect(cleared.providerInstances[instanceId]?.environment ?? []).toEqual([]);
    }),
  );

  it.effect.skipIf(windowsHost)("cliOutputProbe matches stored-credential listings", () =>
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const withCreds = yield* makeScript(`echo "1 credentials"\necho "1 environment variable"`);
      const withoutCreds = yield* makeScript(`echo "no credentials found"`);
      const match = /\d+\s+(credentials?|environment variables?)/i;

      expect(
        yield* cliOutputProbe({
          spawner,
          command: withCreds,
          args: ["auth", "list"],
          processEnv: {},
          match,
        }),
      ).toBe(true);
      expect(
        yield* cliOutputProbe({
          spawner,
          command: withoutCreds,
          args: [],
          processEnv: {},
          match,
        }),
      ).toBe(false);
    }),
  );
});
