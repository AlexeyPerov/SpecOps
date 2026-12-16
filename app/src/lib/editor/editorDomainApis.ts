/**
 * Grouped editor domain actions/queries over a live CodeMirror view.
 * Raw `EditorView` stays inside the editor layer; handlers use the flat runner adapter.
 */
import { EditorSelection, type Compartment } from "@codemirror/state";
import { indentLess, indentMore, redo, undo } from "@codemirror/commands";
import { startCompletion } from "@codemirror/autocomplete";
import type { EditorView } from "@codemirror/view";
import type { ResolvedMarkdownSnippet } from "../domain/snippets";
import type {
  EditorActionName,
  EditorActionResult,
  EditorBookmarkSnapshot,
  EditorCommandCapability,
  EditorDomainActions,
  EditorDomainQueries,
  EditorQueryResult,
  MatchInfo,
  SearchScopeInfo,
} from "../types/editor";
import type { EditorLanguageId } from "./editorLanguage";
import { applyWrap, applyZoom } from "./editorExtensions";
import { insertMarkdownSnippet } from "./editorSnippets";
import {
  foldAllRanges,
  foldCurrent,
  foldToggle,
  isLineFolded,
  unfoldAllRanges,
  unfoldAroundPosition,
  unfoldCurrent,
} from "./editorFoldOps";
import { buildLineOpTransaction, type LineOpKind } from "./editorLineTransactions";
import {
  activeMarkdownHeading,
  extractMarkdownHeadings,
} from "./markdownHeadings";
import {
  editorFindNext,
  editorFindPrevious,
  editorGetMatchInfo,
  editorGetSearchScopeInfo,
  editorReplaceAll,
  editorReplaceAndFindNext,
  editorReplaceCurrent,
  editorSelectAllMatches,
  editorSetSearchQuery,
  editorSetSearchScope,
  revealRangeEffect,
} from "./editorSearchOps";
import {
  selectAllOccurrencesOp,
  selectNextOccurrenceOp,
  skipOccurrenceOp,
  undoOccurrenceOp,
} from "./editorSelectionOps";
import {
  bookmarkField,
  bookmarkSnapshots,
  clearAllBookmarksEffect,
  nextBookmarkLine,
  toggleBookmarkEffect,
} from "./editorBookmarks";

export type CreateEditorDomainApisOptions = {
  getView: () => EditorView | undefined;
  lineWrapCompartment: Compartment;
  fontSizeCompartment: Compartment;
  searchHighlightCompartment: Compartment;
  onStatusMessage: (message: string) => void;
  updateCursor: () => void;
  /** Active document language for Markdown-only snippet gating. */
  getLanguage: () => EditorLanguageId;
  /** Lookup an enabled snippet by id (settings-resolved). */
  findEnabledSnippet: (snippetId: string) => ResolvedMarkdownSnippet | undefined;
};

function ok(): EditorActionResult {
  return { ok: true };
}

function unavailable(): EditorActionResult {
  return { ok: false, reason: "unavailable" };
}

function disabled(): EditorActionResult {
  return { ok: false, reason: "disabled" };
}

function dispatchLineOp(
  view: EditorView,
  kind: LineOpKind,
  onStatusMessage: (message: string) => void,
): void {
  const result = buildLineOpTransaction(view.state, kind);
  if (result.changes.length > 0) {
    view.dispatch({
      changes: result.changes,
      selection: result.selection,
      userEvent: "input",
    });
  }
  if (result.message) {
    onStatusMessage(result.message);
  }
}

