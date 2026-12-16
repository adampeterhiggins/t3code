import {
  AlarmClockFilledIcon,
  CircleAlertFilledIcon,
  CircleCheckFilledIcon,
  CircleHelpFilledIcon,
  ShieldAlertFilledIcon,
  UserAlertFilledIcon,
  UserFilledIcon,
} from "../Icons";
import { CircleDashedIcon, CircleDotDashedIcon, UnplugIcon } from "lucide-react";
import { cn } from "~/lib/utils";
import { msg } from "gt-react";

import { m, type MessageResolver } from "../../i18n/messages";
import type { resolveSidebarThreadStatus } from "../Sidebar.logic";

const TOP_STATUS_ICONS = {
  connection: UnplugIcon,
  working: CircleDashedIcon,
  waiting: CircleDotDashedIcon,
  input: CircleHelpFilledIcon,
  action: UserAlertFilledIcon,
  request: UserFilledIcon,
  approval: ShieldAlertFilledIcon,
  failed: CircleAlertFilledIcon,
  done: CircleCheckFilledIcon,
  woke: AlarmClockFilledIcon,
} as const;

export type SidebarTopStatus = {
  label: string;
  /** Null for calm statuses that carry only a label. */
  icon: keyof typeof TOP_STATUS_ICONS | null;
  className: string;
};

// Status hues follow the system-wide convention set by sidebar v1 and the
// mobile Live Activity/widgets (amber approval, indigo input, sky working)
// so a thread reads the same color everywhere it surfaces.
export function resolveSidebarTopStatus(
  status: ReturnType<typeof resolveSidebarThreadStatus>,
  isWoke: boolean,
  isUnread: boolean,
  resolve: MessageResolver = m,
  goal = false,
): SidebarTopStatus | null {
  switch (status) {
    case "connecting":
    case "reconnecting":
    case "offline":
      return {
        label:
          status === "connecting"
            ? resolve(msg("Connecting"))
            : status === "reconnecting"
              ? resolve(msg("Reconnecting"))
              : resolve(msg("Offline")),
        icon: "connection",
        className: "text-muted-foreground",
      };
    case "preparing":
      return { label: resolve(msg("Setting up")), icon: "working", className: "text-info" };
    case "working":
      // No shimmer: a label that animates forever is noise in a sidebar
      // full of them (and repaints every vsync on high-refresh displays).
      return {
        label: goal
          ? resolve(msg({ context: "thread status: working on a goal" })`Goal`)
          : resolve(msg({ context: "thread status" })`Working`),
        icon: "working",
        className: "text-info",
      };
    case "waiting":
      // Waiting is calm background presence (post-settle background
      // roster), not active progress, so the label keeps full strength.
      return {
        label: resolve(msg({ context: "thread status" })`Waiting`),
        icon: "waiting",
        className: "text-muted-foreground",
      };
    case "approval":
      return {
        label: resolve(msg({ context: "thread status, waiting for approval" })`Approval`),
        icon: "approval",
        className: "text-warning-foreground",
      };
    case "action":
      return {
        label: resolve(
          msg({
            context:
              "thread status: the agent waits until the user does something outside the thread",
          })`Needs you`,
        ),
        icon: "action",
        className: "text-indigo-600 dark:text-indigo-300",
      };
    case "input":
      return {
        label: resolve(msg({ context: "thread status, waiting for user input" })`Input`),
        icon: "input",
        className: "text-indigo-600 dark:text-indigo-300",
      };
    case "request":
      return {
        label: resolve(msg({ context: "thread status, waiting on a request" })`Request`),
        icon: "request",
        className: "text-guest-foreground",
      };
    case "limited":
      return {
        label: resolve(msg({ context: "thread status, usage limit reached" })`Limited`),
        icon: "failed",
        className: "text-warning",
      };
    case "failed":
      return {
        label: resolve(msg({ context: "thread status" })`Failed`),
        icon: "failed",
        className: "text-error",
      };
  }
  if (isWoke)
    return {
      label: resolve(msg({ context: "thread status, woke from snooze" })`Woke`),
      icon: "woke",
      className: "text-info-foreground",
    };
  if (isUnread)
    return {
      label: resolve(msg({ context: "thread status" })`Done`),
      icon: "done",
      className: "text-success",
    };
  return null;
}

export function SidebarTopStatusIcon(props: {
  icon: SidebarTopStatus["icon"];
  className?: string | undefined;
}) {
  if (props.icon === null) return null;
  const Icon = TOP_STATUS_ICONS[props.icon];
  return (
    <Icon aria-hidden className={cn("size-3.5 shrink-0 -translate-y-[0.5px]", props.className)} />
  );
}
