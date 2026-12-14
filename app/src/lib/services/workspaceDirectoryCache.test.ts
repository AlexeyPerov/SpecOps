import { describe, expect, it, vi } from "vitest";
import { createCachedWorkspaceTraversal, createWorkspaceDirectoryCache } from "./workspaceDirectoryCache";
import type { DirEntry } from "@tauri-apps/plugin-fs";

describe("createWorkspaceDirectoryCache", () => {
  it("memoizes readDir results by normalized path", async () => {
    const readDirFn = vi.fn(async (path: string) => [
      { name: "a.ts", isDirectory: false, isFile: true, isSymlink: false, path: `${path}/a.ts` },
    ]);
    const cache = createWorkspaceDirectoryCache({ readDirFn });

    await cache.readDir("/ws");
    await cache.readDir("/ws/");
    await cache.readDir("/ws");

    expect(readDirFn).toHaveBeenCalledTimes(1);
    expect(readDirFn).toHaveBeenCalledWith("/ws");
  });

  it("coalesces concurrent readDir calls for the same path", async () => {
    let resolveRead!: (value: DirEntry[]) => void;
    const readDirFn = vi.fn(
      () =>
        new Promise<DirEntry[]>((resolve) => {
          resolveRead = resolve;
        }),
    );
    const cache = createWorkspaceDirectoryCache({ readDirFn });

    const first = cache.readDir("/ws");
    const second = cache.readDir("/ws");
    resolveRead([{ name: "a.ts", isDirectory: false, isFile: true, isSymlink: false }]);
    const [a, b] = await Promise.all([first, second]);

    expect(readDirFn).toHaveBeenCalledTimes(1);
    expect(a).toBe(b);
  });

  it("invalidates cached directories", async () => {
    const readDirFn = vi.fn(async () => [
      { name: "a.ts", isDirectory: false, isFile: true, isSymlink: false },
    ]);
    const cache = createWorkspaceDirectoryCache({ readDirFn });

    await cache.readDir("/ws");
    cache.invalidate(["/ws"]);
    await cache.readDir("/ws");

    expect(readDirFn).toHaveBeenCalledTimes(2);
  });

  it("evicts oldest entries when over maxEntries", async () => {
    const readDirFn = vi.fn(async (path: string) => [
      { name: "a.ts", isDirectory: false, isFile: true, isSymlink: false, path: `${path}/a.ts` },
    ]);
    const cache = createWorkspaceDirectoryCache({ readDirFn, maxEntries: 2 });

    await cache.readDir("/ws/a");
    await cache.readDir("/ws/b");
    await cache.readDir("/ws/c");

    expect(cache.size()).toBe(2);
    await cache.readDir("/ws/a");
    expect(readDirFn).toHaveBeenCalledWith("/ws/a");
    // First /ws/a was evicted; third call to /ws/a is a miss.
    expect(readDirFn.mock.calls.filter((call) => call[0] === "/ws/a")).toHaveLength(2);
  });

  it("discards in-flight listings invalidated before they settle", async () => {
    let resolveFirst!: (value: unknown[]) => void;
    const readDirFn = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<unknown[]>((resolve) => {
            resolveFirst = resolve;
          }),
      )
      .mockResolvedValueOnce([
        { name: "fresh.ts", isDirectory: false, isFile: true, isSymlink: false },
      ]);
    const cache = createWorkspaceDirectoryCache({ readDirFn });

    const pending = cache.readDir("/ws");
    cache.invalidate(["/ws"]);
    resolveFirst([{ name: "stale.ts", isDirectory: false, isFile: true, isSymlink: false }]);
    const result = await pending;

    expect(result[0]?.name).toBe("fresh.ts");
    expect(readDirFn).toHaveBeenCalledTimes(2);
    expect(cache.size()).toBe(1);
  });

  it("invalidateUnder drops only listings at or under the prefix", async () => {
    const readDirFn = vi.fn(async (path: string) => [
      { name: "a.ts", isDirectory: false, isFile: true, isSymlink: false, path: `${path}/a.ts` },
    ]);
    const cache = createWorkspaceDirectoryCache({ readDirFn });

    // Populate listings across two workspaces.
    await cache.readDir("/ws-a");
    await cache.readDir("/ws-a/src");
    await cache.readDir("/ws-b");
    await cache.readDir("/ws-b/src");
    expect(cache.size()).toBe(4);

    // Invalidate only under /ws-a — /ws-b must survive.
    cache.invalidateUnder("/ws-a");
    expect(cache.size()).toBe(2);

    // Re-reading /ws-a hits disk; /ws-b is still cached.
    await cache.readDir("/ws-a");
    await cache.readDir("/ws-b/src");
    const calls = readDirFn.mock.calls as unknown as [string][];
    const callsByPath = calls.map((call) => call[0]);
    expect(callsByPath.filter((path) => path === "/ws-a")).toHaveLength(2);
    expect(callsByPath.filter((path) => path === "/ws-b/src")).toHaveLength(1);
  });

  it("invalidateUnder does not match paths that merely share a name prefix", async () => {
    const readDirFn = vi.fn(async (path: string) => [
      { name: "a.ts", isDirectory: false, isFile: true, isSymlink: false, path: `${path}/a.ts` },
    ]);
    const cache = createWorkspaceDirectoryCache({ readDirFn });

    await cache.readDir("/ws");
    await cache.readDir("/ws-backup");
    expect(cache.size()).toBe(2);

    cache.invalidateUnder("/ws");
    // /ws-backup shares the string prefix "/ws" but is not under "/ws/".
    expect(cache.size()).toBe(1);
    await cache.readDir("/ws-backup");
    const calls = readDirFn.mock.calls as unknown as [string][];
    expect(calls.filter((call) => call[0] === "/ws-backup")).toHaveLength(1);
  });
  it('drops a closed root and does not repopulate it from an outstanding read', async () => {
    let resolve!: (entries: never[]) => void;
    const readDirFn = vi.fn(() => new Promise<never[]>(done => { resolve = done; }));
    const cache = createWorkspaceDirectoryCache({readDirFn});
    cache.retainRoots(['/closed','/open']);
    const pending = cache.readDir('/closed');
    cache.retainRoots(['/open']); resolve([]); await pending;
    expect(cache.size()).toBe(0); expect(readDirFn).toHaveBeenCalledTimes(1);
  });

});

describe("createCachedWorkspaceTraversal", () => {
  it("builds the catalog with the native listing when one is provided", async () => {
    const cache = createWorkspaceDirectoryCache({ readDirFn: vi.fn(async () => []) });
    const listCatalogFilesNative = vi.fn(async () => ({ paths: ["/ws/a.ts"], partialErrors: [], cancelled: false }));
    const traversal = createCachedWorkspaceTraversal({ cache, listCatalogFilesNative });
    const isCancelled = () => false;
    await expect(traversal.enumerate("/ws", { isCancelled })).resolves.toMatchObject({ paths: ["/ws/a.ts"] });
    expect(listCatalogFilesNative).toHaveBeenCalledWith("/ws", { isCancelled });
  });
});