function goToLine(
  view: EditorView,
  line: number,
  updateCursor: () => void,
  column?: number,
  length?: number,
): boolean {
  if (!Number.isFinite(line) || line < 1) {
    return false;
  }
  const clampedLine = Math.min(Math.floor(line), view.state.doc.lines);
  const target = view.state.doc.line(clampedLine);
  // Column/length come from a scan of the file on disk; clamp to the line so a
  // buffer edited since the scan still gets a valid (if approximate) target.
  const offset = column !== undefined && Number.isFinite(column) && column > 1
    ? Math.min(Math.floor(column) - 1, target.length)
    : 0;
  const from = target.from + offset;
  const to = length !== undefined && Number.isFinite(length) && length > 0
    ? Math.min(from + Math.floor(length), target.to)
    : from;
  unfoldAroundPosition(view, from);
  view.dispatch({
    selection: EditorSelection.range(from, to),
    effects: revealRangeEffect(view, from, to),
  });
  updateCursor();
  return true;
}

const CORE_ACTIONS = new Set<EditorActionName>([
  "undo",
  "redo",
  "indent",
  "outdent",
  "selectNextOccurrence",
  "selectAllOccurrences",
  "skipOccurrence",
  "undoOccurrence",
  "moveLineUp",
  "moveLineDown",
  "duplicateLine",
  "joinLines",
  "setWrap",
  "setZoom",
  "findNext",
  "findPrevious",
  "replaceCurrent",
  "replaceAndFindNext",
  "replaceAll",
  "setSearchQuery",
  "goToLine",
  "fold",
  "unfold",
  "foldAll",
  "unfoldAll",
  "jumpToHeading",
  "completeWord",
  "insertSnippet",
  "toggleBookmark",
  "nextBookmark",
  "previousBookmark",
  "clearBookmarks",
  "listBookmarks",
]);

export type EditorDomainApis = {
  actions: EditorDomainActions;
  queries: EditorDomainQueries;
  capability: (action: EditorActionName) => EditorCommandCapability;
};

