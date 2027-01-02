import { useAtomValue } from "@effect/atom-react";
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
import { msg } from "gt-i18n";
import { useState } from "react";
import { type StackNavigationProp, useNavigation, useRoute } from "nitro-ui-navigation";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import type { DetailRoutes } from "../../routes.ts";
import {
  dismissThreadLocationFailures,
  runThreadLocation,
  threadLocationsAtom,
} from "../../state/threadLocations.ts";
import { environmentThreadDetails, environmentThreadShells } from "../../state/threads.ts";
import { threadOutboxAtom } from "../../state/threadOutbox.ts";
import { Button, RowButton } from "../../ui/Button.tsx";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { ScrollPage } from "../../ui/ScrollPage.tsx";
import { useTheme } from "../../ui/theme.ts";
import { alert, confirmAlert, impactHaptic } from "../../ui/uikit.ts";
import { useHandoffProject } from "./useHandoffProject.tsx";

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
  const theme = useTheme();
  const m = useMessages();
  const failed = entry.run?.state === "failed" ? entry.run : null;
  const note = threadLocationNote(entry, m);
  const actions = failed === null ? entry.actions : [failed.action];
  return (
    <View
      layout={{
        flexDirection: "row",
        alignItems: "center",
        minHeight: 56,
        paddingLeft: 16,
        paddingRight: 16,
      }}
    >
      <Pressable
        onPress={() => onOpen?.()}
        disabled={onOpen === null}
        layout={{
          flex: 1,
          flexDirection: "row",
          alignItems: "center",
          gap: 12,
          paddingTop: 10,
          paddingBottom: 10,
        }}
      >
        <Icon name={LOCATION_SYMBOLS[entry.kind]} size={20} color={theme.iconMuted} />
        <View layout={{ flex: 1, gap: 2 }}>
          <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <Text
              layout={{ flexShrink: 1 }}
              fontSize={16}
              fontWeight="bold"
              color={theme.foreground}
              numberOfLines={1}
            >
              {entry.label}
            </Text>
            {entry.here ? <Icon name="checkmark" size={14} color={theme.iconMuted} /> : null}
          </View>
          <Text
            fontSize={12}
            color={failed === null ? theme.muted : theme.danger}
            numberOfLines={0}
          >
            {failed === null
              ? [threadLocationStatusLabel(entry, m), note].filter(Boolean).join(" · ")
              : (note ?? "")}
          </Text>
        </View>
      </Pressable>
      {actions.map((action) => (
        <RowButton
          key={action.kind}
          label={
            failed === null
              ? threadLocationActionLabel(action.kind, "short", m)
              : m(msg("Try again"))
          }
          primary={action.kind === "catch-up"}
          disabled={props.disabled}
          onPress={() => props.onAction(action)}
        />
      ))}
    </View>
  );
}

