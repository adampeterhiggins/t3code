import { useGT, useMessages, part, plural as gtPlural } from "gt-react-native";
import { Pressable, ScrollView } from "react-native";
import { SymbolView } from "../../components/ui/AppSymbol";
import { Chip } from "../../components/ui/Chip";
import { ListFilterMenu } from "../layout/workspace/ListFilterMenu";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import { isDefaultThreadListPages, threadListPageLabel } from "../threads/threadList";
import { filterChoiceTitle } from "./home-list-filter-menu";
import type { HomeHeaderProps } from "./ThreadListFilters.types";

export function ThreadListFilters(
  props: Pick<
    HomeHeaderProps,
    | "environments"
    | "projects"
    | "selectedEnvironmentId"
    | "selectedProjectKey"
    | "onEnvironmentChange"
    | "onProjectChange"
    | "pages"
    | "availablePages"
    | "onTogglePage"
    | "pageCounts"
    | "groups"
    | "onCreateGroup"
    | "organisations"
    | "organisationKeys"
    | "onToggleOrganisation"
    | "onClearOrganisations"
  > & {
    /** List padding the scroller bleeds through so pills start where row content does. */
    readonly gutter: number;
    readonly selectionActive?: boolean;
    readonly onToggleSelectionMode?: () => void;
  },
) {
  const gt = useGT();
  const m = useMessages();
  const { themeAppearance } = useAppearancePreferences();
  const selectedEnvironment = props.environments.find(
    (environment) => environment.environmentId === props.selectedEnvironmentId,
  );
  const selectedProject = props.projects.find(
    (project) => project.key === props.selectedProjectKey,
  );
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      style={{ marginHorizontal: -props.gutter, overflow: "visible" }}
      contentContainerStyle={{ paddingHorizontal: 20, paddingTop: 2, paddingBottom: 10, gap: 8 }}
    >
      <ListFilterMenu
        label={selectedEnvironment?.label ?? gt`All environments`}
        selectionIcon={selectedEnvironment?.icon}
        accessibilityLabel={gt`Filter threads by environment`}
        active={selectedEnvironment !== undefined}
        actions={[
          {
            id: "all",
            title: gt`All environments`,
            state: props.selectedEnvironmentId === null ? "on" : "off",
          },
          ...props.environments.map((environment) => ({
            id: JSON.stringify(environment.environmentId),
            title: filterChoiceTitle(environment.label, environment.count),
            image: environment.icon,
            state:
              environment.environmentId === props.selectedEnvironmentId
                ? ("on" as const)
                : ("off" as const),
          })),
        ]}
        onSelect={(id) => {
          if (id === "all") props.onEnvironmentChange(null);
          else {
            const environment = props.environments.find(
              (candidate) => JSON.stringify(candidate.environmentId) === id,
            );
            if (environment) props.onEnvironmentChange(environment.environmentId);
          }
        }}
      />
      <ListFilterMenu
        label={selectedProject?.label ?? gt`All projects`}
        accessibilityLabel={gt`Filter threads by project`}
        active={selectedProject !== undefined}
        actions={[
          {
            id: "all",
            title: gt`All projects`,
            state: props.selectedProjectKey === null ? "on" : "off",
          },
          ...props.projects.map((project) => ({
            id: JSON.stringify(project.key),
            title: filterChoiceTitle(project.label, project.count),
            ...(project.offline ? { subtitle: gt({ context: "connection status" })`Offline` } : {}),
            state: project.key === props.selectedProjectKey ? ("on" as const) : ("off" as const),
          })),
        ]}
        onSelect={(id) => {
          if (id === "all") props.onProjectChange(null);
          else {
            const project = props.projects.find(
              (candidate) => JSON.stringify(candidate.key) === id,
            );
            if (project) props.onProjectChange(project.key);
          }
        }}
      />
      {props.organisations.length > 0 ? (
        <ListFilterMenu
          label={
            props.organisationKeys.length === 0
              ? gt`All organisations`
              : props.organisationKeys.length === 1
                ? (props.organisations.find(
                    (organisation) => organisation.key === props.organisationKeys[0],
                  )?.label ??
                  gt`${gtPlural({ count: 1 }, { one: part`${{ count: 1 }} organisation`, other: part`${{ count: 1 }} organisations` })}`)
                : gt`${gtPlural({ count: props.organisationKeys.length }, { one: part`${{ count: props.organisationKeys.length }} organisation`, other: part`${{ count: props.organisationKeys.length }} organisations` })}`
          }
          accessibilityLabel={gt`Filter threads by organisation`}
          active={props.organisationKeys.length > 0}
          actions={[
            {
              id: "all",
              title: gt`All organisations`,
              state: props.organisationKeys.length === 0 ? "on" : "off",
            },
            ...props.organisations.map((organisation) => ({
              id: JSON.stringify(organisation.key),
              title: filterChoiceTitle(organisation.label, organisation.count),
              state: props.organisationKeys.includes(organisation.key)
                ? ("on" as const)
                : ("off" as const),
            })),
          ]}
          onSelect={(id) => {
            if (id === "all") props.onClearOrganisations();
            else {
              const organisation = props.organisations.find(
                (candidate) => JSON.stringify(candidate.key) === id,
              );
              if (organisation) props.onToggleOrganisation(organisation.key);
            }
          }}
        />
      ) : null}
      <ListFilterMenu
        label={gt({ context: "filter menu for which thread pages are listed" })`Show`}
        accessibilityLabel={gt`Choose which thread pages to show`}
        active={!isDefaultThreadListPages(props.pages)}
        actions={[
          ...props.availablePages.map((page) => ({
            id: JSON.stringify(page),
            title: filterChoiceTitle(
              threadListPageLabel(page, props.groups, m),
              props.pageCounts?.get(page),
            ),
            state: props.pages.includes(page) ? ("on" as const) : ("off" as const),
          })),
          ...(props.onCreateGroup ? [{ id: "new-group", title: gt`New group…` }] : []),
        ]}
        onSelect={(id) => {
          if (id === "new-group") props.onCreateGroup?.();
          else {
            const page = props.availablePages.find((candidate) => JSON.stringify(candidate) === id);
            if (page) props.onTogglePage(page);
          }
        }}
      />
      {props.selectedEnvironmentId !== null || props.selectedProjectKey !== null ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`Reset thread filters`}
          className="h-8 w-8 items-center justify-center"
          onPress={() => {
            props.onEnvironmentChange(null);
            props.onProjectChange(null);
          }}
        >
          <SymbolView name="xmark.circle.fill" size={18} tintColorClassName="accent-icon-muted" />
        </Pressable>
      ) : null}
      {props.onToggleSelectionMode ? (
        <Chip
          label={gt({ context: "verb, enters multi-select mode for threads" })`Select`}
          accessibilityLabel={props.selectionActive ? gt`Cancel selection` : gt`Select threads`}
          icon="checkmark.circle"
          selected={props.selectionActive}
          glass
          colorScheme={themeAppearance}
          onPress={props.onToggleSelectionMode}
        />
      ) : null}
    </ScrollView>
  );
}
