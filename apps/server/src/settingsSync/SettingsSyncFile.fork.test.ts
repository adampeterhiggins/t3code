/** Settings sync on the real settings service, where settings.json can go missing. */
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { SettingsSyncDoc } from "@t3tools/contracts/settingsSync";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import { descriptorOf } from "../peer/PeerLinks.testkit.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as SettingsSync from "./SettingsSync.ts";
import * as SettingsSyncPeers from "./SettingsSyncPeers.ts";

const self = EnvironmentId.make("environment-real");
const peer = EnvironmentId.make("environment-peer");

const layer = (policy?: Parameters<typeof ManagedPolicy.layerTest>[0]) =>
  SettingsSync.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(
          ServerEnvironment.ServerEnvironment,
          ServerEnvironment.ServerEnvironment.of({
            getEnvironmentId: Effect.succeed(self),
            getDescriptor: Effect.succeed(descriptorOf(self, "real")),
          }),
        ),
        Layer.succeed(
          SettingsSyncPeers.SettingsSyncPeers,
          SettingsSyncPeers.SettingsSyncPeers.of({
            links: Effect.succeed([]),
            send: () => Effect.succeed({ status: "problem", problem: "no_link" }),
          }),
        ),
        NodeCrypto.layer,
      ),
    ),
    Layer.provideMerge(
      ServerSettings.layer.pipe(
        Layer.provide(ServerSecretStore.layer),
        Layer.provide(ManagedPolicy.layerTest(policy)),
      ),
    ),
    Layer.provideMerge(Layer.fresh(SqlitePersistence.layerMemory)),
    Layer.provideMerge(
      Layer.fresh(ServerConfig.layerTest(process.cwd(), { prefix: "settings-sync-file-" })),
    ),
  );

const stamp = { at: 1, by: peer };
const member = { value: { label: "one", member: true }, ...stamp };
const join = (values: SettingsSyncDoc["values"]) =>
  SettingsSync.SettingsSync.pipe(
    Effect.flatMap((sync) =>
      sync.answer({
        type: "join",
        from: peer,
        label: "peer",
        vouched: [],
        ended: [],
        doc: {
          generation: "one",
          on: { value: true, ...stamp },
          machines: { [self]: member, [peer]: member },
          values,
          exceptions: {},
        },
      }),
    ),
  );

