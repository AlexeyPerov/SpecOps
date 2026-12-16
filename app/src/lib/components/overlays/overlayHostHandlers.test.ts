import { describe, expect, it, vi } from "vitest";
import {
  computeProjectSearchQueryError,
  createOverlayHostHandlers,
  filterSearchPaths,
  type OverlayHostHandlersDeps,
} from "./overlayHostHandlers";
import { computeFileMatches, searchInProject, type ProjectSearchResult } from "../../services/projectSearch";
import { createSearchQuery } from "../../editor/searchQuery";
import { enumerateCatalogWorkspaceFiles } from "../../services/workspaceTraversal";

vi.mock("../../services/workspaceTraversal", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../services/workspaceTraversal")>();
  return { ...actual, enumerateCatalogWorkspaceFiles: vi.fn() };
});

vi.mock("../../services/openActivePath", () => ({
  openActivePathInPane: vi.fn(async () => ({ kind: "opened" })),
  describeOpenActivePathResult: () => "Opened.",
}));

vi.mock("../../services/confirmDialogUi", () => ({
  requestConfirm: vi.fn(async () => true),
}));

vi.mock("../../services/projectSearch", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../services/projectSearch")>();
  return {
    ...actual,
    searchInProject: vi.fn(),
  };
});

vi.mock("../../services/projectFileOps", () => ({
  replaceInProjectFile: vi.fn(async () => ({
    ok: true,
    count: 1,
    content: "replaced",
    changes: [],
    fingerprint: { mtimeMs: 0, size: 8 },
    lineEnding: "lf",
    hasBom: false,
  })),
  readProjectTextFile: vi.fn(async () => ({ ok: true, content: "", lineEnding: "lf", hasBom: false })),
  REPLACE_SKIPPED_NOT_UTF8: "File is not valid UTF-8 text and was skipped.",
  REPLACE_SKIPPED_NO_MATCHES: "No matches.",
  REPLACE_SKIPPED_STALE: "The file changed since the search.",
}));

const replaceSync = vi.hoisted(() => ({ dirtyPaths: new Set<string>() }));
vi.mock("../../services/projectReplaceSync", () => ({
  decideReplaceAllForPath: (path: string) =>
    replaceSync.dirtyPaths.has(path)
      ? { kind: "skip-dirty", contextId: "ctx", documentId: `doc:${path}` }
      : { kind: "replace" },
  syncOpenDocumentAfterReplace: vi.fn(),
}));

vi.mock("../../services/fileSystem", () => ({
  openFolderDialog: vi.fn(async () => "/tmp/parent"),
}));

vi.mock("../../services/workspaceLifecycle", () => ({
  markWorkspaceLifecycleActive: vi.fn(),
}));

vi.mock("../../state/appState", () => ({
  appState: { addWorkspace: vi.fn(() => true) },
}));

function makeDeps(overrides: Partial<OverlayHostHandlersDeps> = {}): OverlayHostHandlersDeps {
  return {
    notify: vi.fn(),
    getActiveWorkspaceRoot: () => "/tmp/ws",
    getCurrentWindowId: () => "main",
    getEditorLayoutActivePaneId: () => "pane-1",
    getEditorWorkbench: () =>
      ({
        getActiveHost: () => null,
        getActiveRunner: () => null,
      }) as never,
    getEditorTools: () => ({}) as never,
    getWorkspaceFileCatalogRegistry: () =>
      ({
        getActive: () => null,
        ensureReady: vi.fn(),
        waitForReady: vi.fn(async () => {}),
      }) as never,
    getActiveDocumentMarkdownViewMode: () => undefined,
    setMarkdownViewMode: vi.fn(),
    openAndActivatePath: vi.fn(async () => {}),
    getProjectSearchResults: () => [],
    setProjectSearchResults: vi.fn(),
    setProjectSearchStatus: vi.fn(),
    setProjectSearchRunning: vi.fn(),
    bumpProjectSearchGeneration: () => 1,
    getProjectSearchGeneration: () => 1,
    setAddMultipleOpen: vi.fn(),
    setAddMultipleLoading: vi.fn(),
    setAddMultipleError: vi.fn(),
    setAddMultipleParentPath: vi.fn(),
    setAddMultipleEntries: vi.fn(),
    setAddMultipleSelected: vi.fn(),
    getWorkspaceRoots: () => [],
    getQuickOpenOpenerPaneId: () => null,
    setQuickOpenOpen: vi.fn(),
    getSnippetInsertHostIdentity: () => null,
    setSnippetInsertOpen: vi.fn(),
    setSnippetInsertHostIdentity: vi.fn(),
    setHeadingJumpOpen: vi.fn(),
    setBookmarkListOpen: vi.fn(),
    ...overrides,
  };
}

describe("computeProjectSearchQueryError", () => {
  it("returns empty when regex is off", () => {
    expect(computeProjectSearchQueryError("(unclosed", false)).toBe("");
  });

  it("returns empty when the query is blank", () => {
    expect(computeProjectSearchQueryError("", true)).toBe("");
    expect(computeProjectSearchQueryError("   ", true)).toBe("");
  });

  it("returns empty for a valid regex", () => {
    expect(computeProjectSearchQueryError("foo.*bar", true)).toBe("");
  });

  it("returns the underlying error message for an invalid regex", () => {
    const msg = computeProjectSearchQueryError("(unclosed", true);
    expect(msg.length).toBeGreaterThan(0);
    expect(msg.toLowerCase()).toContain("group");
  });
});

