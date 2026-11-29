import { describe, expect, it, vi } from "vitest";
import {
  createProjectTreeController,
  directoriesToInvalidateForChange,
  directoriesToRefreshForChange,
  expandedAncestorPathsForFile,
  type ProjectTreeControllerState,
} from "./projectTreeController";
import type { ProjectTreeNode } from "./projectTree";

function makeNode(name: string, path: string, kind: "directory" | "file"): ProjectTreeNode {
  return { name, path, kind };
}

describe("expandedAncestorPathsForFile", () => {
  it("returns ancestors for file under workspace root", () => {
    expect(expandedAncestorPathsForFile("/repo", "/repo/src/lib/main.ts")).toEqual([
      "/repo/src",
      "/repo/src/lib",
    ]);
  });

  it("returns empty for root-level file", () => {
    expect(expandedAncestorPathsForFile("/repo", "/repo/main.ts")).toEqual([]);
  });

  it("returns empty for paths outside root", () => {
    expect(expandedAncestorPathsForFile("/repo", "/other/main.ts")).toEqual([]);
  });
});

describe("directoriesToInvalidateForChange", () => {
  it("always includes parent even when not expanded", () => {
    const dirs = directoriesToInvalidateForChange("/repo", "/repo/src/deep/file.ts");
    expect(dirs).toContain("/repo");
    expect(dirs).toContain("/repo/src/deep");
    expect(dirs).toContain("/repo/src/deep/file.ts");
  });

  it("returns empty for paths outside workspace", () => {
    expect(directoriesToInvalidateForChange("/repo", "/other/x.txt")).toEqual([]);
  });
});

describe("directoriesToRefreshForChange", () => {
  it("includes workspace root parent and expanded dirs", () => {
    const expanded = new Set(["/repo/src"]);
    const dirs = directoriesToRefreshForChange("/repo", "/repo/src/main.ts", expanded);
    expect(dirs).toContain("/repo");
    expect(dirs).toContain("/repo/src");
  });

  it("omits collapsed deep parents from the tree refresh set", () => {
    expect(
      directoriesToRefreshForChange("/repo", "/repo/src/deep/file.ts", new Set()),
    ).toEqual([]);
  });

  it("returns empty for paths outside workspace", () => {
    expect(directoriesToRefreshForChange("/repo", "/other/x.txt", new Set())).toEqual([]);
  });
});

