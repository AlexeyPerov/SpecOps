/**
 * Editor host / action / query / capability contracts for the M0 foundations
 * series. M0.2 routes commands through a pane-aware workbench runtime; M0.4
 * exposes grouped domain actions/queries on the host. The flat
 * `EditorCommandRunner` remains a thin adapter for handlers and find/replace.
 *
 * SpecOps-native naming only — do not expose raw CodeMirror `EditorView`
 * outside `app/src/lib/editor/`.
 */
import type { ReplaceScope, SearchQuery } from "../editor/searchQuery";
import type { ContextId } from "../domain/contracts";

/** Identity of a mounted editor host within a window/route workbench. */
export type EditorHostIdentity = {
  /** Editor context (workspace / notepad / chat-http). Pane and document ids are
   * context-local and may overlap across contexts, so the contextId namespaces
   * the host registry and lets multiple contexts' editor trees stay mounted. */
  contextId: ContextId;
  paneId: string;
  documentId: string | null;
  /** Monotonic generation; late register/unregister with a lower generation is rejected (M0.2). */
  generation: number;
};

/** Result of registering a host with the workbench runtime (M0.2). */
export type EditorHostRegistration = {
  identity: EditorHostIdentity;
  /** Idempotent unregister; must not clear a newer active host. */
  unregister: () => void;
};

/**
 * How commands report that they cannot run.
 * Prefer this over silently no-oping once M0.2 wires capability checks.
 */
export type EditorActionFailureReason =
  | "no-active-host"
  | "unavailable"
  | "disabled"
  | "stale-host";

export type EditorActionResult =
  | { ok: true }
  | { ok: false; reason: EditorActionFailureReason };

export type EditorQueryResult<T> =
  | { ok: true; value: T }
  | { ok: false; reason: EditorActionFailureReason };

/**
 * Named editor actions. Core set matches today's runner; later milestones
 * extend this union without growing a prop/facade chain.
 */
export type EditorActionName =
  | "undo"
  | "redo"
  | "indent"
  | "outdent"
  | "moveLineUp"
  | "moveLineDown"
  | "duplicateLine"
  | "joinLines"
  | "setWrap"
  | "setZoom"
  | "findNext"
  | "findPrevious"
  | "replaceCurrent"
  | "replaceAndFindNext"
  | "replaceAll"
  | "setSearchQuery"
  | "goToLine"
  // Occurrence-selection actions (M2):
  | "selectNextOccurrence"
  | "selectAllOccurrences"
  | "skipOccurrence"
  | "undoOccurrence"
  // Extension points (implemented in later milestones):
  | "fold"
  | "unfold"
  | "foldAll"
  | "unfoldAll"
  | "completeWord"
  | "insertSnippet"
  | "jumpToHeading"
  | "toggleBookmark"
  | "nextBookmark"
  | "previousBookmark"
  | "clearBookmarks"
  | "listBookmarks";

export type MatchInfo = {
  total: number;
  current: number;
};

/** Find in selection: the editor's find scope and what the selection allows. */
export type SearchScopeInfo = {
  /** A scope is set (an in-selection query searches only it). */
  active: boolean;
  /** Something is selected, so a scope can be taken from the selection. */
  canScope: boolean;
  /** The selection holds a line break (find then opens limited to it). */
  selectionSpansLines: boolean;
};

export type EditorSelectionSnapshot = {
  from: number;
  to: number;
  head: number;
  empty: boolean;
};

/** History domain — undo/redo. */
export type EditorHistoryActions = {
  undo: () => EditorActionResult;
  redo: () => EditorActionResult;
};

/**
 * Selection-domain edits (indent, outdent) and occurrence-selection actions.
 * Occurrence actions return `{ ok: false, reason: "disabled" }` when there is
 * no further match (e.g. wrap exhausted); handlers surface the message via the
 * status bar without firing a noisy notification.
 */