describe("createOverlayHostHandlers.toggleAddMultipleEntry", () => {
  it("adds the path when checked=true", () => {
    const handlers = createOverlayHostHandlers(makeDeps());
    const next = handlers.toggleAddMultipleEntry("/tmp/a", true, new Set());
    expect([...next]).toEqual(["/tmp/a"]);
  });

  it("removes the path when checked=false", () => {
    const handlers = createOverlayHostHandlers(makeDeps());
    const next = handlers.toggleAddMultipleEntry("/tmp/a", false, new Set(["/tmp/a", "/tmp/b"]));
    expect([...next]).toEqual(["/tmp/b"]);
  });

  it("does not mutate the input set", () => {
    const handlers = createOverlayHostHandlers(makeDeps());
    const input = new Set(["/tmp/a"]);
    handlers.toggleAddMultipleEntry("/tmp/a", false, input);
    expect([...input]).toEqual(["/tmp/a"]);
  });
});

describe("createOverlayHostHandlers.cancelAddMultiple", () => {
  it("resets every add-multiple field", () => {
    const setAddMultipleOpen = vi.fn();
    const setAddMultipleEntries = vi.fn();
    const setAddMultipleSelected = vi.fn();
    const setAddMultipleError = vi.fn();
    const setAddMultipleParentPath = vi.fn();
    const handlers = createOverlayHostHandlers(
      makeDeps({
        setAddMultipleOpen,
        setAddMultipleEntries,
        setAddMultipleSelected,
        setAddMultipleError,
        setAddMultipleParentPath,
      }),
    );
    handlers.cancelAddMultiple();
    expect(setAddMultipleOpen).toHaveBeenCalledWith(false);
    expect(setAddMultipleEntries).toHaveBeenCalledWith([]);
    expect(setAddMultipleSelected).toHaveBeenCalledWith(new Set());
    expect(setAddMultipleError).toHaveBeenCalledWith(null);
    expect(setAddMultipleParentPath).toHaveBeenCalledWith(null);
  });
});

describe("createOverlayHostHandlers.runProjectSearch", () => {
  const QUERY = { text: "foo", replacement: "", caseSensitive: false, wholeWord: false, regex: false };
  const searchInProjectMock = vi.mocked(searchInProject);

  it("aborts before scanning when the generation moves during the catalog wait", async () => {
    searchInProjectMock.mockReset();
    const setProjectSearchRunning = vi.fn();
    const setProjectSearchResults = vi.fn();
    // bump returns the run's own generation (1); a close/workspace-switch
    // bumped it to 2 while waitForReady was pending.
    const handlers = createOverlayHostHandlers(
      makeDeps({
        setProjectSearchRunning,
        setProjectSearchResults,
        bumpProjectSearchGeneration: () => 1,
        getProjectSearchGeneration: () => 2,
      }),
    );
    await handlers.runProjectSearch(QUERY);
    expect(searchInProjectMock).not.toHaveBeenCalled();
    // Clear the old results, but leave the newer generation in control.
    expect(setProjectSearchRunning.mock.calls).toEqual([[false], [true]]);
    expect(setProjectSearchResults.mock.calls).toEqual([[[]]]);
  });

  it("reports scanned/unreadable counts when the search finds nothing", async () => {
    searchInProjectMock.mockReset();
    searchInProjectMock.mockResolvedValue({
      ok: true,
      results: [],
      truncated: false,
      scannedFiles: 7,
      unreadableFiles: 2,
    });
    const setProjectSearchStatus = vi.fn();
    const setProjectSearchResults = vi.fn();
    const setProjectSearchRunning = vi.fn();
    const handlers = createOverlayHostHandlers(
      makeDeps({ setProjectSearchStatus, setProjectSearchResults, setProjectSearchRunning }),
    );
    await handlers.runProjectSearch(QUERY);
    expect(searchInProjectMock).toHaveBeenCalledTimes(1);
    expect(setProjectSearchResults).toHaveBeenCalledWith([]);
    expect(setProjectSearchStatus.mock.calls.at(-1)).toEqual([
      "No results in 7 files, 2 unreadable",
    ]);
    expect(setProjectSearchRunning.mock.calls.at(-1)).toEqual([false]);
  });

  it("appends the unreadable suffix to a match summary too", async () => {
    searchInProjectMock.mockReset();
    searchInProjectMock.mockResolvedValue({
      ok: true,
      results: [
        {
          path: "/ws/a.ts",
          matches: [
            { line: 1, column: 1, lineText: "foo", from: 0, to: 3, length: 3 },
          ],
        },
      ],
      truncated: false,
      scannedFiles: 3,
      unreadableFiles: 1,
    });
    const setProjectSearchStatus = vi.fn();
    const handlers = createOverlayHostHandlers(makeDeps({ setProjectSearchStatus }));
    await handlers.runProjectSearch(QUERY);
    expect(setProjectSearchStatus.mock.calls.at(-1)).toEqual([
      "1 result in 1 file, 1 unreadable",
    ]);
  });

  it("updates the status with progress every 200 files via onProgress", async () => {
    searchInProjectMock.mockReset();
    searchInProjectMock.mockImplementation(async (_root, _query, options) => {
      for (let i = 0; i < 400; i += 1) {
        options?.onProgress?.("/ws/f.ts");
      }
      return { ok: true, results: [], truncated: false, scannedFiles: 400, unreadableFiles: 0 };
    });
    const setProjectSearchStatus = vi.fn();
    const handlers = createOverlayHostHandlers(makeDeps({ setProjectSearchStatus }));
    await handlers.runProjectSearch(QUERY);
    const statuses = setProjectSearchStatus.mock.calls.map((call) => call[0]);
    expect(statuses).toContain("Searching… 200 files");
    expect(statuses).toContain("Searching… 400 files");
  });

  it("publishes streamed results before the scan finishes, sorted by path", async () => {
    searchInProjectMock.mockReset();
    const match = { line: 1, column: 1, lineText: "foo", from: 0, to: 3, length: 3 };
    let release: () => void = () => {};
    const published: string[][] = [];
    searchInProjectMock.mockImplementation(async (_root, _query, options) => {
      options?.onFileResult?.({ path: "/ws/b.ts", matches: [match] });
      await new Promise((resolve) => setTimeout(resolve, 5));
      options?.onFileResult?.({ path: "/ws/a.ts", matches: [match] });
      await new Promise<void>((resolve) => { release = resolve; });
      return {
        ok: true,
        results: [{ path: "/ws/a.ts", matches: [match] }, { path: "/ws/b.ts", matches: [match] }],
        truncated: false,
        scannedFiles: 2,
        unreadableFiles: 0,
      };
    });
    const setProjectSearchResults = vi.fn((results: { path: string }[]) => {
      published.push(results.map((result) => result.path));
    });
    const handlers = createOverlayHostHandlers(makeDeps({ setProjectSearchResults }));
    const run = handlers.runProjectSearch(QUERY);
    await vi.waitFor(() => expect(published).toContainEqual(["/ws/b.ts"]));
    await vi.waitFor(() => expect(published).toContainEqual(["/ws/a.ts", "/ws/b.ts"]), { timeout: 1000 });
    release();
    await run;
    expect(published.at(-1)).toEqual(["/ws/a.ts", "/ws/b.ts"]);
  });
});

