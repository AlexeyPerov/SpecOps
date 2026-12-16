import { MenuItem, PredefinedMenuItem, Submenu } from "@tauri-apps/api/menu";
import type { AppCommandId } from "../domain/contracts";
import { menuAcceleratorForCommand } from "../commands/commandBindingRuntime";
import { isMacOs } from "./platform";

/**
 * Menu items whose accelerator follows the command's binding, so the menu
 * shows the same shortcut as Settings and a rebound command's old chord stops
 * reaching it.
 */
const boundMenuItems: Array<{ commandId: AppCommandId; item: MenuItem }> = [];

async function commandItem(params: {
  id: string;
  text: string;
  commandId: AppCommandId;
  /** A shortcut owned by the menu itself, for commands without a binding. */
  fixedAccelerator?: string;
  runCommand: (commandId: AppCommandId) => void;
}) {
  const item = await MenuItem.new({
    id: params.id,
    text: params.text,
    accelerator: params.fixedAccelerator ?? menuAcceleratorForCommand(params.commandId) ?? undefined,
    action: () => params.runCommand(params.commandId),
  });
  if (!params.fixedAccelerator) {
    boundMenuItems.push({ commandId: params.commandId, item });
  }
  return item;
}

/** Forget the items of a previous menu build. */
export function clearBoundMenuItems(): void {
  boundMenuItems.length = 0;
}

/** Set every bound item's accelerator to its command's current binding. */
export async function syncMenuAccelerators(): Promise<void> {
  for (const { commandId, item } of boundMenuItems) {
    await item.setAccelerator(menuAcceleratorForCommand(commandId));
  }
}

export async function buildFileMenu(params: {
  runCommand: (commandId: AppCommandId) => void;
  openRecentSubmenu: Submenu;
}) {
  const { runCommand, openRecentSubmenu } = params;
  const newTabItem = await commandItem({
    id: "cmd.file.newTab",
    text: "New Tab",
    commandId: "file.new",
    runCommand,
  });
  const openItem = await commandItem({
    id: "cmd.file.open",
    text: "Open",
    commandId: "file.open",
    runCommand,
  });
  const quickOpenItem = await commandItem({
    id: "cmd.file.quickOpen",
    text: "Quick Open",
    commandId: "app.quickOpenFile",
    runCommand,
  });
  const openAllInFolderItem = await commandItem({
    id: "cmd.file.openAllInFolder",
    text: "Open all in Folder",
    commandId: "file.openAllInFolder",
    runCommand,
  });
  const addWorkspaceItem = await commandItem({
    id: "cmd.file.addWorkspace",
    text: "Add Workspace",
    commandId: "workspace.add",
    runCommand,
  });
  const newWindowItem = await commandItem({
    id: "cmd.file.newWindow",
    text: "New Window",
    commandId: "app.newWindow",
    runCommand,
  });
  const moveTabItem = await commandItem({
    id: "cmd.file.moveTab",
    text: "Move Tab To New Window",
    commandId: "tab.moveToNewWindow",
    runCommand,
  });
  const saveItem = await commandItem({
    id: "cmd.file.save",
    text: "Save",
    commandId: "file.save",
    runCommand,
  });
  const saveAsItem = await commandItem({
    id: "cmd.file.saveAs",
    text: "Save As",
    commandId: "file.saveAs",
    runCommand,
  });
  const saveAllItem = await commandItem({
    id: "cmd.file.saveAll",
    text: "Save All",
    commandId: "file.saveAll",
    runCommand,
  });
  const renameItem = await commandItem({
    id: "cmd.file.rename",
    text: "Rename",
    commandId: "file.rename",
    runCommand,
  });
  const reloadFromDiskItem = await commandItem({
    id: "cmd.file.reloadFromDisk",
    text: "Reload from Disk",
    commandId: "file.reloadFromDisk",
    runCommand,
  });
  const closeItem = await commandItem({
    id: "cmd.file.close",
    text: "Close",
    commandId: "tab.close",
    runCommand,
  });

  return Submenu.new({
    text: "File",
    items: [
      newTabItem,
      openItem,
      quickOpenItem,
      openRecentSubmenu,
      openAllInFolderItem,
      addWorkspaceItem,
      await PredefinedMenuItem.new({ item: "Separator" }),
      newWindowItem,
      moveTabItem,
      await PredefinedMenuItem.new({ item: "Separator" }),
      saveItem,
      saveAsItem,
      saveAllItem,
      renameItem,
      reloadFromDiskItem,
      await PredefinedMenuItem.new({ item: "Separator" }),
      closeItem,
    ],
  });
}

