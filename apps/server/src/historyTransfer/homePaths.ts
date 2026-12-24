import { type HistoryImportHome, HistoryTransferError } from "@t3tools/contracts/historyTransfer";
import { isAbsolutePath, isWindowsAbsolutePath } from "@t3tools/shared/path";
import * as Effect from "effect/Effect";

export type MapPath = (path: string) => string;

const withoutTrailingSlash = (path: string) => path.replace(/[/\\]+$/, "");

/** Moves paths inside the old home folder to the new one, and returns any other path as it is. */
export const makeMapPath = Effect.fnUntraced(function* (home: HistoryImportHome | undefined) {
  if (home === undefined) return null;
  const from = withoutTrailingSlash(home.from);
  const to = withoutTrailingSlash(home.to);
  if (
    !isAbsolutePath(from) ||
    !isAbsolutePath(to) ||
    isWindowsAbsolutePath(from) !== isWindowsAbsolutePath(to)
  ) {
    return yield* new HistoryTransferError({
      reason: "selection",
      detail: "Give the old and the new home folder as full paths, such as /Users/old=/Users/new.",
    });
  }
  const mapPath: MapPath = (path) =>
    path === from || path.startsWith(`${from}/`) || path.startsWith(`${from}\\`)
      ? `${to}${path.slice(from.length)}`
      : path;
  return mapPath;
});
