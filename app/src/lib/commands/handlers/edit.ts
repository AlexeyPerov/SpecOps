import { createSearchQuery, validateSearchQuery } from "../../editor/searchQuery";
import type { CommandContext, CommandHandlerMap } from "./types";

/**
 * Find Next / Previous outside the find panel. With the panel open the panel
 * performs the step (so its counter stays current); otherwise the last query
 * runs directly against the editor, and an empty query opens the panel.
 */
function runFindStep(
  direction: "next" | "previous",
  { getEditorTools, getEditorRunner, notify }: CommandContext,
): void {
  const tools = getEditorTools();
  const snapshot = tools.getSnapshot();
  if (snapshot.activeTool === "find" && tools.isBoundToActiveEditor()) {
    tools.requestFind(direction);
    return;
  }
  const query = createSearchQuery({
    text: snapshot.find.query,
    caseSensitive: snapshot.find.caseSensitive,
    wholeWord: snapshot.find.wholeWord,
    regexp: snapshot.find.regexp,
  });
  if (!query.text || !validateSearchQuery(query).ok) {
    tools.openOrFocusFind();
    return;
  }
  const runner = getEditorRunner();
  if (!runner) {
    return;
  }
  const found = direction === "next" ? runner.findNext(query) : runner.findPrevious(query);
  if (!found) {
    notify(`No results for "${snapshot.find.query}".`);
  }
}

export const editHandlers: CommandHandlerMap = {
  "edit.findNext": (context) => {
    runFindStep("next", context);
  },
  "edit.findPrevious": (context) => {
    runFindStep("previous", context);
  },
  "edit.undo": ({ getEditorRunner }) => {
    getEditorRunner()?.undo();
  },
  "edit.redo": ({ getEditorRunner }) => {
    getEditorRunner()?.redo();
  },
  "edit.indent": ({ getEditorRunner }) => {
    getEditorRunner()?.indent();
  },
  "edit.outdent": ({ getEditorRunner }) => {
    getEditorRunner()?.outdent();
  },
  "edit.moveLineUp": ({ getEditorRunner }) => {
    getEditorRunner()?.moveLineUp();
  },
  "edit.moveLineDown": ({ getEditorRunner }) => {
    getEditorRunner()?.moveLineDown();
  },
  "edit.duplicateLine": ({ getEditorRunner }) => {
    getEditorRunner()?.duplicateLine();
  },
  "edit.joinLines": ({ getEditorRunner }) => {
    getEditorRunner()?.joinLines();
  },
  "edit.selectNextOccurrence": ({ getEditorRunner }) => {
    getEditorRunner()?.selectNextOccurrence();
  },
  "edit.selectAllOccurrences": ({ getEditorRunner }) => {
    getEditorRunner()?.selectAllOccurrences();
  },
  "edit.skipOccurrence": ({ getEditorRunner }) => {
    getEditorRunner()?.skipOccurrence();
  },
  "edit.undoOccurrence": ({ getEditorRunner }) => {
    getEditorRunner()?.undoOccurrence();
  },
  "edit.toggleFold": ({ getEditorRunner }) => {
    getEditorRunner()?.toggleFold();
  },
  "edit.fold": ({ getEditorRunner }) => {
    getEditorRunner()?.fold();
  },
  "edit.unfold": ({ getEditorRunner }) => {
    getEditorRunner()?.unfold();
  },
  "edit.foldAll": ({ getEditorRunner }) => {
    getEditorRunner()?.foldAll();
  },
  "edit.unfoldAll": ({ getEditorRunner }) => {
    getEditorRunner()?.unfoldAll();
  },
  "edit.triggerCompletion": ({ getEditorRunner }) => {
    getEditorRunner()?.completeWord();
  },
  "edit.insertSnippet": ({ openSnippetInsert }) => {
    openSnippetInsert?.();
  },
  "edit.toggleBookmark": ({ getEditorRunner, notify }) => {
    const toggled = getEditorRunner()?.toggleBookmark() ?? false;
    if (toggled) {
      notify("Bookmark toggled.");
    }
  },
  "edit.nextBookmark": ({ getEditorRunner, notify }) => {
    const moved = getEditorRunner()?.nextBookmark() ?? false;
    if (!moved) {
      notify("No bookmarks.");
    }
  },
  "edit.previousBookmark": ({ getEditorRunner, notify }) => {
    const moved = getEditorRunner()?.previousBookmark() ?? false;
    if (!moved) {
      notify("No bookmarks.");
    }
  },
  "edit.clearBookmarks": ({ getEditorRunner, notify }) => {
    getEditorRunner()?.clearBookmarks();
    notify("Bookmarks cleared.");
  },
  "edit.listBookmarks": ({ openBookmarkList }) => {
    openBookmarkList?.();
  },
};
