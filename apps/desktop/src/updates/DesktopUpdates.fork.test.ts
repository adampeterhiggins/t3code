import { assert, it } from "@effect/vitest";
import { isValidDesktopBootstrapToken } from "@t3tools/shared/desktopBootstrapToken";
import {
  DESKTOP_UPDATE_FEED_ROUTE,
  DESKTOP_UPDATE_FEED_TOKEN_HEADER,
  LINKED_UPDATES_FEED_URL,
} from "@t3tools/shared/desktopBuilds";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as TestClock from "effect/testing/TestClock";

import type { DesktopBackendStartConfig } from "../backend/DesktopBackendManager.ts";
import * as DesktopBackendPool from "../backend/DesktopBackendPool.ts";
import * as ElectronUpdater from "../electron/ElectronUpdater.ts";
import * as DesktopUpdates from "./DesktopUpdates.ts";
import { makeHarness } from "./updatesTestHarness.ts";

const SECRET = "desktop-secret";
const LINKED_YML = `provider: generic\nurl: ${LINKED_UPDATES_FEED_URL}\nchannel: latest\n`;

const backendAt = (port: () => number | undefined): DesktopBackendPool.DesktopBackendInstance => ({
  id: DesktopBackendPool.PRIMARY_INSTANCE_ID,
  label: Effect.succeed("This Mac"),
  start: Effect.void,
  stop: () => Effect.void,
  currentConfig: Effect.sync(() =>
    Option.map(
      Option.fromNullishOr(port()),
      (current) =>
        ({
          httpBaseUrl: new URL(`http://127.0.0.1:${current}`),
          bootstrap: { desktopBootstrapSecret: SECRET },
        }) as DesktopBackendStartConfig,
    ),
  ),
  snapshot: Effect.succeed({
    desiredRunning: true,
    ready: true,
    activePid: Option.none(),
    restartAttempt: 0,
    restartScheduled: false,
  }),
  waitForReady: () => Effect.sync(() => port() !== undefined),
});

it.effect("asks its own server where it runs now, and fails the check while it is down", () => {
  let port: number | undefined = 4001;
  const harness = makeHarness({
    env: { T3CODE_DESKTOP_MOCK_UPDATES: "false" },
    appUpdateYml: LINKED_YML,
    backendInstances: [backendAt(() => port)],
  });

  return Effect.scoped(
    Effect.gen(function* () {
      const updates = yield* DesktopUpdates.DesktopUpdates;
      yield* updates.configure;
      assert.equal((yield* updates.getState).status, "idle");

      yield* updates.check("menu");
      // The server can come back on another port.
      port = 4002;
      yield* updates.check("menu");
      const feeds = harness.feedUrls() as ReadonlyArray<{
        readonly url: string;
        readonly requestHeaders: Record<string, string>;
      }>;
      assert.deepEqual(
        feeds.map(({ url }) => url),
        [4001, 4002].map((current) => `http://127.0.0.1:${current}${DESKTOP_UPDATE_FEED_ROUTE}`),
      );
      assert.isTrue(
        yield* isValidDesktopBootstrapToken(
          SECRET,
          feeds[1]!.requestHeaders[DESKTOP_UPDATE_FEED_TOKEN_HEADER]!,
          yield* Clock.currentTimeMillis,
        ),
      );

      port = undefined;
      const asked = harness.checkCount();
      yield* updates.check("menu");
      assert.equal(harness.checkCount(), asked);
      assert.equal((yield* updates.getState).status, "error");
    }),
  ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
});

it.effect(
  "says to set this Mac up when the only newer build is signed with another certificate",
  () => {
    const harness = makeHarness({
      env: { T3CODE_DESKTOP_MOCK_UPDATES: "false" },
      appUpdateYml: LINKED_YML,
      backendInstances: [backendAt(() => 4001)],
      checkForUpdates: Effect.fail(
        new ElectronUpdater.ElectronUpdaterCheckForUpdatesError({
          channel: "latest",
          cause: Object.assign(new Error("409"), { code: "HTTP_ERROR_409" }),
        }),
      ),
    });

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        yield* updates.check("menu");
        const state = yield* updates.getState;
        assert.equal(state.status, "error");
        assert.include(state.message ?? "", "different certificate");
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  },
);