export async function buildEditMenu(runCommand: (commandId: AppCommandId) => void) {
  const undoItem = await commandItem({
    id: "cmd.edit.undo",
    text: "Undo",
    commandId: "edit.undo",
    runCommand,
  });
  const redoItem = await commandItem({
    id: "cmd.edit.redo",
    text: "Redo",
    commandId: "edit.redo",
    runCommand,
  });
  const findReplaceItem = await commandItem({
    id: "cmd.edit.findReplace",
    text: "Find / Replace",
    commandId: "app.toggleFindReplace",
    runCommand,
  });
  const findNextItem = await commandItem({
    id: "cmd.edit.findNext",
    text: "Find Next",
    commandId: "edit.findNext",
    runCommand,
  });
  const findPreviousItem = await commandItem({
    id: "cmd.edit.findPrevious",
    text: "Find Previous",
    commandId: "edit.findPrevious",
    runCommand,
  });
  const commandPaletteItem = await commandItem({
    id: "cmd.edit.commandPalette",
    text: "Command Palette",
    commandId: "app.openCommandPalette",
    runCommand,
  });
  const goToItem = await commandItem({
    id: "cmd.edit.goTo",
    text: "Go To Line",
    commandId: "app.toggleGoTo",
    runCommand,
  });
  const findInProjectItem = await commandItem({
    id: "cmd.edit.findInProject",
    text: "Find in Project",
    commandId: "app.findInProject",
    runCommand,
  });
  const replaceInProjectItem = await commandItem({
    id: "cmd.edit.replaceInProject",
    text: "Replace in Project",
    commandId: "app.replaceInProject",
    runCommand,
  });
  const indentItem = await commandItem({
    id: "cmd.edit.indent",
    text: "Indent",
    commandId: "edit.indent",
    runCommand,
  });
  const outdentItem = await commandItem({
    id: "cmd.edit.outdent",
    text: "Outdent",
    commandId: "edit.outdent",
    runCommand,
  });
  const moveLineUpItem = await commandItem({
    id: "cmd.edit.moveLineUp",
    text: "Move Line Up",
    commandId: "edit.moveLineUp",
    runCommand,
  });
  const moveLineDownItem = await commandItem({
    id: "cmd.edit.moveLineDown",
    text: "Move Line Down",
    commandId: "edit.moveLineDown",
    runCommand,
  });
  const duplicateLineItem = await commandItem({
    id: "cmd.edit.duplicateLine",
    text: "Duplicate Line",
    commandId: "edit.duplicateLine",
    runCommand,
  });
  const joinLinesItem = await commandItem({
    id: "cmd.edit.joinLines",
    text: "Join Lines",
    commandId: "edit.joinLines",
    runCommand,
  });
  const selectNextOccurrenceItem = await commandItem({
    id: "cmd.edit.selectNextOccurrence",
    text: "Select Next Occurrence",
    commandId: "edit.selectNextOccurrence",
    runCommand,
  });
  const selectAllOccurrencesItem = await commandItem({
    id: "cmd.edit.selectAllOccurrences",
    text: "Select All Occurrences",
    commandId: "edit.selectAllOccurrences",
    runCommand,
  });
  const skipOccurrenceItem = await commandItem({
    id: "cmd.edit.skipOccurrence",
    text: "Skip Occurrence",
    commandId: "edit.skipOccurrence",
    runCommand,
  });
  const undoOccurrenceItem = await commandItem({
    id: "cmd.edit.undoOccurrence",
    text: "Remove Last Occurrence",
    commandId: "edit.undoOccurrence",
    runCommand,
  });
  const toggleFoldItem = await commandItem({
    id: "cmd.edit.toggleFold",
    text: "Toggle Fold",
    commandId: "edit.toggleFold",
    runCommand,
  });
  const foldItem = await commandItem({
    id: "cmd.edit.fold",
    text: "Fold",
    commandId: "edit.fold",
    runCommand,
  });
  const unfoldItem = await commandItem({
    id: "cmd.edit.unfold",
    text: "Unfold",
    commandId: "edit.unfold",
    runCommand,
  });
  const foldAllItem = await commandItem({
    id: "cmd.edit.foldAll",
    text: "Fold All",
    commandId: "edit.foldAll",
    runCommand,
  });
  const unfoldAllItem = await commandItem({
    id: "cmd.edit.unfoldAll",
    text: "Unfold All",
    commandId: "edit.unfoldAll",
    runCommand,
  });
  const triggerCompletionItem = await commandItem({
    id: "cmd.edit.triggerCompletion",
    text: "Trigger Completion",
    commandId: "edit.triggerCompletion",
    runCommand,
  });
  const insertSnippetItem = await commandItem({
    id: "cmd.edit.insertSnippet",
    text: "Insert Snippet",
    commandId: "edit.insertSnippet",
    runCommand,
  });
  const goToHeadingItem = await commandItem({
    id: "cmd.edit.goToHeading",
    text: "Go to Heading",
    commandId: "app.goToHeading",
    runCommand,
  });
  const toggleBookmarkItem = await commandItem({
    id: "cmd.edit.toggleBookmark",
    text: "Toggle Bookmark",
    commandId: "edit.toggleBookmark",
    runCommand,
  });
  const nextBookmarkItem = await commandItem({
    id: "cmd.edit.nextBookmark",
    text: "Next Bookmark",
    commandId: "edit.nextBookmark",
    runCommand,
  });
  const previousBookmarkItem = await commandItem({
    id: "cmd.edit.previousBookmark",
    text: "Previous Bookmark",
    commandId: "edit.previousBookmark",
    runCommand,
  });
  const clearBookmarksItem = await commandItem({
    id: "cmd.edit.clearBookmarks",
    text: "Clear All Bookmarks",
    commandId: "edit.clearBookmarks",
    runCommand,
  });
  const listBookmarksItem = await commandItem({
    id: "cmd.edit.listBookmarks",
    text: "List Bookmarks",
    commandId: "edit.listBookmarks",
    runCommand,
  });

  return Submenu.new({
    text: "Edit",
    items: [
      undoItem,
      redoItem,
      await PredefinedMenuItem.new({ item: "Separator" }),
      await PredefinedMenuItem.new({ item: "Cut" }),
      await PredefinedMenuItem.new({ item: "Copy" }),
      await PredefinedMenuItem.new({ item: "Paste" }),
      await PredefinedMenuItem.new({ item: "SelectAll" }),
      await PredefinedMenuItem.new({ item: "Separator" }),
      commandPaletteItem,
      findReplaceItem,
      findNextItem,
      findPreviousItem,
      findInProjectItem,
      replaceInProjectItem,
      goToItem,
      goToHeadingItem,
      await PredefinedMenuItem.new({ item: "Separator" }),
      indentItem,
      outdentItem,
      moveLineUpItem,
      moveLineDownItem,
      duplicateLineItem,
      joinLinesItem,
      await PredefinedMenuItem.new({ item: "Separator" }),
      selectNextOccurrenceItem,
      selectAllOccurrencesItem,
      skipOccurrenceItem,
      undoOccurrenceItem,
      await PredefinedMenuItem.new({ item: "Separator" }),
      toggleFoldItem,
      foldItem,
      unfoldItem,
      foldAllItem,
      unfoldAllItem,
      triggerCompletionItem,
      insertSnippetItem,
      await PredefinedMenuItem.new({ item: "Separator" }),
      toggleBookmarkItem,
      nextBookmarkItem,
      previousBookmarkItem,
      clearBookmarksItem,
      listBookmarksItem,
    ],
  });
}