const sharedNow = Effect.gen(function* () {
  const sync = yield* SettingsSync.SettingsSync;
  const answer = yield* sync.answer({
    type: "exchange",
    from: peer,
    label: "peer",
    generation: "one",
    digest: "",
    report: { held: [], unsent: [] },
    vouched: [],
  });
  return answer.status === "ok" ? (answer.doc?.values ?? {}) : {};
});

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("settings sync, real file", (it) => {
  it.effect.each([{ withProject: false }, { withProject: true }])(
    "a lost settings.json comes back from the others, with projects to fold: $withProject",
    ({ withProject }) =>
      Effect.gen(function* () {
        const settings = yield* ServerSettings.ServerSettingsService;
        const sync = yield* SettingsSync.SettingsSync;
        const fs = yield* FileSystem.FileSystem;
        const { settingsPath } = yield* ServerConfig.ServerConfig;
        if (withProject) {
          const sql = yield* SqlClient.SqlClient;
          yield* sql`INSERT INTO projection_projects
              (project_id, title, workspace_root, auto_pull, scripts_json, created_at, updated_at)
              VALUES ('p', 'P', '/tmp/p', 0, '[]', '2026-08-25T00:00:00.000Z', '2026-08-25T00:00:00.000Z')`;
        }
        yield* settings.updateSettings({
          branchNamePrefix: "precious",
          threadTitleInstructions: "keep me",
        });
        const values = {
          branchNamePrefix: { value: "precious", ...stamp },
          threadTitleInstructions: { value: "keep me", ...stamp },
        };
        yield* join(values);
        yield* fs.remove(settingsPath);
        // As the file watcher and every start of the server do.
        yield* settings.savedSettings;
        assert.equal(yield* fs.exists(settingsPath), withProject);
        yield* sync.syncNow;
        const after = yield* settings.getSettings;
        assert.equal(after.branchNamePrefix, "precious");
        assert.equal(after.threadTitleInstructions, "keep me");
        assert.deepEqual(yield* sharedNow, values);
        // From here on a change is one again.
        yield* settings.updateSettings({ branchNamePrefix: "changed" });
        yield* sync.syncNow;
        assert.equal((yield* sharedNow).branchNamePrefix?.value, "changed");
      }).pipe(Effect.provide(layer())),
  );

  it.effect("a setting saved after the file was lost is the only one passed on", () =>
    Effect.gen(function* () {
      const settings = yield* ServerSettings.ServerSettingsService;
      const sync = yield* SettingsSync.SettingsSync;
      const fs = yield* FileSystem.FileSystem;
      const { settingsPath } = yield* ServerConfig.ServerConfig;
      yield* settings.updateSettings({
        branchNamePrefix: "precious",
        threadTitleInstructions: "keep me",
      });
      yield* join({
        branchNamePrefix: { value: "precious", ...stamp },
        threadTitleInstructions: { value: "keep me", ...stamp },
      });
      yield* fs.remove(settingsPath);
      yield* settings.updateSettings({ branchNamePrefix: "new" });
      yield* sync.vouch(new Map([["branchNamePrefix", "new"]]));
      const shared = yield* sharedNow;
      assert.equal(shared.branchNamePrefix?.value, "new");
      assert.equal(shared.threadTitleInstructions?.value, "keep me");
      const after = yield* settings.getSettings;
      assert.equal(after.branchNamePrefix, "new");
      assert.equal(after.threadTitleInstructions, "keep me");
    }).pipe(Effect.provide(layer())),
  );

  it.effect("an entry saved after the file was lost deletes no other one", () =>
    Effect.gen(function* () {
      const settings = yield* ServerSettings.ServerSettingsService;
      const sync = yield* SettingsSync.SettingsSync;
      const fs = yield* FileSystem.FileSystem;
      const { settingsPath } = yield* ServerConfig.ServerConfig;
      const work = { accent: "blue" };
      const added = { accent: "green" };
      yield* settings.updateSettings({ threadGroups: { Work: work } } as never);
      yield* join({ "threadGroups/Work": { value: work, ...stamp } });
      yield* fs.remove(settingsPath);
      yield* settings.updateSettings({ threadGroups: { New: added } } as never);
      yield* sync.vouch(new Map([["threadGroups", { New: added }]]));
      assert.deepEqual((yield* sharedNow)["threadGroups/Work"]?.value, work);
      assert.sameMembers(Object.keys((yield* settings.getSettings).threadGroups), ["Work", "New"]);
    }).pipe(Effect.provide(layer())),
  );

  it.effect("one entry it cannot read does not keep the others away", () =>
    Effect.gen(function* () {
      const settings = yield* ServerSettings.ServerSettingsService;
      const sync = yield* SettingsSync.SettingsSync;
      const unknown = { accent: "blue", icon: { kind: "from-later", value: "x" } };
      yield* join({
        "threadGroups/Work": { value: { accent: "blue" }, ...stamp },
        "threadGroups/Later": { value: unknown, ...stamp },
      });
      yield* sync.syncNow;
      assert.deepEqual(Object.keys((yield* settings.getSettings).threadGroups), ["Work"]);
      assert.deepEqual((yield* sync.overview).machines[0]?.held, [
        { setting: "threadGroups", reason: "version" },
      ]);
      assert.deepEqual((yield* sharedNow)["threadGroups/Later"]?.value, unknown);
    }).pipe(Effect.provide(layer())),
  );

  it.effect("does not pass on what an administrator gives by default", () =>
    Effect.gen(function* () {
      const settings = yield* ServerSettings.ServerSettingsService;
      const sync = yield* SettingsSync.SettingsSync;
      yield* join({});
      yield* sync.syncNow;
      assert.deepEqual(yield* sharedNow, {});
      yield* settings.updateSettings({ branchNamePrefix: "mine" });
      yield* sync.syncNow;
      assert.equal((yield* sharedNow).branchNamePrefix?.value, "mine");
    }).pipe(
      Effect.provide(
        layer({
          schemaVersion: 1,
          organization: "Acme",
          settings: { branchNamePrefix: { value: "acme", locked: false } },
        } as never),
      ),
    ),
  );

  it.effect("says so when it cannot read what it kept about the sync", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { stateDir } = yield* ServerConfig.ServerConfig;
      yield* fs.makeDirectory(stateDir, { recursive: true });
      yield* fs.writeFileString(`${stateDir}/settings-sync.json`, "{ not json");
      const overview = yield* SettingsSync.SettingsSync.pipe(
        Effect.flatMap((sync) => sync.overview),
        Effect.provide(
          SettingsSync.layer.pipe(
            Layer.provide(
              Layer.mergeAll(
                Layer.succeed(
                  SettingsSyncPeers.SettingsSyncPeers,
                  SettingsSyncPeers.SettingsSyncPeers.of({
                    links: Effect.succeed([]),
                    send: () => Effect.succeed({ status: "problem", problem: "no_link" }),
                  }),
                ),
                Layer.succeed(
                  ServerEnvironment.ServerEnvironment,
                  ServerEnvironment.ServerEnvironment.of({
                    getEnvironmentId: Effect.succeed(self),
                    getDescriptor: Effect.succeed(descriptorOf(self, "real")),
                  }),
                ),
                ServerSettings.layerTest({}),
                NodeCrypto.layer,
              ),
            ),
          ),
        ),
      );
      assert.isFalse(overview.on);
      assert.equal(overview.machines[0]?.state, "lost_track");
    }).pipe(
      Effect.provide(
        Layer.fresh(ServerConfig.layerTest(process.cwd(), { prefix: "settings-sync-file-" })),
      ),
    ),
  );
});
