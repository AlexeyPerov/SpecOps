import { describe, expect, it } from "vitest";
import {
  enumerateCatalogWorkspaceFiles,
  enumerateOpenableWorkspaceFiles,
  joinDirectoryPath,
  type WorkspaceListEntry,
  normalizeWorkspaceRoot,
  relativePathFromRoot,
  shouldSkipDirectoryEntry,
  shouldSkipFileEntry,
  shouldSkipHeavyDirectoryName,
} from "./workspaceTraversal";

describe("workspaceTraversal policy", () => {
  it("skips hidden/heavy directories and hidden files", () => {
    expect(shouldSkipDirectoryEntry({ name: ".git", isDirectory: true, isFile: false })).toBe(true);
    expect(
      shouldSkipDirectoryEntry({ name: "node_modules", isDirectory: true, isFile: false }),
    ).toBe(true);
    expect(shouldSkipHeavyDirectoryName("dist")).toBe(true);
    expect(shouldSkipFileEntry({ name: ".env", isDirectory: false, isFile: true })).toBe(true);
  });

  it("computes relative paths from a normalized root", () => {
    expect(relativePathFromRoot("/ws/src/a.ts", "/ws")).toBe("src/a.ts");
    expect(relativePathFromRoot("/ws", "/ws")).toBe("");
    expect(joinDirectoryPath("/ws/", "a.ts")).toBe("/ws/a.ts");
  });

  it("preserves path casing while still matching case-insensitively", () => {
    expect(normalizeWorkspaceRoot("/Users/Me/Ws/")).toBe("/Users/Me/Ws");
    expect(relativePathFromRoot("/Users/Me/Ws/Src/A.ts", "/Users/Me/Ws")).toBe("Src/A.ts");
    expect(relativePathFromRoot("/users/me/ws/Src/A.ts", "/Users/Me/Ws")).toBe("Src/A.ts");
  });
});

describe("enumerateOpenableWorkspaceFiles", () => {
  const dir = (name: string): WorkspaceListEntry => ({ name, isDirectory: true, isFile: false });
  const file = (name: string): WorkspaceListEntry => ({ name, isDirectory: false, isFile: true });
  const tree: Record<string, WorkspaceListEntry[]> = {
    "/ws": [dir("src"), dir("docs"), dir("node_modules"), dir("locked"), file("README.md")],
    "/ws/src": [dir("lib"), file("main.ts"), file("image.bin")],
    "/ws/src/lib": [file("util.ts")],
    "/ws/docs": [file("guide.md")],
  };

  it("lists openable files across the tree with bounded concurrent reads", async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const readDir = async (path: string) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 1));
      inFlight -= 1;
      const entries = tree[path];
      if (!entries) throw new Error("denied");
      return entries;
    };
    const result = await enumerateOpenableWorkspaceFiles("/ws", { readDir });
    expect(result.cancelled).toBe(false);
    expect(result.paths).toEqual([
      "/ws/docs/guide.md",
      "/ws/README.md",
      "/ws/src/lib/util.ts",
      "/ws/src/main.ts",
    ].sort((a, b) => a.localeCompare(b)));
    expect(result.partialErrors).toEqual(["/ws/locked"]);
    expect(maxInFlight).toBeGreaterThan(1);
    expect(maxInFlight).toBeLessThanOrEqual(8);
  });

  it("reports cancellation and stops reading", async () => {
    let cancelled = false;
    const reads: string[] = [];
    const readDir = async (path: string) => {
      reads.push(path);
      cancelled = true;
      return tree[path] ?? [];
    };
    const result = await enumerateOpenableWorkspaceFiles("/ws", {
      readDir,
      isCancelled: () => cancelled,
    });
    expect(result).toEqual({ paths: [], partialErrors: [], cancelled: true });
    expect(reads).toEqual(["/ws"]);
  });
});

it("excludes pipes and sockets from the searchable file catalog", async () => {
  const result = await enumerateOpenableWorkspaceFiles("/ws", { readDir: async () => [
    { name: "pipe", isFile: false, isDirectory: false },
    { name: "a.ts", isFile: true, isDirectory: false },
  ] });
  expect(result.paths).toEqual(["/ws/a.ts"]);
});

describe("enumerateCatalogWorkspaceFiles", () => {
  it("lists every openable file, not only known languages, and leaves binaries out", async () => {
    const file = (name: string): WorkspaceListEntry => ({ name, isDirectory: false, isFile: true });
    const result = await enumerateCatalogWorkspaceFiles("/ws", {
      readDir: async () => [
        file("Main.java"),
        file("App.kt"),
        file("main.c"),
        file("styles.scss"),
        file("Game.csproj"),
        file("config.ini"),
        file("logo.png"),
        file("manual.pdf"),
        file("bundle.zip"),
        file("font.woff2"),
        file("Native.dll"),
      ],
    });
    expect(result.paths).toEqual([
      "/ws/App.kt",
      "/ws/config.ini",
      "/ws/Game.csproj",
      "/ws/logo.png",
      "/ws/main.c",
      "/ws/Main.java",
      "/ws/manual.pdf",
      "/ws/styles.scss",
    ].sort((a, b) => a.localeCompare(b)));
  });
});