describe("createOverlayHostHandlers.openProjectSearchResult", () => {
  it("opens the path and selects the match after a Svelte tick", async () => {
    const openAndActivatePath = vi.fn(async () => {});
    const goToLine = vi.fn();
    const handlers = createOverlayHostHandlers(
      makeDeps({
        openAndActivatePath,
        getEditorWorkbench: () =>
          ({
            getActiveHost: () => null,
            getActiveRunner: () => ({ goToLine }),
          }) as never,
      }),
    );
    await handlers.openProjectSearchResult("/tmp/ws/a.ts", { line: 12, column: 5, length: 3 });
    expect(openAndActivatePath).toHaveBeenCalledWith("/tmp/ws/a.ts");
    expect(goToLine).toHaveBeenCalledWith(12, 5, 3);
  });

  it("switches a markdown preview to the editor and can focus it", async () => {
    const goToLine = vi.fn();
    const focus = vi.fn();
    const setMarkdownViewMode = vi.fn();
    const handlers = createOverlayHostHandlers(
      makeDeps({
        getActiveDocumentMarkdownViewMode: () => "preview",
        setMarkdownViewMode,
        getEditorWorkbench: () =>
          ({
            getActiveHost: () => ({ focus }),
            getActiveRunner: () => ({ goToLine }),
          }) as never,
      }),
    );
    await handlers.openProjectSearchResult("/tmp/ws/a.md", { line: 2, column: 1, length: 4 }, { focusEditor: true });
    expect(setMarkdownViewMode).toHaveBeenCalledWith("edit");
    expect(goToLine).toHaveBeenCalledWith(2, 1, 4);
    expect(focus).toHaveBeenCalled();
  });

  it("skips goToLine when line is not positive", async () => {
    const goToLine = vi.fn();
    const handlers = createOverlayHostHandlers(
      makeDeps({
        getEditorWorkbench: () =>
          ({
            getActiveHost: () => null,
            getActiveRunner: () => ({ goToLine }),
          }) as never,
      }),
    );
    await handlers.openProjectSearchResult("/tmp/ws/a.ts", { line: 0, column: 1, length: 1 });
    expect(goToLine).not.toHaveBeenCalled();
  });
});