export function createEditorDomainApis(
  opts: CreateEditorDomainApisOptions,
): EditorDomainApis {
  const {
    getView,
    lineWrapCompartment,
    fontSizeCompartment,
    searchHighlightCompartment,
    onStatusMessage,
    updateCursor,
    getLanguage,
    findEnabledSnippet,
  } = opts;

  const actions: EditorDomainActions = {
    history: {
      undo: () => {
        const view = getView();
        if (!view) {
          return unavailable();
        }
        undo(view);
        return ok();
      },
      redo: () => {
        const view = getView();
        if (!view) {
          return unavailable();
        }
        redo(view);
        return ok();
      },
    },
    selection: {
      indent: () => {
        const view = getView();
        if (!view) {
          return unavailable();
        }
        indentMore(view);
        return ok();
      },
      outdent: () => {
        const view = getView();
        if (!view) {
          return unavailable();
        }
        indentLess(view);
        return ok();
      },
      selectNextOccurrence: () => {
        const view = getView();
        if (!view) {
          return unavailable();
        }
        const result = selectNextOccurrenceOp(view);
        if (result.ok) {
          updateCursor();
          return ok();
        }
        if (result.message) {
          onStatusMessage(result.message);
        }
        return disabled();
      },
      selectAllOccurrences: () => {
        const view = getView();
        if (!view) {
          return unavailable();
        }
        const result = selectAllOccurrencesOp(view);
        if (result.ok) {
          updateCursor();
          return ok();
        }
        if (result.message) {
          onStatusMessage(result.message);
        }
        return disabled();
      },
      skipOccurrence: () => {
        const view = getView();
        if (!view) {
          return unavailable();
        }
        const result = skipOccurrenceOp(view);
        if (result.ok) {
          updateCursor();
          return ok();
        }
        if (result.message) {
          onStatusMessage(result.message);
        }
        return disabled();
      },
      undoOccurrence: () => {
        const view = getView();
        if (!view) {
          return unavailable();
        }
        const result = undoOccurrenceOp(view);
        if (result.ok) {
          updateCursor();
          return ok();
        }
        if (result.message) {
          onStatusMessage(result.message);
        }
        return disabled();
      },
    },
    lines: {
      moveLineUp: () => {
        const view = getView();
        if (!view) {
          return unavailable();
        }
        dispatchLineOp(view, "moveUp", onStatusMessage);
        return ok();
      },
      moveLineDown: () => {
        const view = getView();
        if (!view) {
          return unavailable();
        }
        dispatchLineOp(view, "moveDown", onStatusMessage);
        return ok();
      },
      duplicateLine: () => {
        const view = getView();
        if (!view) {
          return unavailable();
        }
        dispatchLineOp(view, "duplicate", onStatusMessage);
        return ok();
      },
      joinLines: () => {
        const view = getView();
        if (!view) {
          return unavailable();
        }
        dispatchLineOp(view, "join", onStatusMessage);
        return ok();
      },
    },
    navigation: {
      goToLine: (line, column, length) => {
        const view = getView();
        if (!view) {
          return unavailable();
        }
        return goToLine(view, line, updateCursor, column, length) ? ok() : disabled();
      },
      jumpToHeading: (headingKey) => {
        const view = getView();
        if (!view) {
          return unavailable();
        }
        const headings = extractMarkdownHeadings(view.state);
        const heading = headings.find((entry) => entry.key === headingKey);
        if (!heading) {
          return disabled();
        }
        unfoldAroundPosition(view, heading.from);
        view.dispatch({
          selection: EditorSelection.cursor(heading.from),
          scrollIntoView: true,
        });
        updateCursor();
        return ok();
      },
    },
    search: {
      findNext: (query, options) => {
        const view = getView();
        if (!view) {
          return unavailable();
        }
        const found = editorFindNext(view, query, options);
        if (found) {
          updateCursor();
        }
        return found ? ok() : disabled();
      },
      findPrevious: (query) => {
        const view = getView();
        if (!view) {
          return unavailable();
        }
        const found = editorFindPrevious(view, query);
        if (found) {
          updateCursor();
        }
        return found ? ok() : disabled();
      },
      replaceCurrent: (query) => {
        const view = getView();
        if (!view) {
          return unavailable();
        }
        return editorReplaceCurrent(view, query) ? ok() : disabled();
      },
      replaceAndFindNext: (query) => {
        const view = getView();
        if (!view) {
          return unavailable();
        }
        const found = editorReplaceAndFindNext(view, query);
        if (found) {
          updateCursor();
        }
        return found ? ok() : disabled();
      },
      replaceAll: (query, scope): EditorQueryResult<number> => {
        const view = getView();
        if (!view) {
          return { ok: false, reason: "unavailable" };
        }
        const count = editorReplaceAll(view, query, scope);
        if (count > 0) {
          updateCursor();
        }
        return { ok: true, value: count };
      },
      setSearchQuery: (query) => {
        const view = getView();
        if (!view) {
          return unavailable();
        }
        editorSetSearchQuery(view, query, searchHighlightCompartment);
        return ok();
      },
      setSearchScope: (fromSelection) => {
        const view = getView();
        if (!view) {
          return unavailable();
        }
        const scoped = editorSetSearchScope(view, fromSelection);
        return scoped || !fromSelection ? ok() : disabled();
      },
      selectAllMatches: (query): EditorQueryResult<number> => {
        const view = getView();
        if (!view) {
          return { ok: false, reason: "unavailable" };
        }
        const count = editorSelectAllMatches(view, query);
        if (count > 0) {
          view.focus();
          updateCursor();
        }
        return { ok: true, value: count };
      },
    },
    view: {
      setWrap: (value) => {
        const view = getView();
        if (!view) {
          return unavailable();
        }
        applyWrap(view, lineWrapCompartment, value);
        return ok();
      },
      setZoom: (zoom) => {
        const view = getView();
        if (!view) {
          return unavailable();
        }
        applyZoom(view, fontSizeCompartment, zoom);
        return ok();
      },
    },
    folding: {
      toggle: () => {
        const view = getView();
        if (!view) {
          return unavailable();
        }
        return foldToggle(view) ? ok() : disabled();
      },
      fold: () => {
        const view = getView();
        if (!view) {
          return unavailable();
        }
        return foldCurrent(view) ? ok() : disabled();
      },
      unfold: () => {
        const view = getView();
        if (!view) {
          return unavailable();
        }
        return unfoldCurrent(view) ? ok() : disabled();
      },
      foldAll: () => {
        const view = getView();
        if (!view) {
          return unavailable();
        }
        foldAllRanges(view);
        return ok();
      },
      unfoldAll: () => {
        const view = getView();
        if (!view) {
          return unavailable();
        }
        unfoldAllRanges(view);
        return ok();
      },
    },
    completion: {
      trigger: () => {
        const view = getView();
        if (!view) {
          return unavailable();
        }
        // startCompletion returns false when a completion is already open or
        // the context is unsuitable; treat both as disabled (not an error).
        return startCompletion(view) ? ok() : disabled();
      },
    },
    snippets: {
      insert: (snippetId) => {
        const view = getView();
        if (!view) {
          return unavailable();
        }
        if (getLanguage() !== "markdown") {
          onStatusMessage("Snippets are available only in Markdown documents.");
          return disabled();
        }
        const entry = findEnabledSnippet(snippetId);
        if (!entry) {
          onStatusMessage("Snippet is not available.");
          return disabled();
        }
        if (view.state.selection.ranges.length > 1) {
          onStatusMessage("Snippet inserted at the main cursor only.");
        }
        const result = insertMarkdownSnippet(view, entry);
        if (!result.ok) {
          if (result.message) {
            onStatusMessage(result.message);
          }
          return disabled();
        }
        updateCursor();
        return ok();
      },
    },
    bookmarks: {
      toggle: () => {
        const view = getView();
        if (!view) {
          return unavailable();
        }
        // Toggle a bookmark on each selection's main line. Dedup happens in
        // the state field reducer (multiple selections on the same line merge).
        const positions = view.state.selection.ranges.map((range) => range.head);
        view.dispatch({
          effects: toggleBookmarkEffect.of({ positions }),
        });
        return ok();
      },
      next: () => {
        const view = getView();
        if (!view) {
          return unavailable();
        }
        const positions = view.state.field(bookmarkField, false) ?? [];
        const cursor = view.state.selection.main.head;
        const line = nextBookmarkLine(view.state.doc, positions, cursor, "next");
        if (line == null) {
          return disabled();
        }
        const target = view.state.doc.line(line);
        unfoldAroundPosition(view, target.from);
        view.dispatch({
          selection: EditorSelection.cursor(target.from),
          scrollIntoView: true,
        });
        updateCursor();
        return ok();
      },
      previous: () => {
        const view = getView();
        if (!view) {
          return unavailable();
        }
        const positions = view.state.field(bookmarkField, false) ?? [];
        const cursor = view.state.selection.main.head;
        const line = nextBookmarkLine(view.state.doc, positions, cursor, "previous");
        if (line == null) {
          return disabled();
        }
        const target = view.state.doc.line(line);
        unfoldAroundPosition(view, target.from);
        view.dispatch({
          selection: EditorSelection.cursor(target.from),
          scrollIntoView: true,
        });
        updateCursor();
        return ok();
      },
      clearAll: () => {
        const view = getView();
        if (!view) {
          return unavailable();
        }
        view.dispatch({ effects: clearAllBookmarksEffect.of(null) });
        return ok();
      },
    },
  };

  const queries: EditorDomainQueries = {
    history: {
      canUndo: (): EditorQueryResult<boolean> => {
        if (!getView()) {
          return { ok: false, reason: "unavailable" };
        }
        return { ok: true, value: true };
      },
      canRedo: (): EditorQueryResult<boolean> => {
        if (!getView()) {
          return { ok: false, reason: "unavailable" };
        }
        return { ok: true, value: true };
      },
    },
    selection: {
      getSelection: () => {
        const view = getView();
        if (!view) {
          return { ok: false, reason: "unavailable" };
        }
        const range = view.state.selection.main;
        return {
          ok: true,
          value: {
            from: range.from,
            to: range.to,
            head: range.head,
            empty: range.empty,
          },
        };
      },
    },
    document: {
      getDocumentContent: () => {
        const view = getView();
        if (!view) {
          return { ok: false, reason: "unavailable" };
        }
        return { ok: true, value: view.state.doc.toString() };
      },
    },
    search: {
      getMatchInfo: (query): EditorQueryResult<MatchInfo> => {
        if (!getView()) {
          return { ok: false, reason: "unavailable" };
        }
        return {
          ok: true,
          value: editorGetMatchInfo(getView(), query),
        };
      },
      getSearchScopeInfo: (): EditorQueryResult<SearchScopeInfo> => {
        const view = getView();
        if (!view) {
          return { ok: false, reason: "unavailable" };
        }
        return { ok: true, value: editorGetSearchScopeInfo(view) };
      },
    },
    markdown: {
      /**
       * Heading list for the live view bound to this host identity.
       * UI consumers (outline) must ignore publishes when
       * `host.identity` no longer matches the active pane/document generation.
       */
      getHeadings: () => {
        const view = getView();
        if (!view) {
          return { ok: false, reason: "unavailable" };
        }
        return { ok: true, value: extractMarkdownHeadings(view.state) };
      },
      getActiveHeadingKey: () => {
        const view = getView();
        if (!view) {
          return { ok: false, reason: "unavailable" };
        }
        const headings = extractMarkdownHeadings(view.state);
        const active = activeMarkdownHeading(
          headings,
          view.state.selection.main.head,
        );
        return { ok: true, value: active?.key ?? null };
      },
      isHeadingFolded: (headingKey) => {
        const view = getView();
        if (!view) {
          return { ok: false, reason: "unavailable" };
        }
        const headings = extractMarkdownHeadings(view.state);
        const heading = headings.find((entry) => entry.key === headingKey);
        if (!heading) {
          return { ok: true, value: false };
        }
        return { ok: true, value: isLineFolded(view, heading.line) };
      },
      getOutlineSnapshot: () => {
        const view = getView();
        if (!view) {
          return { ok: false, reason: "unavailable" };
        }
        // One extraction, one pass over the result. Callers used to do this as
        // `getHeadings()` + `getActiveHeadingKey()` + `isHeadingFolded()` per heading,
        // which also meant a linear `find` per heading on top of the parse.
        const headings = extractMarkdownHeadings(view.state);
        const active = activeMarkdownHeading(headings, view.state.selection.main.head);
        const foldedKeys: string[] = [];
        for (const heading of headings) {
          if (isLineFolded(view, heading.line)) {
            foldedKeys.push(heading.key);
          }
        }
        return {
          ok: true,
          value: { headings, activeKey: active?.key ?? null, foldedKeys },
        };
      },
    },
    bookmarks: {
      list: (): EditorQueryResult<EditorBookmarkSnapshot[]> => {
        const view = getView();
        if (!view) {
          return { ok: false, reason: "unavailable" };
        }
        const positions = view.state.field(bookmarkField, false) ?? [];
        return { ok: true, value: bookmarkSnapshots(view.state.doc, positions) };
      },
    },
  };

  function capability(action: EditorActionName): EditorCommandCapability {
    if (!getView()) {
      return { state: "unavailable", reason: "Editor view is not mounted." };
    }
    if (!CORE_ACTIONS.has(action)) {
      return { state: "unavailable", reason: "Action is not implemented yet." };
    }
    if (action === "insertSnippet" && getLanguage() !== "markdown") {
      return {
        state: "disabled",
        reason: "Snippets are available only in Markdown documents.",
      };
    }
    return { state: "available" };
  }

  return { actions, queries, capability };
}
