import { useAtomValue } from "@effect/atom-react";
import { StackActions, useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { LOCATION_SYMBOLS } from "@t3tools/client-runtime/machine-symbols";
import {
  messagesOnlyIn,
  type ThreadLocationAction,
  type ThreadLocationEntry,
  threadLocationActionLabel,
  threadLocationCatchUps,
  threadLocationMoveWarning,
  threadLocationNote,
  threadLocationsFootnote,
  threadLocationStatusLabel,
  type ThreadVersionChoice,
} from "@t3tools/client-runtime/state/thread-locations";
import { EnvironmentId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Haptics from "expo-haptics";
import { msg, T, useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Platform, Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppBar } from "../../components/ui/AppBar";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { NativeStackScreenOptions } from "../../native/StackHeader";
import {
  dismissThreadLocationFailures,
  runThreadLocation,
  threadLocationsAtom,
} from "../../state/threadLocations";
import { useThreadProjection } from "../../state/use-thread-detail";
import { useQueuedThreadKeys } from "../../state/use-thread-outbox";
import { SettingsSection } from "../settings/components/SettingsSection";
import { useHandoffProject } from "./useHandoffProject";

const TITLE = msg("Locations");

type HandoffTarget = { readonly environmentId: EnvironmentId; readonly threadId: ThreadId };
type MoveAction = Extract<ThreadLocationAction, { readonly kind: "move" }>;

/** One place, with what to do about it in words: a touch screen has no hover for icons. */
function LocationRow(props: {
  readonly entry: ThreadLocationEntry;
  readonly disabled: boolean;
  readonly onAction: (action: ThreadLocationAction) => void;
  /** Opens the copy there. */
  readonly onOpen: (() => void) | null;
}) {
  const { entry, onOpen } = props;
  const gt = useGT();
  const m = useMessages();
  const failed = entry.run?.state === "failed" ? entry.run : null;
  const note = threadLocationNote(entry, m);
  const actions = failed === null ? entry.actions : [failed.action];
  return (
    <View className="min-h-[56px] flex-row items-center gap-2 border-b border-border py-2">
      <Pressable
        accessibilityRole={onOpen === null ? "text" : "button"}
        accessibilityState={{ selected: entry.here }}
        disabled={onOpen === null}
        onPress={onOpen ?? undefined}
        className="min-w-0 flex-1 flex-row items-center gap-3 active:opacity-70"
      >
        <SymbolView
          name={LOCATION_SYMBOLS[entry.kind]}
          size={20}
          tintColorClassName="accent-icon-muted"
          type="monochrome"
        />
        <View className="min-w-0 flex-1">
          <View className="flex-row items-center gap-2">
            <Text numberOfLines={1} className="shrink text-base font-t3-bold text-foreground">
              {entry.label}
            </Text>
            {entry.here ? (
              <SymbolView name="checkmark" size={14} tintColorClassName="accent-icon-muted" />
            ) : null}
          </View>
          <Text
            accessibilityRole={failed === null ? undefined : "alert"}
            className={
              failed === null ? "text-xs text-foreground-muted" : "text-xs text-danger-foreground"
            }
          >
            {failed === null
              ? [threadLocationStatusLabel(entry, m), note].filter(Boolean).join(" · ")
              : note}
          </Text>
        </View>
      </Pressable>
      {actions.map((action) => (
        <Button
          key={action.kind}
          size="compact"
          tone={action.kind === "catch-up" ? "primary" : "secondary"}
          label={
            failed === null ? threadLocationActionLabel(action.kind, "short", m) : gt`Try again`
          }
          accessibilityLabel={`${entry.label}: ${
            failed === null ? threadLocationActionLabel(action.kind, "full", m) : gt`Try again`
          }`}
          disabled={props.disabled}
          onPress={() => props.onAction(action)}
        />
      ))}
    </View>
  );
}

/** Asks which of two copies to keep, and says what the other one would lose. */
function VersionChoice(props: {
  readonly threadId: ThreadId;
  readonly action: ThreadVersionChoice;
  readonly labelOf: (environmentId: EnvironmentId) => string;
  readonly onCancel: () => void;
  readonly onChoose: (action: ThreadVersionChoice, chosen: "replace" | "copy") => void;
}) {
  const { action, threadId } = props;
  const gt = useGT();
  const [picked, setPicked] = useState<"from" | "to" | "both">("both");
  const from = useThreadProjection({ environmentId: action.from, threadId })?.projection;
  const to = useThreadProjection({ environmentId: action.to, threadId })?.projection;
  const labels = { from: props.labelOf(action.from), to: props.labelOf(action.to) };
  const losesOn = picked === "from" ? labels.to : labels.from;
  const loses =
    from && to ? (picked === "from" ? messagesOnlyIn(to, from) : messagesOnlyIn(from, to)) : null;
  const count = loses?.messages.length ?? 0;
  return (
    <View className="gap-4">
      <Text className="text-sm leading-normal text-foreground-secondary">
        {gt`This thread was carried on in two places. Keep one version on both machines, or keep both. A version that is replaced is backed up first, and stays under Earlier versions.`}
      </Text>
      <SettingsSection title={gt`Version to keep`}>
        <ListChoiceRow
          label={gt`Keep the one on ${{ machine: labels.from }}`}
          selected={picked === "from"}
          onPress={() => setPicked("from")}
        />
        <ListChoiceRow
          label={gt`Keep the one on ${{ machine: labels.to }}`}
          selected={picked === "to"}
          onPress={() => setPicked("to")}
        />
        <ListChoiceRow
          label={gt`Keep both`}
          selected={picked === "both"}
          onPress={() => setPicked("both")}
        />
      </SettingsSection>
      {picked === "both" ? (
        <Text className="text-sm text-foreground-muted">
          {gt`Adds the version on ${{ from: labels.from }} to ${{ to: labels.to }} as a new thread. Nothing is replaced.`}
        </Text>
      ) : (
        <View className="gap-1">
          <Text className="text-sm text-danger-foreground">
            {loses === null
              ? gt`Reading both versions…`
              : loses.complete
                ? gt`Messages replaced on ${{ machine: losesOn }}: ${{ count }}`
                : gt`Messages replaced on ${{ machine: losesOn }}: ${{ count }} or more`}
          </Text>
          {loses?.messages.slice(0, 3).map(({ id, by, text }) => (
            <Text key={id} numberOfLines={1} className="text-sm text-foreground-muted">
              {by === "user" ? gt`You: ${{ text }}` : gt`Agent: ${{ text }}`}
            </Text>
          ))}
          {count > 3 ? (
            <Text className="text-sm text-foreground-muted">{gt`and ${{ more: count - 3 }} more`}</Text>
          ) : null}
        </View>
      )}
      <View className="flex-row justify-end gap-2">
        <Button size="compact" tone="text" label={gt`Cancel`} onPress={props.onCancel} />
        <Button
          size="compact"
          tone={picked === "both" ? "primary" : "danger"}
          label={
            picked === "both"
              ? gt`Add to ${{ machine: labels.to }}`
              : gt`Replace on ${{ machine: losesOn }}`
          }
          onPress={() =>
            props.onChoose(
              // The copy that is kept is the one to read from.
              picked === "to" ? { ...action, from: action.to, to: action.from } : action,
              picked === "both" ? "copy" : "replace",
            )
          }
        />
      </View>
    </View>
  );
}

/** Every place a thread is on or could go, with what can be done about each. */
export function ThreadHandoffSheet({ route }: StaticScreenProps<HandoffTarget>) {
  const { environmentId, threadId } = route.params;
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const locations = useAtomValue(threadLocationsAtom(route.params));
  const [choice, setChoice] = useState<ThreadVersionChoice | null>(null);
  const [picked, setPicked] = useState<MoveAction | null>(null);
  // A message in the outbox exists only on this device, and a moved thread refuses it.
  const outboxWaiting = useQueuedThreadKeys().has(scopedThreadKey(environmentId, threadId));
  const close = () => {
    dismissThreadLocationFailures(threadId);
    navigation.goBack();
  };
  const disabled = outboxWaiting || locations === null || locations.blocked !== null;
  const project = useHandoffProject(
    { environmentId, threadId },
    picked?.to,
    picked !== null,
    disabled,
    picked?.projectChoices,
  );

  const run = async (action: ThreadLocationAction, chosen?: "replace" | "copy") => {
    void Haptics.selectionAsync();
    setPicked(null);
    setChoice(null);
    const notice = await runThreadLocation(route.params, action, m, chosen);
    // The list says how it went while it is open. Dismissed meanwhile, a plain goBack would pop
    // the screen underneath instead.
    if (!navigation.isFocused()) {
      if (notice?.type === "error") Dialog.alert(notice.title, notice.detail);
    } else if (notice === null) {
      if (action.kind === "move") close();
    } else if (notice.type === "success" && action.kind === "bring-back") {
      if (action.to === environmentId) close();
      else {
        navigation.dispatch(StackActions.replace("Thread", { environmentId: action.to, threadId }));
      }
    }
  };
  const act = (entry: ThreadLocationEntry, action: ThreadLocationAction) => {
    if (action.kind === "choose") return setChoice(action);
    if (action.kind === "move" && action.needsProject) return setPicked(action);
    const warning = threadLocationMoveWarning(action, m);
    if (warning === null) return void run(action);
    void Dialog.confirm({
      title: gt`Move to ${{ machine: entry.label }}?`,
      message: warning,
      confirmText: gt({ context: "verb" })`Move`,
      onConfirm: () => void run(action),
    });
  };
  const all = locations === null ? [] : [...locations.on, ...locations.off];
  const catchUps = disabled ? [] : threadLocationCatchUps(locations);
  const footnote = locations === null ? null : threadLocationsFootnote(locations, m);
  const row = (entry: ThreadLocationEntry) => (
    <LocationRow
      key={entry.key}
      entry={entry}
      disabled={disabled}
      onAction={(action) => act(entry, action)}
      onOpen={
        entry.holds && !entry.here
          ? () =>
              navigation.dispatch(
                StackActions.replace("Thread", {
                  environmentId: EnvironmentId.make(entry.key),
                  threadId,
                }),
              )
          : null
      }
    />
  );

  const content = (
    <ScrollView
      className="flex-1"
      contentInsetAdjustmentBehavior={Platform.OS === "ios" ? "automatic" : "never"}
      contentContainerClassName="gap-4 px-5 pt-4"
      contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 16) + 8 }}
    >
      {outboxWaiting ? (
        <Text accessibilityRole="alert" className="text-sm text-danger-foreground">
          <T>A message is still waiting to send from this device. Send or discard it first.</T>
        </Text>
      ) : null}
      {choice !== null ? (
        <VersionChoice
          threadId={threadId}
          action={choice}
          labelOf={(id) => all.find(({ key }) => key === id)?.label ?? id}
          onCancel={() => setChoice(null)}
          onChoose={(action, chosen) => void run(action, chosen)}
        />
      ) : locations === null ? null : (
        <>
          {catchUps.length > 0 ? (
            <Button
              size="compact"
              label={gt`Catch up all`}
              onPress={() => {
                for (const action of catchUps) void run(action);
              }}
            />
          ) : null}
          <View>{locations.on.map(row)}</View>
          {locations.off.length > 0 ? <View>{locations.off.map(row)}</View> : null}
          {footnote === null ? null : (
            <Text className="text-sm text-foreground-muted">{footnote}</Text>
          )}
          {project.picker}
          {picked !== null && (project.clone || project.projectId) ? (
            <Button
              label={project.clone ? gt`Add project and move` : gt({ context: "verb" })`Move`}
              tone="primary"
              disabled={disabled}
              onPress={() => {
                if (project.clone) project.clone();
                else if (project.projectId) {
                  void run({ ...picked, needsProject: false, projectId: project.projectId });
                }
              }}
            />
          ) : null}
        </>
      )}
    </ScrollView>
  );

  if (Platform.OS === "ios") {
    return (
      <View collapsable={false} className="flex-1 bg-sheet">
        <SheetHeader presentation="native" title={m(TITLE)} onClose={close} />
        {content}
      </View>
    );
  }

  return (
    <View collapsable={false} className="flex-1 bg-header">
      <NativeStackScreenOptions options={{ sheetCornerRadius: 28 }} />
      <AppBar sheet title={m(TITLE)} hideBottomBorder onBack={close} />
      <ScreenContent>{content}</ScreenContent>
    </View>
  );
}