describe("createOverlayHostHandlers.replaceAllInProjectWithResults", () => {
  it("notifies and bails when there are no results", async () => {
    const notify = vi.fn();
    const handlers = createOverlayHostHandlers(makeDeps({ notify }));
    await handlers.replaceAllInProjectWithResults(
      { text: "foo", replacement: "", caseSensitive: false, wholeWord: false, regex: false },
      [],
      async () => {},
    );
    expect(notify).toHaveBeenCalledWith("Nothing to replace.");
  });

  it("notifies when no workspace root is set", async () => {
    const notify = vi.fn();
    const handlers = createOverlayHostHandlers(
      makeDeps({ notify, getActiveWorkspaceRoot: () => null }),
    );
    const results: ProjectSearchResult[] = [
      {
        path: "/tmp/ws/a.ts",
        matches: [{ line: 1, column: 1, length: 3, preview: "foo" }],
      } as never,
    ];
    await handlers.replaceAllInProjectWithResults(
      { text: "foo", replacement: "bar", caseSensitive: false, wholeWord: false, regex: false },
      results,
      async () => {},
    );
    expect(notify).toHaveBeenCalledWith("Nothing to replace.");
  });

  it("cancels the replace loop when the search generation changes (P03-08-31)", async () => {
    // bump returns 1 (the replace's own generation); get returns 2, so the
    // cancel check fires before any file is written.
    const handlers = createOverlayHostHandlers(
      makeDeps({
        bumpProjectSearchGeneration: () => 1,
        getProjectSearchGeneration: () => 2,
      }),
    );
    const results: ProjectSearchResult[] = [
      {
        path: "/tmp/ws/a.ts",
        matches: [{ line: 1, column: 1, length: 3, lineText: "foo", from: 0, to: 3 }],
      } as never,
    ];
    await handlers.replaceAllInProjectWithResults(
      { text: "foo", replacement: "bar", caseSensitive: false, wholeWord: false, regex: false },
      results,
      async () => {},
    );
    // Replace cancelled before writing; the projectFileOps mock should not run.
    const { replaceInProjectFile } = await import("../../services/projectFileOps");
    expect(vi.mocked(replaceInProjectFile)).not.toHaveBeenCalled();
  });
});


describe("search failure recovery", () => {
  const query = { text: "foo", replacement: "", caseSensitive: false, wholeWord: false, regex: false };
  it("clears running when preparing the catalog throws", async () => {
    const deps = makeDeps({ getWorkspaceFileCatalogRegistry: () => { throw new Error("catalog unavailable"); } });
    await createOverlayHostHandlers(deps).runProjectSearch(query);
    expect(deps.setProjectSearchStatus).toHaveBeenLastCalledWith("Search failed: catalog unavailable");
    expect(deps.setProjectSearchRunning).toHaveBeenLastCalledWith(false);
  });
  it("times out a stuck catalog and allows retry", async () => {
    vi.useFakeTimers();
    try {
      const deps = makeDeps({ getWorkspaceFileCatalogRegistry: () => ({
        getActive: () => null, ensureReady: () => {}, waitForReady: () => new Promise(() => {}),
      }) as never });
      const pending = createOverlayHostHandlers(deps).runProjectSearch(query);
      await vi.advanceTimersByTimeAsync(30_000);
      await pending;
      expect(deps.setProjectSearchStatus).toHaveBeenLastCalledWith(expect.stringContaining("timed out"));
      expect(deps.setProjectSearchRunning).toHaveBeenLastCalledWith(false);
    } finally { vi.useRealTimers(); }
  });
  it("rejects expressions that are invalid in Unicode mode", () => {
    expect(computeProjectSearchQueryError("\\q", true)).not.toBe("");
  });
  it("does not publish progress from a cancelled scan", async () => {
    let generation = 0;
    const deps = makeDeps({ bumpProjectSearchGeneration: () => ++generation, getProjectSearchGeneration: () => generation });
    vi.mocked(searchInProject).mockImplementationOnce(async (_root, _query, options) => {
      generation++;
      vi.mocked(deps.setProjectSearchStatus).mockClear();
      for (let i = 0; i < 250; i++) expect(options?.onProgress?.("a")).toBe(false);
      return { ok: true, results: [], scannedFiles: 0, unreadableFiles: 0 };
    });
    await createOverlayHostHandlers(deps).runProjectSearch(query);
    expect(deps.setProjectSearchStatus).not.toHaveBeenCalled();
  });
});

it("does not replace after the workspace changes during confirmation", async () => {
  const { requestConfirm } = await import("../../services/confirmDialogUi");
  const { replaceInProjectFile } = await import("../../services/projectFileOps");
  vi.mocked(replaceInProjectFile).mockClear();
  let root = "/ws";
  vi.mocked(requestConfirm).mockImplementationOnce(async () => { root = "/other"; return true; });
  const deps = makeDeps({ getActiveWorkspaceRoot: () => root });
  await createOverlayHostHandlers(deps).replaceAllInProjectWithResults(
    { text: "foo", replacement: "bar", caseSensitive: false, wholeWord: false, regex: false },
    [{ path: "/ws/a.ts", matches: [{ from: 0, to: 3, length: 3, line: 1, column: 1, lineText: "foo" }] }],
    async () => {},
  );
  expect(replaceInProjectFile).not.toHaveBeenCalled();
  expect(deps.setProjectSearchRunning).not.toHaveBeenCalled();
});

describe("createOverlayHostHandlers.handleQuickOpenSelect", () => {
  it("jumps to file:line:column after opening and closes the picker", async () => {
    const goToLine = vi.fn();
    const focus = vi.fn();
    const setQuickOpenOpen = vi.fn();
    const handlers = createOverlayHostHandlers(
      makeDeps({
        setQuickOpenOpen,
        getEditorWorkbench: () =>
          ({
            getActiveHost: () => ({ focus }),
            getActiveRunner: () => ({ goToLine }),
          }) as never,
      }),
    );
    await handlers.handleQuickOpenSelect("/ws/a.ts", { line: 42, column: 7 });
    expect(setQuickOpenOpen).toHaveBeenCalledWith(false);
    expect(goToLine).toHaveBeenCalledWith(42, 7);
    expect(focus).toHaveBeenCalled();
  });

  it("does not move the caret without a location", async () => {
    const goToLine = vi.fn();
    const handlers = createOverlayHostHandlers(
      makeDeps({
        getEditorWorkbench: () =>
          ({ getActiveHost: () => null, getActiveRunner: () => ({ goToLine }) }) as never,
      }),
    );
    await handlers.handleQuickOpenSelect("/ws/a.ts");
    expect(goToLine).not.toHaveBeenCalled();
  });
});

