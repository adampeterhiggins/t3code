import { pickableProjectGroups } from "@t3tools/client-runtime/state/project-grouping";
import { useAtomValue } from "@effect/atom-react";
import { primaryServerKeybindingsAtom } from "../../state/server";
import { shortcutLabelForCommand } from "../../keybindings";
import { useOrderWhileOpen } from "../../hooks/useOrderWhileOpen";
import { isProjectPinShortcut, ProjectPinButton } from "../ProjectPinButton";
import { useProjectPin } from "../../hooks/useProjectGroupUpdate";
import {
  AlarmClockIcon,
  BookmarkIcon,
  BookmarkXIcon,
  BuildingIcon,
  CalendarClockIcon,
  CircleCheckIcon,
  EyeOffIcon,
  FolderIcon,
  FolderPlusIcon,
  LayersIcon,
  ListFilterIcon,
  ListIcon,
  MinusIcon,
  MonitorIcon,
  PlusIcon,
  SettingsIcon,
  SearchIcon,
  XIcon,
} from "lucide-react";
import { useNavigate } from "@tanstack/react-router";
import { msg, T, useGT, useMessages, Var, part as gtPart, plural as gtPlural } from "gt-react";
import { type MouseEvent as ReactMouseEvent, type ReactNode, useRef, useState } from "react";

import type { SidebarProjectSnapshot } from "../../sidebarProjectGrouping";
import type { ThreadGroups } from "@t3tools/contracts/settings";
import type { EnvironmentMachineKind } from "@t3tools/contracts/environment";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import type { OrganisationOption, SidebarPage, SidebarScope } from "./organization.logic";
import { type SidebarScopeChange, sidebarScopeChanges } from "./filterDefaults.logic";
import { OrganisationIcon } from "./OrganisationIcon";
import { ThreadGroupIcon } from "./ThreadGroupIcon";
import { MenuChoiceLabel } from "../MenuChoiceLabel";
import { ProjectRowActions } from "../ProjectComboboxRow";
import { ProjectFavicon } from "../ProjectFavicon";
import { Button } from "../ui/button";
import {
  Menu,
  MenuCheckboxItem,
  MenuItem,
  MenuPopup,
  MenuSearch,
  MenuSeparator,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger,
} from "../ui/menu";
import { PreviewCard, PreviewCardPopup, PreviewCardTrigger } from "../ui/preview-card";
import { SidebarHeaderIconButton } from "./SidebarThreadHeader";
import { m, type MessageResolver } from "../../i18n/messages";

/** Stored loosely: groups come and go, so Sidebar.logic's resolveSidebarPages cleans it on read. */

export const BUILT_IN_PAGES = {
  threads: { label: msg("Threads"), Icon: ListIcon },
  automations: { label: msg("Automations"), Icon: CalendarClockIcon },
  snoozed: { label: msg("Snoozed"), Icon: AlarmClockIcon },
  hidden: { label: msg("Hidden"), Icon: EyeOffIcon },
  settled: { label: msg("Settled"), Icon: CircleCheckIcon },
} as const;

/** Labels pages in `resolve`'s language; components pass `useMessages()`. */
export function sidebarPageLabeler(resolve: MessageResolver = m): (page: SidebarPage) => string {
  return (page) =>
    page.startsWith("group:")
      ? page.slice("group:".length)
      : resolve(BUILT_IN_PAGES[page as keyof typeof BUILT_IN_PAGES].label);
}

/** A page's glyph: the built-in icon, or a group's own icon and accent. */
function SidebarPageIcon(props: { page: SidebarPage; groupStyles: ThreadGroups }) {
  if (props.page.startsWith("group:")) {
    const name = props.page.slice("group:".length);
    return <ThreadGroupIcon style={props.groupStyles[name]} name={name} />;
  }
  const Icon = BUILT_IN_PAGES[props.page as keyof typeof BUILT_IN_PAGES].Icon;
  return <Icon aria-hidden className="size-3.5 shrink-0" />;
}

function ChoiceCount(props: { count: number }) {
  return <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{props.count}</span>;
}

/** A filter trigger's summary of what it keeps or leaves out. */
function scopeSummary(
  picked: readonly string[],
  excluded: readonly string[],
  resolve: MessageResolver,
): string {
  if (picked.length === 1) return picked[0]!;
  if (picked.length > 1) return resolve(msg`${{ count: picked.length }} selected`);
  if (excluded.length === 1) return resolve(msg`Not ${{ name: excluded[0]! }}`);
  if (excluded.length > 1) return resolve(msg`${{ count: excluded.length }} excluded`);
  return resolve(msg({ context: "no filter applied" })`All`);
}

/** Rows kept in the hover preview before the rest collapse to a count. */
const FILTER_PREVIEW_ROW_LIMIT = 8;

