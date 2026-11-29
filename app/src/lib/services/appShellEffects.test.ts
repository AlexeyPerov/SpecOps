import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./fileWatcher", () => ({
  syncProjectTreeWatcher: vi.fn(async () => {}),
}));

import { syncProjectTreeWatcher } from "./fileWatcher";
import {
  markActiveFileTreeExpandApplied,
  resetAppShellEffectsForTests,
  syncActiveFileTreeExpandEffect,
  syncExternalFileWatcherEffect,
  syncProjectTreeWatcherEffect,
  syncWorkspaceFileCatalogEffect,
  type SyncActiveFileTreeExpandEffectInput,
  type SyncExternalFileWatcherEffectInput,
  type SyncProjectTreeWatcherEffectInput,
} from "./appShellEffects";
import type { AppDomainState, TabState } from "../domain/contracts";
import { createFileTab, createSessionTab, createSinglePaneLayout } from "../domain/contracts";
import { externalFileWatcherSyncKey } from "./appShellHelpers";

describe("syncActiveFileTreeExpandEffect", () => {
  beforeEach(() => {
    resetAppShellEffectsForTests();
    vi.useFakeTimers();
  });

  it("debounces rapid active-file changes and applies only the latest path", () => {
    const ensureExpandedForActiveFile = vi.fn(async () => {});
    const input = (
      activeDocumentPath: string | null,
    ): SyncActiveFileTreeExpandEffectInput => ({
      activeDocumentPath,
      activeWorkspaceRoot: "/repo",
      projectTreeController: {
        ensureExpandedForActiveFile,
      } as unknown as SyncActiveFileTreeExpandEffectInput["projectTreeController"],
    });

    syncActiveFileTreeExpandEffect(input("/repo/src/one.ts"));
    syncActiveFileTreeExpandEffect(input("/repo/src/two.ts"));
    expect(ensureExpandedForActiveFile).not.toHaveBeenCalled();

    vi.advanceTimersByTime(75);
    expect(ensureExpandedForActiveFile).toHaveBeenCalledTimes(1);
    expect(ensureExpandedForActiveFile).toHaveBeenCalledWith("/repo", "/repo/src/two.ts");
  });

  it("dedupes when active document path is unchanged", () => {
    const ensureExpandedForActiveFile = vi.fn(async () => {});
    const input: SyncActiveFileTreeExpandEffectInput = {
      activeDocumentPath: "/repo/src/main.ts",
      activeWorkspaceRoot: "/repo",
      projectTreeController: {
        ensureExpandedForActiveFile,
      } as unknown as SyncActiveFileTreeExpandEffectInput["projectTreeController"],
    };

    syncActiveFileTreeExpandEffect({ ...input, activeDocumentPath: null });
    syncActiveFileTreeExpandEffect(input);
    vi.advanceTimersByTime(75);
    expect(ensureExpandedForActiveFile).toHaveBeenCalledTimes(1);

    syncActiveFileTreeExpandEffect(input);
    vi.advanceTimersByTime(75);
    expect(ensureExpandedForActiveFile).toHaveBeenCalledTimes(1);
  });

  it("skips expansion when markActiveFileTreeExpandApplied seeds the dedup key", () => {
    // After a drag-drop move, the move handler seeds the dedup key with the
    // relocated active-document path so the debounced reveal-active-file
    // expansion does not expand folders down to the file's new location.
    const ensureExpandedForActiveFile = vi.fn(async () => {});
    const input: SyncActiveFileTreeExpandEffectInput = {
      activeDocumentPath: "/repo/moved/file.ts",
      activeWorkspaceRoot: "/repo",
      projectTreeController: {
        ensureExpandedForActiveFile,
      } as unknown as SyncActiveFileTreeExpandEffectInput["projectTreeController"],
    };

    syncActiveFileTreeExpandEffect({ ...input, activeDocumentPath: null });
    markActiveFileTreeExpandApplied("/repo", "/repo/moved/file.ts");

    syncActiveFileTreeExpandEffect(input);
    vi.advanceTimersByTime(75);
    expect(ensureExpandedForActiveFile).not.toHaveBeenCalled();
  });

  it("preserves folder state on startup and on A → B → A, then reveals a newly selected file", () => {
    const ensureExpandedForActiveFile = vi.fn(async () => {});
    const controller = { ensureExpandedForActiveFile } as unknown as SyncActiveFileTreeExpandEffectInput["projectTreeController"];
    const select = (root: string | null, path: string | null) => {
      syncActiveFileTreeExpandEffect({
        activeWorkspaceRoot: root, activeDocumentPath: path, projectTreeController: controller,
      });
      vi.advanceTimersByTime(75);
    };
    select("/a", "/a/folder/current.md");
    // A user collapse does not change the active document path.
    select("/a", "/a/folder/current.md");
    select("/b", "/b/current.md");
    select("/a", "/a/folder/current.md");
    expect(ensureExpandedForActiveFile).not.toHaveBeenCalled();
    select("/a", "/a/other/new.md");
    expect(ensureExpandedForActiveFile).toHaveBeenCalledExactlyOnceWith("/a", "/a/other/new.md");
    select(null, null);
    select("/a", "/a/other/new.md");
    expect(ensureExpandedForActiveFile).toHaveBeenCalledTimes(1);
  });

  it("cancels a pending reveal when switching workspaces", () => {
    const ensureExpandedForActiveFile = vi.fn(async () => {});
    const controller = { ensureExpandedForActiveFile } as unknown as SyncActiveFileTreeExpandEffectInput["projectTreeController"];
    const select = (root: string, path: string) => syncActiveFileTreeExpandEffect({
      activeWorkspaceRoot: root, activeDocumentPath: path, projectTreeController: controller,
    });
    select("/a", "/a/old.md");
    select("/a", "/a/new.md");
    select("/b", "/b/current.md");
    vi.advanceTimersByTime(75);
    expect(ensureExpandedForActiveFile).not.toHaveBeenCalled();
  });

});