describe("project search file filters", () => {
  const searchInProjectMock = vi.mocked(searchInProject);
  const enumerateMock = vi.mocked(enumerateCatalogWorkspaceFiles);
  const QUERY = { text: "foo", replacement: "", caseSensitive: false, wholeWord: false, regex: false };
  const catalogRegistry = (paths: string[]) => () =>
    ({
      getActive: () => ({
        getSnapshot: () => ({
          status: "ready",
          entries: paths.map((absolutePath) => ({ absolutePath })),
          partialErrors: [],
        }),
      }),
      ensureReady: vi.fn(),
      waitForReady: vi.fn(async () => {}),
    }) as never;
  const EMPTY_OUTCOME = { ok: true as const, results: [], truncated: false, scannedFiles: 0, unreadableFiles: 0 };

  it("filterSearchPaths applies include and exclude to workspace-relative paths", () => {
    const paths = ["/ws/src/a.ts", "/ws/src/a.test.ts", "/ws/docs/b.md", "/ws/src/c.js"];
    expect(filterSearchPaths(paths, "/ws", {})).toBeNull();
    expect(filterSearchPaths(paths, "/ws", { include: "*.ts", exclude: "*.test.ts" })).toEqual(["/ws/src/a.ts"]);
    expect(filterSearchPaths(paths, "/ws", { include: "./docs" })).toEqual(["/ws/docs/b.md"]);
  });

  it("scans only files that pass the include/exclude patterns", async () => {
    searchInProjectMock.mockReset();
    searchInProjectMock.mockResolvedValue(EMPTY_OUTCOME);
    const setProjectSearchStatus = vi.fn();
    const handlers = createOverlayHostHandlers(makeDeps({
      getActiveWorkspaceRoot: () => "/ws",
      getWorkspaceFileCatalogRegistry: catalogRegistry(["/ws/src/a.ts", "/ws/src/b.md", "/ws/vendor/c.ts"]),
      setProjectSearchStatus,
    }));
    await handlers.runProjectSearch({ ...QUERY, include: "*.ts", exclude: "vendor" });
    expect(searchInProjectMock.mock.calls[0]![2]!.files).toEqual(["/ws/src/a.ts"]);
    expect(setProjectSearchStatus.mock.calls.at(-1)![0]).toContain("(filtered)");
  });

  it("reports when no file matches the patterns, without scanning", async () => {
    searchInProjectMock.mockReset();
    const setProjectSearchStatus = vi.fn();
    const handlers = createOverlayHostHandlers(makeDeps({
      getActiveWorkspaceRoot: () => "/ws",
      getWorkspaceFileCatalogRegistry: catalogRegistry(["/ws/a.md"]),
      setProjectSearchStatus,
    }));
    await handlers.runProjectSearch({ ...QUERY, include: "*.rs" });
    expect(searchInProjectMock).not.toHaveBeenCalled();
    expect(setProjectSearchStatus.mock.calls.at(-1)).toEqual(["No files match the include/exclude patterns."]);
  });

  it("lists the workspace without ignore files when the toggle is off", async () => {
    searchInProjectMock.mockReset();
    searchInProjectMock.mockResolvedValue(EMPTY_OUTCOME);
    enumerateMock.mockReset();
    enumerateMock.mockResolvedValue({ paths: ["/ws/Library/x.txt", "/ws/a.ts"], partialErrors: [], cancelled: false });
    const handlers = createOverlayHostHandlers(makeDeps({
      getActiveWorkspaceRoot: () => "/ws",
      getWorkspaceFileCatalogRegistry: catalogRegistry(["/ws/a.ts"]),
    }));
    await handlers.runProjectSearch({ ...QUERY, useIgnoreFiles: false });
    expect(enumerateMock).toHaveBeenCalledWith("/ws", expect.objectContaining({ respectIgnoreFiles: false }));
    expect(searchInProjectMock.mock.calls[0]![2]!.files).toEqual(["/ws/Library/x.txt", "/ws/a.ts"]);
  });
});