function SidebarShowFilter(props: {
  pages: readonly SidebarPage[];
  excluded: readonly SidebarPage[];
  available: readonly SidebarPage[];
  counts: ReadonlyMap<SidebarPage, number>;
  groupStyles: ThreadGroups;
  onTogglePage: (page: SidebarPage, shown: boolean) => void;
  onOnly: (page: SidebarPage) => void;
  onExclude: (page: SidebarPage) => void;
  onNewGroup: () => void;
}) {
  const single = props.pages.length === 1 ? props.pages[0]! : null;
  const messages = useMessages();
  const pageLabel = sidebarPageLabeler(messages);

  return (
    <MenuSub>
      <MenuSubTrigger>
        {single ? (
          <SidebarPageIcon page={single} groupStyles={props.groupStyles} />
        ) : (
          <LayersIcon aria-hidden className="size-3.5" />
        )}
        <span className="flex-1">
          <T context="filter for which thread lists to show">Show</T>
        </span>
        <span className="min-w-0 max-w-32 truncate text-xs text-muted-foreground">
          {props.excluded.length > 0
            ? scopeSummary([], props.excluded.map(pageLabel), messages)
            : props.pages.map(pageLabel).join(", ")}
        </span>
      </MenuSubTrigger>
      <MenuSubPopup className="min-w-44">
        {props.available.map((page) => {
          return (
            <MenuCheckboxItem
              key={page}
              checked={props.pages.includes(page)}
              onCheckedChange={(checked) => {
                // The list always shows something, so the last page cannot be unpicked.
                if (!checked && props.pages.length === 1) return;
                props.onTogglePage(page, checked);
              }}
            >
              <span className="flex w-full min-w-0 items-center gap-2">
                <SidebarPageIcon page={page} groupStyles={props.groupStyles} />
                <MenuChoiceLabel
                  label={pageLabel(page)}
                  excluded={props.excluded.includes(page)}
                  onOnly={() => props.onOnly(page)}
                  onExclude={
                    props.available.some(
                      (candidate) => candidate !== page && !props.excluded.includes(candidate),
                    )
                      ? () => props.onExclude(page)
                      : undefined
                  }
                />
                <ChoiceCount count={props.counts.get(page) ?? 0} />
              </span>
            </MenuCheckboxItem>
          );
        })}
        <MenuSeparator />
        <MenuItem onClick={props.onNewGroup}>
          <span className="flex min-w-0 items-center gap-2">
            <PlusIcon aria-hidden className="size-3.5 shrink-0" />
            <T>New group…</T>
          </span>
        </MenuItem>
      </MenuSubPopup>
    </MenuSub>
  );
}