export type EditorSelectionActions = {
  indent: () => EditorActionResult;
  outdent: () => EditorActionResult;
  /** Select the next occurrence of the current selection (seeds from word at cursor when empty). */
  selectNextOccurrence: () => EditorActionResult;
  /** Select all occurrences of the currently selected text. */
  selectAllOccurrences: () => EditorActionResult;
  /** Advance the main selection to the next match without adding a range. */
  skipOccurrence: () => EditorActionResult;
  /** Remove the most recently added secondary occurrence selection. */
  undoOccurrence: () => EditorActionResult;
};

/** Line-oriented transforms. */
export type EditorLineActions = {
  moveLineUp: () => EditorActionResult;
  moveLineDown: () => EditorActionResult;
  duplicateLine: () => EditorActionResult;
  joinLines: () => EditorActionResult;
};

/** Cursor/navigation actions. */
export type EditorNavigationActions = {
  /**
   * Move to a 1-based line. With `column` (1-based) the caret lands there; with
   * `length` as well the range is selected (e.g. a project-search match).
   * Off-screen targets are centred.
   */
  goToLine: (line: number, column?: number, length?: number) => EditorActionResult;
  /** Jump to a markdown heading by key; unfolds covering folds. */
  jumpToHeading: (headingKey: string) => EditorActionResult;
};

/** Fold / unfold actions (M4). */
export type EditorFoldingActions = {
  toggle: () => EditorActionResult;
  fold: () => EditorActionResult;
  unfold: () => EditorActionResult;
  foldAll: () => EditorActionResult;
  unfoldAll: () => EditorActionResult;
};

/** Completion actions (M5). */
export type EditorCompletionActions = {
  /**
   * Explicitly open the completion UI at the main cursor. Works regardless of
   * the automatic-suggestion setting.
   */
  trigger: () => EditorActionResult;
};

/** Snippet actions (M6). Ephemeral tab-stop sessions; Markdown only. */
export type EditorSnippetActions = {
  /**
   * Insert an enabled Markdown snippet by id at the main selection.
   * Returns `disabled` for non-Markdown documents or multi-cursor (with status).
   */
  insert: (snippetId: string) => EditorActionResult;
};

/**
 * Bookmark snapshot row for the list picker. `preview` is bounded and trimmed;
 * bookmarks never log full document content.
 */
export type EditorBookmarkSnapshot = {
  line: number;
  from: number;
  to: number;
  /** Trimmed, bounded preview of the bookmarked line (never the full document). */
  preview: string;
};

/** Bookmark actions (M7.2). Ephemeral per editor document view. */
export type EditorBookmarkActions = {
  /** Toggle a bookmark on each selection's main line (deduped per line). */
  toggle: () => EditorActionResult;
  /** Jump to the next bookmark after the cursor; wraps within the document. */
  next: () => EditorActionResult;
  /** Jump to the previous bookmark before the cursor; wraps within the document. */
  previous: () => EditorActionResult;
  /** Remove every bookmark in this editor document view. */
  clearAll: () => EditorActionResult;
};

/** Bookmark queries (M7.2). */
export type EditorBookmarkQueries = {
  list: () => EditorQueryResult<EditorBookmarkSnapshot[]>;
};

/** Find/replace and search-highlight configuration (M8.1 query model). */
/** Options for find-next. */
export type EditorFindNextOptions = {
  /**
   * Accept a match starting at the current selection start (type-ahead
   * search) instead of searching after the selection.
   */
  includeCurrent?: boolean;
};

export type EditorSearchActions = {
  findNext: (query: SearchQuery, options?: EditorFindNextOptions) => EditorActionResult;
  findPrevious: (query: SearchQuery) => EditorActionResult;
  replaceCurrent: (query: SearchQuery) => EditorActionResult;
  replaceAndFindNext: (query: SearchQuery) => EditorActionResult;
  /** One undoable edit; `scope` limits it to some matches (0 when they moved). */
  replaceAll: (query: SearchQuery, scope?: ReplaceScope) => EditorQueryResult<number>;
  setSearchQuery: (query: SearchQuery) => EditorActionResult;
  /**
   * Find in selection: take the scope from the current selection (`true`) or
   * drop it (`false`). Disabled when turning it on with nothing selected.
   */
  setSearchScope: (fromSelection: boolean) => EditorActionResult;
  /**
   * Select every match as a multi-range selection and focus the editor, so
   * typing edits them all. The value is how many were selected (capped).
   */
  selectAllMatches: (query: SearchQuery) => EditorQueryResult<number>;
};

