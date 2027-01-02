import { assert, describe, it } from "@effect/vitest";
import { EnvironmentId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import type { MachineUpdateStatus } from "@t3tools/contracts/machineUpdate";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as MachineUpdates from "../../../desktopUpdate/MachineUpdates.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as PeerForwarding from "../../../peer/PeerForwarding.ts";
import * as PeerLinks from "../../../peer/PeerLinks.ts";
import { unlinkQuestion, updateQuestion } from "../../../peer/cutOffQuestions.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { liveThreadShell } from "../../McpToolAccess.testkit.ts";
import * as UserConfirmations from "../../UserConfirmations.ts";
import { makeAgentWithUser } from "../../UserConfirmations.testkit.ts";
import * as MachineUpdateHandlers from "../machineUpdate/handlers.ts";
import { MachineUpdateToolkit } from "../machineUpdate/tools.ts";
import * as OrchestratorHandlers from "./handlers.ts";
import { OrchestratorToolkit } from "./tools.ts";

type Results = {
  readonly t3_environment_unlink: { readonly removed: boolean };
  readonly t3_environment_update: MachineUpdateStatus;
};

const here = EnvironmentId.make("environment-pro");
const air = EnvironmentId.make("environment-air");

const statusOf = (environmentId: EnvironmentId): MachineUpdateStatus => ({
  environmentId,
  label: environmentId,
  version: "1.0.0",
  newestVersion: "1.0.1",
  problem: null,
  running: [],
  update: null,
});

const makeAgent = Effect.fn("test.makeAgent")(function* () {
  const done: Array<string> = [];
  const services = Layer.mergeAll(
    Layer.succeed(PeerLinks.PeerLinks, {
      linked: Effect.succeed([{ environmentId: air, label: "air" }]),
      unlink: (id: EnvironmentId) =>
        Effect.sync(() => {
          done.push(`unlink ${id}`);
          return { removed: true, endedThere: true };
        }),
    } as never),
    Layer.succeed(MachineUpdates.MachineUpdates, {
      start: () =>
        Effect.sync(() => {
          done.push("update here");
          return statusOf(here);
        }),
    } as never),
    Layer.succeed(ThreadManagementService.ThreadManagementService, {
      getThreadShell: (thread: ThreadId) => Effect.succeed(liveThreadShell(thread)),
    } as never),
    Layer.succeed(PeerForwarding.PeerForwarding, {
      call: (_scope: unknown, _tool: unknown, target: EnvironmentId) =>
        Effect.sync(() => {
          done.push(`update ${target}`);
          return statusOf(target);
        }),
    } as never),
  );
  const context = yield* Layer.build(services);
  const handlers = Layer.mergeAll(
    McpToolAccess.HandlersLayer.layer(MachineUpdateHandlers.layer),
    McpToolAccess.HandlersLayer.layer(OrchestratorHandlers.layer),
  );
  // The other tools' services are not there, and nothing here calls them.
  const built = (yield* Layer.build(handlers.pipe(Layer.provide(services)) as typeof handlers).pipe(
    Effect.provideContext(Context.empty() as never),
  )) as Context.Context<Layer.Success<typeof handlers>>;
  const agents = {
    update: yield* makeAgentWithUser<Results, never>(
      here,
      yield* MachineUpdateToolkit.pipe(Effect.provideContext(built)),
      context as never,
    ),
    unlink: yield* makeAgentWithUser<Results, never>(
      here,
      yield* OrchestratorToolkit.pipe(Effect.provideContext(built)),
      context as never,
    ),
  };
  return { ...agents, done };
});

describe("what can cut machines off", () => {
  it.effect("removes a link only once the user confirms it", () =>
    Effect.gen(function* () {
      const { unlink, done } = yield* makeAgent();
      unlink.answers.approve = false;
      const refused = yield* Effect.flip(
        unlink.call("t3_environment_unlink", { environmentId: air }),
      );
      assert.include(refused.message, "Nothing was changed");
      assert.deepEqual(done, []);

      unlink.answers.approve = true;
      yield* unlink.call("t3_environment_unlink", { environmentId: air });
      assert.deepEqual(unlink.asked, [unlinkQuestion("air"), unlinkQuestion("air")]);
      assert.deepEqual(done, [`unlink ${air}`]);
    }),
  );

  it.effect("asks here, naming the machine, before a linked machine is updated", () =>
    Effect.gen(function* () {
      const { update, done } = yield* makeAgent();
      update.answers.approve = false;
      yield* Effect.flip(update.call("t3_environment_update", { environmentId: air }));
      assert.deepEqual(done, []);

      update.answers.approve = true;
      yield* update.call("t3_environment_update", { environmentId: air, stopRunningWork: true });
      assert.deepEqual(update.asked, [
        updateQuestion(["air"], false),
        updateQuestion(["air"], true),
      ]);
      assert.deepEqual(done, [`update ${air}`]);
    }),
  );

  it.effect(
    "asks before this machine is updated, and takes a linked one's word only with its proof",
    () =>
      Effect.gen(function* () {
        const { update, done } = yield* makeAgent();
        update.answers.approve = false;
        yield* Effect.flip(update.call("t3_environment_update"));
        assert.deepEqual(done, []);

        const bare = yield* Effect.flip(update.call("t3_environment_update", {}, { linked: true }));
        assert.include(bare.message, "has to confirm this first");
        assert.deepEqual(done, []);

        // What the other machine's T3 Code sends along once its user said yes to this one.
        const approved = UserConfirmations.makeConfirmation("environment-update", [here, false]).id;
        yield* update.call("t3_environment_update", { approved }, { linked: true });
        assert.deepEqual(update.asked, [updateQuestion(["this machine"], false)]);
        assert.deepEqual(done, ["update here"]);
      }),
  );
});
