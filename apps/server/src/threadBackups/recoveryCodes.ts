import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";

const SECRET = "thread-backup-codes";

/** Recovery codes by the vault each opens. Usually one code, for every machine and device. */
export const RecoveryCodes = Schema.Record(Schema.String, Schema.String);
export type RecoveryCodes = typeof RecoveryCodes.Type;
const CodesJson = Schema.fromJsonString(RecoveryCodes);
const decode = Schema.decodeUnknownOption(CodesJson);
const encode = Schema.encodeSync(CodesJson);

export const readRecoveryCodes = Effect.fn("RecoveryCodes.read")(function* () {
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const stored = yield* secrets.get(SECRET);
  return Option.isNone(stored)
    ? {}
    : Option.getOrElse(
        decode(Buffer.from(stored.value).toString("utf8")),
        (): RecoveryCodes => ({}),
      );
});

/** Adds codes, keeping the ones already known. */
export const addRecoveryCodes = Effect.fn("RecoveryCodes.add")(function* (codes: RecoveryCodes) {
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const known = yield* readRecoveryCodes();
  if (Object.keys(codes).every((vaultId) => known[vaultId] !== undefined)) return;
  yield* secrets.set(SECRET, Buffer.from(encode({ ...codes, ...known })));
});
