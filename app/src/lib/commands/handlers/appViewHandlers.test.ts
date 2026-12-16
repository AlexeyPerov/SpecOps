import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DiskFingerprint } from "../../domain/contracts";
import { getSessionSelectedTabId, getSessionTabs } from "../../domain/contracts";
import { appState } from "../../state/appState";
import { keyboardEvent } from "../../test/helpers";

vi.mock("@tauri-apps/api/menu", () => ({
  Menu: { new: vi.fn() },
  MenuItem: { new: vi.fn() },
  PredefinedMenuItem: { new: vi.fn() },
  Submenu: { new: vi.fn() },
}));

vi.mock("../../services/fileSystem", () => ({
  ensureWorkspaceReadAccess: vi.fn(),
  openFileDialog: vi.fn(),
  openFolderDialog: vi.fn(),
  saveFile: vi.fn(),
  saveFileAs: vi.fn(),
  renameFile: vi.fn(),
}));

vi.mock("../../services/openFileGate", () => ({
  requestOpenPath: vi.fn(),
  completeOpenPath: vi.fn(),
  completeLargePendingOpen: vi.fn(),
  openedFileEncoding: vi.fn(() => ({ lineEnding: "lf", hasBom: false })),
}));

vi.mock("../../services/windowCloseFlow", () => ({
  requestAppQuit: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("../../services/openFileRegistry", () => ({
  renameOpenFileRegistry: vi.fn(),
}));

vi.mock("../../services/externalFileChanges", () => ({
  reloadActiveDocumentFromDisk: vi.fn(),
  initializeDocumentDiskState: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("../../services/appMenu", () => ({
  takeQueuedOpenRecentPath: vi.fn(),
  initializeAppMenu: vi.fn(),
  refreshOpenRecentMenu: vi.fn(),
  shouldInitializeAppMenu: vi.fn(),
}));

vi.mock("../../services/openActivePath", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../services/openActivePath")>();
  return {
    ...actual,
    openActivePath: vi.fn(),
  };
});

vi.mock("../../services/documentRename", () => ({
  renameDocumentOnDisk: vi.fn(),
}));

vi.mock("../../services/folderOpenableFiles", () => ({
  collectOpenableFolderFiles: vi.fn(),
}));

vi.mock("../../services/openAllInFolder", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../services/openAllInFolder")>();
  return {
    ...actual,
    openAllInFolder: vi.fn(),
  };
});

vi.mock("@tauri-apps/api/path", () => ({
  dirname: vi.fn(),
}));

vi.mock("../../services/tabWindowTransfer", () => ({
  moveTabToNewWindow: vi.fn(),
}));

vi.mock("../../services/logging", () => ({
  logDiagnostic: vi.fn(),
}));

vi.mock("../../services/windowManager", () => ({
  createNewWindowWithTransfer: vi.fn(),
}));

vi.mock("../../services/closeTabFlow", () => ({
  closeTabWithUnsavedPrompt: vi.fn(),
}));

import { expandPlatformKeymaps } from "../commandBindings";
import {
  dispatchCommand,
  commandDefinitions,
  getActiveDocumentContent,
  getRegisteredCommandIds,
  isEditorGlobalCommand,
  keymapCommandForEvent,
  resetCommandBindingOverrides,
  setCommandBindingOverrides,
} from "../registry";
import {
  ensureWorkspaceReadAccess,
  openFileDialog,
  openFolderDialog,
  saveFile,
  saveFileAs,
} from "../../services/fileSystem";
import { renameOpenFileRegistry } from "../../services/openFileRegistry";
import { closeTabWithUnsavedPrompt } from "../../services/closeTabFlow";
import { completeOpenPath, requestOpenPath } from "../../services/openFileGate";
import { reloadActiveDocumentFromDisk } from "../../services/externalFileChanges";
import { createNewWindowWithTransfer } from "../../services/windowManager";
import { requestAppQuit } from "../../services/windowCloseFlow";
import { takeQueuedOpenRecentPath } from "../../services/appMenu";
import { openActivePath } from "../../services/openActivePath";
import { renameDocumentOnDisk } from "../../services/documentRename";
import { collectOpenableFolderFiles } from "../../services/folderOpenableFiles";
import { openAllInFolder } from "../../services/openAllInFolder";
import { dirname } from "@tauri-apps/api/path";
import { moveTabToNewWindow } from "../../services/tabWindowTransfer";
import type { EditorCommandRunner } from "../../types/editor";
import { createEditorToolController } from "../../editor/editorToolController";

const closeTabWithUnsavedPromptMock = vi.mocked(closeTabWithUnsavedPrompt);
const requestOpenPathMock = vi.mocked(requestOpenPath);
const completeOpenPathMock = vi.mocked(completeOpenPath);
const reloadActiveDocumentFromDiskMock = vi.mocked(reloadActiveDocumentFromDisk);
const createNewWindowWithTransferMock = vi.mocked(createNewWindowWithTransfer);
const takeQueuedOpenRecentPathMock = vi.mocked(takeQueuedOpenRecentPath);
const openActivePathMock = vi.mocked(openActivePath);
const renameDocumentOnDiskMock = vi.mocked(renameDocumentOnDisk);
const collectOpenableFolderFilesMock = vi.mocked(collectOpenableFolderFiles);
const openAllInFolderMock = vi.mocked(openAllInFolder);
const dirnameMock = vi.mocked(dirname);
const moveTabToNewWindowMock = vi.mocked(moveTabToNewWindow);

const savedFingerprint: DiskFingerprint = { mtimeMs: 1, sizeBytes: 5 };

function keyboardEventFromBinding(binding: string, platform: "mac" | "windows"): KeyboardEvent {
  const parts = binding.split("+");
  const keyToken = parts[parts.length - 1] ?? "";
  const modifiers = parts.slice(0, -1);

  let metaKey = false;
  let ctrlKey = false;
  let shiftKey = false;
  let altKey = false;

  for (const modifier of modifiers) {
    if (modifier === "Cmd") {
      metaKey = platform === "mac";
    } else if (modifier === "Ctrl") {
      // Literal Ctrl (including macOS Ctrl+… chords that are not Cmd).
      ctrlKey = true;
    } else if (modifier === "Shift") {
      shiftKey = true;
    } else if (modifier === "Alt") {
      altKey = true;
    }
  }

  const keyByToken: Record<string, string> = {
    Up: "ArrowUp",
    Down: "ArrowDown",
    Tab: "Tab",
  };
  const key = keyByToken[keyToken] ?? keyToken;

  return keyboardEvent({ key, metaKey, ctrlKey, shiftKey, altKey });
}

function createEditorRunnerMock(): EditorCommandRunner {
  return {
    undo: vi.fn(),
    redo: vi.fn(),
    indent: vi.fn(),
    outdent: vi.fn(),
    moveLineUp: vi.fn(),
    moveLineDown: vi.fn(),
    duplicateLine: vi.fn(),
    joinLines: vi.fn(),
    selectNextOccurrence: vi.fn(() => false),
    selectAllOccurrences: vi.fn(() => false),
    skipOccurrence: vi.fn(() => false),
    undoOccurrence: vi.fn(() => false),
    toggleFold: vi.fn(() => false),
    fold: vi.fn(() => false),
    unfold: vi.fn(() => false),
    foldAll: vi.fn(() => false),
    unfoldAll: vi.fn(() => false),
    jumpToHeading: vi.fn(() => false),
    completeWord: vi.fn(() => false),
    insertSnippet: vi.fn(() => false),
    toggleBookmark: vi.fn(() => false),
    nextBookmark: vi.fn(() => false),
    previousBookmark: vi.fn(() => false),
    clearBookmarks: vi.fn(),
    setWrap: vi.fn(),
    setZoom: vi.fn(),
    findNext: vi.fn(() => false),
    findPrevious: vi.fn(() => false),
    replaceCurrent: vi.fn(() => false),
    replaceAndFindNext: vi.fn(() => false),
    replaceAll: vi.fn(() => 0),
    setSearchQuery: vi.fn(),
    getMatchInfo: vi.fn(() => ({ total: 0, current: 0 })),
    setSearchScope: vi.fn(() => false),
    selectAllMatches: vi.fn(() => 0),
    getSearchScopeInfo: vi.fn(() => ({ active: false, canScope: false, selectionSpansLines: false })),
    goToLine: vi.fn(() => false),
  };
}

function createCommandContext(overrides?: {
  confirm?: (message: string) => Promise<boolean>;
  editorRunner?: EditorCommandRunner | null;
  openProjectSearch?: (focusReplace: boolean) => void;
  openQuickOpen?: () => void;
  openHeadingJump?: () => void;
  openBookmarkList?: () => void;
  openSnippetInsert?: () => void;
  openCommandPalette?: () => void;
  setConsoleOpen?: (open: boolean) => void;
}) {
  const notify = vi.fn();
  const editorRunner = overrides?.editorRunner ?? null;
  const openProjectSearch = overrides?.openProjectSearch ?? vi.fn();
  const openQuickOpen = overrides?.openQuickOpen ?? vi.fn();
  const openHeadingJump = overrides?.openHeadingJump ?? vi.fn();
  const openBookmarkList = overrides?.openBookmarkList ?? vi.fn();
  const openSnippetInsert = overrides?.openSnippetInsert ?? vi.fn();
  const openCommandPalette = overrides?.openCommandPalette ?? vi.fn();
  const setConsoleOpen = overrides?.setConsoleOpen ?? vi.fn();
  const editorTools = createEditorToolController({
    getActiveBinding: () => ({ paneId: "pane-1", documentId: "doc-1" }),
    focusEditor: () => {},
    isModalOpen: () => false,
  });
  return {
    context: {
      notify,
      getState: () => appState.getSnapshot(),
      getWindowId: () => "main",
      confirm: vi.fn(overrides?.confirm ?? (() => Promise.resolve(true))),
      getEditorRunner: vi.fn(() => editorRunner),
      getEditorTools: () => editorTools,
      openProjectSearch,
      openQuickOpen,
      openHeadingJump,
      openBookmarkList,
      openSnippetInsert,
      openCommandPalette,
      setConsoleOpen,
    },
    notify,
    editorRunner,
    editorTools,
    openProjectSearch,
    openQuickOpen,
    openHeadingJump,
    openBookmarkList,
    openSnippetInsert,
    openCommandPalette,
    setConsoleOpen,
  };
}

async function flushCommandQueue(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe("view.toggleMarkdownPreview command", () => {
  beforeEach(() => {
    appState.resetAppState();
  });

  it("cycles the active markdown document between edit and preview", () => {
    const { context, notify } = createCommandContext();
    appState.openFileInTab("/tmp/readme.md", "# Hello");
    // Markdown files default to preview (see settings.defaultMarkdownViewMode);
    // pin to edit here so the toggle cycle under test is deterministic.
    appState.setDocumentMarkdownViewMode("doc-2", "edit");

    dispatchCommand("view.toggleMarkdownPreview", context);
    expect(
      appState.getActiveDocuments().find((doc) => doc.id === "doc-2")?.markdownViewMode,
    ).toBe("preview");
    expect(notify).toHaveBeenCalledWith("Markdown preview on.");

    dispatchCommand("view.toggleMarkdownPreview", context);
    expect(
      appState.getActiveDocuments().find((doc) => doc.id === "doc-2")?.markdownViewMode,
    ).toBe("edit");
    expect(notify).toHaveBeenCalledWith("Markdown preview off.");
  });

  it("no-ops with a status message for non-markdown files", () => {
    const { context, notify } = createCommandContext();
    appState.markDocumentSaved("doc-1", "/tmp/plain.txt", "hello");

    dispatchCommand("view.toggleMarkdownPreview", context);

    expect(notify).toHaveBeenCalledWith("Markdown preview is only available for markdown files.");
    expect(appState.getActiveDocuments()[0]?.markdownViewMode).toBe("edit");
  });
});

describe("view.toggleDiffPreview command", () => {
  beforeEach(() => {
    appState.resetAppState();
  });

  it("toggles global diff preview mode", () => {
    const { context, notify } = createCommandContext();

    dispatchCommand("view.toggleDiffPreview", context);
    expect(appState.getSnapshot().editor.previewMode).toBe("diff");
    expect(notify).toHaveBeenCalledWith("Diff preview on.");

    dispatchCommand("view.toggleDiffPreview", context);
    expect(appState.getSnapshot().editor.previewMode).toBe("editor");
    expect(notify).toHaveBeenCalledWith("Diff preview off.");
  });
});

describe("app shell toggle commands", () => {
  beforeEach(() => {
    appState.resetAppState();
  });

  it("app.toggleThemePane opens a themes view tab", () => {
    const { context } = createCommandContext();

    dispatchCommand("app.toggleThemePane", context);

    const tabs = getSessionTabs(appState.getActiveSession());
    expect(tabs.some((tab) => tab.kind === "view" && tab.view === "themes")).toBe(true);
  });

  it("app.toggleSettings opens a settings view tab", () => {
    const { context } = createCommandContext();

    dispatchCommand("app.toggleSettings", context);

    const tabs = getSessionTabs(appState.getActiveSession());
    expect(tabs.some((tab) => tab.kind === "view" && tab.view === "settings")).toBe(true);
  });

  it("app.toggleSettings focuses the existing settings tab instead of duplicating", () => {
    const { context } = createCommandContext();

    dispatchCommand("app.toggleSettings", context);
    dispatchCommand("app.toggleSettings", context);

    const settingsTabs = getSessionTabs(appState.getActiveSession()).filter(
      (tab) => tab.kind === "view" && tab.view === "settings",
    );
    expect(settingsTabs).toHaveLength(1);
  });

  it("app.openWorkspaceManager switches to notepad and opens a singleton manager tab", () => {
    const { context } = createCommandContext();

    dispatchCommand("app.openWorkspaceManager", context);

    expect(appState.getActiveContext().id).toBe("tabs-default");
    const tabs = getSessionTabs(appState.getActiveSession());
    expect(tabs.some((tab) => tab.kind === "view" && tab.view === "workspace-manager")).toBe(true);
  });

  it("app.openWorkspaceManager focuses the existing manager tab instead of duplicating", () => {
    const { context } = createCommandContext();

    dispatchCommand("app.openWorkspaceManager", context);
    dispatchCommand("app.openWorkspaceManager", context);

    const managerTabs = getSessionTabs(appState.getActiveSession()).filter(
      (tab) => tab.kind === "view" && tab.view === "workspace-manager",
    );
    expect(managerTabs).toHaveLength(1);
  });

  it("app.openVersionControl opens version-control for the active workspace", () => {
    const { context } = createCommandContext();
    const workspaceId = appState.addWorkspace("/tmp/ws-vc-cmd");
    expect(workspaceId).not.toBeNull();
    appState.switchContext(workspaceId!);

    dispatchCommand("app.openVersionControl", context);

    expect(appState.getActiveContext().id).toBe(workspaceId);
    const tabs = getSessionTabs(appState.getActiveSession()).filter(
      (tab) => tab.kind === "view" && tab.view === "version-control",
    );
    expect(tabs).toHaveLength(1);
  });

  it("app.openVersionControl notifies on notepad without opening a tab", () => {
    const { context, notify } = createCommandContext();

    dispatchCommand("app.openVersionControl", context);

    expect(notify).toHaveBeenCalledWith("Open a workspace to use Version Control.");
    const tabs = getSessionTabs(appState.getActiveSession()).filter(
      (tab) => tab.kind === "view" && tab.view === "version-control",
    );
    expect(tabs).toHaveLength(0);
  });

  it("app.openVersionControl notifies when git integration is disabled", () => {
    const { context, notify } = createCommandContext();
    const workspaceId = appState.addWorkspace("/tmp/ws-vc-git-off");
    expect(workspaceId).not.toBeNull();
    appState.switchContext(workspaceId!);
    appState.setGitIntegrationEnabled(false);

    dispatchCommand("app.openVersionControl", context);

    expect(notify).toHaveBeenCalledWith(
      "Git integration is disabled in Settings. Enable it under Settings → Version Control.",
    );
    const tabs = getSessionTabs(appState.getActiveSession()).filter(
      (tab) => tab.kind === "view" && tab.view === "version-control",
    );
    expect(tabs).toHaveLength(0);
  });

  it("app.openVersionControl focuses the existing tab instead of duplicating", () => {
    const { context } = createCommandContext();
    const workspaceId = appState.addWorkspace("/tmp/ws-vc-singleton");
    expect(workspaceId).not.toBeNull();
    appState.switchContext(workspaceId!);

    dispatchCommand("app.openVersionControl", context);
    dispatchCommand("app.openVersionControl", context);

    const versionControlTabs = getSessionTabs(appState.getActiveSession()).filter(
      (tab) => tab.kind === "view" && tab.view === "version-control",
    );
    expect(versionControlTabs).toHaveLength(1);
  });

  it("app.newWindow notifies on success and failure", async () => {
    const { context, notify } = createCommandContext();
    createNewWindowWithTransferMock.mockResolvedValueOnce("win-2");

    dispatchCommand("app.newWindow", context);
    await flushCommandQueue();

    expect(notify).toHaveBeenCalledWith("Opened new window.");

    createNewWindowWithTransferMock.mockResolvedValueOnce(null);
    dispatchCommand("app.newWindow", context);
    await flushCommandQueue();

    expect(notify).toHaveBeenCalledWith("Failed to open new window.");
  });

  it("app.quit routes through the save-prompt-and-flush quit flow", async () => {
    // Cmd+Q must not reach Tauri's predefined Quit item, which exits immediately and
    // takes unsaved buffers with it. It goes through requestAppQuit instead.
    const { context } = createCommandContext();
    const requestAppQuitMock = vi.mocked(requestAppQuit);
    requestAppQuitMock.mockClear();

    dispatchCommand("app.quit", context);
    await flushCommandQueue();

    expect(requestAppQuitMock).toHaveBeenCalledTimes(1);
  });

  it("view.cycleTheme advances to the next theme and switches to manual mode", () => {
    const { context } = createCommandContext();
    appState.setThemeMode("manual");
    appState.setManualTheme({ kind: "builtin", id: "dark-amber" });

    dispatchCommand("view.cycleTheme", context);

    const snapshot = appState.getSnapshot();
    expect(snapshot.theme.mode).toBe("manual");
    // dark-amber is builtin index 0; the next theme is light-blue (builtin index 1).
    expect(snapshot.theme.manualTheme).toEqual({ kind: "builtin", id: "light-blue" });
  });

  it("app.toggleFindReplace opens find, then re-focuses it instead of closing", () => {
    const { context, editorTools } = createCommandContext();
    expect(editorTools.getSnapshot().activeTool).toBe(null);

    dispatchCommand("app.toggleFindReplace", context);
    expect(editorTools.getSnapshot().activeTool).toBe("find");
    const nonce = editorTools.getSnapshot().findRequest.nonce;

    dispatchCommand("app.toggleFindReplace", context);
    expect(editorTools.getSnapshot().activeTool).toBe("find");
    expect(editorTools.getSnapshot().findRequest).toEqual({ kind: "focus", nonce: nonce + 1 });
  });

  it("edit.findNext / edit.findPrevious step through the open find panel", () => {
    const { context, editorTools } = createCommandContext();
    dispatchCommand("app.toggleFindReplace", context);
    const nonce = editorTools.getSnapshot().findRequest.nonce;

    dispatchCommand("edit.findNext", context);
    expect(editorTools.getSnapshot().findRequest).toEqual({ kind: "next", nonce: nonce + 1 });
    dispatchCommand("edit.findPrevious", context);
    expect(editorTools.getSnapshot().findRequest).toEqual({ kind: "previous", nonce: nonce + 2 });
  });

  it("edit.findNext with the panel closed reuses the last query, or opens find when empty", () => {
    const findNext = vi.fn(() => false);
    const findPrevious = vi.fn(() => true);
    const { context, editorTools, notify } = createCommandContext({
      editorRunner: { findNext, findPrevious } as unknown as EditorCommandRunner,
    });

    dispatchCommand("edit.findNext", context);
    expect(editorTools.getSnapshot().activeTool).toBe("find");
    expect(findNext).not.toHaveBeenCalled();

    editorTools.setFindQuery("needle");
    editorTools.setFindWholeWord(true);
    editorTools.close();
    dispatchCommand("edit.findNext", context);
    expect(findNext).toHaveBeenCalledWith(
      expect.objectContaining({ text: "needle", wholeWord: true }),
    );
    expect(notify).toHaveBeenCalledWith('No results for "needle".');
    dispatchCommand("edit.findPrevious", context);
    expect(findPrevious).toHaveBeenCalledTimes(1);
    expect(editorTools.getSnapshot().activeTool).toBe(null);
  });

  it("app.toggleGoTo toggles go-to panel state", () => {
    const { context, editorTools } = createCommandContext();
    expect(editorTools.getSnapshot().activeTool).toBe(null);

    dispatchCommand("app.toggleGoTo", context);
    expect(editorTools.getSnapshot().activeTool).toBe("go-to");
  });

  it("app.toggleMarkdownOutline toggles outline tool state", () => {
    const { context, editorTools } = createCommandContext();
    expect(editorTools.getSnapshot().activeTool).toBe(null);

    dispatchCommand("app.toggleMarkdownOutline", context);
    expect(editorTools.getSnapshot().activeTool).toBe("outline");
    dispatchCommand("app.focusMarkdownOutline", context);
    expect(editorTools.getSnapshot().activeTool).toBe("outline");
    dispatchCommand("app.toggleMarkdownOutline", context);
    expect(editorTools.getSnapshot().activeTool).toBe(null);
  });

  it("app.goToHeading opens the heading-jump picker", () => {
    const { context, openHeadingJump } = createCommandContext();
    dispatchCommand("app.goToHeading", context);
    expect(openHeadingJump).toHaveBeenCalledTimes(1);
  });

  it("edit.toggleBookmark toggles a bookmark and notifies", () => {
    const editorRunner = createEditorRunnerMock();
    (editorRunner.toggleBookmark as ReturnType<typeof vi.fn>).mockReturnValue(true);
    const { context, notify } = createCommandContext({ editorRunner });
    dispatchCommand("edit.toggleBookmark", context);
    expect(editorRunner.toggleBookmark).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith("Bookmark toggled.");
  });

  it("edit.nextBookmark / previous / clear / list dispatch to the runner", () => {
    const editorRunner = createEditorRunnerMock();
    (editorRunner.nextBookmark as ReturnType<typeof vi.fn>).mockReturnValue(true);
    (editorRunner.previousBookmark as ReturnType<typeof vi.fn>).mockReturnValue(true);
    const { context, openBookmarkList } = createCommandContext({ editorRunner });

    dispatchCommand("edit.nextBookmark", context);
    expect(editorRunner.nextBookmark).toHaveBeenCalledTimes(1);

    dispatchCommand("edit.previousBookmark", context);
    expect(editorRunner.previousBookmark).toHaveBeenCalledTimes(1);

    dispatchCommand("edit.clearBookmarks", context);
    expect(editorRunner.clearBookmarks).toHaveBeenCalledTimes(1);

    dispatchCommand("edit.listBookmarks", context);
    expect(openBookmarkList).toHaveBeenCalledTimes(1);
  });

  it("edit.nextBookmark notifies when there are no bookmarks", () => {
    const editorRunner = createEditorRunnerMock();
    (editorRunner.nextBookmark as ReturnType<typeof vi.fn>).mockReturnValue(false);
    const { context, notify } = createCommandContext({ editorRunner });
    dispatchCommand("edit.nextBookmark", context);
    expect(notify).toHaveBeenCalledWith("No bookmarks.");
  });

  it("app.toggleFindReplace and app.toggleGoTo enforce one tool at a time", () => {
    const { context, editorTools } = createCommandContext();

    dispatchCommand("app.toggleFindReplace", context);
    dispatchCommand("app.toggleGoTo", context);
    expect(editorTools.getSnapshot().activeTool).toBe("go-to");
  });

  it("app.findInProject opens the project search panel focused on find", () => {
    const openProjectSearch = vi.fn();
    const { context } = createCommandContext({ openProjectSearch });

    dispatchCommand("app.findInProject", context);

    expect(openProjectSearch).toHaveBeenCalledWith(false);
  });

  it("app.replaceInProject opens the project search panel focused on replace", () => {
    const openProjectSearch = vi.fn();
    const { context } = createCommandContext({ openProjectSearch });

    dispatchCommand("app.replaceInProject", context);

    expect(openProjectSearch).toHaveBeenCalledWith(true);
  });

  it("app.quickOpenFile opens the quick open picker", () => {
    const openQuickOpen = vi.fn();
    const { context } = createCommandContext({ openQuickOpen });

    dispatchCommand("app.quickOpenFile", context);

    expect(openQuickOpen).toHaveBeenCalledOnce();
  });

  it("app.openCommandPalette opens the command palette", () => {
    const openCommandPalette = vi.fn();
    const { context } = createCommandContext({ openCommandPalette });

    dispatchCommand("app.openCommandPalette", context);

    expect(openCommandPalette).toHaveBeenCalledOnce();
  });
});

describe("tab navigation commands", () => {
  beforeEach(() => {
    appState.resetAppState();
    moveTabToNewWindowMock.mockReset();
  });

  it("tab.next selects the next tab", () => {
    const { context } = createCommandContext();
    appState.createTab();
    appState.selectTab("tab-1");

    dispatchCommand("tab.next", context);

    expect(getSessionSelectedTabId(appState.getActiveSession())).toBe("tab-2");
  });

  it("tab.previous selects the previous tab", () => {
    const { context } = createCommandContext();
    appState.createTab();
    const tabs = getSessionTabs(appState.getActiveSession());
    appState.selectTab(tabs[1]!.id);

    dispatchCommand("tab.previous", context);

    expect(getSessionSelectedTabId(appState.getActiveSession())).toBe(tabs[0]?.id);
  });

  it("tab.next cycles only within the active pane", () => {
    const { context } = createCommandContext();
    appState.createTab();
    appState.setEditorLayout("cols-2");
    const layout = appState.getActiveSession().editorLayout;
    const activePaneId = layout.panes[0]!.id;
    const siblingPaneId = layout.panes[1]!.id;
    appState.openFileInPane("/tmp/sibling-a.txt", "a", siblingPaneId);
    appState.openFileInPane("/tmp/sibling-b.txt", "b", siblingPaneId);
    appState.setActiveEditorPane(activePaneId);
    const activePaneTabs = appState.getActiveSession().editorLayout.panes[0]!.tabs;
    const siblingTabIds = appState.getActiveSession().editorLayout.panes[1]!.tabs.map(
      (tab) => tab.id,
    );
    appState.selectTab(activePaneTabs[activePaneTabs.length - 1]!.id);

    dispatchCommand("tab.next", context);

    const nextLayout = appState.getActiveSession().editorLayout;
    expect(nextLayout.activePaneId).toBe(activePaneId);
    expect(nextLayout.panes[0]!.selectedTabId).toBe(activePaneTabs[0]!.id);
    expect(nextLayout.panes[1]!.tabs.map((tab) => tab.id)).toEqual(siblingTabIds);
  });

  it("tab.moveToNewWindow transfers the active tab", async () => {
    const { context, notify } = createCommandContext();
    moveTabToNewWindowMock.mockResolvedValue(true);

    dispatchCommand("tab.moveToNewWindow", context);
    await flushCommandQueue();

    expect(moveTabToNewWindowMock).toHaveBeenCalled();
    expect(notify).toHaveBeenCalledWith("Transferred tab to new window.");
  });

  it("tab.moveToNewWindow does not notify success when transfer fails", async () => {
    const { context, notify } = createCommandContext();
    moveTabToNewWindowMock.mockResolvedValue(false);

    dispatchCommand("tab.moveToNewWindow", context);
    await flushCommandQueue();

    expect(moveTabToNewWindowMock).toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalledWith("Transferred tab to new window.");
  });
});

describe("edit commands", () => {
  it("delegates editor mutations to the active runner", () => {
    const editorRunner = createEditorRunnerMock();
    const { context } = createCommandContext({ editorRunner });

    dispatchCommand("edit.undo", context);
    dispatchCommand("edit.redo", context);
    dispatchCommand("edit.indent", context);
    dispatchCommand("edit.outdent", context);
    dispatchCommand("edit.moveLineUp", context);
    dispatchCommand("edit.moveLineDown", context);
    dispatchCommand("edit.duplicateLine", context);
    dispatchCommand("edit.joinLines", context);
    dispatchCommand("edit.selectNextOccurrence", context);
    dispatchCommand("edit.selectAllOccurrences", context);
    dispatchCommand("edit.skipOccurrence", context);
    dispatchCommand("edit.undoOccurrence", context);
    dispatchCommand("edit.toggleFold", context);
    dispatchCommand("edit.fold", context);
    dispatchCommand("edit.unfold", context);
    dispatchCommand("edit.foldAll", context);
    dispatchCommand("edit.unfoldAll", context);
    dispatchCommand("edit.triggerCompletion", context);
    dispatchCommand("app.toggleMarkdownOutline", context);
    dispatchCommand("app.focusMarkdownOutline", context);

    expect(editorRunner.undo).toHaveBeenCalled();
    expect(editorRunner.redo).toHaveBeenCalled();
    expect(editorRunner.indent).toHaveBeenCalled();
    expect(editorRunner.outdent).toHaveBeenCalled();
    expect(editorRunner.moveLineUp).toHaveBeenCalled();
    expect(editorRunner.moveLineDown).toHaveBeenCalled();
    expect(editorRunner.duplicateLine).toHaveBeenCalled();
    expect(editorRunner.joinLines).toHaveBeenCalled();
    expect(editorRunner.selectNextOccurrence).toHaveBeenCalled();
    expect(editorRunner.selectAllOccurrences).toHaveBeenCalled();
    expect(editorRunner.skipOccurrence).toHaveBeenCalled();
    expect(editorRunner.undoOccurrence).toHaveBeenCalled();
    expect(editorRunner.toggleFold).toHaveBeenCalled();
    expect(editorRunner.fold).toHaveBeenCalled();
    expect(editorRunner.unfold).toHaveBeenCalled();
    expect(editorRunner.foldAll).toHaveBeenCalled();
    expect(editorRunner.unfoldAll).toHaveBeenCalled();
    expect(editorRunner.completeWord).toHaveBeenCalled();
  });

  it("edit.insertSnippet opens the snippet picker", () => {
    const { context, openSnippetInsert } = createCommandContext();
    dispatchCommand("edit.insertSnippet", context);
    expect(openSnippetInsert).toHaveBeenCalledTimes(1);
  });

  it("no-ops when no editor runner is available", () => {
    const { context } = createCommandContext({ editorRunner: null });

    expect(() => {
      dispatchCommand("edit.undo", context);
      dispatchCommand("edit.joinLines", context);
    }).not.toThrow();
  });
});

describe("view editor chrome commands", () => {
  beforeEach(() => {
    appState.resetAppState();
  });

  it("view.toggleWrap updates state and notifies", () => {
    const editorRunner = createEditorRunnerMock();
    const { context, notify } = createCommandContext({ editorRunner });
    expect(appState.getSnapshot().editor.wrapLines).toBe(true);

    dispatchCommand("view.toggleWrap", context);

    expect(appState.getSnapshot().editor.wrapLines).toBe(false);
    expect(editorRunner.setWrap).toHaveBeenCalledWith(false);
    expect(notify).toHaveBeenCalledWith("Wrap disabled.");
  });

  it("view.zoomIn increases zoom up to the cap", () => {
    const editorRunner = createEditorRunnerMock();
    const { context } = createCommandContext({ editorRunner });
    appState.setZoomPercent(210);

    dispatchCommand("view.zoomIn", context);

    expect(appState.getSnapshot().editor.zoomPercent).toBe(220);
    expect(editorRunner.setZoom).toHaveBeenCalledWith(220);
  });

  it("view.zoomOut decreases zoom down to the floor", () => {
    const editorRunner = createEditorRunnerMock();
    const { context } = createCommandContext({ editorRunner });
    appState.setZoomPercent(65);

    dispatchCommand("view.zoomOut", context);

    expect(appState.getSnapshot().editor.zoomPercent).toBe(60);
    expect(editorRunner.setZoom).toHaveBeenCalledWith(60);
  });

  it("view.zoomReset restores the default zoom", () => {
    const editorRunner = createEditorRunnerMock();
    const { context } = createCommandContext({ editorRunner });
    appState.setZoomPercent(150);

    dispatchCommand("view.zoomReset", context);

    expect(appState.getSnapshot().editor.zoomPercent).toBe(100);
    expect(editorRunner.setZoom).toHaveBeenCalledWith(100);
  });
});

describe("view layout commands", () => {
  beforeEach(() => {
    appState.resetAppState();
  });

  it("view.layoutGrid switches to a 2x2 grid", () => {
    const { context } = createCommandContext();
    dispatchCommand("view.layoutGrid", context);
    const layout = appState.getActiveSession().editorLayout;
    expect(layout.kind).toBe("grid-2x2");
    expect(layout.panes).toHaveLength(4);
  });

  it("view.layoutCols2 switches to two columns", () => {
    const { context } = createCommandContext();
    dispatchCommand("view.layoutCols2", context);
    expect(appState.getActiveSession().editorLayout.slots).toEqual([[0, 1]]);
  });

  it("view.layoutRows2 switches to two rows", () => {
    const { context } = createCommandContext();
    dispatchCommand("view.layoutRows2", context);
    expect(appState.getActiveSession().editorLayout.slots).toEqual([[0], [1]]);
  });

  it("view.layoutRows3 switches to three rows", () => {
    const { context } = createCommandContext();
    dispatchCommand("view.layoutRows3", context);
    expect(appState.getActiveSession().editorLayout.slots).toEqual([[0], [1], [2]]);
  });

  it("view.layoutSingle collapses back to a single pane", () => {
    const { context } = createCommandContext();
    dispatchCommand("view.layoutGrid", context);
    dispatchCommand("view.layoutSingle", context);
    const layout = appState.getActiveSession().editorLayout;
    expect(layout.kind).toBe("single");
    expect(layout.panes).toHaveLength(1);
  });

  it("view.focusPane1..4 focus the slot-ordered panes", () => {
    const { context } = createCommandContext();
    dispatchCommand("view.layoutGrid", context);
    const panes = appState.getActiveSession().editorLayout.panes;

    dispatchCommand("view.focusPane1", context);
    expect(appState.getActiveSession().editorLayout.activePaneId).toBe(panes[0].id);
    dispatchCommand("view.focusPane2", context);
    expect(appState.getActiveSession().editorLayout.activePaneId).toBe(panes[1].id);
    dispatchCommand("view.focusPane3", context);
    expect(appState.getActiveSession().editorLayout.activePaneId).toBe(panes[2].id);
    dispatchCommand("view.focusPane4", context);
    expect(appState.getActiveSession().editorLayout.activePaneId).toBe(panes[3].id);
  });

  it("view.focusEditor collapses side panels and closes the console", () => {
    appState.addWorkspace("/tmp/ws-focus");
    appState.setProjectPanelCollapsed(false);
    appState.setSessionsSidebarCollapsed(false);
    const setConsoleOpen = vi.fn();
    const { context, notify } = createCommandContext({ setConsoleOpen });

    dispatchCommand("view.focusEditor", context);

    expect(appState.getActiveWorkspaceLayout().projectPanelCollapsed).toBe(true);
    expect(appState.getActiveWorkspaceLayout().sessionsSidebarCollapsed).toBe(true);
    expect(setConsoleOpen).toHaveBeenCalledWith(false);
    expect(notify).toHaveBeenCalledWith("Editor focused.");
  });

  it("view.focusEditor restores side panels when both are already collapsed", () => {
    appState.addWorkspace("/tmp/ws-focus-restore");
    appState.setProjectPanelCollapsed(true);
    appState.setSessionsSidebarCollapsed(true);
    const { context, notify } = createCommandContext();

    dispatchCommand("view.focusEditor", context);

    expect(appState.getActiveWorkspaceLayout().projectPanelCollapsed).toBe(false);
    expect(appState.getActiveWorkspaceLayout().sessionsSidebarCollapsed).toBe(false);
    expect(notify).toHaveBeenCalledWith("Side panels restored.");
  });
});

describe("command dispatch coverage", () => {
  it("tracks at least one dispatch test per defined command", () => {
    const testedIds = new Set([
      "app.toggleThemePane",
      "app.toggleSettings",
      "app.openWorkspaceManager",
      "app.openVersionControl",
      "app.newWindow",
      "app.quit",
      "view.cycleTheme",
      "app.toggleFindReplace",
      "app.toggleGoTo",
      "app.toggleMarkdownOutline",
      "app.focusMarkdownOutline",
      "app.goToHeading",
      "app.findInProject",
      "app.replaceInProject",
      "app.quickOpenFile",
      "app.openCommandPalette",
      "view.toggleMarkdownPreview",
      "view.toggleDiffPreview",
      "file.new",
      "file.open",
      "file.openRecent",
      "file.clearRecentFiles",
      "file.openAllInFolder",
      "workspace.switch",
      "workspace.previous",
      "workspace.add",
      "workspace.close",
      "workspace.reorder",
      "file.save",
      "file.saveAs",
      "file.saveAll",
      "file.rename",
      "file.reloadFromDisk",
      "tab.close",
      "tab.moveToNewWindow",
      "tab.next",
      "tab.previous",
      "edit.undo",
      "edit.redo",
      "edit.indent",
      "edit.outdent",
      "edit.moveLineUp",
      "edit.moveLineDown",
      "edit.duplicateLine",
      "edit.joinLines",
      "edit.findNext",
      "edit.findPrevious",
      "edit.selectNextOccurrence",
      "edit.selectAllOccurrences",
      "edit.skipOccurrence",
      "edit.undoOccurrence",
      "edit.toggleFold",
      "edit.fold",
      "edit.unfold",
      "edit.foldAll",
      "edit.unfoldAll",
      "edit.triggerCompletion",
      "edit.insertSnippet",
      "edit.toggleBookmark",
      "edit.nextBookmark",
      "edit.previousBookmark",
      "edit.clearBookmarks",
      "edit.listBookmarks",
      "view.toggleWrap",
      "view.zoomIn",
      "view.zoomOut",
      "view.zoomReset",
      "view.layoutSingle",
      "view.layoutCols2",
      "view.layoutRows2",
      "view.layoutRows3",
      "view.layoutGrid",
      "view.focusPane1",
      "view.focusPane2",
      "view.focusPane3",
      "view.focusPane4",
      "view.focusEditor",
    ]);

    const missing = commandDefinitions
      .map((definition) => definition.id)
      .filter((id) => !testedIds.has(id));

    expect(missing).toEqual([]);
  });
});