function SidebarProjectFilter(props: {
  projects: readonly SidebarProjectSnapshot[];
  counts: ReadonlyMap<string, number>;
  scopedProjectKeys: readonly string[];
  onScopedProjectKeysChange: (keys: readonly string[]) => void;
  excludedProjectKeys: readonly string[];
  onExcludedProjectKeysChange: (keys: readonly string[]) => void;
  onOnly: (key: string) => void;
  onExclude: (key: string) => void;
  onProjectSettings: (event: ReactMouseEvent<HTMLElement>, project: SidebarProjectSnapshot) => void;
  projectBadge: (project: SidebarProjectSnapshot) => ReactNode;
  onAddProject: () => void;
}) {
  const { canPinProjectGroup, toggleProjectGroupPin } = useProjectPin();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const gt = useGT();
  const messages = useMessages();
  const [open, setOpen] = useState(false);
  const projects = useOrderWhileOpen(
    pickableProjectGroups(props.projects),
    (project) => project.projectKey,
    open,
  );
  const scoped = new Set(props.scopedProjectKeys);
  const excluded = new Set(props.excludedProjectKeys);
  const scopedProjects = props.projects.filter((project) => scoped.has(project.projectKey));
  const excludedProjects = props.projects.filter((project) => excluded.has(project.projectKey));
  const single = scopedProjects.length === 1 ? scopedProjects[0]! : null;
  return (
    <MenuSub open={open} onOpenChange={setOpen}>
      <MenuSubTrigger>
        {single ? (
          <ProjectFavicon project={single} className="size-3.5" />
        ) : (
          <FolderIcon aria-hidden className="size-3.5" />
        )}
        <span className="flex-1">
          <T>Projects</T>
        </span>
        <span className="min-w-0 max-w-32 truncate text-xs text-muted-foreground">
          {scopeSummary(
            scopedProjects.map((project) => project.displayName),
            excludedProjects.map((project) => project.displayName),
            messages,
          )}
        </span>
      </MenuSubTrigger>
      <MenuSubPopup className="w-[min(28rem,var(--available-width))]">
        <MenuSearch
          items={projects}
          getText={(project) => project.displayName}
          placeholder={gt`Search projects`}
        >
          {(visible, query) => (
            <>
              {query.length === 0 ? (
                <MenuCheckboxItem
                  checked={scoped.size === 0 && excluded.size === 0}
                  onCheckedChange={() => {
                    props.onScopedProjectKeysChange([]);
                    props.onExcludedProjectKeysChange([]);
                  }}
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <LayersIcon aria-hidden className="size-3.5 shrink-0" />
                    <T>All projects</T>
                  </span>
                </MenuCheckboxItem>
              ) : null}
              {visible.map((project) => (
                <MenuCheckboxItem
                  key={project.projectKey}
                  checked={scoped.has(project.projectKey)}
                  onCheckedChange={(checked) =>
                    // Picking an excluded project brings it back rather than narrowing to it.
                    excluded.has(project.projectKey)
                      ? props.onExcludedProjectKeysChange(
                          props.excludedProjectKeys.filter((key) => key !== project.projectKey),
                        )
                      : props.onScopedProjectKeysChange(
                          checked
                            ? [...props.scopedProjectKeys, project.projectKey]
                            : props.scopedProjectKeys.filter((key) => key !== project.projectKey),
                        )
                  }
                  onKeyDown={(event) => {
                    if (!isProjectPinShortcut(event, keybindings) || !canPinProjectGroup(project))
                      return;
                    event.preventDefault();
                    event.stopPropagation();
                    if (!event.repeat) void toggleProjectGroupPin(project);
                  }}
                  onContextMenu={(event) => props.onProjectSettings(event, project)}
                >
                  <span className="flex w-full min-w-0 items-center gap-2">
                    <ProjectFavicon project={project} className="size-3.5 shrink-0" />
                    <MenuChoiceLabel
                      label={project.displayName}
                      query={query}
                      excluded={excluded.has(project.projectKey)}
                      onOnly={() => props.onOnly(project.projectKey)}
                      onExclude={() => props.onExclude(project.projectKey)}
                    />
                    {props.projectBadge(project)}
                    <ChoiceCount count={props.counts.get(project.projectKey) ?? 0} />
                    <ProjectRowActions
                      pin={
                        canPinProjectGroup(project) ? (
                          <ProjectPinButton
                            name={project.displayName}
                            pinned={project.pinned}
                            shortcutLabel={shortcutLabelForCommand(keybindings, "thread.pin")}
                            onToggle={() => void toggleProjectGroupPin(project)}
                          />
                        ) : null
                      }
                      settings={
                        <Button
                          size="icon-xs"
                          variant="ghost-muted"
                          tabIndex={-1}
                          aria-hidden="true"
                          title={gt`Project settings for ${{ name: project.displayName }}`}
                          onPointerDown={(event) => event.stopPropagation()}
                          onClick={(event) => props.onProjectSettings(event, project)}
                        >
                          <SettingsIcon className="size-3.5" />
                        </Button>
                      }
                    />
                  </span>
                </MenuCheckboxItem>
              ))}
            </>
          )}
        </MenuSearch>
        <MenuSeparator />
        <MenuItem onClick={props.onAddProject}>
          <FolderPlusIcon aria-hidden className="size-3.5" />
          <T>Add project</T>
        </MenuItem>
      </MenuSubPopup>
    </MenuSub>
  );
}

interface MachineFilter {
  options: readonly { key: string; label: string; kind: EnvironmentMachineKind }[];
  scope: SidebarScope;
  defaultScope: SidebarScope;
  onChange: (scope: SidebarScope) => void;
  counts: ReadonlyMap<string, number>;
}

function SidebarScopeFilter(props: {
  options: readonly (OrganisationOption | MachineFilter["options"][number])[];
  machines?: boolean;
  counts: ReadonlyMap<string, number>;
  scopedKeys: readonly string[];
  onScopedKeysChange: (keys: readonly string[]) => void;
  excludedKeys: readonly string[];
  onExcludedKeysChange: (keys: readonly string[]) => void;
  onOnly: (key: string) => void;
  onExclude: (key: string) => void;
}) {
  const scoped = new Set(props.scopedKeys);
  const excluded = new Set(props.excludedKeys);
  const picked = props.options.filter((option) => scoped.has(option.key));
  const left = props.options.filter((option) => excluded.has(option.key));
  const navigate = useNavigate();
  const gt = useGT();
  const messages = useMessages();
  return (
    <MenuSub>
      <MenuSubTrigger>
        {props.machines ? (
          <MonitorIcon aria-hidden className="size-3.5" />
        ) : (
          <BuildingIcon aria-hidden className="size-3.5" />
        )}
        <span className="flex-1">{props.machines ? <T>Machines</T> : <T>Organisations</T>}</span>
        <span className="min-w-0 max-w-32 truncate text-xs text-muted-foreground">
          {scopeSummary(
            picked.map((option) => option.label),
            left.map((option) => option.label),
            messages,
          )}
        </span>
      </MenuSubTrigger>
      <MenuSubPopup
        className={
          props.machines
            ? "w-[min(23rem,var(--available-width))]"
            : "max-w-[min(18rem,var(--available-width))] min-w-48"
        }
      >
        <MenuSearch
          items={props.options}
          getText={(option) => option.label}
          placeholder={props.machines ? gt`Search` : gt`Search organisations`}
        >
          {(visible, query) => (
            <>
              {query.length === 0 ? (
                <MenuCheckboxItem
                  checked={scoped.size === 0 && excluded.size === 0}
                  onCheckedChange={() => {
                    props.onScopedKeysChange([]);
                    props.onExcludedKeysChange([]);
                  }}
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <LayersIcon aria-hidden className="size-3.5 shrink-0" />
                    {props.machines ? scopeSummary([], [], messages) : <T>All organisations</T>}
                  </span>
                </MenuCheckboxItem>
              ) : null}
              {visible.map((option) => (
                <MenuCheckboxItem
                  key={option.key}
                  checked={scoped.has(option.key)}
                  onCheckedChange={(checked) =>
                    excluded.has(option.key)
                      ? props.onExcludedKeysChange(
                          props.excludedKeys.filter((key) => key !== option.key),
                        )
                      : props.onScopedKeysChange(
                          checked
                            ? [...props.scopedKeys, option.key]
                            : props.scopedKeys.filter((key) => key !== option.key),
                        )
                  }
                >
                  <span className="flex w-full min-w-0 items-center gap-2">
                    {"kind" in option ? (
                      <EnvironmentMachineIcon kind={option.kind} className="size-3.5 shrink-0" />
                    ) : (
                      <OrganisationIcon option={option} />
                    )}
                    <MenuChoiceLabel
                      label={option.label}
                      query={query}
                      excluded={excluded.has(option.key)}
                      onOnly={() => props.onOnly(option.key)}
                      onExclude={() => props.onExclude(option.key)}
                    />
                    <ChoiceCount count={props.counts.get(option.key) ?? 0} />
                  </span>
                </MenuCheckboxItem>
              ))}
            </>
          )}
        </MenuSearch>
        {props.machines ? null : (
          <>
            <MenuSeparator />
            <MenuItem onClick={() => void navigate({ to: "/settings/organisations" })}>
              <span className="flex min-w-0 items-center gap-2">
                <SettingsIcon aria-hidden className="size-3.5 shrink-0" />
                <T>Organisation settings…</T>
              </span>
            </MenuItem>
          </>
        )}
      </MenuSubPopup>
    </MenuSub>
  );
}

