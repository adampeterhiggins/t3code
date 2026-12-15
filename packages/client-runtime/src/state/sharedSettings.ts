import type { ExecutionEnvironmentCapabilities, ServerSettingsPatch } from "@t3tools/contracts";
import * as Struct from "effect/Struct";
import type {
  CodexMcpToolApproval,
  EnvironmentId,
  ProjectId,
  ServerSettings,
} from "@t3tools/contracts";
import { msg } from "gt-i18n";
import type { ProjectGroup } from "./projectGrouping.ts";
import type { EnvironmentConnectionPhase } from "../connection/presentation.ts";

export function supportsSharedSettingsSync(environment: {
  readonly connection: { readonly phase: EnvironmentConnectionPhase };
  readonly serverConfig: object | null;
}): boolean {
  return environment.connection.phase === "connected" && environment.serverConfig !== null;
}

/**
 * One map-valued shared setting, merged across environments. The first environment to hold
 * an entry wins, so drift between servers never flips how that entry looks.
 */
export function mergeSharedSettingMaps<Value>(
  perEnvironment: Iterable<Readonly<Record<string, Value>>>,
): Readonly<Record<string, Value>> {
  const merged = new Map<string, Value>();
  for (const own of perEnvironment) {
    for (const [key, value] of Object.entries(own)) {
      if (!merged.has(key)) merged.set(key, value);
    }
  }
  return Object.fromEntries(merged);
}

const SHARED_SERVER_SETTING_KEYS = [
  "threadGroups",
  "automationsShowSettled",
  "organisations",
  "stopAtSubscriptionLimit",
] as const satisfies ReadonlyArray<keyof ServerSettingsPatch>;

export function splitSharedServerPatch(patch: ServerSettingsPatch) {
  return {
    sharedPatch: Struct.pick(patch, SHARED_SERVER_SETTING_KEYS),
    localPatch: Struct.omit(patch, SHARED_SERVER_SETTING_KEYS),
  };
}
export function filterSharedServerPatch(
  patch: ServerSettingsPatch,
  capabilities:
    | Pick<ExecutionEnvironmentCapabilities, "threadGroups" | "organisationStyles">
    | undefined,
): ServerSettingsPatch {
  if (capabilities?.threadGroups !== true) patch = Struct.omit(patch, ["threadGroups"]);
  if (capabilities?.organisationStyles !== true) patch = Struct.omit(patch, ["organisations"]);
  return patch;
}
export const T3_TOOLS_TITLE = msg("T3 Code tools");
export const alwaysAllowedCount = (count: number) => msg`${{ count }} always allowed`;

export function projectToolApprovals(
  targets: readonly {
    readonly environment: { readonly environmentId: EnvironmentId; readonly label: string };
    readonly projectId: ProjectId | null;
    readonly settings: ServerSettings;
  }[],
  groups: readonly ProjectGroup[],
) {
  return targets.flatMap(({ environment, projectId, settings }) =>
    settings.codexMcpToolApprovals
      .filter((approval) => projectId === null || approval.projectId === projectId)
      .map((approval) => {
        const group = groups.find(({ members }) =>
          members.some(
            ({ project }) =>
              project.environmentId === environment.environmentId &&
              project.id === approval.projectId,
          ),
        );
        const local = group?.members.filter(
          ({ project }) => project.environmentId === environment.environmentId,
        );
        const checkout =
          local && local.length > 1
            ? local.find(({ project }) => project.id === approval.projectId)?.project.workspaceRoot
            : group?.label;
        const provider =
          settings.providerInstances[approval.instanceId]?.displayName ??
          (approval.instanceId === "codex" ? "Codex" : approval.instanceId);
        return {
          approval,
          environmentId: environment.environmentId,
          detail: [checkout ?? approval.projectId, provider, environment.label].join(" · "),
        };
      }),
  );
}

// Only revoke grants the user could see, even if another device saves one during the reset.
export function revokeToolApprovalWrites(
  entries: readonly {
    readonly environmentId: EnvironmentId;
    readonly approval: CodexMcpToolApproval;
  }[],
) {
  const byEnvironment = new Map<EnvironmentId, CodexMcpToolApproval[]>();
  for (const { environmentId, approval } of entries) {
    const approvals = byEnvironment.get(environmentId) ?? [];
    approvals.push(approval);
    byEnvironment.set(environmentId, approvals);
  }
  return Array.from(byEnvironment, ([environmentId, approvals]) => ({
    environmentId,
    patch: { revokeCodexMcpToolApprovals: approvals },
  }));
}