export async function buildViewMenu(runCommand: (commandId: AppCommandId) => void) {
  const layoutSingle = await commandItem({
    id: "cmd.view.layoutSingle",
    text: "Single",
    commandId: "view.layoutSingle",
    runCommand,
  });
  const layoutCols2 = await commandItem({
    id: "cmd.view.layoutCols2",
    text: "2 Columns",
    commandId: "view.layoutCols2",
    runCommand,
  });
  const layoutRows2 = await commandItem({
    id: "cmd.view.layoutRows2",
    text: "2 Rows",
    commandId: "view.layoutRows2",
    runCommand,
  });
  const layoutRows3 = await commandItem({
    id: "cmd.view.layoutRows3",
    text: "3 Rows",
    commandId: "view.layoutRows3",
    runCommand,
  });
  const layoutGrid = await commandItem({
    id: "cmd.view.layoutGrid",
    text: "Grid",
    commandId: "view.layoutGrid",
    runCommand,
  });
  const layoutSubmenu = await Submenu.new({
    text: "Layout",
    items: [layoutSingle, layoutCols2, layoutRows2, layoutRows3, layoutGrid],
  });

  const themeItem = await commandItem({
    id: "cmd.view.theme",
    text: "Cycle Theme",
    commandId: "view.cycleTheme",
    runCommand,
  });
  const diffItem = await commandItem({
    id: "cmd.view.diff",
    text: "Toggle Diff Preview",
    commandId: "view.toggleDiffPreview",
    runCommand,
  });
  const wrapItem = await commandItem({
    id: "cmd.view.wrap",
    text: "Toggle Wrap",
    commandId: "view.toggleWrap",
    runCommand,
  });
  const outlineItem = await commandItem({
    id: "cmd.view.markdownOutline",
    text: "Markdown Outline",
    commandId: "app.toggleMarkdownOutline",
    runCommand,
  });
  const zoomInItem = await commandItem({
    id: "cmd.view.zoomIn",
    text: "Zoom In",
    commandId: "view.zoomIn",
    runCommand,
  });
  const zoomOutItem = await commandItem({
    id: "cmd.view.zoomOut",
    text: "Zoom Out",
    commandId: "view.zoomOut",
    runCommand,
  });
  const zoomResetItem = await commandItem({
    id: "cmd.view.zoomReset",
    text: "Reset Zoom",
    commandId: "view.zoomReset",
    runCommand,
  });
  const focusEditorItem = await commandItem({
    id: "cmd.view.focusEditor",
    text: "Focus Editor",
    commandId: "view.focusEditor",
    runCommand,
  });

  return Submenu.new({
    text: "View",
    items: [
      layoutSubmenu,
      await PredefinedMenuItem.new({ item: "Separator" }),
      focusEditorItem,
      await PredefinedMenuItem.new({ item: "Separator" }),
      themeItem,
      await PredefinedMenuItem.new({ item: "Separator" }),
      diffItem,
      wrapItem,
      outlineItem,
      await PredefinedMenuItem.new({ item: "Separator" }),
      zoomInItem,
      zoomOutItem,
      zoomResetItem,
    ],
  });
}

