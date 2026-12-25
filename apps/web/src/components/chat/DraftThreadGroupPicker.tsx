import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { useGT } from "gt-react";
import { CheckIcon, ChevronDownIcon, CircleSlashIcon, PlusIcon } from "lucide-react";
import { useState } from "react";

import { type DraftId, useComposerDraftStore } from "~/composerDraftStore";
import { useThreadGroups } from "~/hooks/useThreadGroups";
import { readThreadShells, useServerConfigs } from "~/state/entities";
import { requestThreadGroup } from "../NamedThreadGroupDialog";
import { ThreadGroupIcon } from "../sidebar/ThreadGroupIcon";
import { collectThreadGroupNames } from "../threadActionMenu.logic";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuItemDetail,
  MenuItemLabel,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { ComposerControl } from "./ComposerControl";

/**
 * The sidebar group a new thread's draft starts in, picked from the composer footer. Unpicked, it
 * shows what the send would do: `fallbackGroupName`, else the project's default group.
 */
export function DraftThreadGroupPicker(props: {
  readonly draftId: DraftId;
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  /** The group a send without a pick uses instead of the project default (Quick messages). */
  readonly fallbackGroupName: string | undefined;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const serverConfig = useServerConfigs().get(props.environmentId);
  const picked = useComposerDraftStore((store) => store.getDraftSession(props.draftId)?.groupName);
  const { groups, saveGroup } = useThreadGroups();
  if (serverConfig?.environment.capabilities.threadGroups !== true) return null;

  const projectDefault =
    resolveProjectSettings(serverConfig.settings, props.projectId).settings.defaultThreadGroup ??
    null;
  const automatic = props.fallbackGroupName ?? projectDefault;
  const current = picked === undefined ? automatic : picked;
  const pick = (groupName: string | null) =>
    useComposerDraftStore.getState().setDraftThreadContext(props.draftId, { groupName });
  // Thread shells are read only while the menu is open, so typing never re-renders this.
  const names = open
    ? collectThreadGroupNames(readThreadShells(), [
        ...Object.keys(groups),
        ...(automatic ? [automatic] : []),
      ])
    : [];
  const label = current ?? gt`No group`;
  const createGroup = () => {
    void requestThreadGroup().then((result) => {
      if (result === null || result === "delete") return;
      saveGroup(result);
      pick(result.name);
    });
  };

  return (
    <Menu open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger
          render={
            <MenuTrigger
              render={
                <ComposerControl
                  aria-label={gt`Thread group: ${{ group: label }}`}
                  data-draft-thread-group-picker=""
                />
              }
            />
          }
        >
          {current === null ? (
            <CircleSlashIcon className="size-3.5" />
          ) : (
            <ThreadGroupIcon style={groups[current]} name={current} />
          )}
          <span data-composer-control-label className="max-w-32 truncate">
            {label}
          </span>
          <ChevronDownIcon data-composer-control-chevron className="size-3 opacity-60" />
        </TooltipTrigger>
        <TooltipPopup side="top">{gt`Sidebar group for the new thread`}</TooltipPopup>
      </Tooltip>
      <MenuPopup side="top" align="start" className="min-w-56">
        <MenuGroup>
          <MenuGroupLabel>{gt`Start this thread in`}</MenuGroupLabel>
          <MenuItem onClick={() => pick(null)}>
            <CircleSlashIcon />
            <MenuItemLabel>{gt`No group`}</MenuItemLabel>
            {current === null ? <CheckIcon className="ms-auto size-3.5" /> : null}
          </MenuItem>
          {names.map((name) => (
            <MenuItem key={name} onClick={() => pick(name)}>
              <ThreadGroupIcon style={groups[name]} name={name} className="-mx-0.5 size-4" />
              <MenuItemLabel>{name}</MenuItemLabel>
              {name === projectDefault ? (
                <MenuItemDetail>{gt`Project default`}</MenuItemDetail>
              ) : null}
              {name === current ? (
                <CheckIcon className={name === projectDefault ? "size-3.5" : "ms-auto size-3.5"} />
              ) : null}
            </MenuItem>
          ))}
        </MenuGroup>
        <MenuSeparator />
        <MenuItem onClick={createGroup}>
          <PlusIcon />
          <MenuItemLabel>{gt`New group…`}</MenuItemLabel>
        </MenuItem>
      </MenuPopup>
    </Menu>
  );
}