function FilterPreviewSection(props: { label: ReactNode; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-1">
      <div className="text-3xs font-semibold tracking-widest text-muted-foreground uppercase">
        {props.label}
      </div>
      <ul className="flex flex-col gap-0.5">{props.children}</ul>
    </section>
  );
}

function FilterPreviewName(props: { icon: ReactNode; label: string }) {
  return (
    <li className="flex min-w-0 items-center gap-1.5 text-xs text-popover-foreground">
      <span className="flex size-3.5 shrink-0 items-center justify-center">{props.icon}</span>
      <span className="min-w-0 truncate">{props.label}</span>
    </li>
  );
}

function FilterPreviewAll(props: { label: string }) {
  return <FilterPreviewName icon={<LayersIcon className="size-3.5" />} label={props.label} />;
}

function FilterPreviewMore(props: { count: number }) {
  if (props.count <= 0) return null;
  return (
    <li className="pl-5 text-xs text-muted-foreground">
      <T>
        <Var>{props.count}</Var> more
      </T>
    </li>
  );
}

/** A dimension's picks then exclusions that still resolve to a choice, in their saved order. */
function scopedChoices<Choice>(
  choices: readonly Choice[],
  keyOf: (choice: Choice) => string,
  picked: readonly string[],
  excluded: readonly string[],
): Array<{ choice: Choice; excluded: boolean }> {
  const byKey = new Map(choices.map((choice) => [keyOf(choice), choice]));
  const resolve = (keys: readonly string[], isExcluded: boolean) =>
    keys.flatMap((key) => {
      const choice = byKey.get(key);
      return choice ? [{ choice, excluded: isExcluded }] : [];
    });
  return [...resolve(picked, false), ...resolve(excluded, true)];
}

function machineChanges(filter: MachineFilter) {
  return sidebarScopeChanges(filter.scope, filter.defaultScope);
}

function selectedMachines(filter: MachineFilter) {
  return scopedChoices(
    filter.options,
    (option) => option.key,
    filter.scope.picked,
    filter.scope.excluded,
  );
}

/** What differs from the default filters, worked out once for the badge, preview and pills. */
export interface SidebarFilterChanges {
  pages: ReadonlyArray<{ page: SidebarPage; excluded: boolean }>;
  organisations: readonly SidebarScopeChange[];
  projects: readonly SidebarScopeChange[];
}

