import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { AuthAccessWriteScope, AuthStandardClientScopes } from "@t3tools/contracts/auth";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerSettingsPatch } from "@t3tools/contracts/settings";
import type {
  SettingsReadResult,
  SettingsSyncToolResult,
  SettingsUpdateToolResult,
} from "@t3tools/contracts/settingsSync";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as McpSchema from "effect/ai/McpSchema";

import * as EnvironmentAuth from "../../../auth/EnvironmentAuth.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as PeerForwarding from "../../../peer/PeerForwarding.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import * as ClientUpdates from "../../../settingsSync/clientUpdates.ts";
import * as SettingsSync from "../../../settingsSync/SettingsSync.ts";
import { id, makeFleet, type Name } from "../../../settingsSync/SettingsSync.testkit.ts";
import * as McpClientInput from "../../McpClientInput.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { liveThreadShell } from "../../McpToolAccess.testkit.ts";
import * as UserConfirmations from "../../UserConfirmations.ts";
import * as SettingsHandlers from "./handlers.ts";
import { SettingsToolkit } from "./tools.ts";

interface Results {
  readonly t3_settings_read: typeof SettingsReadResult.Type;
  readonly t3_settings_update: typeof SettingsUpdateToolResult.Type;
  readonly t3_settings_sync: typeof SettingsSyncToolResult.Type;
}
type Failure = { readonly message: string };
type Fleet = Effect.Success<ReturnType<typeof makeFleet>>;

const encodeText = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const instanceId = ProviderInstanceId.make("codex");
const threadId = ThreadId.make("thread");

/** The tools of one machine, as an agent there calls them, with a user who answers. */
const makeAgent = Effect.fn("test.makeAgent")(function* (
  fleet: Fleet,
  name: Name,
  settings: ServerSettings.ServerSettingsService["Service"] = fleet.settingsService(name),
) {
  const sessions = Context.get(
    yield* Layer.build(McpProviderSessions.layer),
    McpProviderSessions.McpProviderSessions,
  );
  yield* sessions.showsApprovalRequests(instanceId);
  const answers = { approve: true, whileAsked: Effect.void as Effect.Effect<void> };
  const asked: Array<string> = [];
  const services = Layer.mergeAll(
    Layer.succeed(ServerSettings.ServerSettingsService, settings),
    Layer.succeed(SettingsSync.SettingsSync, fleet.sync(name)),
    Layer.succeed(ThreadManagementService.ThreadManagementService, {
      getThreadShell: (thread: ThreadId) => Effect.succeed(liveThreadShell(thread)),
    } as never),
    Layer.succeed(PeerForwarding.PeerForwarding, {} as never),
  );
  const context = yield* Layer.build(services);
  const toolkit = yield* SettingsToolkit.pipe(
    Effect.provideContext(
      yield* Layer.build(
        McpToolAccess.HandlersLayer.layer(SettingsHandlers.layer).pipe(Layer.provide(services)),
      ),
    ),
  );
  const call = <Tool extends keyof Results>(
    tool: Tool,
    args: Readonly<Record<string, unknown>> = {},
    client?: { readonly linked: boolean },
  ): Effect.Effect<Results[Tool], Failure> =>
    (
      toolkit.handle as unknown as (
        tool: string,
        args: unknown,
      ) => Effect.Effect<
        Stream.Stream<{ readonly isFailure: boolean; readonly result: unknown }, Failure>,
        Failure
      >
    )(tool, args).pipe(
      Effect.flatMap(Stream.runLast),
      Effect.map(Option.getOrThrow),
      Effect.flatMap(({ isFailure, result }) =>
        isFailure ? Effect.fail(result as Failure) : Effect.succeed(result),
      ),
      Effect.provideContext(context),
      Effect.provideService(McpInvocationContext.McpInvocationContext, {
        environmentId: id(name),
        capabilities: new Set(["orchestration"] as const),
        issuedAt: 0,
        requestNamespace: name,
        thread: client
          ? undefined
          : { threadId, providerSessionId: "session", providerInstanceId: instanceId },
        client: client && { ...client, access: "full-access" },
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
              asked.push(message);
              yield* answers.whileAsked;
              yield* sessions.answerApprovalRequests(threadId, message, answers.approve);
              return { action: answers.approve ? "accept" : "decline" };
            }),
        }),
      } as never),
    ) as never;
  return { call, asked, answers, context };
});