function VersionRow(props: {
  readonly label: string;
  readonly selected: boolean;
  readonly onPress: () => void;
}) {
  const theme = useTheme();
  return (
    <Pressable
      onPress={props.onPress}
      layout={{
        flexDirection: "row",
        alignItems: "center",
        gap: 12,
        minHeight: 52,
        paddingLeft: 16,
        paddingRight: 16,
      }}
    >
      <Text layout={{ flex: 1 }} fontSize={15} fontWeight="medium" color={theme.foreground}>
        {props.label}
      </Text>
      {props.selected ? <Icon name="checkmark" size={16} color={theme.primaryText} /> : null}
    </Pressable>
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
  const theme = useTheme();
  const m = useMessages();
  const [picked, setPicked] = useState<"from" | "to" | "both">("both");
  const from = useAtomValue(
    environmentThreadDetails.threadAtom({ environmentId: action.from, threadId }),
  )?.projection;
  const to = useAtomValue(
    environmentThreadDetails.threadAtom({ environmentId: action.to, threadId }),
  )?.projection;
  const labels = { from: props.labelOf(action.from), to: props.labelOf(action.to) };
  const losesOn = picked === "from" ? labels.to : labels.from;
  const loses =
    from && to ? (picked === "from" ? messagesOnlyIn(to, from) : messagesOnlyIn(from, to)) : null;
  const count = loses?.messages.length ?? 0;
  return (
    <>
      <Text fontSize={14} lineHeight={20} color={theme.secondary} numberOfLines={0}>
        {m(
          msg(
            "This thread was carried on in two places. Keep one version on both machines, or keep both. A version that is replaced is backed up first, and stays under Earlier versions.",
          ),
        )}
      </Text>
      <GroupedSection title={m(msg("Version to keep"))}>
        <VersionRow
          label={m(msg`Keep the one on ${{ machine: labels.from }}`)}
          selected={picked === "from"}
          onPress={() => setPicked("from")}
        />
        <VersionRow
          label={m(msg`Keep the one on ${{ machine: labels.to }}`)}
          selected={picked === "to"}
          onPress={() => setPicked("to")}
        />
        <VersionRow
          label={m(msg("Keep both"))}
          selected={picked === "both"}
          onPress={() => setPicked("both")}
        />
      </GroupedSection>
      {picked === "both" ? (
        <Text fontSize={14} color={theme.muted} numberOfLines={0}>
          {m(
            msg`Adds the version on ${{ from: labels.from }} to ${{ to: labels.to }} as a new thread. Nothing is replaced.`,
          )}
        </Text>
      ) : (
        <View layout={{ gap: 4 }}>
          <Text fontSize={14} color={theme.danger} numberOfLines={0}>
            {loses === null
              ? m(msg("Reading both versions…"))
              : loses.complete
                ? m(msg`Messages replaced on ${{ machine: losesOn }}: ${{ count }}`)
                : m(msg`Messages replaced on ${{ machine: losesOn }}: ${{ count }} or more`)}
          </Text>
          {loses?.messages.slice(0, 3).map(({ id, by, text }) => (
            <Text key={id} fontSize={14} color={theme.muted} numberOfLines={1}>
              {by === "user" ? m(msg`You: ${{ text }}`) : m(msg`Agent: ${{ text }}`)}
            </Text>
          ))}
          {count > 3 ? (
            <Text fontSize={14} color={theme.muted}>
              {m(msg`and ${{ more: count - 3 }} more`)}
            </Text>
          ) : null}
        </View>
      )}
      <Button
        tone={picked === "both" ? "primary" : "danger"}
        fullWidth
        label={
          picked === "both"
            ? m(msg`Add to ${{ machine: labels.to }}`)
            : m(msg`Replace on ${{ machine: losesOn }}`)
        }
        onPress={() =>
          props.onChoose(
            // The copy that is kept is the one to read from.
            picked === "to" ? { ...action, from: action.to, to: action.from } : action,
            picked === "both" ? "copy" : "replace",
          )
        }
      />
      <Button fullWidth label={m(msg("Cancel"))} onPress={props.onCancel} />
    </>
  );
}

/** apps/mobile's ThreadHandoffSheet: every place a thread is on or could go, and what to do there. */
export function ThreadHandoffSheet() {
  const theme = useTheme();
  const m = useMessages();
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  const params = useRoute().params as DetailRoutes["ThreadHandoff"];
  const { environmentId, threadId } = params;
  const thread = useAtomValue(environmentThreadShells.threadShellAtom(params));
  const locations = useAtomValue(threadLocationsAtom(params));
  const [choice, setChoice] = useState<ThreadVersionChoice | null>(null);
  const [picked, setPicked] = useState<MoveAction | null>(null);
  const outboxWaiting = useAtomValue(threadOutboxAtom, (entries) =>
    entries.some((entry) => entry.environmentId === environmentId && entry.threadId === threadId),
  );
  const close = () => {
    dismissThreadLocationFailures(threadId);
    navigation.goBack();
  };
  const open = (target: EnvironmentId) =>
    navigation.replace("Thread", {
      environmentId: target,
      threadId,
      title: thread?.title ?? "",
      subtitle: "",
    });
  const disabled = outboxWaiting || locations === null || locations.blocked !== null;
  const project = useHandoffProject(
    { environmentId, threadId },
    picked?.to,
    picked !== null,
    disabled,
    picked?.projectChoices,
  );

  const run = async (action: ThreadLocationAction, chosen?: "replace" | "copy") => {
    impactHaptic();
    setPicked(null);
    setChoice(null);
    const notice = await runThreadLocation(params, action, m, chosen);
    // The list says how it went while it is open.
    if (!navigation.isFocused()) {
      if (notice?.type === "error") alert(notice.title, notice.detail ?? "");
    } else if (notice === null) {
      if (action.kind === "move") close();
    } else if (notice.type === "success" && action.kind === "bring-back") {
      if (action.to === environmentId) close();
      else open(action.to);
    }
  };
  const act = async (entry: ThreadLocationEntry, action: ThreadLocationAction) => {
    if (action.kind === "choose") return setChoice(action);
    if (action.kind === "move" && action.needsProject) return setPicked(action);
    const warning = threadLocationMoveWarning(action, m);
    if (
      warning === null ||
      (await confirmAlert({
        title: m(msg`Move to ${{ machine: entry.label }}?`),
        message: warning,
        confirmTitle: m(msg("Move")),
      }))
    ) {
      await run(action);
    }
  };
  const all = locations === null ? [] : [...locations.on, ...locations.off];
  const catchUps = disabled ? [] : threadLocationCatchUps(locations);
  const footnote = locations === null ? null : threadLocationsFootnote(locations, m);
  const row = (entry: ThreadLocationEntry) => (
    <LocationRow
      key={entry.key}
      entry={entry}
      disabled={disabled}
      onAction={(action) => void act(entry, action)}
      onOpen={entry.holds && !entry.here ? () => open(EnvironmentId.make(entry.key)) : null}
    />
  );

  return (
    <ScrollPage
      gap={16}
      paddingTop={16}
      paddingBottom={24}
      paddingHorizontal={20}
      background={theme.sheet}
    >
      {outboxWaiting ? (
        <Text fontSize={14} color={theme.danger} numberOfLines={0}>
          {m(msg("A message is still waiting to send from this device. Send or discard it first."))}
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
              label={m(msg("Catch up all"))}
              fullWidth
              onPress={() => {
                for (const action of catchUps) void run(action);
              }}
            />
          ) : null}
          <GroupedSection>{locations.on.map(row)}</GroupedSection>
          {locations.off.length > 0 ? (
            <GroupedSection>{locations.off.map(row)}</GroupedSection>
          ) : null}
          {footnote === null ? null : (
            <Text fontSize={14} color={theme.muted} numberOfLines={0}>
              {footnote}
            </Text>
          )}
          {project.picker}
          {picked !== null && (project.clone || project.projectId) ? (
            <Button
              label={project.clone ? m(msg("Add project and move")) : m(msg("Move"))}
              tone="primary"
              fullWidth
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
    </ScrollPage>
  );
}