describe("syncProjectTreeWatcherEffect", () => {
  const syncWatcher = vi.mocked(syncProjectTreeWatcher);

  beforeEach(() => {
    resetAppShellEffectsForTests();
    syncWatcher.mockClear();
  });

  function makeInput(
    overrides: Partial<SyncProjectTreeWatcherEffectInput> & {
      loadProjectTreeRoot: () => Promise<void>;
      clearFilesystemChangeDebounce?: () => void;
    },
  ): SyncProjectTreeWatcherEffectInput {
    const clearFilesystemChangeDebounce = overrides.clearFilesystemChangeDebounce ?? vi.fn();
    return {
      runtimeReady: true,
      activeWorkspaceRoot: "/repo",
      projectTreeController: {
        clearFilesystemChangeDebounce,
      } as unknown as SyncProjectTreeWatcherEffectInput["projectTreeController"],
      ...overrides,
    };
  }

  it("loads root and starts watcher once for a stable workspace", () => {
    const loadProjectTreeRoot = vi.fn(async () => {});
    const input = makeInput({ loadProjectTreeRoot });

    syncProjectTreeWatcherEffect(input);
    syncProjectTreeWatcherEffect(input);
    syncProjectTreeWatcherEffect(input);

    expect(loadProjectTreeRoot).toHaveBeenCalledTimes(1);
    expect(syncWatcher).toHaveBeenCalledTimes(1);
    expect(syncWatcher).toHaveBeenCalledWith(["/repo"]);
  });

  it("revalidates the tree after a workspace switch, not on tab churn", async () => {
    const loadProjectTreeRoot = vi.fn(async () => {});
    const revalidateProjectTree = vi.fn(async () => {});

    syncProjectTreeWatcherEffect(
      makeInput({ loadProjectTreeRoot, revalidateProjectTree, activeWorkspaceRoot: "/repo-a" }),
    );
    syncProjectTreeWatcherEffect(
      makeInput({ loadProjectTreeRoot, revalidateProjectTree, activeWorkspaceRoot: "/repo-b" }),
    );
    // Tab churn on the same root must not queue another pass.
    syncProjectTreeWatcherEffect(
      makeInput({ loadProjectTreeRoot, revalidateProjectTree, activeWorkspaceRoot: "/repo-b" }),
    );
    await Promise.resolve();
    await Promise.resolve();

    expect(loadProjectTreeRoot).toHaveBeenCalledTimes(2);
    expect(revalidateProjectTree).toHaveBeenCalledTimes(3);
  });

  it("does not reload when only tab/session context would have re-run the effect", () => {
    const loadProjectTreeRoot = vi.fn(async () => {});
    const input = makeInput({ loadProjectTreeRoot });

    syncProjectTreeWatcherEffect(input);
    // Same workspace/runtime — simulates tab churn re-invoking the effect.
    syncProjectTreeWatcherEffect({ ...input });

    expect(loadProjectTreeRoot).toHaveBeenCalledTimes(1);
    expect(syncWatcher).toHaveBeenCalledTimes(1);
  });

  it("reloads exactly once when the workspace root changes", async () => {
    const loadProjectTreeRoot = vi.fn(async () => {});

    await Promise.resolve();
    syncProjectTreeWatcherEffect(makeInput({ loadProjectTreeRoot, activeWorkspaceRoot: "/repo-a" }));
    await Promise.resolve();
    syncProjectTreeWatcherEffect(makeInput({ loadProjectTreeRoot, activeWorkspaceRoot: "/repo-b" }));
    await Promise.resolve();
    syncProjectTreeWatcherEffect(makeInput({ loadProjectTreeRoot, activeWorkspaceRoot: "/repo-b" }));

    await Promise.resolve();
    expect(loadProjectTreeRoot).toHaveBeenCalledTimes(2);
    expect(syncWatcher).toHaveBeenNthCalledWith(1, ["/repo-a"]);
    expect(syncWatcher).toHaveBeenNthCalledWith(2, ["/repo-b"]);
  });

  it("clears watcher when leaving workspace", async () => {
    const loadProjectTreeRoot = vi.fn(async () => {});
    const clearFilesystemChangeDebounce = vi.fn();

    await Promise.resolve();
    syncProjectTreeWatcherEffect(
      makeInput({ loadProjectTreeRoot, clearFilesystemChangeDebounce }),
    );
    // Re-running for the same workspace is a no-op.
    await Promise.resolve();
    syncProjectTreeWatcherEffect(
      makeInput({ loadProjectTreeRoot, clearFilesystemChangeDebounce }),
    );
    // Leaving the workspace clears the watcher and the filesystem debounce.
    await Promise.resolve();
    syncProjectTreeWatcherEffect(
      makeInput({
        loadProjectTreeRoot,
        clearFilesystemChangeDebounce,
        activeWorkspaceRoot: null,
      }),
    );

    await Promise.resolve();
    expect(loadProjectTreeRoot).toHaveBeenCalledTimes(1);
    expect(clearFilesystemChangeDebounce).toHaveBeenCalledTimes(1);
    expect(syncWatcher).toHaveBeenNthCalledWith(1, ["/repo"]);
    expect(syncWatcher).toHaveBeenNthCalledWith(2, []);
  });

  it("loads root before runtimeReady but defers watcher until ready", () => {
    const loadProjectTreeRoot = vi.fn(async () => {});

    syncProjectTreeWatcherEffect(
      makeInput({ loadProjectTreeRoot, runtimeReady: false }),
    );
    expect(loadProjectTreeRoot).toHaveBeenCalledTimes(1);
    expect(syncWatcher).not.toHaveBeenCalled();

    syncProjectTreeWatcherEffect(
      makeInput({ loadProjectTreeRoot, runtimeReady: true }),
    );
    // Root already loaded for this workspace — only the watcher starts.
    expect(loadProjectTreeRoot).toHaveBeenCalledTimes(1);
    expect(syncWatcher).toHaveBeenCalledTimes(1);
    expect(syncWatcher).toHaveBeenCalledWith(["/repo"]);
  });

  it("reloads root after leaving and re-entering the same workspace", () => {
    const loadProjectTreeRoot = vi.fn(async () => {});
    const clearFilesystemChangeDebounce = vi.fn();

    syncProjectTreeWatcherEffect(
      makeInput({ loadProjectTreeRoot, clearFilesystemChangeDebounce }),
    );
    syncProjectTreeWatcherEffect(
      makeInput({
        loadProjectTreeRoot,
        clearFilesystemChangeDebounce,
        activeWorkspaceRoot: null,
      }),
    );
    syncProjectTreeWatcherEffect(
      makeInput({ loadProjectTreeRoot, clearFilesystemChangeDebounce }),
    );

    expect(loadProjectTreeRoot).toHaveBeenCalledTimes(2);
  });

  it("watches every open workspace root (multi-root)", () => {
    const loadProjectTreeRoot = vi.fn(async () => {});

    syncProjectTreeWatcherEffect(
      makeInput({
        loadProjectTreeRoot,
        activeWorkspaceRoot: "/repo-a",
        openWorkspaceRoots: ["/repo-a", "/repo-b"],
      }),
    );

    expect(syncWatcher).toHaveBeenCalledTimes(1);
    expect(syncWatcher).toHaveBeenCalledWith(["/repo-a", "/repo-b"]);
  });

  it("sorts multi-root keys so re-entry is a no-op", () => {
    const loadProjectTreeRoot = vi.fn(async () => {});

    // Same roots, different order — should produce the same watcher key.
    syncProjectTreeWatcherEffect(
      makeInput({
        loadProjectTreeRoot,
        activeWorkspaceRoot: "/repo-a",
        openWorkspaceRoots: ["/repo-a", "/repo-b"],
      }),
    );
    syncProjectTreeWatcherEffect(
      makeInput({
        loadProjectTreeRoot,
        activeWorkspaceRoot: "/repo-b",
        openWorkspaceRoots: ["/repo-b", "/repo-a"],
      }),
    );

    expect(syncWatcher).toHaveBeenCalledTimes(1);
  });

  it("diffs the watcher set when a root is added or removed", async () => {
    const loadProjectTreeRoot = vi.fn(async () => {});

    await Promise.resolve();
    syncProjectTreeWatcherEffect(
      makeInput({
        loadProjectTreeRoot,
        activeWorkspaceRoot: "/repo-a",
        openWorkspaceRoots: ["/repo-a"],
      }),
    );
    await Promise.resolve();
    syncProjectTreeWatcherEffect(
      makeInput({
        loadProjectTreeRoot,
        activeWorkspaceRoot: "/repo-a",
        openWorkspaceRoots: ["/repo-a", "/repo-b"],
      }),
    );
    await Promise.resolve();
    syncProjectTreeWatcherEffect(
      makeInput({
        loadProjectTreeRoot,
        activeWorkspaceRoot: "/repo-a",
        openWorkspaceRoots: ["/repo-a"],
      }),
    );

    await Promise.resolve();
    expect(syncWatcher).toHaveBeenCalledTimes(3);
    expect(syncWatcher).toHaveBeenNthCalledWith(1, ["/repo-a"]);
    expect(syncWatcher).toHaveBeenNthCalledWith(2, ["/repo-a", "/repo-b"]);
    expect(syncWatcher).toHaveBeenNthCalledWith(3, ["/repo-a"]);
  });
});