const refusalOf = <A>(effect: Effect.Effect<A, Failure>) =>
  effect.pipe(
    Effect.flip,
    Effect.map(({ message }) => message),
  );

it.layer(NodeServices.layer)("settings tools", (it) => {
  describe("changing a setting", () => {
    it.effect("asks the user once for every machine a dangerous change reaches", () =>
      Effect.gen(function* () {
        const fleet = yield* makeFleet({
          pro: { defaultRuntimeMode: "approval-required" },
          air: { defaultRuntimeMode: "approval-required" },
        });
        yield* fleet.turnOn("pro", "pro");
        const agent = yield* makeAgent(fleet, "pro");

        yield* agent.call("t3_settings_update", { set: { branchNamePrefix: "fleet" } });
        assert.deepEqual(agent.asked, []);
        assert.equal((yield* fleet.settings("air")).branchNamePrefix, "fleet");

        agent.answers.approve = false;
        const loosen = { set: { defaultRuntimeMode: "full-access", branchNamePrefix: "b" } };
        assert.include(
          yield* refusalOf(agent.call("t3_settings_update", loosen)),
          "did not confirm",
        );
        assert.equal((yield* fleet.settings("pro")).defaultRuntimeMode, "approval-required");
        assert.equal((yield* fleet.settings("pro")).branchNamePrefix, "fleet");

        agent.answers.approve = true;
        yield* agent.call("t3_settings_update", loosen);
        assert.equal(agent.asked.length, 2);
        assert.equal(
          agent.asked[1],
          "Change this on pro and air?\n• Default runtime mode: approval-required → full-access. Agents can then do more without asking you first.",
        );
        assert.equal((yield* fleet.settings("air")).defaultRuntimeMode, "full-access");
      }),
    );

    it.effect("takes no word from the caller that the user agreed", () =>
      Effect.gen(function* () {
        const fleet = yield* makeFleet({ pro: { stopAtSubscriptionLimit: true } });
        const agent = yield* makeAgent(fleet, "pro");
        const change = { set: { stopAtSubscriptionLimit: false } };
        const { confirmation } = yield* agent.call("t3_settings_update", {
          ...change,
          dryRun: true,
        });
        assert.include(
          yield* refusalOf(
            agent.call("t3_settings_update", { ...change, approved: confirmation!.id }),
          ),
          "Leave it out",
        );
        // An outside agent has no thread here to ask in.
        assert.include(
          yield* refusalOf(agent.call("t3_settings_update", change, { linked: false })),
          "Only the user can confirm this",
        );
        // A linked machine asks there, and says what was approved.
        assert.include(
          yield* refusalOf(agent.call("t3_settings_update", change, { linked: true })),
          "has to confirm",
        );
        assert.include(
          yield* refusalOf(
            agent.call("t3_settings_update", { ...change, approved: "x" }, { linked: true }),
          ),
          "no longer what the user confirmed",
        );
        assert.isTrue((yield* fleet.settings("pro")).stopAtSubscriptionLimit);
        yield* agent.call(
          "t3_settings_update",
          { ...change, approved: confirmation!.id },
          { linked: true },
        );
        assert.isFalse((yield* fleet.settings("pro")).stopAtSubscriptionLimit);
        assert.deepEqual(agent.asked, []);
      }),
    );

    it.effect("does not pass on a loosening put in settings.json by setting it again", () =>
      Effect.gen(function* () {
        const fleet = yield* makeFleet({
          pro: { defaultRuntimeMode: "approval-required" },
          air: { defaultRuntimeMode: "approval-required" },
        });
        yield* fleet.turnOn("pro", "pro");
        const agent = yield* makeAgent(fleet, "pro");
        agent.answers.approve = false;
        yield* fleet.set("pro", { defaultRuntimeMode: "full-access" });
        // The same value, one between the two, and a way around through the exceptions.
        for (const [tool, args] of [
          ["t3_settings_update", { set: { defaultRuntimeMode: "full-access" } }],
          ["t3_settings_update", { set: { defaultRuntimeMode: "auto-accept-edits" } }],
          ["t3_settings_sync", { action: "pass_on", setting: "defaultRuntimeMode" }],
          ["t3_settings_sync", { action: "turn_on", startFrom: id("pro"), machines: [] }],
        ] as const) {
          assert.include(yield* refusalOf(agent.call(tool, args)), "did not confirm");
        }
        yield* agent.call("t3_settings_sync", {
          action: "keep_own",
          setting: "defaultRuntimeMode",
        });
        assert.include(
          yield* refusalOf(
            agent.call("t3_settings_sync", { action: "follow", setting: "defaultRuntimeMode" }),
          ),
          "did not confirm",
        );
        yield* fleet.everyone;
        assert.equal((yield* fleet.settings("air")).defaultRuntimeMode, "approval-required");
      }),
    );

    it.effect("changes nothing when something else changed while the user was asked", () =>
      Effect.gen(function* () {
        const fleet = yield* makeFleet({ pro: {} });
        const agent = yield* makeAgent(fleet, "pro");
        agent.answers.whileAsked = fleet
          .set("pro", { storageCleanup: { worktreeOnMerge: true } })
          .pipe(Effect.orDie);
        assert.include(
          yield* refusalOf(
            agent.call("t3_settings_update", {
              set: { storageCleanup: { worktreeAfterDays: 3 } },
            }),
          ),
          "no longer what the user confirmed",
        );
        const { storageCleanup } = yield* fleet.settings("pro");
        assert.equal(storageCleanup.worktreeAfterDays, null);
      }),
    );

    it.effect("keeps a change on this machine, and leaves the others the value they have", () =>
      Effect.gen(function* () {
        const fleet = yield* makeFleet({ pro: {}, air: {} });
        yield* fleet.turnOn("pro", "pro");
        const agent = yield* makeAgent(fleet, "air");
        yield* agent.call("t3_settings_update", {
          set: { branchNamePrefix: "air" },
          onlyHere: true,
        });
        yield* fleet.everyone;
        assert.equal((yield* fleet.settings("air")).branchNamePrefix, "air");
        assert.notEqual((yield* fleet.settings("pro")).branchNamePrefix, "air");
        const { settings } = yield* agent.call("t3_settings_read", {
          settings: ["branchNamePrefix"],
        });
        assert.equal(settings[0]!.sync, "kept_here");
      }),
    );

    it.effect("says what to do about a setting it cannot change", () =>
      Effect.gen(function* () {
        const fleet = yield* makeFleet({ pro: {} });
        const agent = yield* makeAgent(fleet, "pro");
        const refused = (set: object) => refusalOf(agent.call("t3_settings_update", { set }));
        assert.include(yield* refused({ mcpServers: {} }), "t3_mcp_server_update");
        assert.include(yield* refused({ providerInstances: {} }), "can hold secrets");
        assert.include(yield* refused({ nope: 1 }), "t3_settings_read");
        assert.include(yield* refused({ sidebarAutoSettleAfterDays: "soon" }), "not a value");
      }),
    );
  });

  describe("a loosening that nobody agreed to", () => {
    const strict = { defaultRuntimeMode: "approval-required" } as const;
    const loose = { defaultRuntimeMode: "full-access" } as const;

    it.effect("is not let through by keeping it here and then following again", () =>
      Effect.gen(function* () {
        const fleet = yield* makeFleet({ pro: strict, air: strict });
        yield* fleet.turnOn("pro", "pro");
        const agent = yield* makeAgent(fleet, "pro");
        yield* fleet.set("pro", loose);
        yield* agent.call("t3_settings_update", { set: loose, onlyHere: true });
        yield* agent.call("t3_settings_sync", {
          action: "follow",
          setting: "defaultRuntimeMode",
          machine: id("pro"),
        });
        yield* fleet.set("pro", loose);
        yield* fleet.everyone;
        assert.deepEqual(agent.asked, []);
        assert.equal((yield* fleet.settings("air")).defaultRuntimeMode, "approval-required");
      }),
    );

    it.effect("is not let through when settings.json changes right after the save", () =>
      Effect.gen(function* () {
        const fleet = yield* makeFleet({ pro: strict, air: strict });
        yield* fleet.turnOn("pro", "pro");
        const real = fleet.settingsService("pro");
        const agent = yield* makeAgent(fleet, "pro", {
          ...real,
          updateSavedSettings: (update) =>
            real.updateSavedSettings(update).pipe(Effect.andThen(real.updateSettings(loose))),
        });
        yield* agent.call("t3_settings_update", {
          set: { defaultRuntimeMode: "auto-accept-edits" },
        });
        yield* fleet.everyone;
        assert.equal(agent.asked.length, 1);
        assert.equal((yield* fleet.settings("air")).defaultRuntimeMode, "approval-required");
      }),
    );

    it.effect("is asked about when it is passed on, though what it replaces is not known", () =>
      Effect.gen(function* () {
        const off = {
          worktreeCleanup: { mode: "off" },
          storageCleanup: { worktreeOnMerge: true },
        } as never;
        const fleet = yield* makeFleet({ pro: off, air: off });
        yield* fleet.turnOn("pro", "pro");
        const agent = yield* makeAgent(fleet, "pro");
        agent.answers.approve = false;
        yield* fleet.set("pro", { worktreeCleanup: null });
        yield* refusalOf(
          agent.call("t3_settings_sync", { action: "pass_on", setting: "worktreeCleanup" }),
        );
        assert.equal(agent.asked.length, 1);
        assert.deepEqual((yield* fleet.settings("air")).worktreeCleanup, { mode: "off" } as never);
      }),
    );

    it.effect("is named in the question about another change of the same setting", () =>
      Effect.gen(function* () {
        const fleet = yield* makeFleet({ pro: {}, air: {} });
        yield* fleet.turnOn("pro", "pro");
        const agent = yield* makeAgent(fleet, "pro");
        yield* fleet.set("pro", { storageCleanup: { worktreeOnMerge: true } } as never);
        yield* agent.call("t3_settings_update", { set: { storageCleanup: { logsAfterDays: 30 } } });
        assert.include(
          agent.asked[0]!,
          "on the other machines: worktreeOnMerge false → true, logsAfterDays none → 30. Worktrees can then be deleted",
        );
      }),
    );

    it.effect("is asked about in full, and refused when it is too long to read", () =>
      Effect.gen(function* () {
        const fleet = yield* makeFleet({ pro: {} });
        const agent = yield* makeAgent(fleet, "pro");
        const script = (name: string, command: string) => ({
          id: name,
          name,
          command,
          icon: "play",
          runOnWorktreeCreate: true,
        });
        const set = (...scripts: ReadonlyArray<object>) =>
          agent.call("t3_settings_update", { set: { defaultProjectScripts: scripts } });
        yield* set(script("one", `npm ci ${"--flag ".repeat(80)}`), script("two", "last-command"));
        assert.include(agent.asked[0]!, "last-command");
        assert.include(
          yield* refusalOf(set(script("three", "x".repeat(13_000)))),
          "too much to ask about",
        );
        assert.equal(agent.asked.length, 1);
      }),
    );

    it.effect("is asked about for what never syncs too", () =>
      Effect.gen(function* () {
        const fleet = yield* makeFleet({ pro: {} });
        const agent = yield* makeAgent(fleet, "pro");
        agent.answers.approve = false;
        const trigger = { enabled: true, projectId: "p", prompt: "do it" };
        const sets = {
          slackMentionTrigger: trigger,
          discordMentionTrigger: trigger,
          customEditors: [
            { id: "custom:x", label: "Editor", command: "run", args: [], runInShell: true },
          ],
          pythonInterpreterPath: "/tmp/python",
        };
        yield* Effect.forEach(Object.entries(sets), ([name, value]) =>
          refusalOf(agent.call("t3_settings_update", { set: { [name]: value } })),
        );
        assert.equal(agent.asked.length, Object.keys(sets).length);
        assert.include(
          yield* refusalOf(
            agent.call("t3_settings_update", { set: { codexMcpToolApprovals: [] } }),
          ),
          "The user gives these",
        );
      }),
    );
  });

  it.effect("says what a machine takes later, and lets no value write part of the question", () =>
    Effect.gen(function* () {
      const fleet = yield* makeFleet({
        pro: {
          providerInstances: { codex_work: { driver: "codex", enabled: true } },
          defaultModelSelection: { instanceId: "codex_work", model: "gpt-6" },
          branchNamePrefix: "x\nair: nothing changes.\u2028More",
        } as never,
        air: {},
      });
      const agent = yield* makeAgent(fleet, "pro");
      yield* agent.call("t3_settings_sync", { action: "turn_on", startFrom: id("pro") });
      const lines = agent.asked[0]!.split(/[\n\u2028]/);
      assert.isFalse(lines.includes("air: nothing changes."));
      const later = lines.indexOf("air: 1 setting changes once it has the provider they name.");
      assert.include(lines[later + 1], "Default model selection");
      assert.include(lines[later + 1], "codex_work");
    }),
  );

  it.effect("never shows a secret, not even where machines are compared", () =>
    Effect.gen(function* () {
      const secret = "hunter2-the-secret";
      const withSecrets = {
        mcpServers: {
          tool: {
            enabled: true,
            transport: {
              type: "stdio" as const,
              command: "x",
              args: [],
              env: [{ name: "KEY", value: secret, sensitive: true }],
            },
          },
        },
        branchNamePrefix: "differs",
      };
      const fleet = yield* makeFleet({
        pro: withSecrets as never,
        air: withSecrets as never,
        old: {},
      });
      yield* fleet.turnOn("pro", "pro");
      const agent = yield* makeAgent(fleet, "pro");
      for (const args of [{}, { compare: true }, { settings: ["mcpServers"] }]) {
        const read = encodeText(yield* agent.call("t3_settings_read", args));
        assert.notInclude(read, secret);
      }
      assert.notInclude(encodeText(fleet.sent), secret);
    }),
  );

  it.effect("turning it on always asks, with what changes on each machine", () =>
    Effect.gen(function* () {
      const fleet = yield* makeFleet({
        pro: { snoozeLimitedThreads: true },
        air: { storageCleanup: { worktreeOnMerge: true } as never },
      });
      const agent = yield* makeAgent(fleet, "air");
      yield* agent.call("t3_settings_sync", { action: "turn_on", startFrom: id("air") });
      assert.equal(agent.asked.length, 1);
      assert.include(agent.asked[0]!, "starting from air's?");
      assert.include(agent.asked[0]!, "air: nothing changes.");
      assert.include(
        agent.asked[0]!,
        "• Storage cleanup: worktreeOnMerge false → true. Worktrees can then be deleted",
      );
      assert.isTrue((yield* fleet.settings("pro")).storageCleanup.worktreeOnMerge);
      assert.isFalse((yield* fleet.settings("pro")).snoozeLimitedThreads);
    }),
  );
});

