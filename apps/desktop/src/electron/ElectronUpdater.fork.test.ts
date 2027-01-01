import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { autoUpdater } from "electron-updater";
import { vi } from "vite-plus/test";

// electron-updater requires Electron natively, outside vi.mock's reach.
const electron = vi.hoisted(() => {
  const NodeModule = process.getBuiltinModule("node:module");
  const NodeEvents = process.getBuiltinModule("node:events");
  const require = NodeModule.createRequire(import.meta.url);
  const electronPath = NodeModule.createRequire(require.resolve("electron-updater")).resolve(
    "electron",
  );
  const paths = { userData: "" };
  const electronModule = new NodeModule.Module(electronPath);
  electronModule.filename = electronPath;
  electronModule.loaded = true;
  electronModule.exports = {
    app: {
      getVersion: () => "1.0.0",
      getName: () => "T3 Code",
      getPath: () => paths.userData,
      whenReady: () => Promise.resolve(),
      isPackaged: true,
      once: () => undefined,
    },
    autoUpdater: new NodeEvents.EventEmitter(),
  };
  require.cache[electronPath] = electronModule;
  return paths;
});

import * as ElectronUpdater from "./ElectronUpdater.ts";

it.effect("sends a feed's headers with the check, and drops them for a feed without any", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    electron.userData = yield* fs.makeTempDirectoryScoped();
    const sent: Array<unknown> = [];
    const executor = (
      autoUpdater as unknown as {
        httpExecutor: {
          request: (options: { readonly headers?: Record<string, string> }) => Promise<string>;
        };
      }
    ).httpExecutor;
    executor.request = (options) => {
      sent.push(options.headers?.["x-t3-desktop-token"]);
      return Promise.resolve("version: 1.0.0\npath: app.zip\nsha512: hash\nfiles: []\n");
    };
    autoUpdater.logger = null;

    const updater = yield* ElectronUpdater.ElectronUpdater;
    const feed = { provider: "generic", url: "http://127.0.0.1:1/feed" } as const;
    yield* updater.setFeedURL({ ...feed, requestHeaders: { "x-t3-desktop-token": "first" } });
    yield* updater.checkForUpdates(false);
    yield* updater.setFeedURL({ ...feed, requestHeaders: { "x-t3-desktop-token": "second" } });
    yield* updater.checkForUpdates(false);
    yield* updater.setFeedURL(feed);
    yield* updater.checkForUpdates(false);

    assert.deepEqual(sent, ["first", "second", undefined]);
  }).pipe(Effect.scoped, Effect.provide([ElectronUpdater.layer, NodeServices.layer])),
);