function watcherDomainState(overrides: {
  openTabs?: TabState[];
  documents?: AppDomainState["contexts"]["tabGroups"][number]["snapshot"]["documents"];
  watchExternalChanges?: boolean;
}): AppDomainState {
  const snapshot = {
    documents: overrides.documents ?? [],
    session: {
      editorLayout: createSinglePaneLayout(overrides.openTabs ?? [], null),
      lastActiveWindowId: "main",
      windowBounds: null,
    },
  };
  return {
    contexts: {
      activeContextId: "tabs-default",
      tabGroups: [{ id: "tabs-default", name: "Tabs", snapshot: snapshot }],
      workspaces: [],
    },
    settings: {
      externalFiles: {
        watchExternalChanges: overrides.watchExternalChanges ?? true,
      },
    } as AppDomainState["settings"],
    theme: {} as AppDomainState["theme"],
    recentFiles: [],
    editor: {} as AppDomainState["editor"],
    activityRailWidthPx: 48,
  };
}

function watcherDocument(id: string, filePath: string | null) {
  return {
    id,
    filePath,
    title: "title",
    content: "",
    savedContent: "",
    isDirty: false,
    contentKind: "text" as const,
    language: "plaintext",
    encoding: "utf-8" as const,
    lineEnding: "lf" as const,
    diskFingerprint: null,
    dismissedFingerprint: null,
    fileMissing: false,
    scrollTop: 0,
    markdownViewMode: "edit" as const,
  };
}