/** View chrome (wrap / zoom). */
export type EditorViewActions = {
  setWrap: (value: boolean) => EditorActionResult;
  setZoom: (zoom: number) => EditorActionResult;
};

/**
 * Grouped imperative actions on the active pane host (M0.4).
 * Editor-local CodeMirror keymaps win while focus is inside the editor;
 * app-level actions run only when routing permits (see appShellKeyRouting).
 */
export type EditorDomainActions = {
  history: EditorHistoryActions;
  selection: EditorSelectionActions;
  lines: EditorLineActions;
  navigation: EditorNavigationActions;
  search: EditorSearchActions;
  view: EditorViewActions;
  folding: EditorFoldingActions;
  completion: EditorCompletionActions;
  snippets: EditorSnippetActions;
  bookmarks: EditorBookmarkActions;
};

export type EditorHistoryQueries = {
  canUndo: () => EditorQueryResult<boolean>;
  canRedo: () => EditorQueryResult<boolean>;
};

export type EditorSelectionQueries = {
  getSelection: () => EditorQueryResult<EditorSelectionSnapshot>;
};

export type EditorDocumentQueries = {
  getDocumentContent: () => EditorQueryResult<string>;
};

export type EditorSearchQueries = {
  getMatchInfo: (query: SearchQuery) => EditorQueryResult<MatchInfo>;
  getSearchScopeInfo: () => EditorQueryResult<SearchScopeInfo>;
};

export type MarkdownHeadingSnapshot = {
  key: string;
  level: number;
  text: string;
  from: number;
  to: number;
  line: number;
};

/** Everything the outline panel needs, read from one editor state. */
export type MarkdownOutlineSnapshot = {
  headings: MarkdownHeadingSnapshot[];
  activeKey: string | null;
  /** Keys of headings whose section is currently folded. */
  foldedKeys: string[];
};

export type EditorMarkdownQueries = {
  getHeadings: () => EditorQueryResult<MarkdownHeadingSnapshot[]>;
  getActiveHeadingKey: () => EditorQueryResult<string | null>;
  isHeadingFolded: (headingKey: string) => EditorQueryResult<boolean>;
  /**
   * Batched read for the outline panel.
   *
   * Prefer this over calling the three queries above in a loop: it extracts headings
   * once and resolves folded state in a single pass, instead of once per heading.
   */
  getOutlineSnapshot: () => EditorQueryResult<MarkdownOutlineSnapshot>;
};

/** Grouped read-only queries against the active pane host (M0.4). */
export type EditorDomainQueries = {
  history: EditorHistoryQueries;
  selection: EditorSelectionQueries;
  document: EditorDocumentQueries;
  search: EditorSearchQueries;
  markdown: EditorMarkdownQueries;
  bookmarks: EditorBookmarkQueries;
};

/**
 * Flat action bag kept for contract smoke tests and capability enumeration.
 * Prefer `EditorDomainActions` on the live host.
 */
export type EditorActions = {
  undo: () => EditorActionResult;
  redo: () => EditorActionResult;
  indent: () => EditorActionResult;
  outdent: () => EditorActionResult;
  moveLineUp: () => EditorActionResult;
  moveLineDown: () => EditorActionResult;
  duplicateLine: () => EditorActionResult;
  joinLines: () => EditorActionResult;
  setWrap: (value: boolean) => EditorActionResult;
  setZoom: (zoom: number) => EditorActionResult;
  findNext: (query: SearchQuery) => EditorActionResult;
  findPrevious: (query: SearchQuery) => EditorActionResult;
  replaceCurrent: (query: SearchQuery) => EditorActionResult;
  replaceAndFindNext: (query: SearchQuery) => EditorActionResult;
  replaceAll: (query: SearchQuery) => EditorQueryResult<number>;
  setSearchQuery: (query: SearchQuery) => EditorActionResult;
  goToLine: (line: number) => EditorActionResult;
};

