import { describe, expect, it } from "vite-plus/test";

import {
  inferProjectTitleFromPath,
  isScratchProject,
  resolveProjectPathForDispatch,
  threadMoveTargets,
} from "./projects.ts";

describe("threadMoveTargets", () => {
  const thread = {
    environmentId: "env-a",
    projectId: "current",
    lineage: { relationshipToParent: null },
  };
  const projects = [
    { environmentId: "env-a", id: "current", title: "Current" },
    { environmentId: "env-a", id: "web", title: "Web" },
    { environmentId: "env-a", id: "api", title: "API" },
    { environmentId: "env-b", id: "remote", title: "Remote" },
  ];

  it("lists the other projects in the thread's environment, by title", () => {
    expect(threadMoveTargets(thread, projects, true)).toEqual([
      { id: "api", label: "API" },
      { id: "web", label: "Web" },
    ]);
  });

  it("offers no move where the server can't, or for a subagent", () => {
    expect(threadMoveTargets(thread, projects, false)).toBeNull();
    expect(
      threadMoveTargets(
        { ...thread, lineage: { relationshipToParent: "subagent" } },
        projects,
        true,
      ),
    ).toBeNull();
  });
});

describe("isScratchProject", () => {
  it.each([null, undefined])(
    "recognises a loaded scratch project when its environment offers no available root (%s)",
    (scratchWorkspaceRoot) => {
      const project = { workspaceRoot: "/remote/scratch", isScratch: true as const };

      expect(isScratchProject(project, scratchWorkspaceRoot)).toBe(true);
    },
  );
});

describe("resolveProjectPathForDispatch", () => {
  it("keeps literal backslashes in relative POSIX project paths", () => {
    expect(resolveProjectPathForDispatch("./docs\\archive", "/workspace/app")).toBe(
      "/workspace/app/docs\\archive",
    );
    expect(resolveProjectPathForDispatch("./docs\\archive/../other", "/workspace/app")).toBe(
      "/workspace/app/other",
    );
  });

  it("splits relative paths on both slashes and backslashes for Windows bases", () => {
    expect(resolveProjectPathForDispatch("..\\sibling\\sub", "C:\\workspace\\app")).toBe(
      "C:\\workspace\\sibling\\sub",
    );
    expect(resolveProjectPathForDispatch("./docs/archive", "\\\\server\\share\\app")).toBe(
      "\\\\server\\share\\app\\docs\\archive",
    );
  });

  it("collapses dot segments in a typed absolute path so the project is not named ..", () => {
    const path = resolveProjectPathForDispatch("/home/me/code/app/..", null);
    expect(path).toBe("/home/me/code");
    expect(inferProjectTitleFromPath(path)).toBe("code");
    expect(resolveProjectPathForDispatch("/home/me/./code/../app/", "/workspace")).toBe(
      "/home/me/app",
    );
    expect(resolveProjectPathForDispatch("C:\\Users\\me\\app\\..", null)).toBe("C:\\Users\\me");
    expect(resolveProjectPathForDispatch("//server/share/app/..", null)).toBe("//server/share");
    expect(inferProjectTitleFromPath("//server/share")).toBe("share");
    expect(resolveProjectPathForDispatch("///home/me/../other", null)).toBe("/home/other");
  });
});
