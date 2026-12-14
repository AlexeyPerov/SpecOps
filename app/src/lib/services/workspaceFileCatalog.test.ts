import { afterEach, describe, expect, it, vi } from "vitest";
import { createWorkspaceFileCatalog } from "./workspaceFileCatalog";
import { normalizePathSync } from "./diskFingerprint";
import type { EnumerateOpenableFilesResult } from "./workspaceTraversal";
import { parseIgnoreFile } from "./ignorePatterns";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

describe("createWorkspaceFileCatalog", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("does not enumerate until ensureReady is called", async () => {
    const enumerate = vi.fn(async () => ({
      paths: ["/ws/a.ts"],
      partialErrors: [],
      cancelled: false,
    }));
    const catalog = createWorkspaceFileCatalog({ enumerate });
    catalog.setWorkspaceRoot("/ws");
    expect(catalog.getSnapshot().status).toBe("idle");
    expect(enumerate).not.toHaveBeenCalled();

    catalog.ensureReady();
    await vi.waitFor(() => expect(catalog.getSnapshot().status).toBe("ready"));
    expect(enumerate).toHaveBeenCalledTimes(1);
    catalog.dispose();
  });

  it("enumerates entries with relative paths and skips content reads", async () => {
    const enumerate = vi.fn(async () => ({
      paths: ["/ws/src/a.ts", "/ws/readme"],
      partialErrors: ["/ws/locked"],
      cancelled: false,
    }));
    const catalog = createWorkspaceFileCatalog({ enumerate });
    catalog.setWorkspaceRoot("/ws");
    catalog.ensureReady();
    await vi.waitFor(() => expect(catalog.getSnapshot().status).toBe("ready"));

    const snap = catalog.getSnapshot();
    expect(snap.entries).toEqual([
      expect.objectContaining({
        absolutePath: expect.stringMatching(/\/ws\/src\/a\.ts$/),
        relativePath: "src/a.ts",
        basename: "a.ts",
      }),
      expect.objectContaining({
        relativePath: "readme",
        basename: "readme",
      }),
    ]);
    expect(snap.partialErrors).toEqual(["/ws/locked"]);
    expect(catalog.getOpenablePaths()).toHaveLength(2);
    expect(enumerate).toHaveBeenCalledTimes(1);
    catalog.dispose();
  });

  it("preserves path casing in entries while folding the comparison key", async () => {
    const enumerate = vi.fn(async () => ({
      paths: ["/Users/Me/Ws/Src/App.ts"],
      partialErrors: [],
      cancelled: false,
    }));
    const catalog = createWorkspaceFileCatalog({ enumerate });
    catalog.setWorkspaceRoot("/Users/Me/Ws");
    catalog.ensureReady();
    await vi.waitFor(() => expect(catalog.getSnapshot().status).toBe("ready"));

    const snap = catalog.getSnapshot();
    expect(snap.entries[0]).toMatchObject({
      absolutePath: "/Users/Me/Ws/Src/App.ts",
      relativePath: "Src/App.ts",
      basename: "App.ts",
      directory: "/Users/Me/Ws/Src",
    });
    expect(snap.entries[0]!.key).toBe(normalizePathSync("/Users/Me/Ws/Src/App.ts"));
    catalog.dispose();
  });

  it("suppresses stale enumeration when a newer generation finishes first", async () => {
    const first = deferred<EnumerateOpenableFilesResult>();
    const second = deferred<EnumerateOpenableFilesResult>();
    let call = 0;
    const enumerate = vi.fn((_root: string, options: { isCancelled: () => boolean }) => {
      call += 1;
      if (call === 1) {
        return first.promise.then((result) => {
          // Simulate slow walk checking cancellation before apply
          if (options.isCancelled()) {
            return { paths: [], partialErrors: [], cancelled: true };
          }
          return result;
        });
      }
      return second.promise;
    });

    const catalog = createWorkspaceFileCatalog({ enumerate });
    catalog.setWorkspaceRoot("/ws-a");
    catalog.ensureReady();
    catalog.setWorkspaceRoot("/ws-b");
    catalog.ensureReady();

    second.resolve({
      paths: ["/ws-b/new.ts"],
      partialErrors: [],
      cancelled: false,
    });
    await vi.waitFor(() => expect(catalog.getSnapshot().status).toBe("ready"));
    expect(catalog.getSnapshot().workspaceRoot).toMatch(/ws-b$/);
    expect(catalog.getOpenablePaths()?.some((p) => p.endsWith("new.ts"))).toBe(true);

    first.resolve({
      paths: ["/ws-a/old.ts"],
      partialErrors: [],
      cancelled: false,
    });
    await Promise.resolve();
    expect(catalog.getOpenablePaths()?.some((p) => p.endsWith("old.ts"))).toBe(false);
    catalog.dispose();
  });

  it("clears state on dispose and ignores later completions", async () => {
    const pending = deferred<EnumerateOpenableFilesResult>();
    const enumerate = vi.fn(() => pending.promise);
    const catalog = createWorkspaceFileCatalog({ enumerate });
    catalog.setWorkspaceRoot("/ws");
    catalog.ensureReady();
    catalog.dispose();
    expect(catalog.getSnapshot().status).toBe("idle");
    expect(catalog.getOpenablePaths()).toBeNull();

    pending.resolve({ paths: ["/ws/a.ts"], partialErrors: [], cancelled: false });
    await Promise.resolve();
    expect(catalog.getSnapshot().entries).toEqual([]);
  });

  it("debounces watcher invalidation into one rebuild", async () => {
    vi.useFakeTimers();
    const enumerate = vi.fn(async () => ({
      paths: ["/ws/a.ts"],
      partialErrors: [],
      cancelled: false,
    }));
    const catalog = createWorkspaceFileCatalog({
      enumerate,
      invalidateDebounceMs: 50,
    });
    catalog.setWorkspaceRoot("/ws");
    catalog.ensureReady();
    await vi.waitFor(() => expect(catalog.getSnapshot().status).toBe("ready"));
    expect(enumerate).toHaveBeenCalledTimes(1);

    catalog.notifyFilesystemChange("/ws/a.ts");
    catalog.notifyFilesystemChange("/ws/b.ts");
    catalog.notifyFilesystemChange("/ws/c.ts");
    expect(enumerate).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(50);
    await vi.waitFor(() => expect(enumerate).toHaveBeenCalledTimes(2));
    catalog.dispose();
  });

  it("records non-fatal partial directory errors without failing the catalog", async () => {
    const catalog = createWorkspaceFileCatalog({
      enumerate: async () => ({
        paths: ["/ws/ok.ts"],
        partialErrors: ["/ws/unreadable"],
        cancelled: false,
      }),
    });
    catalog.setWorkspaceRoot("/ws");
    catalog.ensureReady();
    await vi.waitFor(() => expect(catalog.getSnapshot().status).toBe("ready"));
    expect(catalog.getSnapshot().partialErrors).toEqual(["/ws/unreadable"]);
    expect(catalog.getSnapshot().errorMessage).toBeNull();
    catalog.dispose();
  });

  it("passes isCancelled that flips when workspace changes", async () => {
    const seen: boolean[] = [];
    const pending = deferred<EnumerateOpenableFilesResult>();
    const enumerate = vi.fn((_root: string, options: { isCancelled: () => boolean }) => {
      seen.push(options.isCancelled());
      return pending.promise.then((result) => {
        seen.push(options.isCancelled());
        return options.isCancelled()
          ? { paths: [], partialErrors: [], cancelled: true }
          : result;
      });
    });
    const catalog = createWorkspaceFileCatalog({ enumerate });
    catalog.setWorkspaceRoot("/ws");
    catalog.ensureReady();
    catalog.setWorkspaceRoot(null);
    pending.resolve({ paths: ["/ws/a.ts"], partialErrors: [], cancelled: false });
    await Promise.resolve();
    expect(seen[0]).toBe(false);
    expect(seen[1]).toBe(true);
    expect(catalog.getSnapshot().status).toBe("idle");
    catalog.dispose();
  });

  it("incrementally removes an entry on a 'remove' watcher event without a rebuild", async () => {
    vi.useFakeTimers();
    const enumerate = vi.fn(async () => ({
      paths: ["/ws/a.ts", "/ws/b.ts"],
      partialErrors: [],
      cancelled: false,
    }));
    const catalog = createWorkspaceFileCatalog({
      enumerate,
      invalidateDebounceMs: 50,
    });
    catalog.setWorkspaceRoot("/ws");
    catalog.ensureReady();
    await vi.waitFor(() => expect(catalog.getSnapshot().status).toBe("ready"));
    expect(catalog.getSnapshot().entries).toHaveLength(2);

    catalog.notifyFilesystemChange("/ws/a.ts", "remove");
    // Synchronous removal — no debounce timer should fire.
    const snap = catalog.getSnapshot();
    expect(snap.entries).toHaveLength(1);
    expect(snap.entries.every((e) => !e.absolutePath.endsWith("a.ts"))).toBe(true);
    expect(catalog.getDiagnostics().incrementalRemoves).toBe(1);

    await vi.advanceTimersByTimeAsync(100);
    // No rebuild was scheduled.
    expect(enumerate).toHaveBeenCalledTimes(1);
    catalog.dispose();
    vi.useRealTimers();
  });

  it("incrementally adds an openable file on a 'create' watcher event without a rebuild", async () => {
    vi.useFakeTimers();
    const enumerate = vi.fn(async () => ({
      paths: ["/ws/a.ts"],
      partialErrors: [],
      cancelled: false,
    }));
    const catalog = createWorkspaceFileCatalog({
      enumerate,
      invalidateDebounceMs: 50,
    });
    catalog.setWorkspaceRoot("/ws");
    catalog.ensureReady();
    await vi.waitFor(() => expect(catalog.getSnapshot().status).toBe("ready"));

    catalog.notifyFilesystemChange("/ws/new.ts", "create");
    const snap = catalog.getSnapshot();
    expect(snap.entries.some((e) => e.absolutePath.endsWith("new.ts"))).toBe(true);
    expect(catalog.getDiagnostics().incrementalAdds).toBe(1);

    await vi.advanceTimersByTimeAsync(100);
    expect(enumerate).toHaveBeenCalledTimes(1);
    catalog.dispose();
    vi.useRealTimers();
  });

  it("ignores creates under skipped directories without rebuilding", async () => {
    vi.useFakeTimers();
    const enumerate = vi.fn(async () => ({
      paths: ["/ws/a.ts"],
      partialErrors: [],
      cancelled: false,
    }));
    const catalog = createWorkspaceFileCatalog({
      enumerate,
      invalidateDebounceMs: 50,
    });
    catalog.setWorkspaceRoot("/ws");
    catalog.ensureReady();
    await vi.waitFor(() => expect(catalog.getSnapshot().status).toBe("ready"));

    catalog.notifyFilesystemChange("/ws/node_modules/left-pad/index.js", "create");
    catalog.notifyFilesystemChange("/ws/.git/config", "create");
    catalog.notifyFilesystemChange("/ws/dist/bundle.js", "create");

    expect(catalog.getSnapshot().entries).toHaveLength(1);
    expect(catalog.getDiagnostics().incrementalAdds).toBe(0);

    await vi.advanceTimersByTimeAsync(100);
    expect(enumerate).toHaveBeenCalledTimes(1);
    catalog.dispose();
    vi.useRealTimers();
  });

  it("falls back to a debounced rebuild for 'rename'/'other' kinds without statPath", async () => {
    vi.useFakeTimers();
    const enumerate = vi.fn(async () => ({
      paths: ["/ws/a.ts"],
      partialErrors: [],
      cancelled: false,
    }));
    const catalog = createWorkspaceFileCatalog({
      enumerate,
      invalidateDebounceMs: 50,
    });
    catalog.setWorkspaceRoot("/ws");
    catalog.ensureReady();
    await vi.waitFor(() => expect(catalog.getSnapshot().status).toBe("ready"));
    expect(enumerate).toHaveBeenCalledTimes(1);

    catalog.notifyFilesystemChange("/ws/a.ts", "modify");
    catalog.notifyFilesystemChange("/ws/b.ts", "rename");
    catalog.notifyFilesystemChange("/ws/c.ts", "other");
    expect(enumerate).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(50);
    await vi.waitFor(() => expect(enumerate).toHaveBeenCalledTimes(2));
    expect(catalog.getDiagnostics().debouncedRebuilds).toBeGreaterThanOrEqual(1);
    catalog.dispose();
    vi.useRealTimers();
  });

  it("ignores 'modify' events once ready", async () => {
    vi.useFakeTimers();
    const enumerate = vi.fn(async () => ({
      paths: ["/ws/a.ts"],
      partialErrors: [],
      cancelled: false,
    }));
    const catalog = createWorkspaceFileCatalog({ enumerate, invalidateDebounceMs: 50 });
    catalog.setWorkspaceRoot("/ws");
    catalog.ensureReady();
    await vi.waitFor(() => expect(catalog.getSnapshot().status).toBe("ready"));
    const listener = vi.fn();
    catalog.subscribe(listener);

    catalog.notifyFilesystemChange("/ws/a.ts", "modify");
    catalog.notifyFilesystemChange("/ws/src", "modify");
    await vi.advanceTimersByTimeAsync(100);
    expect(enumerate).toHaveBeenCalledTimes(1);
    expect(listener).not.toHaveBeenCalled();
    catalog.dispose();
    vi.useRealTimers();
  });

  it("resolves renames and unknown creates with statPath instead of rebuilding", async () => {
    vi.useFakeTimers();
    const enumerate = vi.fn(async () => ({
      paths: ["/ws/a.ts", "/ws/b.ts"],
      partialErrors: [],
      cancelled: false,
    }));
    const disk: Record<string, "file" | "directory" | "missing"> = {
      "/ws/a.ts": "file",
      "/ws/a.ts.x1.tmp": "missing",
      "/ws/b.ts": "missing",
      "/ws/c.ts": "file",
      "/ws/out.o": "file",
    };
    const statPath = vi.fn(async (path: string) => disk[path] ?? null);
    const catalog = createWorkspaceFileCatalog({ enumerate, invalidateDebounceMs: 50, statPath });
    catalog.setWorkspaceRoot("/ws");
    catalog.ensureReady();
    await vi.waitFor(() => expect(catalog.getSnapshot().status).toBe("ready"));

    // Atomic save: temp file renamed over the target.
    catalog.notifyFilesystemChange("/ws/a.ts.x1.tmp", "rename");
    catalog.notifyFilesystemChange("/ws/a.ts", "rename");
    // Moved away, moved in, non-openable create.
    catalog.notifyFilesystemChange("/ws/b.ts", "rename");
    catalog.notifyFilesystemChange("/ws/c.ts", "rename");
    catalog.notifyFilesystemChange("/ws/out.o", "create");
    await vi.advanceTimersByTimeAsync(100);

    expect(catalog.getSnapshot().entries.map((e) => e.absolutePath)).toEqual([
      "/ws/a.ts",
      "/ws/c.ts",
    ]);
    expect(enumerate).toHaveBeenCalledTimes(1);
    catalog.dispose();
    vi.useRealTimers();
  });

  it("rebuilds when a renamed or created path is a directory", async () => {
    vi.useFakeTimers();
    const enumerate = vi.fn(async () => ({
      paths: ["/ws/a.ts"],
      partialErrors: [],
      cancelled: false,
    }));
    const statPath = vi.fn(async () => "directory" as const);
    const catalog = createWorkspaceFileCatalog({ enumerate, invalidateDebounceMs: 50, statPath });
    catalog.setWorkspaceRoot("/ws");
    catalog.ensureReady();
    await vi.waitFor(() => expect(catalog.getSnapshot().status).toBe("ready"));

    catalog.notifyFilesystemChange("/ws/moved", "rename");
    await vi.advanceTimersByTimeAsync(60);
    await vi.waitFor(() => expect(enumerate).toHaveBeenCalledTimes(2));
    catalog.dispose();
    vi.useRealTimers();
  });

  it("ignores a stale rename stat superseded by a later remove", async () => {
    vi.useFakeTimers();
    const enumerate = vi.fn(async () => ({
      paths: ["/ws/a.ts"],
      partialErrors: [],
      cancelled: false,
    }));
    const stat = deferred<"file" | "directory" | "missing" | null>();
    const catalog = createWorkspaceFileCatalog({
      enumerate,
      invalidateDebounceMs: 50,
      statPath: () => stat.promise,
    });
    catalog.setWorkspaceRoot("/ws");
    catalog.ensureReady();
    await vi.waitFor(() => expect(catalog.getSnapshot().status).toBe("ready"));

    catalog.notifyFilesystemChange("/ws/a.ts", "rename");
    catalog.notifyFilesystemChange("/ws/a.ts", "remove");
    stat.resolve("file");
    await vi.advanceTimersByTimeAsync(100);
    expect(catalog.getSnapshot().entries).toHaveLength(0);
    catalog.dispose();
    vi.useRealTimers();
  });

  it("keeps entries sorted when adding files incrementally", async () => {
    const enumerate = vi.fn(async () => ({
      paths: ["/ws/b.ts", "/ws/d.ts"],
      partialErrors: [],
      cancelled: false,
    }));
    const catalog = createWorkspaceFileCatalog({ enumerate });
    catalog.setWorkspaceRoot("/ws");
    catalog.ensureReady();
    await vi.waitFor(() => expect(catalog.getSnapshot().status).toBe("ready"));

    for (const path of ["/ws/e.ts", "/ws/a.ts", "/ws/c.ts", "/ws/c.ts"]) {
      catalog.notifyFilesystemChange(path, "create");
    }
    expect(catalog.getSnapshot().entries.map((e) => e.absolutePath)).toEqual([
      "/ws/a.ts",
      "/ws/b.ts",
      "/ws/c.ts",
      "/ws/d.ts",
      "/ws/e.ts",
    ]);
    catalog.notifyFilesystemChange("/ws/c.ts", "remove");
    catalog.notifyFilesystemChange("/ws/c.ts", "create");
    expect(catalog.getSnapshot().entries).toHaveLength(5);
    catalog.dispose();
  });

  it("ignores watcher events outside the workspace root", async () => {
    vi.useFakeTimers();
    const enumerate = vi.fn(async () => ({
      paths: ["/ws/a.ts"],
      partialErrors: [],
      cancelled: false,
    }));
    const catalog = createWorkspaceFileCatalog({ enumerate, invalidateDebounceMs: 50 });
    catalog.setWorkspaceRoot("/ws");
    catalog.ensureReady();
    await vi.waitFor(() => expect(catalog.getSnapshot().status).toBe("ready"));

    catalog.notifyFilesystemChange("/other/a.ts", "remove");
    await vi.advanceTimersByTimeAsync(100);
    expect(enumerate).toHaveBeenCalledTimes(1);
    expect(catalog.getSnapshot().entries).toHaveLength(1);
    catalog.dispose();
    vi.useRealTimers();
  });

  it("coalesces events that arrive during loading into a deferred rebuild", async () => {
    vi.useFakeTimers();
    let resolveEnum!: (value: EnumerateOpenableFilesResult) => void;
    const enumerate = vi.fn(
      () =>
        new Promise<EnumerateOpenableFilesResult>((res) => {
          resolveEnum = res;
        }),
    );
    const catalog = createWorkspaceFileCatalog({ enumerate, invalidateDebounceMs: 50 });
    catalog.setWorkspaceRoot("/ws");
    catalog.ensureReady();
    // While still loading, an incremental remove cannot apply yet — it must
    // fall back to a debounced rebuild rather than mutating partial state.
    expect(catalog.getSnapshot().status).toBe("loading");
    catalog.notifyFilesystemChange("/ws/a.ts", "remove");
    expect(catalog.getSnapshot().status).toBe("loading");
    expect(catalog.getDiagnostics().incrementalRemoves).toBe(0);
    // A debounced rebuild was scheduled (will fire after the debounce window).
    expect(catalog.getDiagnostics().debouncedRebuilds).toBe(0);

    resolveEnum({ paths: ["/ws/a.ts", "/ws/b.ts"], partialErrors: [], cancelled: false });
    await vi.advanceTimersByTimeAsync(0);
    // Initial build result applied (no corruption from the early event).
    expect(catalog.getSnapshot().entries).toHaveLength(2);
    catalog.dispose();
    vi.useRealTimers();
  });

  it("lets a running enumeration finish before a watcher rebuild starts", async () => {
    vi.useFakeTimers();
    const pending: Array<(value: EnumerateOpenableFilesResult) => void> = [];
    const cancelledFlags: Array<() => boolean> = [];
    const enumerate = vi.fn(
      (_root: string, options: { isCancelled: () => boolean }) =>
        new Promise<EnumerateOpenableFilesResult>((res) => {
          pending.push(res);
          cancelledFlags.push(options.isCancelled);
        }),
    );
    const catalog = createWorkspaceFileCatalog({ enumerate, invalidateDebounceMs: 50 });
    catalog.setWorkspaceRoot("/ws");
    catalog.ensureReady();
    // A steady trickle of events during a slow enumeration must not restart it.
    for (let i = 0; i < 5; i += 1) {
      catalog.notifyFilesystemChange(`/ws/f${i}.ts`, "modify");
      await vi.advanceTimersByTimeAsync(60);
    }
    expect(enumerate).toHaveBeenCalledTimes(1);
    expect(cancelledFlags[0]!()).toBe(false);

    pending[0]!({ paths: ["/ws/a.md"], partialErrors: [], cancelled: false });
    await vi.advanceTimersByTimeAsync(0);
    expect(catalog.getSnapshot().status).toBe("loading");
    expect(catalog.getSnapshot().entries).toHaveLength(1);
    // The deferred rebuild runs once, right after the first build finished.
    expect(enumerate).toHaveBeenCalledTimes(2);

    pending[1]!({ paths: ["/ws/a.md", "/ws/b.md"], partialErrors: [], cancelled: false });
    await vi.advanceTimersByTimeAsync(0);
    expect(catalog.getSnapshot().status).toBe("ready");
    expect(catalog.getSnapshot().entries).toHaveLength(2);
    expect(enumerate).toHaveBeenCalledTimes(2);
    catalog.dispose();
  });

  it("reports content-free diagnostics", async () => {
    const enumerate = vi.fn(async () => ({
      paths: ["/ws/a.ts", "/ws/b.ts"],
      partialErrors: ["/ws/locked"],
      cancelled: false,
    }));
    const catalog = createWorkspaceFileCatalog({ enumerate });
    catalog.setWorkspaceRoot("/ws");
    catalog.ensureReady();
    await vi.waitFor(() => expect(catalog.getSnapshot().status).toBe("ready"));

    const diag = catalog.getDiagnostics();
    expect(diag.workspaceRoot).toMatch(/\/ws$/);
    expect(diag.status).toBe("ready");
    expect(diag.entryCount).toBe(2);
    expect(diag.partialErrorCount).toBe(1);
    expect(diag.incrementalAdds).toBe(0);
    expect(diag.incrementalRemoves).toBe(0);
    expect(diag.debouncedRebuilds).toBe(0);
    catalog.dispose();
  });
});

