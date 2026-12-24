import { useAtomValue } from "@effect/atom-react";
import { linearLinkForThread } from "@t3tools/client-runtime/state/linear";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { LinearThreadLink } from "@t3tools/contracts/linear";
import { useGT } from "gt-react-native";
import { Alert, Pressable, Text, View } from "react-native";

import { Menu } from "../../components/ui/Menu";
import { tryOpenExternalUrl } from "../../lib/openExternalUrl";
import { linearEnvironment } from "../../state/linear";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { ThreadLinkWatchingMark, useThreadLinkWatch } from "./useThreadLinkWatch";

const OPEN_ACTION = "linear:open";
const CHANGE_ACTION = "linear:change";
const UNLINK_ACTION = "linear:unlink";

/**
 * The thread's linked Linear issue, and whether one can be linked: Linear is connected and the
 * server answered with its links (older servers have none).
 */
export function useThreadLinearLink(environmentId: EnvironmentId, threadId: ThreadId) {
  const connection = useEnvironmentQuery(
    linearEnvironment.connection({ environmentId, input: {} }),
  ).data;
  const links = useEnvironmentQuery(
    linearEnvironment.threadLinks({ environmentId, input: {} }),
  ).data;
  const canEdit = useAtomValue(linearEnvironment.linkThread.permissionAtom(environmentId));
  const canChange = canEdit && links != null && connection?.phase === "connected";
  const link = linearLinkForThread(links, threadId);
  return {
    link,
    canChange,
    canLink: link === null && canChange,
  };
}

/**
 * The linked issue's identifier and live status. Status is read from Linear when the chip mounts
 * and cached for a minute; the link's stored identifier and title stand in when it is unavailable.
 */
export function ThreadLinearLinkChip(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly link: LinearThreadLink;
  readonly onChange?: () => void;
}) {
  const { environmentId, threadId, link } = props;
  const gt = useGT();
  const summary = useEnvironmentQuery(
    linearEnvironment.issueSummary({ environmentId, input: { id: link.issueId } }),
  ).data;
  const unlinkThread = useAtomCommand(linearEnvironment.unlinkThread, {
    label: "linear thread unlink",
    reportFailure: false,
  });
  const canEdit = useAtomValue(linearEnvironment.unlinkThread.permissionAtom(environmentId));
  const identifier = summary?.identifier ?? link.identifier;
  const title = summary?.title ?? link.title;
  const url = summary?.url ?? link.url;

  const unlink = async () => {
    const result = await unlinkThread({ environmentId, input: { threadId } });
    if (result._tag === "Failure") {
      const error = squashAtomCommandFailure(result);
      Alert.alert(
        gt`Could not unlink issue`,
        error instanceof Error && error.message.trim() ? error.message : gt`Try again.`,
      );
    }
  };
  const watch = useThreadLinkWatch({ environmentId, threadId, kind: "linear", url: link.url });
  const onMenuAction = (id: string) => {
    if (watch.handleMenuAction(id)) return;
    if (id === OPEN_ACTION) {
      void tryOpenExternalUrl(url, "linear").then((opened) => {
        if (!opened) Alert.alert(gt`Could not open Linear`, gt`Try again later.`);
      });
    } else if (id === CHANGE_ACTION) props.onChange?.();
    else if (id === UNLINK_ACTION) void unlink();
  };

  return (
    <Menu
      accessible
      accessibilityRole="button"
      accessibilityLabel={gt`Linked Linear issue ${{ identifier }}: ${{ title }}`}
      title={`${identifier} ${title}`}
      actions={[
        { id: OPEN_ACTION, title: gt`Open in Linear`, image: "arrow.up.right.square" },
        ...watch.menuActions,
        ...(canEdit && props.onChange
          ? [{ id: CHANGE_ACTION, title: gt`Change issue…`, image: "pencil" }]
          : []),
        ...(canEdit
          ? [
              {
                id: UNLINK_ACTION,
                title: gt`Unlink issue`,
                image: "link",
                attributes: { destructive: true },
              },
            ]
          : []),
      ]}
      onPressAction={({ nativeEvent }) => onMenuAction(nativeEvent.event)}
    >
      <Pressable
        accessibilityLabel={gt`Linked Linear issue ${{ identifier }}: ${{ title }}`}
        accessibilityRole="button"
        className="shrink-0 flex-row items-center gap-1.5 rounded-full bg-subtle px-3 py-1.5 active:opacity-70"
      >
        <Text className="text-sm font-medium tabular-nums text-foreground">{identifier}</Text>
        {summary ? (
          <>
            <View className="size-2 rounded-full" style={{ backgroundColor: summary.stateColor }} />
            <Text numberOfLines={1} className="max-w-28 text-sm text-muted-foreground">
              {summary.stateName}
            </Text>
          </>
        ) : null}
        {watch.watching ? <ThreadLinkWatchingMark /> : null}
      </Pressable>
    </Menu>
  );
}