export async function buildAppSubmenu(runCommand: (commandId: AppCommandId) => void) {
  const themesItem = await commandItem({
    id: "cmd.app.themes",
    text: "Themes",
    commandId: "app.toggleThemePane",
    runCommand,
  });
  const settingsItem = await commandItem({
    id: "cmd.app.settings",
    text: "Settings",
    commandId: "app.toggleSettings",
    runCommand,
  });
  const workspaceManagerItem = await commandItem({
    id: "cmd.app.workspaceManager",
    text: "Workspace Manager",
    commandId: "app.openWorkspaceManager",
    runCommand,
  });
  const versionControlItem = await commandItem({
    id: "cmd.app.versionControl",
    text: "Version Control",
    commandId: "app.openVersionControl",
    runCommand,
  });
  // Deliberately a custom item rather than `PredefinedMenuItem { item: "Quit" }`.
  // The predefined one calls `exit(0)` straight away and fires neither
  // `CloseRequested` nor `ExitRequested` (tauri-apps/tauri #3124, #7586, #9198), so it
  // discarded unsaved buffers with no prompt, skipped the session-snapshot flush, and
  // skipped the Rust-side sidecar/git-child cleanup. Routing through `app.quit` runs
  // all three, then exits via the `quit_app` command.
  const quitItem = await commandItem({
    id: "cmd.app.quit",
    text: "Quit SpecOps",
    fixedAccelerator: "CmdOrCtrl+Q",
    commandId: "app.quit",
    runCommand,
  });

  return Submenu.new({
    text: "SpecOps",
    items: [
      await PredefinedMenuItem.new({
        item: {
          About: {
            name: "SpecOps",
          },
        },
      }),
      await PredefinedMenuItem.new({ item: "Separator" }),
      themesItem,
      settingsItem,
      workspaceManagerItem,
      await commandItem({ id: 'cmd.workspace.switch', text: 'Switch Workspace', commandId: 'workspace.switch', runCommand }),
      await commandItem({ id: 'cmd.workspace.previous', text: 'Previous Workspace', commandId: 'workspace.previous', runCommand }),
      versionControlItem,
      await PredefinedMenuItem.new({ item: "Separator" }),
      ...(await macAppItems()),
      quitItem,
    ],
  });
}