/** Flat query bag (compat); prefer `EditorDomainQueries` on the live host. */
export type EditorQueries = {
  getMatchInfo: (query: SearchQuery) => EditorQueryResult<MatchInfo>;
  getSelection: () => EditorQueryResult<EditorSelectionSnapshot>;
  getDocumentContent: () => EditorQueryResult<string>;
  canUndo: () => EditorQueryResult<boolean>;
  canRedo: () => EditorQueryResult<boolean>;
};

/** Availability of an action or app command against the active host. */
export type EditorCapabilityState = "available" | "disabled" | "unavailable";

export type EditorCommandCapability = {
  state: EditorCapabilityState;
  /** Optional human-readable reason when not available. */
  reason?: string;
};

/**
 * Host surface consumed by the M0.2 workbench runtime.
 * Callers outside `app/src/lib/editor/` must not receive a raw editor view.
 */
export type EditorHost = {
  identity: EditorHostIdentity;
  actions: EditorDomainActions;
  queries: EditorDomainQueries;
  capability: (action: EditorActionName) => EditorCommandCapability;
  focus: () => void;
};

/**
 * Compatibility facade used by command handlers and FindReplacePanel.
 * Prefer `EditorHost` domain actions/queries; `editorHostToCommandRunner` adapts.
 * Kept as an adapter shape only for this refactor series (no persisted-data compat).
 */
export type EditorCommandRunner = {
  undo: () => void;
  redo: () => void;
  indent: () => void;
  outdent: () => void;
  moveLineUp: () => void;
  moveLineDown: () => void;
  duplicateLine: () => void;
  joinLines: () => void;
  selectNextOccurrence: () => boolean;
  selectAllOccurrences: () => boolean;
  skipOccurrence: () => boolean;
  undoOccurrence: () => boolean;
  setWrap: (value: boolean) => void;
  setZoom: (zoom: number) => void;
  findNext: (query: SearchQuery, options?: EditorFindNextOptions) => boolean;
  findPrevious: (query: SearchQuery) => boolean;
  replaceCurrent: (query: SearchQuery) => boolean;
  replaceAndFindNext: (query: SearchQuery) => boolean;
  replaceAll: (query: SearchQuery) => number;
  setSearchQuery: (query: SearchQuery) => void;
  getMatchInfo: (query: SearchQuery) => MatchInfo;
  /** Find in selection: returns whether a scope is set afterwards. */
  setSearchScope: (fromSelection: boolean) => boolean;
  getSearchScopeInfo: () => SearchScopeInfo;
  /** Select every match and focus the editor; returns how many were selected. */
  selectAllMatches: (query: SearchQuery) => number;
  goToLine: (line: number, column?: number, length?: number) => boolean;
  toggleFold: () => boolean;
  fold: () => boolean;
  unfold: () => boolean;
  foldAll: () => boolean;
  unfoldAll: () => boolean;
  jumpToHeading: (headingKey: string) => boolean;
  completeWord: () => boolean;
  insertSnippet: (snippetId: string) => boolean;
  toggleBookmark: () => boolean;
  nextBookmark: () => boolean;
  previousBookmark: () => boolean;
  clearBookmarks: () => void;
};

/**
 * M2 binding decision (resolved in M2.2):
 * `Cmd/Ctrl+D` was reassigned from `edit.duplicateLine` to
 * `edit.selectNextOccurrence`. Duplicate line received `Ctrl+Alt+D` on
 * Windows/Linux and `Shift+Alt+Down` on macOS, where the system owns
 * Cmd+Alt+D (Cmd+Shift+D is owned by `view.toggleDiffPreview`).
 */
export const SELECT_NEXT_OCCURRENCE_BINDING_DECISION = {
  chord: { mac: "Cmd+D", windows: "Ctrl+D" },
  previousOwner: "edit.duplicateLine",
  owner: "edit.selectNextOccurrence",
  duplicateLineNewDefault: { mac: "Shift+Alt+Down", windows: "Ctrl+Alt+D" },
  duplicateLineNeedsNewDefault: false,
} as const;
