import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { ContextRepositories } from "../src/contextRepositories/ContextRepositories.ts";

export const layer = Layer.succeed(ContextRepositories, {
  ensure: ({ repositories }) => Effect.succeed(repositories),
  list: () => Effect.die("unexpected context repository list"),
  inspect: () => Effect.die("unexpected context repository inspection"),
  remove: () => Effect.die("unexpected context repository removal"),
});