describe("native workspace search", () => {
  const QUERY = { text: "foo", replacement: "", caseSensitive: false, wholeWord: false, regex: false };
  const match = { line: 1, column: 1, lineText: "foo", from: 0, to: 3, length: 3 };

  it("uses the native engine, streaming results, and reports its timing", async () => {
    const searchInProjectMock = vi.mocked(searchInProject);
    searchInProjectMock.mockReset();
    const published: string[][] = [];
    const statuses: string[] = [];
    const searchWorkspaceNative = vi.fn(async (_root: string, _query: unknown, options: {
      onFileResult?: (result: ProjectSearchResult) => void; onProgress?: (n: number) => void; include?: string;
    }) => {
      options.onFileResult?.({ path: "/tmp/ws/b.ts", matches: [match] });
      options.onProgress?.(10);
      await new Promise((resolve) => setTimeout(resolve, 5));
      return {
        kind: "done" as const,
        results: [{ path: "/tmp/ws/b.ts", matches: [match] }],
        scannedFiles: 10, skippedLarge: 0, skippedBinary: 0, unreadableFiles: 0,
        truncated: false, cancelled: false, elapsedMs: 420,
      };
    });
    const handlers = createOverlayHostHandlers(makeDeps({
      searchWorkspaceNative: searchWorkspaceNative as never,
      setProjectSearchResults: (results) => published.push(results.map((r) => r.path)),
      setProjectSearchStatus: (status) => statuses.push(status),
    }));
    await handlers.runProjectSearch({ ...QUERY, include: "*.ts", useIgnoreFiles: false });
    expect(searchWorkspaceNative).toHaveBeenCalledWith("/tmp/ws", expect.objectContaining({ text: "foo" }),
      expect.objectContaining({ include: "*.ts", useIgnoreFiles: false }));
    expect(searchInProjectMock).not.toHaveBeenCalled();
    expect(published).toContainEqual(["/tmp/ws/b.ts"]);
    expect(statuses).toContain("Searching… 10 files · 1 result in 1 file");
    expect(statuses.at(-1)).toBe("1 result in 1 file (filtered) · 0.42 s");
  });

  it("falls back to the JavaScript scan for patterns the native engine cannot run", async () => {
    const searchInProjectMock = vi.mocked(searchInProject);
    searchInProjectMock.mockReset();
    searchInProjectMock.mockResolvedValue({ ok: true, results: [], truncated: false, scannedFiles: 2, unreadableFiles: 0 });
    const searchWorkspaceNative = vi.fn(async () => ({ kind: "unsupported" as const, reason: "lookbehind" }));
    const setProjectSearchStatus = vi.fn();
    const handlers = createOverlayHostHandlers(makeDeps({
      searchWorkspaceNative: searchWorkspaceNative as never,
      setProjectSearchStatus,
    }));
    await handlers.runProjectSearch({ ...QUERY, text: "(?<=a)b", regex: true });
    expect(searchWorkspaceNative).toHaveBeenCalledOnce();
    expect(searchInProjectMock).toHaveBeenCalledOnce();
    expect(setProjectSearchStatus.mock.calls.at(-1)).toEqual(["No results in 2 files"]);
  });

  it("surfaces native failures in the status line", async () => {
    const setProjectSearchStatus = vi.fn();
    const handlers = createOverlayHostHandlers(makeDeps({
      searchWorkspaceNative: (async () => { throw new Error("The workspace folder is not available."); }) as never,
      setProjectSearchStatus,
    }));
    await handlers.runProjectSearch(QUERY);
    expect(setProjectSearchStatus.mock.calls.at(-1)).toEqual(["Search failed: The workspace folder is not available."]);
  });
});

