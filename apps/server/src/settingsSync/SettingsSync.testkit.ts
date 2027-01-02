/** Machines that sync settings, joined by links tests can cut, limit or make one-way. */
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  encodeSparseServerSettings,
  type ServerSettings as Settings,
  type ServerSettingsPatch,
} from "@t3tools/contracts/settings";
import {
  PeerLinkSettingsSyncRequest,
  PeerLinkSettingsSyncResponse,
  type SettingsSyncException,
} from "@t3tools/contracts/settingsSync";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";

import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import { descriptorOf } from "../peer/PeerLinks.testkit.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as SettingsSync from "./SettingsSync.ts";
import * as SettingsSyncPeers from "./SettingsSyncPeers.ts";

const encodeRequest = Schema.encodeEffect(Schema.toCodecJson(PeerLinkSettingsSyncRequest));
const decodeRequest = Schema.decodeUnknownEffect(Schema.toCodecJson(PeerLinkSettingsSyncRequest));
const encodeResponse = Schema.encodeEffect(Schema.toCodecJson(PeerLinkSettingsSyncResponse));
const decodeResponse = Schema.decodeUnknownEffect(Schema.toCodecJson(PeerLinkSettingsSyncResponse));

const encodeText = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

export type Name = "pro" | "air" | "old";
export const NAMES: ReadonlyArray<Name> = ["pro", "air", "old"];
export const id = (name: Name) => EnvironmentId.make(`environment-${name}`);

export const makeFleet = Effect.fn("makeFleet")(function* (
  machines: Partial<Record<Name, Partial<Settings>>>,
) {
  const names = NAMES.filter((name) => machines[name] !== undefined);
  const down = new Set<Name>();
  const problems = new Map<string, SettingsSyncPeers.PeerProblem>();
  const sent: Array<{ readonly from: Name; readonly to: Name; readonly body: string }> = [];
  const running = new Map<Name, SettingsSync.SettingsSync["Service"]>();
  const settings = new Map<Name, ServerSettings.ServerSettingsService["Service"]>();
  const scopes = new Map<Name, Scope.Closeable>();
  const outer = yield* Scope.Scope;
  const services = yield* Effect.context<Layer.Success<typeof NodeServices.layer>>();

  const peersOf = (name: Name) =>
    SettingsSyncPeers.SettingsSyncPeers.of({
      links: Effect.sync(() =>
        names
          .filter((other) => other !== name && problems.get(`${name}>${other}`) !== "no_link")
          .map((other) => {
            const problem = problems.get(`${name}>${other}`);
            return {
              environmentId: id(other),
              label: other,
              problem: problem === "expired" || problem === "limited" ? problem : null,
            };
          }),
      ),
      send: (environmentId, request) =>
        Effect.gen(function* () {
          const to = names.find((other) => id(other) === environmentId);
          const problem = problems.get(`${name}>${to}`);
          if (problem !== undefined) return { status: "problem" as const, problem };
          const peer = to === undefined ? undefined : running.get(to);
          if (to === undefined || peer === undefined || down.has(to) || down.has(name)) {
            return { status: "problem" as const, problem: "offline" as const };
          }
          const body = yield* encodeRequest(request);
          const answer = yield* encodeResponse(yield* peer.answer(yield* decodeRequest(body)));
          sent.push({ from: name, to, body: encodeText([body, answer]) });
          return yield* decodeResponse(answer);
        }).pipe(Effect.orDie),
    });

  const configs = new Map<Name, Context.Context<ServerConfig.ServerConfig>>();
  for (const name of names) {
    configs.set(
      name,
      yield* Layer.buildWithScope(
        ServerConfig.layerTest(process.cwd(), { prefix: `settings-sync-${name}-` }),
        outer,
      ).pipe(Effect.provide(services)),
    );
    settings.set(
      name,
      Context.get(
        yield* Layer.buildWithScope(ServerSettings.layerTest(machines[name]), outer),
        ServerSettings.ServerSettingsService,
      ),
    );
  }

  const start = Effect.fnUntraced(function* (name: Name) {
    const scope = yield* Scope.fork(outer);
    scopes.set(name, scope);
    const context = yield* Layer.buildWithScope(
      SettingsSync.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.succeed(
              ServerConfig.ServerConfig,
              Context.get(configs.get(name)!, ServerConfig.ServerConfig),
            ),
            Layer.succeed(ServerSettings.ServerSettingsService, settings.get(name)!),
            Layer.succeed(
              ServerEnvironment.ServerEnvironment,
              ServerEnvironment.ServerEnvironment.of({
                getEnvironmentId: Effect.succeed(id(name)),
                getDescriptor: Effect.succeed(descriptorOf(id(name), name)),
              }),
            ),
            Layer.succeed(SettingsSyncPeers.SettingsSyncPeers, peersOf(name)),
            NodeCrypto.layer,
          ),
        ),
      ),
      scope,
    ).pipe(Effect.provide(services));
    running.set(name, Context.get(context, SettingsSync.SettingsSync));
  });
  for (const name of names) yield* start(name);

  const sync = (name: Name) => running.get(name)!;
  return {
    sent,
    sync,
    settingsService: (name: Name) => settings.get(name)!,
    settings: (name: Name) => settings.get(name)!.getSettings,
    set: (name: Name, patch: ServerSettingsPatch) =>
      settings
        .get(name)!
        .updateSettings(patch)
        .pipe(Effect.andThen(sync(name).syncNow)),
    /** As a client of the user does it. */
    userSets: (name: Name, patch: ServerSettingsPatch) =>
      settings
        .get(name)!
        .updateSettings(patch)
        .pipe(
          Effect.tap((saved) => {
            const values = encodeSparseServerSettings(saved);
            return sync(name).vouch(
              new Map(Object.keys(patch).map((setting) => [setting, values[setting]])),
            );
          }),
          Effect.andThen(sync(name).syncNow),
        ),
    cut: (name: Name) => Effect.sync(() => down.add(name)),
    returns: (name: Name) =>
      Effect.sync(() => down.delete(name)).pipe(Effect.andThen(sync(name).syncNow)),
    link: (from: Name, to: Name, problem: SettingsSyncPeers.PeerProblem | null) => {
      if (problem === null) problems.delete(`${from}>${to}`);
      else problems.set(`${from}>${to}`, problem);
    },
    /** As a full disk or an older version can leave it. */
    loseTrack: (name: Name) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const { stateDir } = Context.get(configs.get(name)!, ServerConfig.ServerConfig);
        yield* fs.writeFileString(`${stateDir}/settings-sync.json`, "{ not json");
      }).pipe(Effect.provide(services), Effect.orDie),
    restart: (name: Name) =>
      Scope.close(scopes.get(name)!, Exit.void).pipe(Effect.andThen(start(name))),
    everyone: Effect.forEach(names, (name) => sync(name).syncNow, { discard: true }),
    turnOn: Effect.fnUntraced(function* (
      on: Name,
      startFrom: Name,
      others: ReadonlyArray<Name> = names.filter((name) => name !== on),
      exceptions: ReadonlyArray<SettingsSyncException> = [],
    ) {
      const input = { startFrom: id(startFrom), machines: others.map(id), exceptions };
      const preview = yield* sync(on).preview(input);
      yield* sync(on).update({ type: "turn_on", ...input, previewId: preview.id });
      return preview;
    }),
    stateOf: (asked: Name, about: Name) =>
      sync(asked).overview.pipe(
        Effect.map(({ machines }) =>
          machines.find(({ environmentId }) => environmentId === id(about))!,
        ),
      ),
  };
});
