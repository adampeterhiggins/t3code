import { useAtomValue } from "@effect/atom-react";
import { ownThemesPatch } from "@t3tools/client-runtime/environment-themes";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  copyOfInstalledTheme,
  MAX_THEME_FILE_BYTES,
  readMobileThemeImport,
  withMobileTheme,
} from "@t3tools/client-runtime/theme-editor";
import { themeSharingActions } from "@t3tools/client-runtime/theme-sharing";
import type { ThemeDefinition } from "@t3tools/shared/themePalettes";
import { msg } from "gt-i18n";
import { type StackNavigationProp, useNavigation } from "nitro-ui-navigation";
import { Text, View } from "nitro-ui-renderer";

import { m as mNow, useMessages } from "../../i18n/messages.ts";
import { t3Platform } from "../../platform/native.ts";
import type { SettingsRoutes } from "../../routes.ts";
import { pickTextFile } from "../../state/composerAttachments.ts";
import { environmentThemes, shareTheme, stopSharingTheme } from "../../state/environmentThemes.ts";
import {
  installedThemesAtom,
  preferencesAtom,
  publishedThemesAtom,
  readPreferences,
  savePreferences,
} from "../../state/preferences.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { Icon } from "../../ui/Icon.tsx";
import { MenuOverlay } from "../../ui/MenuButton.tsx";
import { AccessibilityTitle } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { confirmAlert, showAlert } from "../../ui/uikit.ts";
import { EllipsisMenu } from "./EllipsisMenu.tsx";

/**
 * Adds or replaces a theme, and with `select` uses it where it has a palette. Rejects when it could
 * not be stored, and takes back only what it changed itself: other picks can be made meanwhile.
 */
export async function saveCustomTheme(theme: ThemeDefinition, select: boolean): Promise<void> {
  const before = readPreferences();
  const patch = ownThemesPatch(before, appAtomRegistry.get(publishedThemesAtom), {
    themes: withMobileTheme(before.customThemes, theme),
    selected: select ? theme : undefined,
  });
  try {
    await savePreferences(patch);
  } catch (cause) {
    const now = readPreferences();
    const replaced = before.customThemes.find(({ id }) => id === theme.id);
    const undo = {
      customThemes: now.customThemes.flatMap((saved) =>
        saved !== theme ? [saved] : replaced === undefined ? [] : [replaced],
      ),
      ...(now.lightThemeId === patch.lightThemeId ? { lightThemeId: before.lightThemeId } : {}),
      ...(now.darkThemeId === patch.darkThemeId ? { darkThemeId: before.darkThemeId } : {}),
    };
    void savePreferences(undo).catch(() => undefined);
    throw cause;
  }
}

async function saveAddedTheme(theme: ThemeDefinition) {
  try {
    await saveCustomTheme(theme, true);
  } catch {
    void showAlert(mNow(msg("Could not save the theme.")), "");
  }
}

async function removeCustomTheme(theme: ThemeDefinition, from: "here" | "everywhere") {
  const confirmed = await confirmAlert({
    title: mNow(msg`Remove “${{ label: theme.label }}”?`),
    message:
      from === "everywhere"
        ? mNow(
            msg`${{ name: theme.label }} will no longer be available on any device connected to these environments. Devices using it keep a copy.`,
          )
        : mNow(msg("Its colors are deleted from this device.")),
    confirmTitle: mNow(msg({ context: "verb, removes a theme" })`Remove`),
    destructive: true,
  });
  if (!confirmed || !(await stopSharingTheme(theme))) return;
  const current = readPreferences();
  void savePreferences(
    ownThemesPatch(current, appAtomRegistry.get(publishedThemesAtom), {
      themes: current.customThemes.filter(({ id }) => id !== theme.id),
      removed: theme.id,
    }),
  );
}