describe("syncExternalFileWatcherEffect", () => {
  beforeEach(() => {
    resetAppShellEffectsForTests();
  });

  function makeInput(
    overrides: Partial<SyncExternalFileWatcherEffectInput> & {
      syncExternalFileWatcher: (state: AppDomainState) => Promise<void>;
      snapshot?: AppDomainState;
    },
  ): SyncExternalFileWatcherEffectInput {
    return {
      runtimeReady: true,
      snapshot:
        overrides.snapshot ??
        watcherDomainState({
          openTabs: [createFileTab("tab-1", "doc-1")],
          documents: [watcherDocument("doc-1", "/tmp/a.txt")],
        }),
      ...overrides,
    };
  }

  it("syncs once for a stable watch key and skips redundant re-runs", () => {
    const syncExternalFileWatcher = vi.fn(async () => {});
    const input = makeInput({ syncExternalFileWatcher });

    syncExternalFileWatcherEffect(input);
    syncExternalFileWatcherEffect(input);
    syncExternalFileWatcherEffect({ ...input });

    expect(syncExternalFileWatcher).toHaveBeenCalledTimes(1);
  });

  it("does not sync when only non-path document fields change", () => {
    const syncExternalFileWatcher = vi.fn(async () => {});
    const base = watcherDomainState({
      openTabs: [createFileTab("tab-1", "doc-1")],
      documents: [watcherDocument("doc-1", "/tmp/a.txt")],
    });
    const edited = watcherDomainState({
      openTabs: [createFileTab("tab-1", "doc-1")],
      documents: [{ ...watcherDocument("doc-1", "/tmp/a.txt"), content: "edited", isDirty: true }],
    });

    expect(externalFileWatcherSyncKey(base)).toBe(externalFileWatcherSyncKey(edited));

    syncExternalFileWatcherEffect(makeInput({ syncExternalFileWatcher, snapshot: base }));
    syncExternalFileWatcherEffect(makeInput({ syncExternalFileWatcher, snapshot: edited }));

    expect(syncExternalFileWatcher).toHaveBeenCalledTimes(1);
  });

  it("re-syncs when a watched path changes", () => {
    const syncExternalFileWatcher = vi.fn(async () => {});
    const withA = watcherDomainState({
      openTabs: [createFileTab("tab-1", "doc-1")],
      documents: [watcherDocument("doc-1", "/tmp/a.txt")],
    });
    const withB = watcherDomainState({
      openTabs: [createFileTab("tab-1", "doc-1")],
      documents: [watcherDocument("doc-1", "/tmp/b.txt")],
    });

    syncExternalFileWatcherEffect(makeInput({ syncExternalFileWatcher, snapshot: withA }));
    syncExternalFileWatcherEffect(makeInput({ syncExternalFileWatcher, snapshot: withB }));

    expect(syncExternalFileWatcher).toHaveBeenCalledTimes(2);
  });

  it("re-syncs when watchExternalChanges toggles", () => {
    const syncExternalFileWatcher = vi.fn(async () => {});
    const enabled = watcherDomainState({
      openTabs: [createFileTab("tab-1", "doc-1")],
      documents: [watcherDocument("doc-1", "/tmp/a.txt")],
      watchExternalChanges: true,
    });
    const disabled = watcherDomainState({
      openTabs: [createFileTab("tab-1", "doc-1")],
      documents: [watcherDocument("doc-1", "/tmp/a.txt")],
      watchExternalChanges: false,
    });

    syncExternalFileWatcherEffect(makeInput({ syncExternalFileWatcher, snapshot: enabled }));
    syncExternalFileWatcherEffect(makeInput({ syncExternalFileWatcher, snapshot: disabled }));

    expect(syncExternalFileWatcher).toHaveBeenCalledTimes(2);
  });

  it("re-syncs when a file tab is opened or closed", () => {
    const syncExternalFileWatcher = vi.fn(async () => {});
    const oneTab = watcherDomainState({
      openTabs: [createFileTab("tab-1", "doc-1")],
      documents: [watcherDocument("doc-1", "/tmp/a.txt"), watcherDocument("doc-2", "/tmp/b.txt")],
    });
    const twoTabs = watcherDomainState({
      openTabs: [createFileTab("tab-1", "doc-1"), createFileTab("tab-2", "doc-2")],
      documents: [watcherDocument("doc-1", "/tmp/a.txt"), watcherDocument("doc-2", "/tmp/b.txt")],
    });
    const agentOnly = watcherDomainState({
      openTabs: [createSessionTab("tab-agent", "agent-1")],
      documents: [watcherDocument("doc-1", "/tmp/a.txt")],
    });

    syncExternalFileWatcherEffect(makeInput({ syncExternalFileWatcher, snapshot: oneTab }));
    syncExternalFileWatcherEffect(makeInput({ syncExternalFileWatcher, snapshot: twoTabs }));
    syncExternalFileWatcherEffect(makeInput({ syncExternalFileWatcher, snapshot: agentOnly }));

    expect(syncExternalFileWatcher).toHaveBeenCalledTimes(3);
  });

  it("skips when runtime is not ready and syncs after ready", () => {
    const syncExternalFileWatcher = vi.fn(async () => {});
    const snapshot = watcherDomainState({
      openTabs: [createFileTab("tab-1", "doc-1")],
      documents: [watcherDocument("doc-1", "/tmp/a.txt")],
    });

    syncExternalFileWatcherEffect(
      makeInput({ syncExternalFileWatcher, snapshot, runtimeReady: false }),
    );
    expect(syncExternalFileWatcher).not.toHaveBeenCalled();

    syncExternalFileWatcherEffect(makeInput({ syncExternalFileWatcher, snapshot }));
    expect(syncExternalFileWatcher).toHaveBeenCalledTimes(1);
  });
});

