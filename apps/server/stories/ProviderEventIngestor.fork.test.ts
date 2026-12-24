import { assert, it } from "@effect/vitest";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { type ServerProvider } from "@t3tools/contracts/server";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { UsageLimitResetFallback } from "../src/usage/UsageLimitSources.ts";
import { Provider, Story, Thread } from "../testkit/story/Story.ts";

it.effect("takes a hub's reset for an unreset usage limit and refreshes the snapshot", () =>
  Effect.gen(function* () {
    const refreshed = yield* Deferred.make<void>();
    const thread = Thread.ref("proxied-usage-limit");
    const driver = ProviderDriverKind.make("cursor");
    const instanceId = ProviderInstanceId.make("cursor-work");
    const model = "gpt-5.4";
    const endpoint = "http://hub.test:8317";
    const resetAt = "2026-11-13T18:00:00.000Z";
    const snapshot: ServerProvider = {
      instanceId,
      driver,
      enabled: true,
      installed: true,
      version: null,
      status: "ready",
      auth: { status: "authenticated", endpoint },
      checkedAt: "2026-11-13T17:00:00.000Z",
      models: [],
      slashCommands: [],
      skills: [],
    };
    const unused = () => Effect.die("not used by the provider snapshot fixture");
    const instance: ProviderInstance = {
      instanceId,
      driverKind: driver,
      continuationIdentity: { driverKind: driver, continuationKey: "work" },
      enabled: true,
      displayName: undefined,
      orchestrationAdapter: {
        instanceId,
        driver,
        getCapabilities: unused,
        planSelectionTransition: unused,
        openSession: unused,
      },
      textGeneration: {
        generateBranchName: unused,
        generateCommitMessage: unused,
        generatePrContent: unused,
        generateThreadTitle: unused,
        generateIgnoredNames: unused,
        generateReviewGuide: unused,
        generateTranscriptionPostProcessing: unused,
      },
      snapshot: {
        getSnapshot: Effect.succeed(snapshot),
        refresh: Effect.succeed(snapshot),
        refreshUsage: () => Deferred.succeed(refreshed, undefined).pipe(Effect.asVoid),
        resolveMaintenance: unused,
        applyUsageLimits: unused,
        streamChanges: Stream.empty,
      },
    };
    const hubLookups: Array<[ProviderDriverKind, string, string | null]> = [];
    const proxiedStory = Story.make({
      name: "provider-event-ingestor-proxied-usage-limit",
      defaultModel: { instanceId, model },
      providers: { [instanceId]: { driver } },
      providerInstances: {
        getInstance: (id) => Effect.succeed(id === instanceId ? instance : undefined),
      },
    });
    yield* proxiedStory(
      Story.runningTurn(thread, "first prompt"),
      Story.emit(
        Provider.turnFailed(thread, {
          class: "validation_error",
          message: "Provider rejected turn.",
        }),
      ),
      Story.projection(thread, () => assert.deepEqual(hubLookups, [])),
      Story.when(Thread.send(thread, "next prompt")),
      Story.turnStarts(thread, "next prompt"),
      Story.emit(
        Provider.turnFailed(thread, { class: "usage_limit", message: "Provider rejected turn." }),
      ),
      Story.projection(thread, ({ turnItems }) => {
        const failure = turnItems.find(
          (item) => item.type === "error" && item.failure.class === "usage_limit",
        );
        assert.equal(failure?.type === "error" ? failure.failure.resetAt : undefined, resetAt);
      }),
    ).pipe(
      Effect.provideService(UsageLimitResetFallback, {
        resetAt: (driver, endpoint, model) =>
          Effect.sync(() => {
            hubLookups.push([driver, endpoint, model]);
            return resetAt;
          }),
      }),
    );
    assert.deepEqual(hubLookups, [[driver, endpoint, model]]);
    yield* Deferred.await(refreshed);
  }),
);