export function CustomThemeMenu(props: { readonly theme: ThemeDefinition }) {
  const m = useMessages();
  const navigation = useNavigation<StackNavigationProp<SettingsRoutes>>();
  const own = useAtomValue(preferencesAtom, (preferences) => preferences.customThemes);
  const published = useAtomValue(environmentThemes.publishedByEnvironmentAtom);
  const editable = useAtomValue(environmentThemes.editableEnvironmentIdsAtom);
  const { share, stopSharing, remove } = themeSharingActions(props.theme, own, published, editable);
  return (
    <EllipsisMenu
      accessibilityTitle={m(msg`Options for ${{ label: props.theme.label }}`)}
      items={[
        { id: "edit", title: m(msg("Edit theme")) },
        ...(share === null
          ? []
          : [
              {
                id: "share",
                title: share === "update" ? m(msg("Update shared copy")) : m(msg("Share theme")),
              },
            ]),
        ...(stopSharing ? [{ id: "stop-sharing", title: m(msg("Stop sharing")) }] : []),
        ...(remove === null
          ? []
          : [{ id: "remove", title: m(msg("Remove theme")), destructive: true }]),
      ]}
      onSelect={(id) => {
        if (id === "edit") navigation.navigate("ThemeEditor", { themeId: props.theme.id });
        else if (id === "share") void shareTheme(props.theme);
        else if (id === "stop-sharing") void stopSharingTheme(props.theme);
        else if (remove !== null) void removeCustomTheme(props.theme, remove);
      }}
    />
  );
}

/** Marks a theme that connected environments share. */
export function SharedThemeMark(props: { readonly theme: ThemeDefinition }) {
  const theme = useTheme();
  const m = useMessages();
  const shared = useAtomValue(publishedThemesAtom).some(({ id }) => id === props.theme.id);
  if (!shared) return null;
  return (
    <View>
      <Icon name="cloud" size={14} color={theme.iconMuted} />
      <AccessibilityTitle
        title={m(msg({ context: "theme shared with connected environments" })`Shared`)}
      />
    </View>
  );
}

async function addTheme(source: string, fileName: string | null) {
  const installed = appAtomRegistry.get(installedThemesAtom);
  const { theme, replaces } = readMobileThemeImport(source, installed, mNow);
  if (!replaces) {
    await saveAddedTheme(theme);
    return;
  }
  const choice = await showAlert(mNow(msg`“${{ label: theme.label }}” is already installed`), "", [
    { title: mNow(msg("Cancel")), style: "cancel" },
    { title: mNow(msg("Keep both")) },
    { title: mNow(msg("Update existing")) },
  ]);
  if (choice === 1) {
    await saveAddedTheme(copyOfInstalledTheme(theme, installed, fileName));
  } else if (choice === 2) await saveAddedTheme(theme);
}

async function addThemeFrom(source: "file" | "clipboard") {
  try {
    if (source === "file") {
      const file = await pickTextFile(
        MAX_THEME_FILE_BYTES,
        mNow(msg("This file is too large to be a theme.")),
      );
      if (file !== null) await addTheme(file.text, file.name);
      return;
    }
    const text = (await t3Platform().pastedText()) ?? "";
    if (text.trim() === "") {
      void showAlert(mNow(msg("Nothing to paste")), mNow(msg("Copy a theme’s JSON first.")));
      return;
    }
    await addTheme(text, null);
  } catch (cause) {
    void showAlert(
      mNow(msg("Couldn’t add this theme")),
      errorDisplayMessage(cause, mNow) ?? mNow(msg("That theme file is invalid.")),
    );
  }
}

/** The last tile of the theme grid; its menu creates a theme or reads one. */
export function AddThemeCard() {
  const theme = useTheme();
  const m = useMessages();
  const navigation = useNavigation<StackNavigationProp<SettingsRoutes>>();
  return (
    <View
      layout={{
        flex: 1,
        minHeight: 64,
        flexDirection: "row",
        gap: 8,
        alignItems: "center",
        justifyContent: "center",
        borderWidth: 1,
      }}
      style={{ background: theme.groupedCard, borderColor: theme.border, cornerRadius: 24 }}
    >
      <Icon name="plus" size={24} color={theme.iconMuted} />
      <Text fontSize={18} fontWeight="medium" color={theme.foreground} numberOfLines={1}>
        {m(msg("Add theme"))}
      </Text>
      <MenuOverlay
        accessibilityTitle={m(msg("Add theme"))}
        items={[
          { id: "create", title: m(msg("Create theme")), group: "", on: false },
          { id: "file", title: m(msg("Choose file")), group: "", on: false },
          { id: "clipboard", title: m(msg("Paste JSON")), group: "", on: false },
        ]}
        onSelect={(id) => {
          if (id !== "create") {
            void addThemeFrom(id === "file" ? "file" : "clipboard");
            return;
          }
          navigation.navigate("ThemeEditor", { themeId: null });
        }}
      />
    </View>
  );
}
