import { useAtomValue } from "@effect/atom-react";
import {
  hasThreadBackupDevice,
  overdueThreadBackupTitle,
} from "@t3tools/client-runtime/state/thread-backups";
import { useNavigate } from "@tanstack/react-router";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useMessages } from "gt-react";
import { DatabaseBackupIcon } from "lucide-react";
import { memo } from "react";

import { useServerConfigs } from "../../state/entities";
import { environmentAtomList, environmentIdsKey } from "../../state/environmentAtomList";
import { environmentPresentations } from "../../state/presentation";
import { threadBackupEnvironment } from "../../state/threadBackups";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { SidebarMenuButton, SidebarMenuItem } from "../ui/sidebar";

const backupStatusesAtom = environmentAtomList("web-thread-backup-statuses", (environmentId) =>
  threadBackupEnvironment.status({ environmentId, input: {} }),
);

/** One icon while a machine that should be backed up has not been for days. */
export const SidebarBackupWarning = memo(function SidebarBackupWarning() {
  const messages = useMessages();
  const navigate = useNavigate();
  const configs = useServerConfigs();
  const presentations = useAtomValue(environmentPresentations.presentationsAtom);
  const machines = [...configs].flatMap(([environmentId, config]) =>
    hasThreadBackupDevice(config) &&
    presentations.get(environmentId)?.connection.phase === "connected"
      ? [{ environmentId, label: config.environment.label }]
      : [],
  );
  const statuses = useAtomValue(
    backupStatusesAtom(environmentIdsKey(machines.map(({ environmentId }) => environmentId))),
  );
  const late = machines.filter((_, index) => {
    const result = statuses[index];
    const status = result === undefined ? null : AsyncResult.getOrElse(result, () => null);
    return status !== null && (status.overdue || status.state === "device-missing");
  });
  const [first] = late;
  if (first === undefined) return null;
  const title = overdueThreadBackupTitle(
    late.map(({ label }) => label),
    messages,
  );
  return (
    <SidebarMenuItem className="ms-auto shrink-0 [&+li]:ms-0">
      <SharedTooltipTrigger
        render={
          <SidebarMenuButton
            size="icon"
            type="button"
            aria-label={title}
            onClick={() =>
              void navigate({
                to: "/settings/maintenance",
                search: { machine: first.environmentId },
                hash: "thread-backups",
              })
            }
          />
        }
        label={title}
      >
        <span className="inline-flex text-warning-foreground">
          <DatabaseBackupIcon className="size-4" />
        </span>
      </SharedTooltipTrigger>
    </SidebarMenuItem>
  );
});