describe("syncWorkspaceFileCatalogEffect", () => {
  beforeEach(() => {
    resetAppShellEffectsForTests();
  });

  it("binds the active root without enumerating until ensureReady", () => {
    const setActiveRoot = vi.fn();
    const ensureReady = vi.fn();
    syncWorkspaceFileCatalogEffect({
      activeWorkspaceRoot: "/repo",
      registry: { setActiveRoot },
    });
    expect(setActiveRoot).toHaveBeenCalledTimes(1);
    expect(setActiveRoot).toHaveBeenCalledWith("/repo");
    expect(ensureReady).not.toHaveBeenCalled();
  });

  it("sets the registry root once per workspace and clears when inactive", () => {
    const setActiveRoot = vi.fn();
    syncWorkspaceFileCatalogEffect({
      activeWorkspaceRoot: "/repo",      openWorkspaceRoots: ["/repo"],
      registry: { setActiveRoot },
    });
    syncWorkspaceFileCatalogEffect({
      activeWorkspaceRoot: "/repo",      openWorkspaceRoots: ["/repo"],
      registry: { setActiveRoot },
    });
    expect(setActiveRoot).toHaveBeenCalledTimes(1);
    expect(setActiveRoot).toHaveBeenCalledWith("/repo");

    syncWorkspaceFileCatalogEffect({
      activeWorkspaceRoot: null,      openWorkspaceRoots: [],
      registry: { setActiveRoot },
    });
    expect(setActiveRoot).toHaveBeenCalledWith(null);
  });

  it("disposes catalogs for workspace roots that are no longer open", () => {
    const setActiveRoot = vi.fn();
    const disposeRoot = vi.fn();
    syncWorkspaceFileCatalogEffect({
      activeWorkspaceRoot: "/repo-a",      openWorkspaceRoots: ["/repo-a", "/repo-b"],
      registry: { setActiveRoot, disposeRoot },
    });
    syncWorkspaceFileCatalogEffect({
      activeWorkspaceRoot: "/repo-a",      openWorkspaceRoots: ["/repo-a"],
      registry: { setActiveRoot, disposeRoot },
    });
    expect(disposeRoot).toHaveBeenCalledTimes(1);
    expect(disposeRoot).toHaveBeenCalledWith("/repo-b");
    expect(setActiveRoot).toHaveBeenCalledTimes(1);
  });
});
