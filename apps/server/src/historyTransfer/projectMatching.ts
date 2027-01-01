import { ModelSelection } from "@t3tools/contracts/modelSelection";
import {
  type ProjectIconOverride,
  ProjectScript,
  ProjectTrackedFolder,
  StoredProjectIcon,
} from "@t3tools/contracts/project";
import { ThreadEnvMode } from "@t3tools/contracts/environment";
import { type HistoryImportProjectPlan } from "@t3tools/contracts/historyTransfer";
import { normalizeProjectPathForComparison } from "@t3tools/shared/path";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import type { MapPath } from "./homePaths.ts";

/** A project of the source, with whatever of its settings this T3 Code can still read. */
export interface SourceProject {
  readonly id: string;
  readonly title: string;
  readonly workspaceRoot: string;
  /** The folder with its links resolved, when it exists on this machine. */
  readonly realRoot: string | null;
  readonly repositoryKey: string | null;
  readonly defaultModelSelection: ModelSelection | undefined;
  readonly defaultThreadEnvMode: ThreadEnvMode | undefined;
  readonly projectIcon: ProjectIconOverride | undefined;
  readonly faviconPath: string | undefined;
  readonly scripts: ReadonlyArray<ProjectScript>;
  readonly trackedFolders: ReadonlyArray<ProjectTrackedFolder>;
  readonly pinned: boolean;
  readonly archived: boolean;
}

const readJson =
  <S extends Schema.Decoder<unknown>>(schema: S) =>
  (value: unknown): S["Type"] | undefined =>
    Option.getOrUndefined(
      Schema.decodeUnknownOption(Schema.fromJsonString(schema))(value) as Option.Option<S["Type"]>,
    );
const readScripts = readJson(Schema.Array(ProjectScript));
const readFolders = readJson(Schema.Array(ProjectTrackedFolder));
const readModel = readJson(ModelSelection);
const readIcon = readJson(StoredProjectIcon);
const readEnvMode = Schema.decodeUnknownOption(ThreadEnvMode);

const text = (value: unknown) =>
  typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;

/** Older databases lack some of these columns, so each is read on its own. */
export function readSourceProject(
  row: Readonly<Record<string, unknown>>,
  mapPath: MapPath | null,
): Omit<SourceProject, "realRoot" | "repositoryKey"> | null {
  const id = text(row.project_id);
  const storedRoot = text(row.workspace_root);
  if (id === undefined || storedRoot === undefined) return null;
  const moved = (path: string) => mapPath?.(path) ?? path;
  const workspaceRoot = moved(storedRoot);
  const faviconPath = text(row.favicon_path);
  return {
    id,
    title: text(row.title) ?? workspaceRoot,
    workspaceRoot,
    defaultModelSelection: readModel(row.default_model_selection_json),
    defaultThreadEnvMode: Option.getOrUndefined(readEnvMode(row.default_thread_env_mode)),
    projectIcon: readIcon(row.project_icon_json),
    faviconPath: faviconPath === undefined ? undefined : moved(faviconPath),
    // A script from elsewhere runs when someone presses it, never by itself.
    scripts: (readScripts(row.scripts_json) ?? []).map((script) => ({
      ...script,
      runOnWorktreeCreate: false,
      runOnSettle: false,
      autoOpenPreview: false,
    })),
    trackedFolders: (readFolders(row.tracked_folders_json) ?? [])
      .filter((folder) => folder.discovered !== true)
      .map((folder) => ({ ...folder, path: moved(folder.path) })),
    pinned: row.pinned_at != null,
    archived: row.archived_at != null,
  };
}

export interface TargetProject {
  readonly id: string;
  readonly title: string;
  readonly workspaceRoot: string;
  readonly repositoryKey: string | null;
}

/** What tells a project apart, wherever it is described. */
export type ProjectIdentity = Pick<
  SourceProject,
  "id" | "workspaceRoot" | "realRoot" | "repositoryKey"
>;

export interface ProjectMatch<S extends ProjectIdentity = SourceProject> {
  readonly source: S;
  readonly match: HistoryImportProjectPlan["match"];
  /** Null when the project has to be created. */
  readonly target: TargetProject | null;
}

const folderName = (path: string) =>
  normalizeProjectPathForComparison(path)
    .split(/[/\\]/)
    .findLast((segment) => segment !== "");

/** Where a source project's threads go: the same project, its repository, its folder, or a new one. */
export function matchProject<S extends ProjectIdentity>(
  source: S,
  targets: ReadonlyArray<TargetProject>,
): ProjectMatch<S> {
  const roots = new Set(
    [source.workspaceRoot, ...(source.realRoot === null ? [] : [source.realRoot])].map(
      normalizeProjectPathForComparison,
    ),
  );
  const atPath = (target: TargetProject) =>
    roots.has(normalizeProjectPathForComparison(target.workspaceRoot));
  const same = targets.find((target) => target.id === source.id);
  if (same !== undefined) return { source, match: "same", target: same };
  const repository =
    source.repositoryKey === null
      ? []
      : targets.filter((target) => target.repositoryKey === source.repositoryKey);
  // Several projects can share a repository, such as two packages of one monorepo.
  const joined =
    repository.find(atPath) ??
    repository.find(
      (target) => folderName(target.workspaceRoot) === folderName(source.workspaceRoot),
    ) ??
    repository[0];
  if (joined !== undefined) return { source, match: "repository", target: joined };
  const path = targets.find(atPath);
  return path === undefined
    ? { source, match: "create", target: null }
    : { source, match: "path", target: path };
}