describe("unsaved editor text in Find in Project", () => {
  const QUERY = { text: "foo", replacement: "bar", caseSensitive: false, wholeWord: false, regex: false };
  const diskMatch = { line: 1, column: 1, lineText: "foo on disk", from: 0, to: 3, length: 3 };
  const unsavedDocs = [
    { path: "/tmp/ws/a.ts", content: "x\nedited foo foo", contextId: "ctx" as never, documentId: "doc-a" },
    { path: "/tmp/ws/gone.ts", content: "no match here", contextId: "ctx" as never, documentId: "doc-g" },
    { path: "/tmp/ws/vendor/v.ts", content: "foo", contextId: "ctx" as never, documentId: "doc-v" },
  ];

  it("searches unsaved editors instead of their disk copies (native engine)", async () => {
    const published: string[][] = [];
    const searchWorkspaceNative = vi.fn(async (_root: string, _query: unknown, options: {
      onFileResult?: (result: ProjectSearchResult) => void;
    }) => {
      options.onFileResult?.({ path: "/tmp/ws/a.ts", matches: [diskMatch] });
      options.onFileResult?.({ path: "/tmp/ws/gone.ts", matches: [diskMatch] });
      options.onFileResult?.({ path: "/tmp/ws/c.ts", matches: [diskMatch] });
      return {
        kind: "done" as const,
        results: [
          { path: "/tmp/ws/a.ts", matches: [diskMatch] },
          { path: "/tmp/ws/c.ts", matches: [diskMatch] },
          { path: "/tmp/ws/gone.ts", matches: [diskMatch] },
        ],
        scannedFiles: 3, skippedLarge: 0, skippedBinary: 0, unreadableFiles: 0,
        truncated: false, cancelled: false, elapsedMs: 5,
      };
    });
    const setProjectSearchResults = vi.fn((results: ProjectSearchResult[]) => published.push(results.map((r) => r.path)));
    const setProjectSearchStatus = vi.fn();
    const handlers = createOverlayHostHandlers(makeDeps({
      searchWorkspaceNative: searchWorkspaceNative as never,
      getUnsavedDocuments: () => unsavedDocs,
      setProjectSearchResults,
      setProjectSearchStatus,
    }));
    await handlers.runProjectSearch({ ...QUERY, exclude: "vendor" });
    const final = setProjectSearchResults.mock.calls.at(-1)![0];
    expect(final.map((r) => r.path)).toEqual(["/tmp/ws/a.ts", "/tmp/ws/c.ts"]);
    // a.ts: two matches on line 2 of the edited text, flagged unsaved; gone.ts
    // no longer matches in the editor, so its disk hit is dropped.
    expect(final[0]).toMatchObject({ unsaved: true, matches: [{ line: 2, column: 8 }, { line: 2, column: 12 }] });
    expect(final[1]!.unsaved).toBeUndefined();
    expect(published.some((paths) => paths.includes("/tmp/ws/gone.ts"))).toBe(false);
    expect(setProjectSearchStatus.mock.calls.at(-1)![0]).toBe("3 results in 2 files (1 unsaved, filtered) · 0.01 s");
  });

  it("leaves unsaved files out of the JavaScript disk scan", async () => {
    const searchInProjectMock = vi.mocked(searchInProject);
    searchInProjectMock.mockReset();
    searchInProjectMock.mockResolvedValue({ ok: true, results: [], truncated: false, scannedFiles: 1, unreadableFiles: 0 });
    const setProjectSearchResults = vi.fn();
    const handlers = createOverlayHostHandlers(makeDeps({
      getActiveWorkspaceRoot: () => "/tmp/ws",
      getUnsavedDocuments: () => unsavedDocs.slice(0, 1),
      getWorkspaceFileCatalogRegistry: () =>
        ({
          getActive: () => ({
            getSnapshot: () => ({
              status: "ready",
              entries: [{ absolutePath: "/tmp/ws/a.ts" }, { absolutePath: "/tmp/ws/b.ts" }],
              partialErrors: [],
            }),
          }),
          ensureReady: vi.fn(),
          waitForReady: vi.fn(async () => {}),
        }) as never,
      setProjectSearchResults,
    }));
    await handlers.runProjectSearch(QUERY);
    expect(searchInProjectMock.mock.calls[0]![2]!.files).toEqual(["/tmp/ws/b.ts"]);
    expect(setProjectSearchResults.mock.calls.at(-1)![0]).toEqual([
      expect.objectContaining({ path: "/tmp/ws/a.ts", unsaved: true }),
    ]);
  });

  it("Replace All changes unsaved files in their editors, not on disk", async () => {
    const { replaceInProjectFile } = await import("../../services/projectFileOps");
    const replaceOnDisk = vi.mocked(replaceInProjectFile);
    replaceOnDisk.mockClear();
    replaceSync.dirtyPaths.add("/tmp/ws/a.ts");
    try {
      const replaceInOpenDocument = vi.fn(() => ({ ok: true as const, count: 2, content: "bar bar", changes: [] }));
      const notify = vi.fn();
      const setProjectSearchStatus = vi.fn();
      const { requestConfirm } = await import("../../services/confirmDialogUi");
      vi.mocked(requestConfirm).mockClear();
      const handlers = createOverlayHostHandlers(makeDeps({ replaceInOpenDocument, notify, setProjectSearchStatus }));
      await handlers.replaceAllInProjectWithResults(
        QUERY,
        [
          { path: "/tmp/ws/a.ts", matches: [diskMatch, diskMatch], unsaved: true },
          { path: "/tmp/ws/b.ts", matches: [diskMatch] },
        ],
        async () => {},
      );
      expect(vi.mocked(requestConfirm).mock.calls[0]![0].message).toContain("1 file has unsaved changes");
      expect(replaceInOpenDocument).toHaveBeenCalledWith(
        "ctx",
        "doc:/tmp/ws/a.ts",
        expect.objectContaining({ text: "foo", replacement: "bar" }),
        undefined,
      );
      expect(replaceOnDisk.mock.calls.map((call) => call[1])).toEqual(["/tmp/ws/b.ts"]);
      expect(setProjectSearchStatus.mock.calls.at(-1)![0]).toBe(
        "Replaced 3 occurrence(s) in 2 file(s) (1 in unsaved editors — save to keep)",
      );
    } finally {
      replaceSync.dirtyPaths.clear();
    }
  });
});

