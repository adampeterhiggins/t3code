import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { createThemeSharing, followSharedThemes } from "@t3tools/client-runtime/theme-sharing";
import type { ThemeDefinition } from "@t3tools/shared/themePalettes";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { getMessages, msg, type Msg } from "gt-react-native";

import * as Dialog from "../../../components/ui/Dialog";
import { appAtomRegistry } from "../../../state/atom-registry";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../../state/preferences";
import { environmentThemes, serverEnvironment } from "../../../state/server";

const sharing = createThemeSharing(appAtomRegistry, environmentThemes, serverEnvironment);

async function settle(
  title: string | Msg,
  pending: Promise<ReadonlyArray<unknown>>,
): Promise<boolean> {
  const failures = await pending;
  if (failures.length === 0) return true;
  const m = await getMessages();
  const reasons = failures.map((cause) => errorDisplayMessage(cause, m) ?? m(msg("Try again.")));
  Dialog.alert(m(title), [...new Set(reasons)].join("\n\n"));
  return false;
}

/** Shares a theme with the connected environments, and says so when one did not take it. */
export const shareTheme = (theme: ThemeDefinition) =>
  settle(msg("Couldn’t share theme"), sharing.share(theme));

/** Resolves to whether every environment took it back. */
export const stopSharingTheme = (theme: ThemeDefinition) =>
  settle(msg("Couldn’t stop sharing theme"), sharing.stopSharing(theme.id));

function follow(): void {
  const preferences = appAtomRegistry.get(mobilePreferencesAtom);
  if (!AsyncResult.isSuccess(preferences)) return;
  const themes = preferences.value.customThemes ?? [];
  const next = followSharedThemes({
    themes,
    published: appAtomRegistry.get(environmentThemes.publishedByEnvironmentAtom),
    bases: preferences.value.sharedThemeBases ?? {},
  });
  if (next === null) return;
  void runAtomCommand(appAtomRegistry, saveMobilePreferences, {
    ...(next.themes === themes ? {} : { customThemes: next.themes }),
    sharedThemeBases: next.bases,
  });
}

/** App-lifetime: keeps this device's shared themes in step with edits made on other devices. */
export function installSharedThemeFollow(): () => void {
  const unsubscribes = [
    appAtomRegistry.subscribe(mobilePreferencesAtom, follow),
    appAtomRegistry.subscribe(environmentThemes.publishedByEnvironmentAtom, follow),
  ];
  follow();
  return () => {
    for (const unsubscribe of unsubscribes) unsubscribe();
  };
}