/** The selections off their default, named, so a narrowed list is readable without opening it. */
function SidebarFilterPreview(props: {
  changes: SidebarFilterChanges;
  pages: readonly SidebarPage[];
  excludedPages: readonly SidebarPage[];
  groupStyles: ThreadGroups;
  machineFilter: MachineFilter;
  organisations: readonly OrganisationOption[];
  scopedOrganisationKeys: readonly string[];
  excludedOrganisationKeys: readonly string[];
  projects: readonly SidebarProjectSnapshot[];
  scopedProjectKeys: readonly string[];
  excludedProjectKeys: readonly string[];
}) {
  const pagesFiltered = props.changes.pages.length > 0;
  const pageChoices = props.excludedPages.length > 0 ? props.excludedPages : props.pages;
  const machines = selectedMachines(props.machineFilter);
  const organisations = scopedChoices(
    props.organisations,
    (option) => option.key,
    props.scopedOrganisationKeys,
    props.excludedOrganisationKeys,
  );
  const projects = scopedChoices(
    props.projects,
    (project) => project.projectKey,
    props.scopedProjectKeys,
    props.excludedProjectKeys,
  );
  const machinesFiltered = machineChanges(props.machineFilter).length > 0;
  const organisationsFiltered = props.changes.organisations.length > 0;
  const projectsFiltered = props.changes.projects.length > 0;
  const visiblePages = pageChoices.slice(0, FILTER_PREVIEW_ROW_LIMIT);
  const visibleOrganisations = organisations.slice(0, FILTER_PREVIEW_ROW_LIMIT);
  const visibleProjects = projects.slice(0, FILTER_PREVIEW_ROW_LIMIT);
  const gt = useGT();
  const pageLabel = sidebarPageLabeler(useMessages());

  return (
    <div className="flex max-h-80 flex-col gap-2.5 overflow-y-auto p-2.5">
      {pagesFiltered ? (
        <FilterPreviewSection
          label={gt({ context: "filter for which thread lists to show" })`Show`}
        >
          {visiblePages.map((page) => (
            <FilterPreviewName
              key={page}
              icon={<SidebarPageIcon page={page} groupStyles={props.groupStyles} />}
              label={
                props.excludedPages.length > 0
                  ? gt`Not ${{ name: pageLabel(page) }}`
                  : pageLabel(page)
              }
            />
          ))}
          <FilterPreviewMore count={pageChoices.length - visiblePages.length} />
        </FilterPreviewSection>
      ) : null}
      {machinesFiltered ? (
        <FilterPreviewSection label={<T>Machines</T>}>
          {machines.length === 0 ? <FilterPreviewAll label={gt`All machines`} /> : null}
          {machines.slice(0, FILTER_PREVIEW_ROW_LIMIT).map(({ choice, excluded }) => (
            <FilterPreviewName
              key={choice.key}
              icon={<EnvironmentMachineIcon kind={choice.kind} className="size-3.5" />}
              label={excluded ? gt`Not ${{ name: choice.label }}` : choice.label}
            />
          ))}
          <FilterPreviewMore count={machines.length - FILTER_PREVIEW_ROW_LIMIT} />
        </FilterPreviewSection>
      ) : null}
      {organisationsFiltered ? (
        <FilterPreviewSection label={gt`Organisations`}>
          {organisations.length === 0 ? <FilterPreviewAll label={gt`All organisations`} /> : null}
          {visibleOrganisations.map(({ choice: option, excluded }) => (
            <FilterPreviewName
              key={option.key}
              icon={<OrganisationIcon option={option} />}
              label={excluded ? gt`Not ${{ name: option.label }}` : option.label}
            />
          ))}
          <FilterPreviewMore count={organisations.length - visibleOrganisations.length} />
        </FilterPreviewSection>
      ) : null}
      {projectsFiltered ? (
        <FilterPreviewSection label={gt`Projects`}>
          {projects.length === 0 ? <FilterPreviewAll label={gt`All projects`} /> : null}
          {visibleProjects.map(({ choice: project, excluded }) => (
            <FilterPreviewName
              key={project.projectKey}
              icon={<ProjectFavicon project={project} className="size-3.5" />}
              label={excluded ? gt`Not ${{ name: project.displayName }}` : project.displayName}
            />
          ))}
          <FilterPreviewMore count={projects.length - visibleProjects.length} />
        </FilterPreviewSection>
      ) : null}
    </div>
  );
}

