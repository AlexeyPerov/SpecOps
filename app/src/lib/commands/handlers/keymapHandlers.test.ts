import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DiskFingerprint } from "../../domain/contracts";
import { appState } from "../../state/appState";
import { keyboardEvent, mockNavigatorPlatform } from "../../test/helpers";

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
    Left: "ArrowLeft",
    Right: "ArrowRight",
    Down: "ArrowDown",
    Tab: "Tab",
    Space: " ",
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
}) {
  const notify = vi.fn();
  const editorRunner = overrides?.editorRunner ?? null;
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
    },
    notify,
    editorRunner,
  };
}

async function flushCommandQueue(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

/** Run `body` with navigator reporting `platform` (MacIntel, Win32, …). */
function onPlatform(platform: string, body: () => void): void {
  const restore = mockNavigatorPlatform(platform);
  try {
    body();
  } finally {
    restore();
  }
}

const onMac = (body: () => void) => onPlatform("MacIntel", body);

describe("expandPlatformKeymaps", () => {
  it("builds one platform's tokens from command definitions", () => {
    const mac = expandPlatformKeymaps(commandDefinitions, "mac");
    expect(mac["Meta+s"]).toBe("file.save");
    expect(mac["Alt+arrowup"]).toBe("edit.moveLineUp");
    expect(mac["Meta+Shift+]"]).toBe("tab.next");
    expect(mac["Ctrl+s"]).toBeUndefined();
    expect(mac["Ctrl+n"]).toBeUndefined();
    // Alternate default chord on macOS.
    expect(mac["Ctrl+tab"]).toBe("tab.next");

    const windows = expandPlatformKeymaps(commandDefinitions, "windows");
    expect(windows["Ctrl+s"]).toBe("file.save");
    expect(windows["Ctrl+tab"]).toBe("tab.next");
    expect(windows["Alt+arrowup"]).toBe("edit.moveLineUp");
    expect(windows["Meta+s"]).toBeUndefined();
  });
});

describe("keymapCommandForEvent", () => {
  beforeEach(() => {
    resetCommandBindingOverrides();
  });

  it("honors binding overrides", () => {
    onMac(() => {
      setCommandBindingOverrides({ "file.new": { mac: "Cmd+Shift+O" } });
      expect(
        keymapCommandForEvent(keyboardEvent({ key: "o", metaKey: true, shiftKey: true })),
      ).toBe("file.new");
      expect(keymapCommandForEvent(keyboardEvent({ key: "n", metaKey: true }))).toBeNull();
    });
  });

  it("maps Meta+N to file.new", () => {
    onMac(() => {
      expect(
        keymapCommandForEvent(keyboardEvent({ key: "n", metaKey: true })),
      ).toBe("file.new");
    });
  });

  it("maps Meta+S to file.save", () => {
    onMac(() => {
      expect(
        keymapCommandForEvent(keyboardEvent({ key: "s", metaKey: true })),
      ).toBe("file.save");
    });
  });

  it("maps Meta+P to app.quickOpenFile", () => {
    onMac(() => {
      expect(
        keymapCommandForEvent(keyboardEvent({ key: "p", metaKey: true })),
      ).toBe("app.quickOpenFile");
    });
  });

  it("maps Meta+Shift+P to app.openCommandPalette", () => {
    onMac(() => {
      expect(
        keymapCommandForEvent(keyboardEvent({ key: "p", metaKey: true, shiftKey: true })),
      ).toBe("app.openCommandPalette");
    });
  });

  it("maps Ctrl+P to app.quickOpenFile", () => {
    expect(
      keymapCommandForEvent(keyboardEvent({ key: "p", ctrlKey: true })),
    ).toBe("app.quickOpenFile");
  });

  it("maps Ctrl+Shift+P to app.openCommandPalette", () => {
    expect(
      keymapCommandForEvent(keyboardEvent({ key: "p", ctrlKey: true, shiftKey: true })),
    ).toBe("app.openCommandPalette");
  });

  it("maps Ctrl+S to file.save", () => {
    expect(
      keymapCommandForEvent(keyboardEvent({ key: "s", ctrlKey: true })),
    ).toBe("file.save");
  });

  it("maps Ctrl+Shift+S to file.saveAll", () => {
    expect(
      keymapCommandForEvent(keyboardEvent({ key: "s", ctrlKey: true, shiftKey: true })),
    ).toBe("file.saveAll");
  });

  it("maps Ctrl+W to tab.close", () => {
    expect(
      keymapCommandForEvent(keyboardEvent({ key: "w", ctrlKey: true })),
    ).toBe("tab.close");
  });

  it("maps Ctrl+Space to edit.triggerCompletion", () => {
    expect(
      keymapCommandForEvent(keyboardEvent({ key: " ", ctrlKey: true })),
    ).toBe("edit.triggerCompletion");
  });

  it("maps Meta+F2 / Ctrl+F2 to edit.toggleBookmark", () => {
    onMac(() => {
      expect(
        keymapCommandForEvent(keyboardEvent({ key: "F2", metaKey: true })),
      ).toBe("edit.toggleBookmark");
    });
    expect(
      keymapCommandForEvent(keyboardEvent({ key: "F2", ctrlKey: true })),
    ).toBe("edit.toggleBookmark");
  });

  it("maps F2 to edit.nextBookmark and Shift+F2 to edit.previousBookmark", () => {
    expect(keymapCommandForEvent(keyboardEvent({ key: "F2" }))).toBe(
      "edit.nextBookmark",
    );
    expect(
      keymapCommandForEvent(keyboardEvent({ key: "F2", shiftKey: true })),
    ).toBe("edit.previousBookmark");
  });

  it("maps Ctrl+Shift+M to view.toggleMarkdownPreview", () => {
    expect(
      keymapCommandForEvent(keyboardEvent({ key: "m", ctrlKey: true, shiftKey: true })),
    ).toBe("view.toggleMarkdownPreview");
  });

  it("maps Ctrl+Tab to tab.next", () => {
    expect(
      keymapCommandForEvent(keyboardEvent({ key: "Tab", ctrlKey: true })),
    ).toBe("tab.next");
  });

  it("maps Ctrl+Shift+Tab to tab.previous", () => {
    expect(
      keymapCommandForEvent(keyboardEvent({ key: "Tab", ctrlKey: true, shiftKey: true })),
    ).toBe("tab.previous");
  });

  it("maps Meta+Shift+] to tab.next", () => {
    onMac(() => {
      // WebKit on macOS reports Cmd+Shift+] as "]": with Cmd held, Shift does
      // not change the character.
      expect(
        keymapCommandForEvent(
          keyboardEvent({ key: "]", code: "BracketRight", metaKey: true, shiftKey: true }),
        ),
      ).toBe("tab.next");
    });
  });

  it("uses macOS defaults the system does not take", () => {
    onMac(() => {
      // Cmd+Option+D shows/hides the Dock; Duplicate Line is Shift+Option+Down.
      expect(
        keymapCommandForEvent(keyboardEvent({ key: "∂", code: "KeyD", metaKey: true, altKey: true })),
      ).toBeNull();
      expect(
        keymapCommandForEvent(keyboardEvent({ key: "ArrowDown", shiftKey: true, altKey: true })),
      ).toBe("edit.duplicateLine");
      // Ctrl+Space switches input sources; Option+Escape is the macOS completion key.
      expect(keymapCommandForEvent(keyboardEvent({ key: "Escape", altKey: true }))).toBe(
        "edit.triggerCompletion",
      );
      expect(keymapCommandForEvent(keyboardEvent({ key: " ", ctrlKey: true }))).toBe(
        "edit.triggerCompletion",
      );
    });
    onPlatform("Win32", () => {
      expect(
        keymapCommandForEvent(keyboardEvent({ key: "d", code: "KeyD", ctrlKey: true, altKey: true })),
      ).toBe("edit.duplicateLine");
      expect(keymapCommandForEvent(keyboardEvent({ key: "Escape", altKey: true }))).toBeNull();
    });
  });

  // The key values below are what WebKit reports on macOS (measured with the
  // ABC layout) and Chromium on Windows.
  it("resolves macOS Option chords by their physical key", () => {
    onMac(() => {
      const optionChords: Array<[string, string, string]> = [
        ["π", "KeyP", "workspace.switch"],
        ["ß", "KeyS", "file.saveAs"],
        ["≥", "Period", "edit.toggleFold"],
        ["“", "BracketLeft", "edit.fold"],
        ["‘", "BracketRight", "edit.unfold"],
        ["Ω", "KeyZ", "view.toggleWrap"],
        ["¡", "Digit1", "view.focusPane1"],
        ["™", "Digit2", "view.focusPane2"],
        ["£", "Digit3", "view.focusPane3"],
        ["¢", "Digit4", "view.focusPane4"],
      ];
      for (const [key, code, commandId] of optionChords) {
        expect(
          keymapCommandForEvent(keyboardEvent({ key, code, metaKey: true, altKey: true })),
          `Cmd+Alt+${code}`,
        ).toBe(commandId);
      }
    });
  });

  it("resolves Ctrl+Shift punctuation by its physical key", () => {
    expect(
      keymapCommandForEvent(
        keyboardEvent({ key: "{", code: "BracketLeft", ctrlKey: true, shiftKey: true }),
      ),
    ).toBe("edit.fold");
    expect(
      keymapCommandForEvent(
        keyboardEvent({ key: "}", code: "BracketRight", ctrlKey: true, shiftKey: true }),
      ),
    ).toBe("edit.unfold");
    expect(
      keymapCommandForEvent(
        keyboardEvent({ key: "<", code: "Comma", ctrlKey: true, shiftKey: true }),
      ),
    ).toBe("app.toggleThemePane");
  });

  it("resolves non-Latin layouts by physical key", () => {
    onMac(() => {
      expect(keymapCommandForEvent(keyboardEvent({ key: "я", code: "KeyZ", metaKey: true }))).toBe(
        "edit.undo",
      );
    });
  });

  it("prefers the layout's own letter over the physical key", () => {
    // QWERTZ: the key labelled Z sits where US layouts have Y.
    expect(keymapCommandForEvent(keyboardEvent({ key: "z", code: "KeyY", ctrlKey: true }))).toBe(
      "edit.undo",
    );
  });

  it("uses the physical key only for Cmd, Ctrl or Alt chords", () => {
    expect(
      keymapCommandForEvent(keyboardEvent({ key: "!", code: "Digit1", shiftKey: true })),
    ).toBeNull();
    expect(keymapCommandForEvent(keyboardEvent({ key: "π", code: "KeyP" }))).toBeNull();
  });

  it("treats Ctrl+Alt as AltGr on Windows", () => {
    const altGrTilde = keyboardEvent({ key: "~", code: "Digit1", ctrlKey: true, altKey: true });
    let restore = mockNavigatorPlatform("Win32");
    try {
      expect(keymapCommandForEvent(altGrTilde)).toBeNull();
    } finally {
      restore();
    }
    // Linux reports AltGr without Ctrl, so Ctrl+Alt there is a real chord.
    restore = mockNavigatorPlatform("Linux x86_64");
    try {
      expect(keymapCommandForEvent(altGrTilde)).toBe("view.focusPane1");
    } finally {
      restore();
    }
  });

  it("keeps F3 for Find Next on macOS beside Cmd+G", () => {
    onMac(() => {
      expect(keymapCommandForEvent(keyboardEvent({ key: "F3" }))).toBe("edit.findNext");
      expect(keymapCommandForEvent(keyboardEvent({ key: "g", metaKey: true }))).toBe(
        "edit.findNext",
      );
      // Rebinding Find Next on macOS replaces both default chords.
      setCommandBindingOverrides({ "edit.findNext": { mac: "Cmd+Alt+G" } });
      expect(keymapCommandForEvent(keyboardEvent({ key: "F3" }))).toBeNull();
      expect(keymapCommandForEvent(keyboardEvent({ key: "g", metaKey: true }))).toBeNull();
    });
  });

  it("binds Find Previous to Cmd+Shift+G and Version Control to Ctrl+Shift+G on macOS", () => {
    onMac(() => {
      expect(keymapCommandForEvent(keyboardEvent({ key: "g", metaKey: true, shiftKey: true }))).toBe(
        "edit.findPrevious",
      );
      expect(keymapCommandForEvent(keyboardEvent({ key: "F3", shiftKey: true }))).toBe("edit.findPrevious");
      expect(keymapCommandForEvent(keyboardEvent({ key: "g", ctrlKey: true, shiftKey: true }))).toBe(
        "app.openVersionControl",
      );
    });
  });

  it("keeps Ctrl+Tab / Ctrl+Shift+Tab for next/previous tab on macOS", () => {
    onMac(() => {
      expect(keymapCommandForEvent(keyboardEvent({ key: "Tab", ctrlKey: true }))).toBe("tab.next");
      expect(
        keymapCommandForEvent(keyboardEvent({ key: "Tab", ctrlKey: true, shiftKey: true })),
      ).toBe("tab.previous");
      expect(
        keymapCommandForEvent(keyboardEvent({ key: "]", metaKey: true, shiftKey: true })),
      ).toBe("tab.next");
    });
  });

  it("uses only the current platform's bindings", () => {
    onMac(() => {
      // Windows bindings; on macOS these are text-editing keys.
      for (const key of ["n", "p", "f", "d", "o", "l", "s", "z"]) {
        expect(keymapCommandForEvent(keyboardEvent({ key, ctrlKey: true })), `Ctrl+${key}`).toBeNull();
      }
      expect(keymapCommandForEvent(keyboardEvent({ key: "s", metaKey: true }))).toBe("file.save");
      // Ctrl chords that are macOS bindings still apply.
      expect(keymapCommandForEvent(keyboardEvent({ key: " ", ctrlKey: true }))).toBe(
        "edit.triggerCompletion",
      );
    });
    onPlatform("Win32", () => {
      expect(keymapCommandForEvent(keyboardEvent({ key: "s", metaKey: true }))).toBeNull();
      expect(keymapCommandForEvent(keyboardEvent({ key: "s", ctrlKey: true }))).toBe("file.save");
      expect(keymapCommandForEvent(keyboardEvent({ key: "F3" }))).toBe("edit.findNext");
    });
  });

  it("returns null for unknown combos", () => {
    expect(
      keymapCommandForEvent(keyboardEvent({ key: "q", metaKey: true, shiftKey: true })),
    ).toBeNull();
  });

  it("maps every bound command to mac and windows keymap entries", () => {
    for (const definition of commandDefinitions) {
      if (!definition.binding) {
        continue;
      }
      if (definition.binding.mac === "none" || definition.binding.windows === "none") {
        continue;
      }

      onMac(() => {
        expect(
          keymapCommandForEvent(keyboardEventFromBinding(definition.binding!.mac, "mac")),
        ).toBe(definition.id);
      });
      onPlatform("Win32", () => {
        expect(
          keymapCommandForEvent(keyboardEventFromBinding(definition.binding!.windows, "windows")),
        ).toBe(definition.id);
      });
    }
  });
});

describe("isEditorGlobalCommand", () => {
  it("includes file.new and tab.close", () => {
    expect(isEditorGlobalCommand("file.new")).toBe(true);
    expect(isEditorGlobalCommand("tab.close")).toBe(true);
    expect(isEditorGlobalCommand("view.zoomIn")).toBe(false);
  });
});

describe("command registration", () => {
  it("registers a handler for every defined command", () => {
    const registered = new Set(getRegisteredCommandIds());
    const missing = commandDefinitions
      .map((definition) => definition.id)
      .filter((id) => !registered.has(id));

    expect(missing).toEqual([]);
  });
});

describe("getActiveDocumentContent", () => {
  beforeEach(() => {
    appState.resetAppState();
  });

  it("returns content for the selected tab", () => {
    appState.setDocumentContent("doc-1", "hello world");
    expect(getActiveDocumentContent()).toBe("hello world");
  });

  it("returns empty string for a new untitled tab", () => {
    appState.createTab();
    expect(getActiveDocumentContent()).toBe("");
  });
});

