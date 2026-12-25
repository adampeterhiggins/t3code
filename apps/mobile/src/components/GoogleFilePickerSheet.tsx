import { LegendList } from "@legendapp/list/react-native";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { GoogleFileSummary, GoogleSearchFilesInput } from "@t3tools/contracts/google";
import { useAtomValue } from "@effect/atom-react";
import { googleFileContextRecord } from "@t3tools/client-runtime/state/google";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { formatComposerContextReference } from "@t3tools/shared/composerContextReferences";
import * as Cause from "effect/Cause";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg, T, useGT, useMessages } from "gt-react-native";
import { useState, type ReactNode } from "react";
import { ActivityIndicator, Alert, Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import type { MessageResolver } from "../i18n/messages";
import { formatCompactRelativeTime } from "@t3tools/client-runtime/relative-time";
import { useEnvironmentServerConfig } from "../state/entities";
import { googleEnvironment } from "../state/google";
import { useDebouncedValue } from "../state/queries";
import { useEnvironmentQuery } from "../state/query";
import { useAtomCommand } from "../state/use-atom-command";
import {
  captureComposerDraftInsertion,
  insertComposerDraftContext,
  type ComposerDraftInsertion,
} from "../state/use-composer-drafts";
import { AppText as Text, AppTextInput } from "./ui/AppText";
import { PickerSheet } from "./PickerSheet";

const GOOGLE_SOURCE_NAMES = { gmail: "Gmail", drive: "Drive", calendar: "Calendar" } as const;

/** Google allows search request quotas, so typing settles longer before it queries. */
const SEARCH_DEBOUNCE_MS = 400;

/** Google's failures carry a reason; a rate limit deserves a clearer hint than its detail. */
function googleErrorMessage(error: unknown, fallback: string, resolve: MessageResolver): string {
  if (typeof error === "object" && error !== null && "reason" in error) {
    if (error.reason === "rate-limited") return resolve(msg("Google is busy. Try again shortly."));
    if (error.reason === "not-connected" || error.reason === "revoked") {
      return resolve(
        msg("Google is not connected. Connect it from Settings > Integrations on desktop or web."),
      );
    }
    if (error.reason === "not-found")
      return resolve(msg("Check that the connected Google account can open this document."));
  }
  return error instanceof Error && error.message.trim() ? error.message : fallback;
}

/** Attach inserts the page into a composer draft; link links it to the thread's tab group. */
export type GoogleFilePickerTarget =
  | { readonly mode?: "attach"; readonly environmentId: EnvironmentId; readonly draftKey: string }
  | { readonly mode: "link"; readonly environmentId: EnvironmentId; readonly threadId: ThreadId };

type OpenedGoogleFilePicker =
  | {
      readonly mode: "attach";
      readonly environmentId: EnvironmentId;
      readonly draftKey: string;
      readonly insertion: ComposerDraftInsertion;
    }
  | { readonly mode: "link"; readonly environmentId: EnvironmentId; readonly threadId: ThreadId };

/**
 * A Google file, event or email picker. The owner renders `sheet` somewhere that outlives composer focus:
 * opening the sheet blurs the editor, which can unmount a focus-dependent toolbar.
 */
export function useGoogleFilePicker(target: GoogleFilePickerTarget | null): {
  readonly open: (() => void) | undefined;
  readonly sheet: ReactNode;
} {
  const [opened, setOpened] = useState<OpenedGoogleFilePicker | null>(null);
  const serverConfig = useEnvironmentServerConfig(target?.environmentId ?? null);
  const enabled = serverConfig?.settings.enableGoogleIntegration === true;
  const openedServerConfig = useEnvironmentServerConfig(opened?.environmentId ?? null);
  return {
    open:
      target && enabled
        ? () =>
            setOpened(
              target.mode === "link"
                ? target
                : {
                    ...target,
                    mode: "attach",
                    insertion: captureComposerDraftInsertion(target.draftKey),
                  },
            )
        : undefined,
    sheet:
      opened && openedServerConfig?.settings.enableGoogleIntegration ? (
        <GoogleFilePickerSheet {...opened} onClose={() => setOpened(null)} />
      ) : null,
  };
}

/**
 * Attaches a Google file, event or email at the caret the composer had when the sheet opened, or links it to the
 * thread's tab group. Mobile has no Google settings, so an unconnected environment points at
 * desktop or web.
 */
function GoogleFilePickerSheet(props: OpenedGoogleFilePicker & { readonly onClose: () => void }) {
  const gt = useGT();
  const connection = useEnvironmentQuery(
    googleEnvironment.connection({ environmentId: props.environmentId, input: {} }),
  );
  const phase = connection.data?.phase;
  return (
    <PickerSheet
      title={
        props.mode === "link"
          ? gt`Link Google file, event or email`
          : gt`Google file, event or email`
      }
      onClose={props.onClose}
    >
      {phase === "connected" ? (
        <GoogleFileSearch {...props} />
      ) : (
        <View className="flex-1 items-center justify-center p-6">
          {phase === undefined && !connection.error ? (
            <ActivityIndicator />
          ) : (
            <Text className="text-center text-foreground-muted">
              {connection.error ??
                gt`Google is not connected on this environment. Connect it from Settings > Integrations on desktop or web.`}
            </Text>
          )}
        </View>
      )}
    </PickerSheet>
  );
}

function GoogleFileSearch(props: OpenedGoogleFilePicker & { readonly onClose: () => void }) {
  const resolve = useMessages();
  const gt = useGT();
  const [query, setQuery] = useState("");
  const [source, setSource] = useState<NonNullable<GoogleSearchFilesInput["source"]>>("all");
  const trimmed = query.trim();
  const settled = useDebouncedValue(trimmed, SEARCH_DEBOUNCE_MS);
  const getFile = useAtomCommand(googleEnvironment.getFile, {
    label: "google page fetch",
    reportFailure: false,
  });
  const linkThread = useAtomCommand(googleEnvironment.linkThread, {
    label: "google thread link",
    reportFailure: false,
  });
  const [attaching, setAttaching] = useState<string | null>(null);

  const link = async (threadId: ThreadId, page: GoogleFileSummary) => {
    const result = await linkThread({
      environmentId: props.environmentId,
      input: { threadId, fileId: page.url },
    });
    if (result._tag === "Failure") {
      Alert.alert(
        resolve(msg("Could not link Google file, event or email")),
        googleErrorMessage(squashAtomCommandFailure(result), resolve(msg("Try again.")), resolve),
      );
      return;
    }
    props.onClose();
  };

  const attachSelected = async (page: GoogleFileSummary) => {
    if (props.mode === "link") {
      await link(props.threadId, page);
      return;
    }
    const fetched = await getFile({
      environmentId: props.environmentId,
      input: { id: page.url },
    });
    if (fetched._tag === "Failure") {
      Alert.alert(
        resolve(msg("Could not attach Google file, event or email")),
        googleErrorMessage(squashAtomCommandFailure(fetched), resolve(msg("Try again.")), resolve),
      );
      return;
    }
    const record = googleFileContextRecord(fetched.value);
    if (
      !insertComposerDraftContext(
        props.draftKey,
        {
          text: formatComposerContextReference(record),
          context: { version: 1, records: [record] },
        },
        props.insertion,
      )
    ) {
      Alert.alert(
        resolve(msg("Too many context items")),
        resolve(msg("Remove some context from the draft and try again.")),
      );
      return;
    }
    props.onClose();
  };

  const attach = async (page: GoogleFileSummary) => {
    if (attaching) return;
    setAttaching(page.url);
    await attachSelected(page).finally(() => setAttaching(null));
  };

  return (
    <View className="flex-1">
      <View className="flex-row gap-2 px-4 pb-3">
        {(["all", "drive", "calendar", "gmail"] as const).map((value) => (
          <Pressable
            key={value}
            accessibilityRole="tab"
            accessibilityState={{ selected: source === value }}
            onPress={() => setSource(value)}
            className="rounded-md bg-surface px-3 py-2"
          >
            <Text className={source === value ? "text-foreground" : "text-foreground-muted"}>
              {value === "all"
                ? gt({ context: "all Google sources" })`All`
                : GOOGLE_SOURCE_NAMES[value]}
            </Text>
          </Pressable>
        ))}
      </View>
      <View className="px-4 pb-3">
        <AppTextInput
          accessibilityLabel={gt`Search Google sources`}
          autoFocus
          autoCapitalize="none"
          autoCorrect={false}
          clearButtonMode="while-editing"
          placeholder={
            source === "gmail" ? gt`Search Gmail (from:, subject:, is:unread)` : gt`Search Google`
          }
          returnKeyType="search"
          value={query}
          onChangeText={setQuery}
        />
      </View>
      {settled || source === "gmail" ? (
        <GoogleFileResults
          environmentId={props.environmentId}
          query={settled}
          source={source}
          pendingInput={settled !== trimmed}
          attaching={attaching}
          onPick={(page) => void attach(page)}
        />
      ) : (
        <View className="items-center p-6">
          {trimmed ? (
            <ActivityIndicator />
          ) : (
            <Text className="text-center text-foreground-muted">
              <T>Search files, events and emails or paste a Google link.</T>
            </Text>
          )}
        </View>
      )}
    </View>
  );
}

/** Mounted only for a settled, non-empty query, so an empty box never spends a search. */
function GoogleFileResults(props: {
  readonly environmentId: EnvironmentId;
  readonly query: string;
  readonly source: GoogleSearchFilesInput["source"];
  readonly pendingInput: boolean;
  readonly attaching: string | null;
  readonly onPick: (page: GoogleFileSummary) => void;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const insets = useSafeAreaInsets();
  const result = useAtomValue(
    googleEnvironment.files({
      environmentId: props.environmentId,
      input: { query: props.query, source: props.source },
    }),
  );
  const files = Option.getOrNull(AsyncResult.value(result))?.files ?? [];
  const pending = props.pendingInput || result.waiting;
  const error =
    result._tag === "Failure"
      ? googleErrorMessage(
          Cause.squash(result.cause),
          resolve(msg("Could not search Google.")),
          resolve,
        )
      : null;
  return (
    // oxlint-disable-next-line t3code/require-registered-list-scroll -- PickerSheet is a Modal with an inline header; there is no navigation header to register with.
    <LegendList
      data={files}
      keyExtractor={(page) => page.url}
      extraData={{ attaching: props.attaching, onPick: props.onPick }}
      estimatedItemSize={64}
      recycleItems
      className="flex-1"
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 16) }}
      ListEmptyComponent={
        <View className="items-center p-6">
          {pending ? (
            <ActivityIndicator />
          ) : (
            <Text
              selectable={error !== null}
              className={
                error ? "text-center text-danger-foreground" : "text-center text-foreground-muted"
              }
            >
              {error ?? gt`No matching files.`}
            </Text>
          )}
        </View>
      }
      renderItem={({ item }) => (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={item.title}
          disabled={props.attaching !== null}
          onPress={() => props.onPick(item)}
          className="flex-row items-center gap-3 px-4 py-3 active:bg-subtle disabled:opacity-60"
        >
          <View className="min-w-0 flex-1 gap-0.5">
            <Text className="text-sm text-foreground-muted" numberOfLines={1}>
              <Text className="text-sm font-t3-semibold text-foreground">{item.title}</Text>
              {` · ${formatCompactRelativeTime(item.updatedAt, resolve)}`}
            </Text>
            <Text className="text-base text-foreground" numberOfLines={2}>
              {item.url}
            </Text>
          </View>
          {props.attaching === item.url ? <ActivityIndicator /> : null}
        </Pressable>
      )}
    />
  );
}
