/**
 * Builds an `EditorHost` (grouped domain actions/queries) from a live view
 * and a focus callback. Raw `EditorView` stays inside this module.
 */
import type {
  EditorCommandRunner,
  EditorHost,
  EditorHostIdentity,
} from "../types/editor";
import {
  createEditorDomainApis,
  type CreateEditorDomainApisOptions,
} from "./editorDomainApis";

export type CreateEditorHostOptions = CreateEditorDomainApisOptions & {
  identity: EditorHostIdentity;
  focus: () => void;
};

/**
 * Compatibility adapter: active-host domain actions/queries → flat runner shape
 * used by FindReplacePanel and command handlers during the M0 migration.
 */
export function editorHostToCommandRunner(host: EditorHost): EditorCommandRunner {
  return {
    undo: () => {
      host.actions.history.undo();
    },
    redo: () => {
      host.actions.history.redo();
    },
    indent: () => {
      host.actions.selection.indent();
    },
    outdent: () => {
      host.actions.selection.outdent();
    },
    moveLineUp: () => {
      host.actions.lines.moveLineUp();
    },
    moveLineDown: () => {
      host.actions.lines.moveLineDown();
    },
    duplicateLine: () => {
      host.actions.lines.duplicateLine();
    },
    joinLines: () => {
      host.actions.lines.joinLines();
    },
    selectNextOccurrence: () => host.actions.selection.selectNextOccurrence().ok,
    selectAllOccurrences: () => host.actions.selection.selectAllOccurrences().ok,
    skipOccurrence: () => host.actions.selection.skipOccurrence().ok,
    undoOccurrence: () => host.actions.selection.undoOccurrence().ok,
    setWrap: (value) => {
      host.actions.view.setWrap(value);
    },
    setZoom: (zoom) => {
      host.actions.view.setZoom(zoom);
    },
    findNext: (query, options) => host.actions.search.findNext(query, options).ok,
    findPrevious: (query) => host.actions.search.findPrevious(query).ok,
    replaceCurrent: (query) => host.actions.search.replaceCurrent(query).ok,
    replaceAndFindNext: (query) =>
      host.actions.search.replaceAndFindNext(query).ok,
    replaceAll: (query) => {
      const result = host.actions.search.replaceAll(query);
      return result.ok ? result.value : 0;
    },
    setSearchQuery: (query) => {
      host.actions.search.setSearchQuery(query);
    },
    getMatchInfo: (query) => {
      const result = host.queries.search.getMatchInfo(query);
      return result.ok ? result.value : { total: 0, current: 0 };
    },
    setSearchScope: (fromSelection) => host.actions.search.setSearchScope(fromSelection).ok && fromSelection,
    selectAllMatches: (query) => {
      const result = host.actions.search.selectAllMatches(query);
      return result.ok ? result.value : 0;
    },
    getSearchScopeInfo: () => {
      const result = host.queries.search.getSearchScopeInfo();
      return result.ok ? result.value : { active: false, canScope: false, selectionSpansLines: false };
    },
    goToLine: (line, column, length) =>
      host.actions.navigation.goToLine(line, column, length).ok,
    toggleFold: () => host.actions.folding.toggle().ok,
    fold: () => host.actions.folding.fold().ok,
    unfold: () => host.actions.folding.unfold().ok,
    foldAll: () => host.actions.folding.foldAll().ok,
    unfoldAll: () => host.actions.folding.unfoldAll().ok,
    jumpToHeading: (headingKey) =>
      host.actions.navigation.jumpToHeading(headingKey).ok,
    completeWord: () => host.actions.completion.trigger().ok,
    insertSnippet: (snippetId) => host.actions.snippets.insert(snippetId).ok,
    toggleBookmark: () => host.actions.bookmarks.toggle().ok,
    nextBookmark: () => host.actions.bookmarks.next().ok,
    previousBookmark: () => host.actions.bookmarks.previous().ok,
    clearBookmarks: () => {
      host.actions.bookmarks.clearAll();
    },
  };
}

export function createEditorHost(opts: CreateEditorHostOptions): EditorHost {
  const { identity, focus, ...domainOpts } = opts;
  const { actions, queries, capability } = createEditorDomainApis(domainOpts);

  return {
    identity,
    actions,
    queries,
    capability,
    focus,
  };
}
