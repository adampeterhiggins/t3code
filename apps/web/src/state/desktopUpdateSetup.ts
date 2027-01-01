import {
  createDesktopUpdateSetupEnvironmentAtoms,
  macDesktopApp,
} from "@t3tools/client-runtime/state/desktopUpdateSetup";
import { AuthAccessReadScope } from "@t3tools/contracts/auth";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { connectionAtomRuntime } from "../connection/runtime";
import { useEnvironments } from "./environments";
import { useEnvironmentsWithScope } from "./session";

export const desktopUpdateSetupEnvironment =
  createDesktopUpdateSetupEnvironmentAtoms(connectionAtomRuntime);

/** The setups known so far, keyed by environment ids with a space between. */
export const desktopUpdateSetupsAtom = Atom.family((environmentIds: string) =>
  Atom.make((get) =>
    environmentIds.split(" ").flatMap((id) => {
      const environmentId = EnvironmentId.make(id);
      const status = Option.getOrUndefined(
        AsyncResult.value(get(desktopUpdateSetupEnvironment.status({ environmentId, input: {} }))),
      );
      return status?.setup ? [{ environmentId, setup: status.setup }] : [];
    }),
  ).pipe(Atom.withLabel(`web-desktop-update-setups:${environmentIds}`)),
);

/** Connected Macs running the desktop app, and whether each can be set up from here. */
export function useMacDesktopApps() {
  const { environments } = useEnvironments();
  const macs = environments.flatMap((environment) => {
    const app =
      environment.connection.phase === "connected" ? macDesktopApp(environment.serverConfig) : null;
    return app === null ? [] : [{ ...environment, app }];
  });
  const readable = useEnvironmentsWithScope(macs, AuthAccessReadScope);
  return macs.filter(({ environmentId }) => readable.has(environmentId));
}
