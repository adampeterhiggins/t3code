import { useAtomValue } from "@effect/atom-react";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useGT } from "gt-react-native";

import { mobilePreferencesAtom } from "../../../../state/preferences";
import { SettingsSection } from "../../components/SettingsSection";
import { SettingsSwitchRow } from "../../components/SettingsSwitchRow";
import { setThemeSyncEnabled } from "../themeSync";

export function ThemeSyncSection() {
  const gt = useGT();
  const preferences = useAtomValue(mobilePreferencesAtom);
  const enabled = AsyncResult.isSuccess(preferences) && preferences.value.themeSyncEnabled === true;

  return (
    <SettingsSection title={gt`Devices`}>
      <SettingsSwitchRow
        disabled={!AsyncResult.isSuccess(preferences)}
        icon="laptopcomputer"
        label={gt`Sync theme across devices`}
        subtitle={gt`Use the same light and dark themes on every device that turns this on.`}
        value={enabled}
        onValueChange={setThemeSyncEnabled}
      />
    </SettingsSection>
  );
}