export function SidebarFilterMenu(props: {
  changes: SidebarFilterChanges;
  hasSavedDefaults: boolean;
  onSaveDefaults: () => void;
  onClearDefaults: () => void;
  onTogglePage: (page: SidebarPage, shown: boolean) => void;
  pages: readonly SidebarPage[];
  availablePages: readonly SidebarPage[];
  pageCounts: ReadonlyMap<SidebarPage, number>;
  groupStyles: ThreadGroups;
  onPagesChange: (pages: readonly SidebarPage[]) => void;
  excludedPages: readonly SidebarPage[];
  onExcludedPagesChange: (pages: readonly SidebarPage[]) => void;
  onNewGroup: () => void;
  machineFilter: MachineFilter;
  organisations: readonly OrganisationOption[];
  organisationCounts: ReadonlyMap<string, number>;
  scopedOrganisationKeys: readonly string[];
  onScopedOrganisationKeysChange: (keys: readonly string[]) => void;
  excludedOrganisationKeys: readonly string[];
  onExcludedOrganisationKeysChange: (keys: readonly string[]) => void;
  projects: readonly SidebarProjectSnapshot[];
  projectCounts: ReadonlyMap<string, number>;
  scopedProjectKeys: readonly string[];
  onScopedProjectKeysChange: (keys: readonly string[]) => void;
  excludedProjectKeys: readonly string[];
  onExcludedProjectKeysChange: (keys: readonly string[]) => void;
  onProjectSettings: (event: ReactMouseEvent<HTMLElement>, project: SidebarProjectSnapshot) => void;
  projectBadge: (project: SidebarProjectSnapshot) => ReactNode;
  onAddProject: () => void;
}) {
  const pagesFiltered = props.changes.pages.length > 0;
  const machines = selectedMachines(props.machineFilter);
  const machinesFiltered = machineChanges(props.machineFilter).length > 0;
  const organisationsFiltered = props.changes.organisations.length > 0;
  const projectsFiltered = props.changes.projects.length > 0;
  const activeCount =
    Number(pagesFiltered) +
    Number(machinesFiltered) +
    Number(organisationsFiltered) +
    Number(projectsFiltered);
  const gt = useGT();
  const pageLabel = sidebarPageLabeler(useMessages());
  const organisationScope = () =>
    props.scopedOrganisationKeys.length + props.excludedOrganisationKeys.length === 0
      ? gt`All organisations`
      : props.scopedOrganisationKeys.length > 0
        ? gt`${gtPlural({ count: props.scopedOrganisationKeys.length }, { one: gtPart`${{ count: props.scopedOrganisationKeys.length }} organisation`, other: gtPart`${{ count: props.scopedOrganisationKeys.length }} organisations` })}`
        : gt`${gtPlural({ count: props.excludedOrganisationKeys.length }, { one: gtPart`${{ count: props.excludedOrganisationKeys.length }} organisation excluded`, other: gtPart`${{ count: props.excludedOrganisationKeys.length }} organisations excluded` })}`;
  const projectScope = () =>
    props.scopedProjectKeys.length + props.excludedProjectKeys.length === 0
      ? gt`All projects`
      : props.scopedProjectKeys.length > 0
        ? gt`${gtPlural({ count: props.scopedProjectKeys.length }, { one: gtPart`${{ count: props.scopedProjectKeys.length }} project`, other: gtPart`${{ count: props.scopedProjectKeys.length }} projects` })}`
        : gt`${gtPlural({ count: props.excludedProjectKeys.length }, { one: gtPart`${{ count: props.excludedProjectKeys.length }} project excluded`, other: gtPart`${{ count: props.excludedProjectKeys.length }} projects excluded` })}`;
  const summary = [
    pagesFiltered
      ? props.excludedPages.length > 0
        ? gt`Showing all but ${{ pages: props.excludedPages.map(pageLabel).join(", ") }}`
        : gt`Showing ${{ pages: props.pages.map(pageLabel).join(", ") }}`
      : null,
    machinesFiltered && machines.length === 0 ? gt`All machines` : null,
    ...(machinesFiltered
      ? machines.map(({ choice, excluded }) =>
          excluded ? gt`Not ${{ name: choice.label }}` : choice.label,
        )
      : []),
    organisationsFiltered ? organisationScope() : null,
    projectsFiltered ? projectScope() : null,
  ]
    .filter((part) => part !== null)
    .join(" · ");
  const label = activeCount > 0 ? gt`Filter threads (${{ summary }})` : gt`Filter threads`;
  const menuOpenRef = useRef(false);
  const [menuOpen, setMenuOpen] = useState(false);
  // "Only" settles the filter, so it also closes the menu.
  const closeMenu = () => {
    menuOpenRef.current = false;
    setMenuOpen(false);
  };
  const [previewOpen, setPreviewOpen] = useState(false);
  const icon = (
    <span className="relative flex shrink-0">
      <ListFilterIcon className="size-4" />
      {activeCount > 0 ? (
        <span className="absolute -right-1.5 -bottom-1 min-w-3 rounded-full bg-primary px-0.5 text-center text-3xs leading-3 font-semibold text-primary-foreground tabular-nums">
          {activeCount}
        </span>
      ) : null}
    </span>
  );
  const button = (
    <SidebarHeaderIconButton
      label={label}
      tooltip={activeCount > 0 ? false : gt`Filter threads`}
      isActive={activeCount > 0}
    />
  );
  return (
    <Menu
      open={menuOpen}
      onOpenChange={(open) => {
        menuOpenRef.current = open;
        setMenuOpen(open);
        if (open) setPreviewOpen(false);
      }}
    >
      {/* One trigger shape whatever the count: swapping wrappers when a pick moves the
          count to or from zero would remount the trigger and strand the open menu. */}
      <PreviewCard
        open={previewOpen && !menuOpen && activeCount > 0}
        onOpenChange={(open) => {
          if (menuOpenRef.current) return;
          setPreviewOpen(open);
        }}
      >
        <MenuTrigger render={<PreviewCardTrigger delay={400} closeDelay={120} render={button} />}>
          {icon}
        </MenuTrigger>
        <PreviewCardPopup
          side="bottom"
          align="end"
          sideOffset={8}
          className="w-max min-w-40 max-w-64"
        >
          <SidebarFilterPreview
            changes={props.changes}
            pages={props.pages}
            excludedPages={props.excludedPages}
            groupStyles={props.groupStyles}
            machineFilter={props.machineFilter}
            organisations={props.organisations}
            scopedOrganisationKeys={props.scopedOrganisationKeys}
            excludedOrganisationKeys={props.excludedOrganisationKeys}
            projects={props.projects}
            scopedProjectKeys={props.scopedProjectKeys}
            excludedProjectKeys={props.excludedProjectKeys}
          />
        </PreviewCardPopup>
      </PreviewCard>
      <MenuPopup align="end" side="bottom" className="min-w-52">
        <SidebarShowFilter
          pages={props.pages}
          excluded={props.excludedPages}
          available={props.availablePages}
          counts={props.pageCounts}
          groupStyles={props.groupStyles}
          onNewGroup={props.onNewGroup}
          onTogglePage={props.onTogglePage}
          onOnly={(page) => {
            props.onPagesChange([page]);
            closeMenu();
          }}
          onExclude={(page) => {
            props.onExcludedPagesChange([
              ...props.excludedPages.filter((candidate) => candidate !== page),
              page,
            ]);
            closeMenu();
          }}
        />
        {props.machineFilter.options.length > 0 ? (
          <SidebarScopeFilter
            machines
            options={props.machineFilter.options}
            counts={props.machineFilter.counts}
            scopedKeys={props.machineFilter.scope.picked}
            excludedKeys={props.machineFilter.scope.excluded}
            onScopedKeysChange={(picked) => props.machineFilter.onChange({ picked, excluded: [] })}
            onExcludedKeysChange={(excluded) =>
              props.machineFilter.onChange({ picked: [], excluded })
            }
            onOnly={(key) => {
              props.machineFilter.onChange({ picked: [key], excluded: [] });
              closeMenu();
            }}
            onExclude={(key) => {
              props.machineFilter.onChange({
                picked: [],
                excluded: [...new Set([...props.machineFilter.scope.excluded, key])],
              });
              closeMenu();
            }}
          />
        ) : null}
        {props.organisations.length > 0 ? (
          <SidebarScopeFilter
            options={props.organisations}
            counts={props.organisationCounts}
            scopedKeys={props.scopedOrganisationKeys}
            onScopedKeysChange={props.onScopedOrganisationKeysChange}
            excludedKeys={props.excludedOrganisationKeys}
            onExcludedKeysChange={props.onExcludedOrganisationKeysChange}
            onOnly={(key) => {
              props.onScopedOrganisationKeysChange([key]);
              closeMenu();
            }}
            onExclude={(key) => {
              props.onExcludedOrganisationKeysChange([
                ...props.excludedOrganisationKeys.filter((candidate) => candidate !== key),
                key,
              ]);
              closeMenu();
            }}
          />
        ) : null}
        {props.projects.length > 0 ? (
          <SidebarProjectFilter
            projects={props.projects}
            counts={props.projectCounts}
            scopedProjectKeys={props.scopedProjectKeys}
            onScopedProjectKeysChange={props.onScopedProjectKeysChange}
            excludedProjectKeys={props.excludedProjectKeys}
            onExcludedProjectKeysChange={props.onExcludedProjectKeysChange}
            onOnly={(key) => {
              props.onScopedProjectKeysChange([key]);
              closeMenu();
            }}
            onExclude={(key) => {
              props.onExcludedProjectKeysChange([
                ...props.excludedProjectKeys.filter((candidate) => candidate !== key),
                key,
              ]);
              closeMenu();
            }}
            onProjectSettings={props.onProjectSettings}
            projectBadge={props.projectBadge}
            onAddProject={props.onAddProject}
          />
        ) : null}
        <MenuSeparator />
        <MenuItem disabled={activeCount === 0} onClick={props.onSaveDefaults}>
          <BookmarkIcon aria-hidden className="size-3.5" />
          <T>Set as default</T>
        </MenuItem>
        {props.hasSavedDefaults ? (
          <MenuItem onClick={props.onClearDefaults}>
            <BookmarkXIcon aria-hidden className="size-3.5" />
            <T>Remove saved default</T>
          </MenuItem>
        ) : null}
      </MenuPopup>
    </Menu>
  );
}

