import { useEffect } from "react";
import { useAtomValue } from "@effect/atom-react";
import { useMessages } from "gt-react";
import * as Schema from "effect/Schema";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { useOrganisations } from "../../hooks/useOrganisations";
import { useUiStateStore } from "../../uiStateStore";
import { useAllEnvironmentProjectSnapshotsReady } from "../../state/entities";
import { environmentProjects } from "../../state/projects";
import {
  resolveSidebarProjectScopeKey,
  resolveSidebarProjectScopeKeys,
  type SidebarProjectSnapshot,
} from "../../sidebarProjectGrouping";
import {
  buildSidebarOrganisationOptions,
  sidebarScopedMemberKeys,
  type SidebarScope,
} from "./organization.logic";
import { ALL_SCOPE } from "./filterDefaults.logic";
import { useSidebarFilterDefaults } from "./useSidebarFilterDefaults";

const SIDEBAR_ORGANISATIONS_KEY = "t3code:sidebar:organisations";
const SIDEBAR_EXCLUDED_ORGANISATIONS_KEY = "t3code:sidebar:excluded-organisations";
const SIDEBAR_EXCLUDED_PROJECTS_KEY = "t3code:sidebar:excluded-projects";
const EMPTY_KEYS: readonly string[] = [];
const KEYS_SCHEMA = Schema.Array(Schema.String);

const MACHINE_SCOPE_SCHEMA = Schema.Struct({ picked: KEYS_SCHEMA, excluded: KEYS_SCHEMA });

