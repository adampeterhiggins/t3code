import { type M, type Msg, mSource } from "gt-react";

export type MessageResolver = M;

/** `T` as a constant table holds it: its `label` is still a `msg()` message for `m()` to resolve. */
export type Unresolved<T> = T extends unknown
  ? Omit<T, "label"> & { readonly label: string | Msg }
  : never;

// Fork commands outside React resolve synchronously against the last successfully loaded catalog.
export let m: M = mSource;
export function setCommandMessages(messages: M) {
  m = messages;
}