/** Services, Hide SpecOps (⌘H), Hide Others (⌥⌘H) and Show All on macOS; nothing elsewhere. */
async function macAppItems() {
  if (!isMacOs()) {
    return [];
  }
  return [
    await PredefinedMenuItem.new({ item: "Services" }),
    await PredefinedMenuItem.new({ item: "Separator" }),
    await PredefinedMenuItem.new({ item: "Hide", text: "Hide SpecOps" }),
    await PredefinedMenuItem.new({ item: "HideOthers" }),
    await PredefinedMenuItem.new({ item: "ShowAll" }),
    await PredefinedMenuItem.new({ item: "Separator" }),
  ];
}

/**
 * The standard macOS Window menu: Minimize (⌘M), Zoom, Full Screen (⌃⌘F) and
 * Bring All to Front. Registered as the app's windows menu, so macOS lists the
 * open windows in it. Null on other platforms.
 */
export async function buildWindowMenu(): Promise<Submenu | null> {
  if (!isMacOs()) {
    return null;
  }
  return Submenu.new({
    text: "Window",
    items: [
      await PredefinedMenuItem.new({ item: "Minimize" }),
      await PredefinedMenuItem.new({ item: "Maximize", text: "Zoom" }),
      await PredefinedMenuItem.new({ item: "Fullscreen" }),
      await PredefinedMenuItem.new({ item: "Separator" }),
      await PredefinedMenuItem.new({ item: "BringAllToFront" }),
    ],
  });
}

/** Static native menu command ids (dynamic Open Recent paths excluded). */
export const NATIVE_MENU_COMMAND_IDS: readonly AppCommandId[] = [
  'workspace.switch',
  'workspace.previous',
  "file.new",
  "file.open",
  "app.quickOpenFile",
  "file.openAllInFolder",
  "workspace.add",
  "app.newWindow",
  "app.quit",
  "tab.moveToNewWindow",
  "file.save",
  "file.saveAs",
  "file.saveAll",
  "file.rename",
  "file.reloadFromDisk",
  "tab.close",
  "file.clearRecentFiles",
  "edit.undo",
  "edit.redo",
  "app.openCommandPalette",
  "app.toggleFindReplace",
  "edit.findNext",
  "edit.findPrevious",
  "app.toggleGoTo",
  "app.findInProject",
  "app.replaceInProject",
  "edit.indent",
  "edit.outdent",
  "edit.moveLineUp",
  "edit.moveLineDown",
  "edit.duplicateLine",
  "edit.joinLines",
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
  "app.goToHeading",
  "edit.toggleBookmark",
  "edit.nextBookmark",
  "edit.previousBookmark",
  "edit.clearBookmarks",
  "edit.listBookmarks",
  "view.layoutSingle",
  "view.layoutCols2",
  "view.layoutRows2",
  "view.layoutRows3",
  "view.layoutGrid",
  "view.cycleTheme",
  "view.toggleDiffPreview",
  "view.toggleWrap",
  "app.toggleMarkdownOutline",
  "view.zoomIn",
  "view.zoomOut",
  "view.zoomReset",
  "view.focusEditor",
  "app.toggleThemePane",
  "app.toggleSettings",
  "app.openWorkspaceManager",
  "app.openVersionControl",
];