/** An excluded choice is dashed and muted, with a minus on its icon. */
function SidebarFilterPill(props: {
  icon: ReactNode;
  label: string;
  excluded?: boolean;
  onRemove: () => void;
}) {
  const gt = useGT();
  return (
    <span
      className={
        props.excluded
          ? "flex h-6 max-w-full min-w-0 items-center gap-1 rounded-full border border-dashed border-sidebar-border pr-0.5 pl-2 text-xs text-sidebar-muted-foreground"
          : "flex h-6 max-w-full min-w-0 items-center gap-1 rounded-full border border-sidebar-border pr-0.5 pl-2 text-xs text-sidebar-foreground"
      }
    >
      <span className="relative flex size-3.5 shrink-0 items-center justify-center">
        {props.icon}
        {props.excluded ? (
          <span
            aria-hidden
            className="absolute -right-1 -bottom-1 flex size-2.5 items-center justify-center rounded-full bg-destructive text-white ring-1 ring-sidebar"
          >
            <MinusIcon className="size-2" strokeWidth={4} />
          </span>
        ) : null}
      </span>
      <span className="min-w-0 truncate">
        {props.excluded ? (
          <T>
            <span className="sr-only">Not </span>
            <Var>{props.label}</Var>
          </T>
        ) : (
          props.label
        )}
      </span>
      <button
        type="button"
        aria-label={
          props.excluded
            ? gt`Remove Not ${{ label: props.label }} filter`
            : gt`Remove ${{ label: props.label }} filter`
        }
        className="flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-full text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
        onClick={props.onRemove}
      >
        <XIcon aria-hidden className="size-3" />
      </button>
    </span>
  );
}