describe("createProjectTreeController", () => {
  it("ignores a reveal for a workspace that is no longer loaded", async () => {
    const onExpandedPathsChange = vi.fn();
    const controller = createProjectTreeController(() => {}, {
      loadDirectoryChildrenFn: vi.fn(async (root: string) => [makeNode("folder", `${root}/folder`, "directory")]),
      onExpandedPathsChange,
    });
    await controller.loadProjectTreeRoot({ workspaceRoot: "/b", isSessionTabActive: false });
    await controller.ensureExpandedForActiveFile("/a", "/a/folder/file.md");
    expect(controller.getState().expandedPaths.size).toBe(0);
    expect(onExpandedPathsChange).not.toHaveBeenCalled();
  });

  it("defaults showHidden to true so dotfiles are visible on first paint", () => {
    const controller = createProjectTreeController(() => {}, {
      loadDirectoryChildrenFn: vi.fn(async () => []),
    });
    expect(controller.getState().showHidden).toBe(true);
  });

  it("publishes loading and loaded states once per child directory load", async () => {
    const snapshots: ProjectTreeControllerState[] = [];
    const loadDirectoryChildrenFn = vi.fn(async (workspaceRoot: string, directoryPath: string) => {
      if (workspaceRoot !== "/repo") {
        return [];
      }
      if (directoryPath === "/repo") {
        return [makeNode("src", "/repo/src", "directory")];
      }
      if (directoryPath === "/repo/src") {
        return [makeNode("main.ts", "/repo/src/main.ts", "file")];
      }
      return [];
    });
    const controller = createProjectTreeController(
      (state) => snapshots.push(state),
      { loadDirectoryChildrenFn },
    );
    await controller.loadProjectTreeRoot({
      workspaceRoot: "/repo",
      isSessionTabActive: false,
    });
    const publishCountBefore = snapshots.length;

    await controller.loadProjectTreeChildren("/repo", "/repo/src");

    const publishCountAfter = snapshots.length;
    expect(publishCountAfter - publishCountBefore).toBe(2);
    const lastState = snapshots[publishCountAfter - 1];
    expect(lastState.loadingPaths.has("/repo/src")).toBe(false);
    expect(lastState.childrenByPath.get("/repo/src")?.map((node) => node.path)).toEqual([
      "/repo/src/main.ts",
    ]);
  });

  it("expands and loads missing ancestors for active file", async () => {
    const snapshots: ProjectTreeControllerState[] = [];
    const loadDirectoryChildrenFn = vi.fn(async (workspaceRoot: string, directoryPath: string) => {
      if (workspaceRoot !== "/repo") {
        return [];
      }
      if (directoryPath === "/repo") {
        return [makeNode("src", "/repo/src", "directory")];
      }
      if (directoryPath === "/repo/src") {
        return [makeNode("lib", "/repo/src/lib", "directory")];
      }
      if (directoryPath === "/repo/src/lib") {
        return [makeNode("main.ts", "/repo/src/lib/main.ts", "file")];
      }
      return [];
    });
    const controller = createProjectTreeController(
      (state) => snapshots.push(state),
      { loadDirectoryChildrenFn },
    );

    await controller.loadProjectTreeRoot({
      workspaceRoot: "/repo",
      isSessionTabActive: false,
    });
    const publishCountBefore = snapshots.length;
    await controller.ensureExpandedForActiveFile("/repo", "/repo/src/lib/main.ts");
    const publishCountAfter = snapshots.length;

    const lastState = snapshots[snapshots.length - 1];
    expect(lastState.expandedPaths).toEqual(new Set(["/repo/src", "/repo/src/lib"]));
    expect(lastState.childrenByPath.get("/repo/src")?.map((node) => node.path)).toEqual([
      "/repo/src/lib",
    ]);
    expect(lastState.childrenByPath.get("/repo/src/lib")?.map((node) => node.path)).toEqual([
      "/repo/src/lib/main.ts",
    ]);
    expect(publishCountAfter - publishCountBefore).toBeLessThanOrEqual(5);
  });

  it("does not reload ancestors that are already expanded and loaded", async () => {
    const snapshots: ProjectTreeControllerState[] = [];
    const loadDirectoryChildrenFn = vi.fn(async (workspaceRoot: string, directoryPath: string) => {
      if (workspaceRoot !== "/repo") {
        return [];
      }
      if (directoryPath === "/repo") {
        return [makeNode("src", "/repo/src", "directory")];
      }
      if (directoryPath === "/repo/src") {
        return [makeNode("lib", "/repo/src/lib", "directory")];
      }
      if (directoryPath === "/repo/src/lib") {
        return [makeNode("main.ts", "/repo/src/lib/main.ts", "file")];
      }
      return [];
    });
    const controller = createProjectTreeController(
      (state) => snapshots.push(state),
      { loadDirectoryChildrenFn },
    );

    await controller.loadProjectTreeRoot({
      workspaceRoot: "/repo",
      isSessionTabActive: false,
    });
    await controller.ensureExpandedForActiveFile("/repo", "/repo/src/lib/main.ts");
    loadDirectoryChildrenFn.mockClear();
    const publishCountBefore = snapshots.length;

    await controller.ensureExpandedForActiveFile("/repo", "/repo/src/lib/main.ts");

    expect(loadDirectoryChildrenFn).not.toHaveBeenCalled();
    expect(snapshots).toHaveLength(publishCountBefore);
  });

  it("loads ancestor directories in parallel, not sequentially", async () => {
    // Track whether two ancestor loads overlap in time. Under sequential
    // loading, the second load starts only after the first resolves.
    const activeLoads = new Set<string>();
    let maxConcurrent = 0;
    const loadDirectoryChildrenFn = vi.fn(async (_workspaceRoot: string, directoryPath: string) => {
      activeLoads.add(directoryPath);
      maxConcurrent = Math.max(maxConcurrent, activeLoads.size);
      await new Promise((resolve) => setTimeout(resolve, 10));
      activeLoads.delete(directoryPath);
      if (directoryPath === "/repo/src") {
        return [makeNode("lib", "/repo/src/lib", "directory")];
      }
      if (directoryPath === "/repo/src/lib") {
        return [makeNode("main.ts", "/repo/src/lib/main.ts", "file")];
      }
      return [];
    });
    const controller = createProjectTreeController(() => {}, { loadDirectoryChildrenFn });

    await controller.loadProjectTreeRoot({
      workspaceRoot: "/repo",
      isSessionTabActive: false,
    });
    await controller.ensureExpandedForActiveFile("/repo", "/repo/src/lib/main.ts");

    // Two ancestors (/repo/src and /repo/src/lib) must overlap — sequential
    // loading would never exceed 1 concurrent load.
    expect(maxConcurrent).toBeGreaterThanOrEqual(2);
  });

  it("resets state when workspace root is missing", async () => {
    const snapshots: ProjectTreeControllerState[] = [];
    const controller = createProjectTreeController((state) => snapshots.push(state), {
      loadDirectoryChildrenFn: vi.fn(async () => [makeNode("src", "/repo/src", "directory")]),
    });
    await controller.loadProjectTreeRoot({ workspaceRoot: "/repo", isSessionTabActive: false });
    await controller.loadProjectTreeRoot({ workspaceRoot: null, isSessionTabActive: false });

    const lastState = snapshots[snapshots.length - 1];
    expect(lastState.rootNodes).toEqual([]);
    expect(lastState.childrenByPath.size).toBe(0);
    expect(lastState.expandedPaths.size).toBe(0);
    expect(lastState.loadingPaths.size).toBe(0);
  });

  it("skips directory IO when root is already loaded for the same workspace", async () => {
    const loadDirectoryChildrenFn = vi.fn(async () => [
      makeNode("src", "/repo/src", "directory"),
    ]);
    const controller = createProjectTreeController(() => {}, { loadDirectoryChildrenFn });

    await controller.loadProjectTreeRoot({ workspaceRoot: "/repo", isSessionTabActive: false });
    await controller.loadProjectTreeRoot({ workspaceRoot: "/repo", isSessionTabActive: false });
    await controller.loadProjectTreeRoot({ workspaceRoot: "/repo", isSessionTabActive: true });

    expect(loadDirectoryChildrenFn).toHaveBeenCalledTimes(1);
  });

  it("publishes a cached workspace tree immediately without another root read", async () => {
    const loadDirectoryChildrenFn = vi.fn(async (workspaceRoot: string, directoryPath: string) => {
      if (directoryPath === workspaceRoot) {
        return [makeNode("src", `${workspaceRoot}/src`, "directory")];
      }
      return [makeNode("main.ts", `${directoryPath}/main.ts`, "file")];
    });
    const controller = createProjectTreeController(() => {}, { loadDirectoryChildrenFn });
    await controller.loadProjectTreeRoot({ workspaceRoot: "/a", isSessionTabActive: false });
    await controller.handleToggleProjectTreeDirectory("/a", "/a/src");
    await controller.loadProjectTreeRoot({ workspaceRoot: "/b", isSessionTabActive: false });
    loadDirectoryChildrenFn.mockClear();

    const restore = controller.loadProjectTreeRoot({
      workspaceRoot: "/a",
      isSessionTabActive: false,
    });
    expect(controller.getState().rootNodes.map((node) => node.path)).toEqual(["/a/src"]);
    expect(controller.getState().expandedPaths).toEqual(new Set(["/a/src"]));
    expect(controller.getState().childrenByPath.get("/a/src")?.[0]?.path).toBe(
      "/a/src/main.ts",
    );
    await restore;

    expect(loadDirectoryChildrenFn).not.toHaveBeenCalled();
  });

  it("bounds cached workspace snapshots with least-recently-used eviction", async () => {
    const loadDirectoryChildrenFn = vi.fn(async (workspaceRoot: string) => [
      makeNode("file", `${workspaceRoot}/file`, "file"),
    ]);
    const controller = createProjectTreeController(() => {}, {
      loadDirectoryChildrenFn,
      maxCachedRoots: 2,
    });
    for (const root of ["/a", "/b", "/c"]) {
      await controller.loadProjectTreeRoot({ workspaceRoot: root, isSessionTabActive: false });
    }
    expect(controller.getCachedRootCount()).toBe(2);
    loadDirectoryChildrenFn.mockClear();

    await controller.loadProjectTreeRoot({ workspaceRoot: "/a", isSessionTabActive: false });

    expect(loadDirectoryChildrenFn).toHaveBeenCalledTimes(1);
  });

  it("marks an inactive cached tree stale and refreshes it after publication", async () => {
    let aRootVersion = 1;
    const loadDirectoryChildrenFn = vi.fn(async (workspaceRoot: string, directoryPath: string) => {
      if (directoryPath === workspaceRoot) {
        const suffix = workspaceRoot === "/a" ? aRootVersion : 1;
        return [makeNode(`file-${suffix}`, `${workspaceRoot}/file-${suffix}`, "file")];
      }
      return [];
    });
    const controller = createProjectTreeController(() => {}, { loadDirectoryChildrenFn });
    await controller.loadProjectTreeRoot({ workspaceRoot: "/a", isSessionTabActive: false });
    await controller.loadProjectTreeRoot({ workspaceRoot: "/b", isSessionTabActive: false });
    aRootVersion = 2;
    controller.handleFilesystemChange("/b", "/a/file-1");

    const restore = controller.loadProjectTreeRoot({
      workspaceRoot: "/a",
      isSessionTabActive: false,
    });
    expect(controller.getState().rootNodes[0]?.path).toBe("/a/file-1");
    await restore;
    await vi.waitFor(() => expect(controller.getState().rootNodes[0]?.path).toBe("/a/file-2"));
  });

  it("ignores a slower root load from a previous workspace after a switch", async () => {
    let resolveUnity: (nodes: ProjectTreeNode[]) => void = () => {};
    const loadDirectoryChildrenFn = vi.fn(async (workspaceRoot: string) => {
      if (workspaceRoot === "/unity") {
        return await new Promise<ProjectTreeNode[]>((resolve) => {
          resolveUnity = resolve;
        });
      }
      return [makeNode("archero", "/notes/archero", "file")];
    });
    const snapshots: ProjectTreeControllerState[] = [];
    const controller = createProjectTreeController(
      (state) => snapshots.push(state),
      { loadDirectoryChildrenFn },
    );

    const unityLoad = controller.loadProjectTreeRoot({
      workspaceRoot: "/unity",
      isSessionTabActive: false,
    });
    await controller.loadProjectTreeRoot({
      workspaceRoot: "/notes",
      isSessionTabActive: false,
    });
    const afterNotes = snapshots[snapshots.length - 1];
    expect(afterNotes.rootNodes.map((node) => node.path)).toEqual(["/notes/archero"]);

    resolveUnity([makeNode("hub", "/unity/hub", "directory")]);
    await unityLoad;

    const afterStale = snapshots[snapshots.length - 1];
    expect(afterStale.rootNodes.map((node) => node.path)).toEqual(["/notes/archero"]);
  });

  it("reloads root when force is set", async () => {
    const loadDirectoryChildrenFn = vi.fn(async () => [
      makeNode("src", "/repo/src", "directory"),
    ]);
    const controller = createProjectTreeController(() => {}, { loadDirectoryChildrenFn });

    await controller.loadProjectTreeRoot({ workspaceRoot: "/repo", isSessionTabActive: false });
    await controller.refreshProjectTree("/repo", false);

    expect(loadDirectoryChildrenFn).toHaveBeenCalledTimes(2);
  });

  it("does not let a stale stale-directory root refresh overwrite a newer workspace", async () => {
    // Workspace A is cached with a stale root; re-entering A schedules a
    // background root reload. Switching to B before that reload resolves must
    // not let A's stale root listing overwrite B's tree.
    const reloadGate = { resolve: null as ((nodes: ProjectTreeNode[]) => void) | null };
    let aLoadCount = 0;
    const loadDirectoryChildrenFn = vi.fn(async (workspaceRoot: string) => {
      if (workspaceRoot === "/a") {
        // First load (initial) resolves immediately; subsequent loads block so
        // the cancel/switch can race the stale-directory reload.
        aLoadCount += 1;
        if (aLoadCount === 1) {
          return [makeNode("a-init", "/a/a-init", "file")];
        }
        return await new Promise<ProjectTreeNode[]>((resolve) => {
          reloadGate.resolve = resolve;
        });
      }
      return [makeNode("b-file", "/b/b-file", "file")];
    });
    const snapshots: ProjectTreeControllerState[] = [];
    const controller = createProjectTreeController((state) => snapshots.push(state), {
      loadDirectoryChildrenFn,
    });
    await controller.loadProjectTreeRoot({ workspaceRoot: "/a", isSessionTabActive: false });
    // Mark A's root stale while inactive, then switch away so A is cached but not active.
    controller.handleFilesystemChange("/b", "/a/a-init");
    await controller.loadProjectTreeRoot({ workspaceRoot: "/b", isSessionTabActive: false });
    // Re-enter A: publishes cached snapshot, schedules stale root reload (blocked).
    const restoreA = controller.loadProjectTreeRoot({
      workspaceRoot: "/a",
      isSessionTabActive: false,
    });
    expect(controller.getState().rootNodes[0]?.path).toBe("/a/a-init");
    await restoreA;
    // Switch to B before A's stale reload resolves.
    await controller.loadProjectTreeRoot({ workspaceRoot: "/b", isSessionTabActive: false });
    expect(controller.getState().rootNodes[0]?.path).toBe("/b/b-file");

    reloadGate.resolve?.([makeNode("a-stale", "/a/a-stale", "file")]);
    await vi.waitFor(() => undefined);

    const lastState = snapshots[snapshots.length - 1];
    expect(lastState.rootNodes.map((node) => node.path)).toEqual(["/b/b-file"]);
  });

  it("drops cached snapshots when showHidden changes so the next entry reloads", async () => {
    const loadDirectoryChildrenFn = vi.fn(async (workspaceRoot: string) => [
      makeNode("visible", `${workspaceRoot}/visible`, "file"),
    ]);
    const controller = createProjectTreeController(() => {}, { loadDirectoryChildrenFn });
    await controller.loadProjectTreeRoot({ workspaceRoot: "/a", isSessionTabActive: false });
    await controller.loadProjectTreeRoot({ workspaceRoot: "/b", isSessionTabActive: false });
    // Both workspaces are now cached.
    expect(controller.getCachedRootCount()).toBe(2);

    // Default is `true`; toggle to `false` to force a real change (and thus cache drop).
    controller.setShowHidden(false);
    loadDirectoryChildrenFn.mockClear();

    // Re-entering A must reload (cache was invalidated by the toggle), not republish.
    await controller.loadProjectTreeRoot({ workspaceRoot: "/a", isSessionTabActive: false });
    expect(loadDirectoryChildrenFn).toHaveBeenCalledTimes(1);
    expect(controller.getState().showHidden).toBe(false);
  });

  it("restoreExpandedPaths re-applies persisted folders and loads their children", async () => {
    const loadDirectoryChildrenFn = vi.fn(async (_root: string, dir: string) => {
      if (dir === "/repo") {
        return [makeNode("src", "/repo/src", "directory"), makeNode("docs", "/repo/docs", "directory")];
      }
      if (dir === "/repo/src") return [makeNode("main.ts", "/repo/src/main.ts", "file")];
      if (dir === "/repo/docs") return [makeNode("readme.md", "/repo/docs/readme.md", "file")];
      return [];
    });
    const controller = createProjectTreeController(() => {}, { loadDirectoryChildrenFn });
    await controller.loadProjectTreeRoot({ workspaceRoot: "/repo", isSessionTabActive: false });

    await controller.restoreExpandedPaths("/repo", ["/repo/src", "/repo/docs"]);

    const finalState = controller.getState();
    expect([...finalState.expandedPaths].sort()).toEqual(["/repo/docs", "/repo/src"]);
    expect(finalState.childrenByPath.get("/repo/src")?.map((n) => n.path)).toEqual([
      "/repo/src/main.ts",
    ]);
    expect(finalState.childrenByPath.get("/repo/docs")?.map((n) => n.path)).toEqual([
      "/repo/docs/readme.md",
    ]);
  });

  it("restoreExpandedPaths is a no-op when folders are already expanded", async () => {
    const loadDirectoryChildrenFn = vi.fn(async (_root: string, dir: string) => {
      if (dir === "/repo") return [makeNode("src", "/repo/src", "directory")];
      if (dir === "/repo/src") return [makeNode("main.ts", "/repo/src/main.ts", "file")];
      return [];
    });
    const controller = createProjectTreeController(() => {}, { loadDirectoryChildrenFn });
    await controller.loadProjectTreeRoot({ workspaceRoot: "/repo", isSessionTabActive: false });
    await controller.handleToggleProjectTreeDirectory("/repo", "/repo/src");
    loadDirectoryChildrenFn.mockClear();

    await controller.restoreExpandedPaths("/repo", ["/repo/src"]);

    expect(loadDirectoryChildrenFn).not.toHaveBeenCalled();
    expect([...controller.getState().expandedPaths]).toEqual(["/repo/src"]);
  });

  it("restoreExpandedPaths ignores out-of-root, non-string, and empty entries", async () => {
    const loadDirectoryChildrenFn = vi.fn(async (_root: string, dir: string) => {
      if (dir === "/repo") return [makeNode("src", "/repo/src", "directory")];
      if (dir === "/repo/src") return [makeNode("main.ts", "/repo/src/main.ts", "file")];
      return [];
    });
    const controller = createProjectTreeController(() => {}, { loadDirectoryChildrenFn });
    await controller.loadProjectTreeRoot({ workspaceRoot: "/repo", isSessionTabActive: false });

    await controller.restoreExpandedPaths("/repo", [
      "/repo/src",
      "/outside/other",
      5 as unknown as string,
      "",
    ]);

    expect([...controller.getState().expandedPaths]).toEqual(["/repo/src"]);
    expect(loadDirectoryChildrenFn).not.toHaveBeenCalledWith("/repo", "/outside/other");
  });

  it("restoreExpandedPaths does nothing before a root is loaded", async () => {
    const loadDirectoryChildrenFn = vi.fn(async () => []);
    const controller = createProjectTreeController(() => {}, { loadDirectoryChildrenFn });
    await controller.restoreExpandedPaths("/repo", ["/repo/src"]);
    expect(controller.getState().expandedPaths.size).toBe(0);
  });

  it("restoreExpandedPaths swallows a rejected child load for a stale persisted path", async () => {
    const loadDirectoryChildrenFn = vi.fn(async (_root: string, dir: string) => {
      if (dir === "/repo") return [makeNode("src", "/repo/src", "directory")];
      if (dir === "/repo/src") return [makeNode("main.ts", "/repo/src/main.ts", "file")];
      throw new Error("ENOENT");
    });
    const controller = createProjectTreeController(() => {}, { loadDirectoryChildrenFn });
    await controller.loadProjectTreeRoot({ workspaceRoot: "/repo", isSessionTabActive: false });

    // /repo/gone no longer resolves; restore must not throw.
    await expect(
      controller.restoreExpandedPaths("/repo", ["/repo/src", "/repo/gone"]),
    ).resolves.toBeUndefined();

    const finalState = controller.getState();
    // The good path loaded; the stale one stays expanded-but-empty.
    expect(finalState.childrenByPath.get("/repo/src")?.map((n) => n.path)).toEqual([
      "/repo/src/main.ts",
    ]);
    expect(finalState.expandedPaths.has("/repo/gone")).toBe(true);
    expect(finalState.expandedPaths.has("/repo/src")).toBe(true);
  });

  it("fires onExpandedPathsChange when a folder is toggled for the loaded workspace", async () => {
    const reported: { root: string; paths: string[] }[] = [];
    const loadDirectoryChildrenFn = vi.fn(async (_root: string, dir: string) => {
      if (dir === "/repo") return [makeNode("src", "/repo/src", "directory")];
      if (dir === "/repo/src") return [makeNode("main.ts", "/repo/src/main.ts", "file")];
      return [];
    });
    const controller = createProjectTreeController(() => {}, {
      loadDirectoryChildrenFn,
      onExpandedPathsChange: (root, paths) =>
        reported.push({ root, paths: [...paths].sort() }),
    });

    await controller.loadProjectTreeRoot({ workspaceRoot: "/repo", isSessionTabActive: false });
    // The post-load publish establishes a baseline without firing (empty set).
    expect(reported).toEqual([]);

    await controller.handleToggleProjectTreeDirectory("/repo", "/repo/src");

    expect(reported).toEqual([{ root: "/repo", paths: ["/repo/src"] }]);
  });

  it("does not fire onExpandedPathsChange for restore (it re-applies persisted paths)", async () => {
    const reported: { root: string; paths: string[] }[] = [];
    const loadDirectoryChildrenFn = vi.fn(async (_root: string, dir: string) => {
      if (dir === "/repo") return [makeNode("src", "/repo/src", "directory")];
      if (dir === "/repo/src") return [makeNode("main.ts", "/repo/src/main.ts", "file")];
      return [];
    });
    const controller = createProjectTreeController(() => {}, {
      loadDirectoryChildrenFn,
      onExpandedPathsChange: (root, paths) =>
        reported.push({ root, paths: [...paths].sort() }),
    });

    await controller.loadProjectTreeRoot({ workspaceRoot: "/repo", isSessionTabActive: false });
    await controller.restoreExpandedPaths("/repo", ["/repo/src"]);

    expect(reported).toEqual([]);
    // A subsequent genuine toggle still fires.
    await controller.handleToggleProjectTreeDirectory("/repo", "/repo/src"); // collapse
    expect(reported).toEqual([{ root: "/repo", paths: [] }]);
  });

  it("rechecks duplicate notifications without republishing unchanged listings", async () => {
    vi.useFakeTimers();
    try {
      const loadDirectoryChildrenFn = vi.fn(async (_root: string, dir: string) => {
        if (dir === "/repo") return [makeNode("src", "/repo/src", "directory")];
        return [makeNode("file.ts", "/repo/src/file.ts", "file")];
      });
      const publish = vi.fn();
      const controller = createProjectTreeController(publish, { loadDirectoryChildrenFn });
      await controller.loadProjectTreeRoot({ workspaceRoot: "/repo", isSessionTabActive: false });
      await controller.handleToggleProjectTreeDirectory("/repo", "/repo/src");
      await controller.reloadDirectories("/repo", ["/repo", "/repo/src"]);
      loadDirectoryChildrenFn.mockClear();
      publish.mockClear();

      controller.handleFilesystemChange("/repo", "/repo/src/file.ts");
      await vi.advanceTimersByTimeAsync(400);

      expect(loadDirectoryChildrenFn).toHaveBeenCalledTimes(2);
      expect(publish).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("reloads dirs after a later external change", async () => {
    vi.useFakeTimers();
    try {
      let version = 0;
      const loadDirectoryChildrenFn = vi.fn(async (_root: string, dir: string) => {
        if (dir === "/repo") return [makeNode("src", "/repo/src", "directory")];
        return [makeNode(`f${version}.ts`, `/repo/src/f${version}.ts`, "file")];
      });
      const controller = createProjectTreeController(() => {}, { loadDirectoryChildrenFn });
      await controller.loadProjectTreeRoot({ workspaceRoot: "/repo", isSessionTabActive: false });
      await controller.handleToggleProjectTreeDirectory("/repo", "/repo/src");
      await controller.reloadDirectories("/repo", ["/repo", "/repo/src"]);
      loadDirectoryChildrenFn.mockClear();

      // A later independent change also triggers an authoritative re-read.
      await vi.advanceTimersByTimeAsync(600);
      version = 1;
      controller.handleFilesystemChange("/repo", "/repo/src/file.ts");
      await vi.advanceTimersByTimeAsync(400);

      await vi.waitFor(() =>
        expect(loadDirectoryChildrenFn).toHaveBeenCalledWith("/repo", "/repo/src", {
          showHidden: true,
        }),
      );
      expect(controller.getState().childrenByPath.get("/repo/src")?.[0]?.path).toBe(
        "/repo/src/f1.ts",
      );
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("revalidateProjectTree", () => {
  function makeTree(files: Record<string, ProjectTreeNode[]>) {
    return vi.fn(async (workspaceRoot: string, directoryPath: string) => {
      if (workspaceRoot !== "/repo") {
        return [];
      }
      return files[directoryPath] ?? [];
    });
  }

  async function loadExpandedTree(
    loadDirectoryChildrenFn: ReturnType<typeof makeTree>,
    snapshots: ProjectTreeControllerState[],
    deps: Parameters<typeof createProjectTreeController>[1] = {},
  ) {
    const controller = createProjectTreeController((state) => snapshots.push(state), {
      loadDirectoryChildrenFn,
      ...deps,
    });
    await controller.loadProjectTreeRoot({
      workspaceRoot: "/repo",
      isSessionTabActive: false,
    });
    await controller.handleToggleProjectTreeDirectory("/repo", "/repo/src");
    return controller;
  }

  it("publishes nothing when no listing changed", async () => {
    const snapshots: ProjectTreeControllerState[] = [];
    const loadDirectoryChildrenFn = makeTree({
      "/repo": [makeNode("src", "/repo/src", "directory")],
      "/repo/src": [makeNode("main.ts", "/repo/src/main.ts", "file")],
    });
    const controller = await loadExpandedTree(loadDirectoryChildrenFn, snapshots);
    const publishCountBefore = snapshots.length;

    const changed = await controller.revalidateProjectTree("/repo", { force: true });

    expect(changed).toBe(false);
    expect(snapshots.length).toBe(publishCountBefore);
  });

  it("re-lists the root and expanded folders and publishes once on a real change", async () => {
    const snapshots: ProjectTreeControllerState[] = [];
    const listings: Record<string, ProjectTreeNode[]> = {
      "/repo": [makeNode("src", "/repo/src", "directory")],
      "/repo/src": [makeNode("main.ts", "/repo/src/main.ts", "file")],
    };
    const loadDirectoryChildrenFn = makeTree(listings);
    const controller = await loadExpandedTree(loadDirectoryChildrenFn, snapshots);
    const publishCountBefore = snapshots.length;

    listings["/repo/src"] = [
      makeNode("main.ts", "/repo/src/main.ts", "file"),
      makeNode("added.ts", "/repo/src/added.ts", "file"),
    ];
    const changed = await controller.revalidateProjectTree("/repo", { force: true });

    expect(changed).toBe(true);
    expect(snapshots.length - publishCountBefore).toBe(1);
    const lastState = snapshots[snapshots.length - 1];
    expect(lastState.childrenByPath.get("/repo/src")?.map((node) => node.name)).toEqual([
      "main.ts",
      "added.ts",
    ]);
    // The expansion survives: the tree is patched, never rebuilt.
    expect(lastState.expandedPaths.has("/repo/src")).toBe(true);
  });

  it("drops cached listings for the directories it is about to re-read", async () => {
    const snapshots: ProjectTreeControllerState[] = [];
    const invalidateDirectoryCache = vi.fn();
    const loadDirectoryChildrenFn = makeTree({
      "/repo": [makeNode("src", "/repo/src", "directory")],
      "/repo/src": [],
    });
    const controller = await loadExpandedTree(loadDirectoryChildrenFn, snapshots, {
      invalidateDirectoryCache,
    });

    await controller.revalidateProjectTree("/repo", { force: true });

    expect(invalidateDirectoryCache).toHaveBeenCalledWith(["/repo", "/repo/src"]);
  });

  it("throttles automatic passes and skips the one right after a cold load", async () => {
    const snapshots: ProjectTreeControllerState[] = [];
    const loadDirectoryChildrenFn = makeTree({
      "/repo": [makeNode("src", "/repo/src", "directory")],
      "/repo/src": [],
    });
    const controller = await loadExpandedTree(loadDirectoryChildrenFn, snapshots);
    loadDirectoryChildrenFn.mockClear();

    // The root was just loaded from disk, so the automatic pass is a no-op.
    expect(await controller.revalidateProjectTree("/repo")).toBe(false);
    expect(loadDirectoryChildrenFn).not.toHaveBeenCalled();
  });

  it("ignores roots that are not the loaded one", async () => {
    const snapshots: ProjectTreeControllerState[] = [];
    const loadDirectoryChildrenFn = makeTree({
      "/repo": [makeNode("src", "/repo/src", "directory")],
      "/repo/src": [],
    });
    const controller = await loadExpandedTree(loadDirectoryChildrenFn, snapshots);
    loadDirectoryChildrenFn.mockClear();

    expect(await controller.revalidateProjectTree("/other", { force: true })).toBe(false);
    expect(loadDirectoryChildrenFn).not.toHaveBeenCalled();
  });

  it("keeps the loaded children while a manual refresh re-lists them", async () => {
    const snapshots: ProjectTreeControllerState[] = [];
    const loadDirectoryChildrenFn = makeTree({
      "/repo": [makeNode("src", "/repo/src", "directory")],
      "/repo/src": [makeNode("main.ts", "/repo/src/main.ts", "file")],
    });
    const controller = await loadExpandedTree(loadDirectoryChildrenFn, snapshots);
    const publishCountBefore = snapshots.length;

    await controller.refreshProjectTree("/repo", false);

    // No publish during the refresh ever exposed an emptied `childrenByPath`,
    // which is what made the panel collapse and lose its scroll position.
    const clearedChildren = snapshots
      .slice(publishCountBefore)
      .filter((state) => state.childrenByPath.size === 0);
    expect(clearedChildren).toEqual([]);
  });
});

it("collapses every level, preserves listings and reports the empty persisted expansion", async () => {
  const reported = vi.fn();
  const controller = createProjectTreeController(() => {}, {
    loadDirectoryChildrenFn: async (_root, dir) => dir === "/repo" ? [makeNode("docs", "/repo/docs", "directory")] : [makeNode("sub", "/repo/docs/sub", "directory")],
    onExpandedPathsChange: reported,
  });
  await controller.loadProjectTreeRoot({ workspaceRoot: "/repo", isSessionTabActive: false });
  await controller.handleToggleProjectTreeDirectory("/repo", "/repo/docs");
  await controller.handleToggleProjectTreeDirectory("/repo", "/repo/docs/sub");
  controller.collapseAll();
  expect(controller.getState().expandedPaths.size).toBe(0);
  expect(controller.getState().childrenByPath.has("/repo/docs")).toBe(true);
  expect(reported).toHaveBeenLastCalledWith("/repo", []);
});

it('releases closed project trees and blocks late root-load cache restoration', async () => {
  let finish!: (nodes: ProjectTreeNode[])=>void;
  const controller=createProjectTreeController(()=>{}, {loadDirectoryChildrenFn:vi.fn(()=>new Promise<ProjectTreeNode[]>(done=>{finish=done;}))});
  controller.retainRoots(['/closed']);
  const pending=controller.loadProjectTreeRoot({workspaceRoot:'/closed',isSessionTabActive:false});
  controller.retainRoots([]);finish([makeNode('a.txt','/closed/a.txt','file')]);await pending;
  expect(controller.getCachedRootCount()).toBe(0);
  expect(controller.getState().rootNodes).toEqual([]);
});
