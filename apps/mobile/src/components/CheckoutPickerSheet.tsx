import { LegendList } from "@legendapp/list/react-native";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { formatComposerContextReference } from "@t3tools/shared/composerContextReferences";
import {
  checkoutAccessForDriver,
  checkoutCandidates,
  checkoutContextRecord,
  checkoutDisplayName,
  checkoutPathKey,
  looksLikeCheckoutPath,
  rankCheckoutCandidates,
} from "@t3tools/shared/checkouts";
import { useMessages, msg, useGT, part, plural as gtPlural } from "gt-react-native";
import { useState, type ReactNode } from "react";
import { Alert, Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useEnvironmentServerConfig, useProjects, useThreadShells } from "../state/entities";
import { useDebouncedValue } from "../state/queries";
import { useEnvironmentQuery } from "../state/query";
import { sourceControlEnvironment } from "../state/sourceControl";
import {
  captureComposerDraftInsertion,
  insertComposerDraftContext,
  type ComposerDraftInsertion,
} from "../state/use-composer-drafts";
import { AppText as Text, AppTextInput } from "./ui/AppText";
import { PickerSheet } from "./PickerSheet";

export interface CheckoutPickerTarget {
  readonly environmentId: EnvironmentId;
  readonly draftKey: string;
  readonly driver: string | null;
}

type OpenedCheckoutPicker = CheckoutPickerTarget & {
  readonly insertion: ComposerDraftInsertion;
};

/** Picks a local checkout to reference in the draft. The owner renders `sheet`. */
export function useCheckoutPicker(target: CheckoutPickerTarget | null): {
  readonly open: () => void;
  readonly sheet: ReactNode;
} {
  const [opened, setOpened] = useState<OpenedCheckoutPicker | null>(null);
  return {
    open: () => {
      if (target)
        setOpened({ ...target, insertion: captureComposerDraftInsertion(target.draftKey) });
    },
    sheet: opened ? <CheckoutPickerSheet {...opened} onClose={() => setOpened(null)} /> : null,
  };
}

function CheckoutPickerSheet(props: OpenedCheckoutPicker & { readonly onClose: () => void }) {
  const resolve = useMessages();
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const projects = useProjects();
  const threads = useThreadShells();
  const config = useEnvironmentServerConfig(props.environmentId);
  const [query, setQuery] = useState("");
  const candidates = checkoutCandidates({
    currentEnvironmentId: props.environmentId,
    projects,
    worktrees: threads.map((thread) => ({
      environmentId: thread.environmentId,
      worktreePath: thread.worktreePath,
    })),
    environmentLabel: (id) =>
      id === props.environmentId
        ? (config?.environment.label ?? gt`This environment`)
        : gt`Another environment`,
  }).filter((candidate) => candidate.selectable);
  const ranked = rankCheckoutCandidates(
    candidates,
    looksLikeCheckoutPath(query) ? "" : query,
    new Map(),
  );
  const pasted = looksLikeCheckoutPath(query) ? checkoutPathKey(query.trim()) : null;
  const paths = ranked.slice(0, 20).map((candidate) => candidate.path);
  if (pasted !== null && !paths.includes(pasted)) paths.unshift(pasted);
  const settled = useDebouncedValue(paths.join("\n"), 200);
  const inspection = useEnvironmentQuery(
    settled.length === 0
      ? null
      : sourceControlEnvironment.checkouts({
          environmentId: props.environmentId,
          input: { paths: settled.split("\n") },
        }),
  );
  const listed = ranked.slice(0, 20);
  const rows =
    pasted === null || listed.some((candidate) => checkoutPathKey(candidate.path) === pasted)
      ? listed
      : [
          {
            environmentId: props.environmentId,
            environmentLabel: "",
            selectable: true,
            path: pasted,
            name: checkoutDisplayName(pasted),
            kind: "project" as const,
          },
          ...listed,
        ];

  const attach = (path: string, name: string) => {
    const entry = inspection.data?.entries.find(
      (candidate) => checkoutPathKey(candidate.path) === checkoutPathKey(path),
    );
    const record = checkoutContextRecord({
      path: entry?.path ?? path,
      name,
      branch: entry?.branch ?? null,
      headSha: entry?.headSha ?? null,
      changedFiles: entry?.changedFiles ?? 0,
      ahead: entry?.ahead ?? 0,
      access: checkoutAccessForDriver(props.driver),
      environmentId: props.environmentId,
    });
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

  return (
    <PickerSheet title={gt`Attach checkout`} onClose={props.onClose}>
      <View className="px-4 pb-3">
        <AppTextInput
          accessibilityLabel={gt`Search checkouts`}
          autoFocus
          autoCapitalize="none"
          autoCorrect={false}
          clearButtonMode="while-editing"
          placeholder={gt`Search by name or paste a path`}
          value={query}
          onChangeText={setQuery}
        />
      </View>
      {/* oxlint-disable-next-line t3code/require-registered-list-scroll -- PickerSheet is a Modal with an inline header; there is no navigation header to register with. */}
      <LegendList
        data={rows}
        keyExtractor={(row) => row.path}
        extraData={inspection.data}
        estimatedItemSize={64}
        recycleItems
        className="flex-1"
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 16) }}
        ListEmptyComponent={
          <View className="items-center p-6">
            <Text className="text-center text-foreground-muted">
              {pasted
                ? gt`Press return to use that path.`
                : gt`No local checkouts yet. Paste a path to use a folder.`}
            </Text>
          </View>
        }
        renderItem={({ item }) => {
          const entry = inspection.data?.entries.find(
            (candidate) => checkoutPathKey(candidate.path) === checkoutPathKey(item.path),
          );
          const status =
            entry === undefined
              ? item.path
              : gt`${{ branch: entry.branch ?? gt({ context: "git HEAD with no branch" })`detached` }} · ${gtPlural({ count: entry.changedFiles }, { "=0": "clean", other: part`${{ count: entry.changedFiles }} changed` })}`;
          return (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={gt`Attach ${{ name: item.name }}`}
              onPress={() => attach(item.path, item.name)}
              className="gap-0.5 px-4 py-3 active:bg-subtle"
            >
              <Text className="text-base text-foreground" numberOfLines={1}>
                {item.name}
              </Text>
              <Text className="text-sm text-foreground-muted" numberOfLines={1}>
                {status}
              </Text>
            </Pressable>
          );
        }}
      />
    </PickerSheet>
  );
}