export function useSidebarProjectScope(
  machineIds: readonly string[],
  projectGroups: readonly SidebarProjectSnapshot[],
  projectGroupingSettings: NonNullable<
    Parameters<typeof resolveSidebarProjectScopeKey>[0]["settings"]
  >,
) {
  const messages = useMessages();
  const { filterDefaults: savedDefaults } = useSidebarFilterDefaults();
  const persistedProjectScopeKeys = useUiStateStore((store) => store.sidebarProjectScopeKeys);
  const setPickedProjectKeys = useUiStateStore((store) => store.setSidebarProjectScopeKeys);
  // Exclusions are the other way to narrow a dimension: everything but them, so new projects
  // and organisations still show. A dimension holds picks or exclusions, never both.
  const [storedExcludedProjectKeys, setStoredExcludedProjectKeys] = useLocalStorage(
    SIDEBAR_EXCLUDED_PROJECTS_KEY,
    EMPTY_KEYS,
    KEYS_SCHEMA,
  );
  const setProjectScopeKeys = (keys: readonly string[]) => {
    setPickedProjectKeys(keys);
    if (keys.length > 0) setStoredExcludedProjectKeys(EMPTY_KEYS);
  };
  const setExcludedProjectKeys = (keys: readonly string[]) => {
    setStoredExcludedProjectKeys(keys);
    if (keys.length > 0) setPickedProjectKeys([]);
  };
  // A saved physical scratch scope maps onto the group its environment config
  // coalesces it into (see resolveSidebarProjectScopeKey).
  const projectScopeKeys = resolveSidebarProjectScopeKeys({
    groups: projectGroups,
    keys: persistedProjectScopeKeys,
    settings: projectGroupingSettings,
  });
  const projectGroupByScopeKey = new Map(
    projectGroups.map((project) => [project.projectKey, project] as const),
  );
  const scopedProjectGroups = projectScopeKeys.flatMap((key) => {
    const project = projectGroupByScopeKey.get(key);
    return project ? [project] : [];
  });
  // Organisations narrow the same way projects do, per checkout: a project group can hold
  // checkouts from a fork and its upstream, which belong to different owners.
  const [storedOrganisationKeys, setStoredOrganisationKeys] = useLocalStorage(
    SIDEBAR_ORGANISATIONS_KEY,
    EMPTY_KEYS,
    KEYS_SCHEMA,
  );
  const [storedExcludedOrganisationKeys, setStoredExcludedOrganisationKeys] = useLocalStorage(
    SIDEBAR_EXCLUDED_ORGANISATIONS_KEY,
    EMPTY_KEYS,
    KEYS_SCHEMA,
  );
  const setOrganisationKeys = (keys: readonly string[]) => {
    setStoredOrganisationKeys(keys);
    if (keys.length > 0) setStoredExcludedOrganisationKeys(EMPTY_KEYS);
  };
  const setExcludedOrganisationKeys = (keys: readonly string[]) => {
    setStoredExcludedOrganisationKeys(keys);
    if (keys.length > 0) setStoredOrganisationKeys(EMPTY_KEYS);
  };
  const { organisations } = useOrganisations();
  // A picked organisation with no checkout left still narrows the list, so it stays offered
  // (and pilled) until it is dropped rather than silently coming back with a new checkout.
  // Until projects load nothing has an organisation yet, so the saved picks wait rather than
  // emptying the list for a moment.
  const scopedOrganisationKeys = projectGroups.length === 0 ? EMPTY_KEYS : storedOrganisationKeys;
  const excludedOrganisationKeys =
    projectGroups.length === 0 ? EMPTY_KEYS : storedExcludedOrganisationKeys;
  const defaultOrganisationScope =
    projectGroups.length === 0 ? ALL_SCOPE : (savedDefaults?.organisations ?? ALL_SCOPE);
  const organisationOptions = buildSidebarOrganisationOptions(
    projectGroups.flatMap((project) =>
      project.memberProjects.map((member) => member.repositoryIdentity),
    ),
    organisations,
    [
      ...scopedOrganisationKeys,
      ...excludedOrganisationKeys,
      ...defaultOrganisationScope.picked,
      ...defaultOrganisationScope.excluded,
    ],
    messages,
  );
  const resolveProjectKeys = (keys: readonly string[]) => [
    ...new Set(
      keys.flatMap((key) => {
        const resolved = resolveSidebarProjectScopeKey({
          groups: projectGroups,
          key,
          settings: projectGroupingSettings,
        });
        return resolved === null ? [] : [resolved];
      }),
    ),
  ];
  const excludedProjectKeys = resolveProjectKeys(storedExcludedProjectKeys);
  const projectScope = {
    picked: scopedProjectGroups.map((project) => project.projectKey),
    excluded: excludedProjectKeys,
  };
  const organisationScope = {
    picked: scopedOrganisationKeys,
    excluded: excludedOrganisationKeys,
  };
  const [savedMachines, setMachineScope] = useLocalStorage(
    "t3code:sidebar:machines",
    ALL_SCOPE,
    MACHINE_SCOPE_SCHEMA,
  );
  const knownMachines = (scope: SidebarScope): SidebarScope => ({
    picked: scope.picked.filter((key) => machineIds.includes(key)),
    excluded: scope.excluded.filter((key) => machineIds.includes(key)),
  });
  const machineScope = knownMachines(savedMachines);
  // Gone choices leave the default as they leave the filter, or they would read as a change.
  const liveProjectKeys = (keys: readonly string[]) =>
    resolveProjectKeys(keys).filter((key) => projectGroupByScopeKey.has(key));
  const defaultScopes = {
    machines: knownMachines(savedDefaults?.machines ?? ALL_SCOPE),
    organisations: defaultOrganisationScope,
    projects: {
      picked: liveProjectKeys(savedDefaults?.projects.picked ?? EMPTY_KEYS),
      excluded: liveProjectKeys(savedDefaults?.projects.excluded ?? EMPTY_KEYS),
    },
  };
  const scopedProjectKeys = sidebarScopedMemberKeys({
    projects: projectGroups,
    projectScope,
    organisationScope,
    machineScope,
  });
  // Scoped projects that are gone drop out of the scope. Configs identify
  // scratch projects, so both they and live project snapshots must arrive
  // before a persisted scope can be considered missing.
  const allProjectSnapshotsReady = useAllEnvironmentProjectSnapshotsReady();
  const allProjectConfigsReady = useAtomValue(environmentProjects.projectConfigsReadyAtom);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Reconcile saved scopes only after environment snapshots and configs load.
  useEffect(() => {
    const canClearMissingScope = allProjectSnapshotsReady && allProjectConfigsReady;
    const nextKeys = [
      ...new Set(
        persistedProjectScopeKeys.flatMap((key) => {
          const resolved = resolveSidebarProjectScopeKey({
            groups: projectGroups,
            key,
            settings: projectGroupingSettings,
            canClearMissingScope,
          });
          return resolved === null ? [] : [resolved];
        }),
      ),
    ];
    if (
      nextKeys.length !== persistedProjectScopeKeys.length ||
      nextKeys.some((key, index) => key !== persistedProjectScopeKeys[index])
    ) {
      setPickedProjectKeys(nextKeys);
    }
  }, [
    allProjectConfigsReady,
    allProjectSnapshotsReady,
    persistedProjectScopeKeys,
    projectGroups,
    projectGroupingSettings,
    setPickedProjectKeys,
  ]);
  return {
    defaultScopes,
    storedScopes: {
      machines: savedMachines,
      organisations: {
        picked: storedOrganisationKeys,
        excluded: storedExcludedOrganisationKeys,
      },
      projects: { picked: persistedProjectScopeKeys, excluded: storedExcludedProjectKeys },
    },
    machineScope,
    setMachineScope,
    savedMachines,
    persistedProjectScopeKeys,
    setProjectScopeKeys,
    projectScopeKeys,
    storedExcludedProjectKeys,
    excludedProjectKeys,
    setExcludedProjectKeys,
    storedExcludedOrganisationKeys,
    excludedOrganisationKeys,
    setExcludedOrganisationKeys,
    projectScope,
    organisationScope,
    scopedProjectGroups,
    storedOrganisationKeys,
    setOrganisationKeys,
    scopedOrganisationKeys,
    organisationOptions,
    scopedProjectKeys,
  };
}