describe("replace preview and per-row actions", () => {
  const QUERY = { text: "foo", replacement: "bar", caseSensitive: false, wholeWord: false, regex: false };
  const CONTENT = "foo one\nfoo two foo";
  const MATCHES = computeFileMatches(CONTENT, createSearchQuery({ text: "foo" }));

  function listState(initial: ProjectSearchResult[]) {
    let results = initial;
    return {
      get: () => results,
      deps: {
        getProjectSearchResults: () => results,
        setProjectSearchResults: vi.fn((next: ProjectSearchResult[]) => {
          results = next;
        }),
      },
    };
  }

  it("dismisses a match (narrowing Replace All to the rest) and a whole file", () => {
    const list = listState([
      { path: "/tmp/ws/a.ts", matches: MATCHES },
      { path: "/tmp/ws/b.ts", matches: MATCHES.slice(0, 1) },
    ]);
    const setProjectSearchStatus = vi.fn();
    const handlers = createOverlayHostHandlers(makeDeps({ ...list.deps, setProjectSearchStatus }));
    handlers.dismissProjectSearchResult("/tmp/ws/a.ts", MATCHES[1]!.from);
    expect(list.get()[0]).toMatchObject({ partial: true });
    expect(list.get()[0]!.matches.map((match) => match.from)).toEqual([0, 16]);
    expect(setProjectSearchStatus).toHaveBeenLastCalledWith("3 results in 2 files · 1 dismissed");
    handlers.dismissProjectSearchResult("/tmp/ws/b.ts");
    expect(list.get().map((result) => result.path)).toEqual(["/tmp/ws/a.ts"]);
    expect(setProjectSearchStatus).toHaveBeenLastCalledWith("2 results in 1 file · 2 dismissed");
  });

  it("Replace All replaces only the listed matches of a trimmed file", async () => {
    const { replaceInProjectFile } = await import("../../services/projectFileOps");
    const replaceOnDisk = vi.mocked(replaceInProjectFile);
    replaceOnDisk.mockClear();
    const handlers = createOverlayHostHandlers(makeDeps());
    await handlers.replaceAllInProjectWithResults(
      QUERY,
      [
        { path: "/tmp/ws/a.ts", matches: [MATCHES[0]!, MATCHES[2]!], partial: true },
        { path: "/tmp/ws/b.ts", matches: MATCHES },
      ],
      async () => {},
      { confirm: false },
    );
    expect(replaceOnDisk.mock.calls.map((call) => [call[1], call[3]])).toEqual([
      ["/tmp/ws/a.ts", { onlyAt: new Set([0, 16]) }],
      ["/tmp/ws/b.ts", undefined],
    ]);
  });

  it("replaces one match on disk and moves the file's other matches", async () => {
    const { replaceInProjectFile } = await import("../../services/projectFileOps");
    vi.mocked(replaceInProjectFile).mockImplementationOnce(async () => ({
      ok: true,
      path: "/tmp/ws/a.ts",
      count: 1,
      content: "foo one\nbar two foo",
      changes: [{ from: 8, to: 11, insert: "bar" }],
      fingerprint: { mtimeMs: 0, sizeBytes: 1 },
      lineEnding: "lf",
      hasBom: false,
    }));
    const list = listState([{ path: "/tmp/ws/a.ts", matches: MATCHES }]);
    const setProjectSearchStatus = vi.fn();
    const handlers = createOverlayHostHandlers(makeDeps({ ...list.deps, setProjectSearchStatus }));
    await handlers.replaceInProjectSearchResult(QUERY, "/tmp/ws/a.ts", 8);
    expect(vi.mocked(replaceInProjectFile).mock.calls.at(-1)![3]).toEqual({ onlyAt: new Set([8]) });
    expect(list.get()[0]!.matches.map((match) => [match.from, match.line, match.lineText])).toEqual([
      [0, 1, "foo one"],
      [16, 2, "bar two foo"],
    ]);
    expect(setProjectSearchStatus).toHaveBeenLastCalledWith("Replaced 1 in a.ts · 2 results in 1 file");
  });

  it("removes a file once it is replaced, and leaves a changed file listed", async () => {
    const { replaceInProjectFile } = await import("../../services/projectFileOps");
    const list = listState([{ path: "/tmp/ws/a.ts", matches: MATCHES }, { path: "/tmp/ws/b.ts", matches: MATCHES }]);
    const notify = vi.fn();
    const handlers = createOverlayHostHandlers(makeDeps({ ...list.deps, notify }));
    await handlers.replaceInProjectSearchResult(QUERY, "/tmp/ws/a.ts");
    expect(list.get().map((result) => result.path)).toEqual(["/tmp/ws/b.ts"]);
    vi.mocked(replaceInProjectFile).mockImplementationOnce(async () => ({
      ok: false,
      reason: "The file changed since the search.",
      count: 0,
    }));
    await handlers.replaceInProjectSearchResult(QUERY, "/tmp/ws/b.ts", 0);
    expect(list.get().map((result) => result.path)).toEqual(["/tmp/ws/b.ts"]);
    expect(notify).toHaveBeenLastCalledWith("Nothing replaced in b.ts: it changed since the search — search again.");
  });

  it("previews a file from disk, or from its editor when it has unsaved edits", async () => {
    const { readProjectTextFile } = await import("../../services/projectFileOps");
    vi.mocked(readProjectTextFile).mockImplementationOnce(async () => ({
      ok: true, content: CONTENT, lineEnding: "lf", hasBom: false,
    }));
    const handlers = createOverlayHostHandlers(makeDeps({
      getUnsavedDocuments: () => [
        { path: "/tmp/ws/u.ts", content: "foo", contextId: "ctx" as never, documentId: "doc-u" },
      ],
    }));
    const onDisk = await handlers.loadReplacePlan(QUERY, { path: "/tmp/ws/a.ts", matches: MATCHES });
    expect(onDisk).toMatchObject({ ok: true, unsaved: false, plan: { newContent: "bar one\nbar two bar" } });
    const unsaved = await handlers.loadReplacePlan(QUERY, { path: "/tmp/ws/u.ts", matches: MATCHES.slice(0, 1) });
    expect(unsaved).toMatchObject({ ok: true, unsaved: true, plan: { newContent: "bar" } });
    const moved = await handlers.loadReplacePlan(QUERY, {
      path: "/tmp/ws/u.ts", matches: MATCHES.slice(1, 2), partial: true,
    });
    expect(moved).toEqual({ ok: false, reason: "The file changed since the search. Search again to preview it." });
  });
});