describe("catalog idle waits", () => {
  it("resolves an idle catalog without waiting for an event that may never occur", async () => {
    const catalog = createWorkspaceFileCatalog();
    catalog.setWorkspaceRoot("/ws");
    await catalog.waitForReady();
    catalog.dispose();
  });
  it("releases a pending wait when retargeted to an idle root", async () => {
    const catalog = createWorkspaceFileCatalog({ enumerate: () => new Promise(() => {}) });
    catalog.setWorkspaceRoot("/ws");
    catalog.ensureReady();
    const pending = catalog.waitForReady();
    catalog.setWorkspaceRoot("/other");
    await pending;
    catalog.dispose();
  });
});

describe("workspaceFileCatalog — ignore files", () => {
  it("applies the enumeration's ignore rules to watcher-created files", async () => {
    const enumerate = vi.fn(async () => ({
      paths: ["/ws/a.ts"],
      partialErrors: [],
      cancelled: false,
      ignoreRuleSets: [{ base: "", rules: parseIgnoreFile("Library/\n*.log\n") }],
    }));
    const catalog = createWorkspaceFileCatalog({ enumerate });
    catalog.setWorkspaceRoot("/ws");
    catalog.ensureReady();
    await vi.waitFor(() => expect(catalog.getSnapshot().status).toBe("ready"));

    catalog.notifyFilesystemChange("/ws/Library/Artifacts/abc", "create");
    catalog.notifyFilesystemChange("/ws/debug.log", "create");
    catalog.notifyFilesystemChange("/ws/.github/ci.yml", "create");
    catalog.notifyFilesystemChange("/ws/src/b.ts", "create");

    expect(catalog.getSnapshot().entries.map((entry) => entry.relativePath)).toEqual([
      ".github/ci.yml",
      "a.ts",
      "src/b.ts",
    ]);
    catalog.dispose();
  });

  it("rebuilds when an ignore file changes", async () => {
    vi.useFakeTimers();
    const enumerate = vi.fn(async () => ({ paths: ["/ws/a.ts"], partialErrors: [], cancelled: false }));
    const catalog = createWorkspaceFileCatalog({ enumerate, invalidateDebounceMs: 50 });
    catalog.setWorkspaceRoot("/ws");
    catalog.ensureReady();
    await vi.waitFor(() => expect(catalog.getSnapshot().status).toBe("ready"));

    catalog.notifyFilesystemChange("/ws/pkg/.gitignore", "modify");
    await vi.advanceTimersByTimeAsync(100);
    expect(enumerate).toHaveBeenCalledTimes(2);
    catalog.dispose();
    vi.useRealTimers();
  });
});