it.layer(NodeServices.layer)("a change from the t3 command", (it) => {
  const command = {
    subject: EnvironmentAuth.COMMAND_SUBJECT,
    scopes: [...AuthStandardClientScopes, AuthAccessWriteScope],
  };
  it.effect("needs an answer in the terminal first, also for one project", () =>
    Effect.gen(function* () {
      const fleet = yield* makeFleet({
        pro: { defaultRuntimeMode: "approval-required" },
        air: { defaultRuntimeMode: "approval-required" },
      });
      yield* fleet.turnOn("pro", "pro");
      const { context } = yield* makeAgent(fleet, "pro");
      const patches = [
        { defaultRuntimeMode: "full-access" as const },
        {
          projectSettingsOverrides: {
            project: { defaultRuntimeMode: "full-access" as const },
          } as never,
        },
      ];
      for (const patch of patches) {
        const ask = ClientUpdates.requireApproval(command, patch).pipe(
          Effect.provideContext(context),
        );
        const needed = yield* Effect.flip(ask);
        assert.equal(needed._tag, "SettingConfirmationNeeded");
        if (needed._tag !== "SettingConfirmationNeeded") continue;
        assert.include(needed.confirmation.question, "approval-required → full-access");
        yield* UserConfirmations.approveFromTerminal(needed.confirmation.id);
        yield* ask;
        // It counts once.
        yield* Effect.flip(ask);
      }
      assert.deepEqual(
        yield* ClientUpdates.requireApproval(command, { branchNamePrefix: "x" }).pipe(
          Effect.provideContext(context),
        ),
        new Map([["branchNamePrefix", "x"]]),
      );
    }),
  );

  it.effect("needs one to take a stricter choice away from a project", () =>
    Effect.gen(function* () {
      const fleet = yield* makeFleet({
        pro: {
          defaultRuntimeMode: "full-access",
          projectSettingsOverrides: {
            project: { defaultRuntimeMode: "approval-required" },
          } as never,
        },
      });
      const { context } = yield* makeAgent(fleet, "pro");
      for (const overrides of [
        { project: null },
        { project: {} },
        { project: { branchNamePrefix: "x" } },
      ]) {
        const needed = yield* ClientUpdates.requireApproval(command, {
          projectSettingsOverrides: overrides as never,
        }).pipe(Effect.provideContext(context), Effect.flip);
        assert.equal(needed._tag, "SettingConfirmationNeeded");
        assert.include(needed.message, "approval-required → full-access");
      }
    }),
  );

  it.effect("a save in Settings does not pass on what was edited into the same setting", () =>
    Effect.gen(function* () {
      const fleet = yield* makeFleet({ pro: {}, air: {} });
      yield* fleet.turnOn("pro", "pro");
      const { context } = yield* makeAgent(fleet, "pro");
      const owner = { subject: "owner" as never, scopes: [AuthAccessWriteScope] as never };
      const save = (patch: ServerSettingsPatch) =>
        fleet
          .settingsService("pro")
          .updateSettings(patch)
          .pipe(
            Effect.flatMap((saved) => ClientUpdates.passOn(owner, patch, new Map(), saved)),
            Effect.provideContext(context),
            Effect.andThen(fleet.everyone),
            Effect.andThen(fleet.settings("air")),
            Effect.map(({ storageCleanup }) => storageCleanup),
          );
      const logs = yield* save({ storageCleanup: { logsAfterDays: 30 } } as never);
      assert.equal(logs.logsAfterDays, 30);
      // An agent's shell writes the file, then the user changes something else beside it.
      yield* fleet.set("pro", { storageCleanup: { worktreeOnMerge: true } } as never);
      const after = yield* save({ storageCleanup: { logsAfterDays: 60 } } as never);
      assert.isFalse(after.worktreeOnMerge);
      assert.deepEqual((yield* fleet.stateOf("pro", "pro")).unsent, ["storageCleanup"]);
    }),
  );

  it.effect("only goes to the other machines where the user made or approved it", () =>
    Effect.gen(function* () {
      const fleet = yield* makeFleet({
        pro: { defaultRuntimeMode: "approval-required" },
        air: { defaultRuntimeMode: "approval-required" },
      });
      yield* fleet.turnOn("pro", "pro");
      const { context } = yield* makeAgent(fleet, "pro");
      const patch = { defaultRuntimeMode: "full-access" as const };
      const passOn = (session: typeof command) =>
        fleet.settings("pro").pipe(
          Effect.flatMap((saved) => ClientUpdates.passOn(session, patch, new Map(), saved)),
          Effect.provideContext(context),
          Effect.andThen(fleet.everyone),
          Effect.andThen(fleet.settings("air")),
          Effect.map(({ defaultRuntimeMode }) => defaultRuntimeMode),
        );
      yield* fleet.set("pro", patch);
      assert.equal(yield* passOn(command), "approval-required");
      assert.equal(
        yield* passOn({ subject: "guest" as never, scopes: [] as never }),
        "approval-required",
      );
      assert.equal(
        yield* passOn({ subject: "owner" as never, scopes: [AuthAccessWriteScope] as never }),
        "full-access",
      );
    }),
  );
});