const machinePillIcon = (option: MachineFilter["options"][number]) => (
  <EnvironmentMachineIcon kind={option.kind} className="size-3.5" />
);
const organisationPillIcon = (option: OrganisationOption) => <OrganisationIcon option={option} />;
const projectPillIcon = (project: SidebarProjectSnapshot) => (
  <ProjectFavicon project={project} className="size-3.5" />
);

/** A dimension's differences from its default, joined to the choices that still exist. */
function ScopeChangePills<Choice>(props: {
  changes: readonly SidebarScopeChange[];
  choices: readonly Choice[];
  keyOf: (choice: Choice) => string;
  labelOf: (choice: Choice) => string;
  iconOf: (choice: Choice) => ReactNode;
  allLabel: string;
  onRevert: (scope: SidebarScope) => void;
}) {
  return props.changes.map((change) => {
    const choice = props.choices.find((candidate) => props.keyOf(candidate) === change.key);
    if (change.key !== null && choice === undefined) return null;
    return (
      <SidebarFilterPill
        key={change.key ?? "all"}
        icon={choice ? props.iconOf(choice) : <LayersIcon className="size-3.5" />}
        label={choice ? props.labelOf(choice) : props.allLabel}
        excluded={change.excluded}
        onRemove={() => props.onRevert(change.revert)}
      />
    );
  });
}

/**
 * One removable pill per difference from the default filters, under the sidebar header. Renders
 * nothing while the list is at its default.
 */
export function SidebarFilterPills(props: {
  changes: SidebarFilterChanges;
  searchQuery: string;
  onClearSearch: () => void;
  groupStyles: ThreadGroups;
  onTogglePage: (page: SidebarPage, shown: boolean) => void;
  machineFilter: MachineFilter;
  organisations: readonly OrganisationOption[];
  onOrganisationScopeChange: (scope: SidebarScope) => void;
  projects: readonly SidebarProjectSnapshot[];
  onProjectScopeChange: (scope: SidebarScope) => void;
  onResetAll: () => void;
}) {
  const gt = useGT();
  const pageLabel = sidebarPageLabeler(useMessages());
  const searchQuery = props.searchQuery.trim();
  const machines = machineChanges(props.machineFilter);
  const pillCount =
    props.changes.pages.length +
    machines.length +
    props.changes.organisations.length +
    props.changes.projects.length +
    (searchQuery ? 1 : 0);
  if (pillCount === 0) return null;

  return (
    <div className="flex flex-wrap items-center gap-1 pt-1.5">
      {searchQuery ? (
        <SidebarFilterPill
          icon={<SearchIcon className="size-3.5" />}
          label={gt`Search: ${{ query: searchQuery }}`}
          onRemove={props.onClearSearch}
        />
      ) : null}
      {props.changes.pages.map(({ page, excluded }) => (
        <SidebarFilterPill
          key={page}
          icon={<SidebarPageIcon page={page} groupStyles={props.groupStyles} />}
          label={pageLabel(page)}
          excluded={excluded}
          onRemove={() => props.onTogglePage(page, excluded)}
        />
      ))}
      <ScopeChangePills
        changes={machines}
        choices={props.machineFilter.options}
        keyOf={(option) => option.key}
        labelOf={(option) => option.label}
        iconOf={machinePillIcon}
        allLabel={gt`All machines`}
        onRevert={props.machineFilter.onChange}
      />
      <ScopeChangePills
        changes={props.changes.organisations}
        choices={props.organisations}
        keyOf={(option) => option.key}
        labelOf={(option) => option.label}
        iconOf={organisationPillIcon}
        allLabel={gt`All organisations`}
        onRevert={props.onOrganisationScopeChange}
      />
      <ScopeChangePills
        changes={props.changes.projects}
        choices={props.projects}
        keyOf={(project) => project.projectKey}
        labelOf={(project) => project.displayName}
        iconOf={projectPillIcon}
        allLabel={gt`All projects`}
        onRevert={props.onProjectScopeChange}
      />
      {pillCount > 1 ? (
        <button
          type="button"
          className="cursor-pointer px-1.5 text-xs text-sidebar-muted-foreground hover:text-sidebar-foreground"
          onClick={() => {
            props.onClearSearch();
            props.onResetAll();
          }}
        >
          <T>Clear all</T>
        </button>
      ) : null}
    </div>
  );
}
