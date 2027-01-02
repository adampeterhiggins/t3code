import { orderPinnedEnvironmentsFirst } from "@t3tools/client-runtime/state/presentation";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { EnvironmentMachineKind } from "@t3tools/contracts/environment";
import * as Arr from "effect/Array";
import * as Order from "effect/Order";

import type { ThreadGroups } from "@t3tools/contracts/settings";
import { mSource, msg } from "gt-react-native";

import { threadListPageLabel, type ThreadListPage } from "../threads/threadList";
import type { ThreadListOrganisation } from "./thread-list-organisations";
import { ENVIRONMENT_MACHINE_SYMBOLS } from "../../components/environmentMachineIcons";
import type { AppBarMenuItem } from "../../components/ui/AppBar.types";
import type { MessageResolver } from "../../i18n/messages";
import type { WorkspaceEnvironment } from "../../state/workspaceModel";

export interface HomeListFilterMenuEnvironment {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  /** Threads picking it would show under the other filters; see buildThreadListFilterFacets. */
  readonly count?: number;
  readonly icon?: (typeof ENVIRONMENT_MACHINE_SYMBOLS)[EnvironmentMachineKind];
}

export function homeListFilterEnvironments(
  environments: ReadonlyArray<WorkspaceEnvironment>,
  machineByEnvironmentId: ReadonlyMap<EnvironmentId, EnvironmentMachineKind> = new Map(),
) {
  return orderPinnedEnvironmentsFirst(
    Arr.sort(
      environments
        .filter((environment) => environment.isEnabled)
        .map((environment) => ({
          environmentId: environment.environmentId,
          label: environment.environmentLabel,
          icon: ENVIRONMENT_MACHINE_SYMBOLS[
            machineByEnvironmentId.get(environment.environmentId) ?? "server"
          ],
          connectionState: environment.connectionState,
          isPinned: environment.isPinned,
        })),
      Order.mapInput(Order.String, (environment: { readonly label: string }) => environment.label),
    ),
    (environment) => environment.isPinned,
  );
}

export interface HomeListFilterMenuProject {
  readonly key: string;
  readonly label: string;
  readonly offline?: boolean | undefined;
  readonly count?: number;
}

/** A filter choice's menu title, with how many threads picking it would show. Native menus
    have no trailing column on every platform, so the count follows the label. */
export function filterChoiceTitle(label: string, count: number | undefined): string {
  return count === undefined ? label : `${label} (${count})`;
}

export function buildHomeListFilterMenuItems(
  props: {
    readonly environments: ReadonlyArray<HomeListFilterMenuEnvironment>;
    readonly projects: ReadonlyArray<HomeListFilterMenuProject>;
    readonly selectedEnvironmentId: EnvironmentId | null;
    readonly selectedProjectKey: string | null;
    readonly onEnvironmentChange: (environmentId: EnvironmentId | null) => void;
    readonly onProjectChange: (projectKey: string | null) => void;
    readonly pages: ReadonlyArray<ThreadListPage>;
    /** Pages offered in the Show submenu, from availableThreadListPages. */
    readonly availablePages: ReadonlyArray<ThreadListPage>;
    readonly onTogglePage: (page: ThreadListPage) => void;
    /** Threads each page would show under the other filters. */
    readonly pageCounts?: ReadonlyMap<ThreadListPage, number>;
    /** Registered groups, for the emoji prefix on group pages. */
    readonly groups?: ThreadGroups;
    /** Adds "New group…" to Show; omitted when no environment supports groups. */
    readonly onCreateGroup?: () => void;
    /** Repository owners of the checkouts; multi-select, none picked means all. */
    readonly organisations: ReadonlyArray<ThreadListOrganisation>;
    readonly organisationKeys: ReadonlyArray<string>;
    readonly onToggleOrganisation: (key: string) => void;
    readonly onClearOrganisations: () => void;
    readonly onSelectThreads?: () => void;
  },
  resolve: MessageResolver = mSource,
): AppBarMenuItem[] {
  const items: AppBarMenuItem[] = [];

  if (props.onSelectThreads) {
    items.push({
      id: "select-threads",
      title: resolve(msg("Select threads")),
      icon: "checkmark.circle",
      onPress: props.onSelectThreads,
    });
  }

  items.push({
    id: "environment",
    title: resolve(msg({ context: "filter menu heading" })`Environment`),
    items: [
      {
        id: "all-environments",
        title: resolve(msg("All environments")),
        subtitle: resolve(msg("Show threads from every environment")),
        selected: props.selectedEnvironmentId === null,
        onPress: () => props.onEnvironmentChange(null),
      },
      ...props.environments.map((environment) => ({
        id: `environment:${environment.environmentId}`,
        title: filterChoiceTitle(environment.label, environment.count),
        ...(environment.icon ? { icon: environment.icon } : {}),
        selected: props.selectedEnvironmentId === environment.environmentId,
        onPress: () => props.onEnvironmentChange(environment.environmentId),
      })),
    ],
  });

  if (props.organisations.length > 0) {
    items.push({
      id: "organisations",
      title: resolve(msg({ context: "filter menu heading" })`Organisations`),
      items: [
        {
          id: "organisation:all",
          title: resolve(msg("All organisations")),
          subtitle: resolve(msg("Show threads from every organisation")),
          selected: props.organisationKeys.length === 0,
          onPress: props.onClearOrganisations,
        },
        ...props.organisations.map((organisation) => ({
          id: `organisation:${organisation.key}`,
          title: filterChoiceTitle(organisation.label, organisation.count),
          selected: props.organisationKeys.includes(organisation.key),
          onPress: () => props.onToggleOrganisation(organisation.key),
        })),
      ],
    });
  }

  if (props.projects.length > 0) {
    items.push({
      id: "project",
      title: resolve(msg({ context: "filter menu heading" })`Project`),
      items: [
        {
          id: "project:all",
          title: resolve(msg("All projects")),
          selected: props.selectedProjectKey === null,
          onPress: () => props.onProjectChange(null),
        },
        ...props.projects.map((project) => ({
          id: `project:${project.key}`,
          title: filterChoiceTitle(project.label, project.count),
          ...(project.offline
            ? { subtitle: resolve(msg({ context: "connection status" })`Offline`) }
            : {}),
          selected: props.selectedProjectKey === project.key,
          onPress: () => props.onProjectChange(project.key),
        })),
      ],
    });
  }

  // Multi-select: each page toggles; the last selected page stays on.
  items.push({
    id: "show",
    title: resolve(msg({ context: "filter menu for which thread pages are listed" })`Show`),
    items: [
      ...props.availablePages.map((page) => ({
        id: `page:${page}`,
        title: filterChoiceTitle(
          threadListPageLabel(page, props.groups, resolve),
          props.pageCounts?.get(page),
        ),
        selected: props.pages.includes(page),
        onPress: () => props.onTogglePage(page),
      })),
      ...(props.onCreateGroup
        ? [{ id: "new-group", title: resolve(msg("New group…")), onPress: props.onCreateGroup }]
        : []),
    ],
  });

  return items;
}
