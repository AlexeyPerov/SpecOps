import { EditorSelection, Text, type Compartment } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { foldedRanges, unfoldEffect } from "@codemirror/language";
import type { EditorState } from "@codemirror/state";
import type { MatchInfo, SearchScopeInfo } from "../types/editor";
import { createSearchHighlightExtension } from "./searchHighlight";
import {
  buildReplaceAllChanges as buildQueryReplaceAllChanges,
  compileQueryInternal,
  createQueryCursor,
  expandReplacement,
  findAllRangesInScope,
  findAllRangesInText,
  type MatchRange,
  type ReplaceScope,
  type SearchQuery,
} from "./searchQuery";
import {
  getSearchScope,
  scopeFromSelection,
  searchScopeField,
  selectionSpansLines,
  setSearchScopeEffect,
} from "./searchScope";

// ---------------------------------------------------------------------------
// Legacy pure helpers (kept for backward-compatible tests and callers that
// operate on raw strings with a case flag only). New code should prefer the
// SearchQuery-based functions below.
// ---------------------------------------------------------------------------

export function normalizeForSearch(value: string, caseSensitive: boolean): string {
  return caseSensitive ? value : value.toLowerCase();
}

export function findNextMatchIndex(
  doc: string,
  query: string,
  caseSensitive: boolean,
  from: number,
): number | null {
  if (query.length === 0) {
    return null;
  }
  const haystack = normalizeForSearch(doc, caseSensitive);
  const needle = normalizeForSearch(query, caseSensitive);
  let idx = haystack.indexOf(needle, from);
  if (idx === -1) {
    idx = haystack.indexOf(needle, 0);
  }
  if (idx === -1) {
    return null;
  }
  return idx;
}

export function findPreviousMatchIndex(
  doc: string,
  query: string,
  caseSensitive: boolean,
  from: number,
): number | null {
  if (query.length === 0) {
    return null;
  }
  const haystack = normalizeForSearch(doc, caseSensitive);
  const needle = normalizeForSearch(query, caseSensitive);
  let idx = from > 0 ? haystack.lastIndexOf(needle, from - 1) : -1;
  if (idx === -1) {
    idx = haystack.lastIndexOf(needle);
  }
  if (idx === -1) {
    return null;
  }
  return idx;
}

export function selectionMatchesQuery(
  selectedText: string,
  query: string,
  caseSensitive: boolean,
): boolean {
  return (
    normalizeForSearch(selectedText, caseSensitive) ===
    normalizeForSearch(query, caseSensitive)
  );
}

export function replaceSelectionText(
  text: string,
  from: number,
  to: number,
  replacement: string,
): { text: string; from: number; to: number } {
  const rebuilt = `${text.slice(0, from)}${replacement}${text.slice(to)}`;
  return {
    text: rebuilt,
    from,
    to: from + replacement.length,
  };
}

export function countReplaceAllMatches(
  source: string,
  query: string,
  caseSensitive: boolean,
): number {
  if (query.length === 0) {
    return 0;
  }
  const haystack = normalizeForSearch(source, caseSensitive);
  const needle = normalizeForSearch(query, caseSensitive);
  let index = 0;
  let count = 0;
  while (index < haystack.length) {
    const found = haystack.indexOf(needle, index);
    if (found === -1) {
      break;
    }
    count += 1;
    index = found + Math.max(1, query.length);
  }
  return count;
}

/**
 * Legacy literal replace-all on a raw string. Kept for callers that predate the
 * SearchQuery model (e.g. project file ops compatibility during migration).
 * New callers should use `replaceAllInString(source, query)` from searchQuery.ts.
 */
export function applyReplaceAll(
  source: string,
  query: string,
  replacement: string,
  caseSensitive: boolean,
): { text: string; count: number } {
  if (query.length === 0) {
    return { text: source, count: 0 };
  }
  const haystack = normalizeForSearch(source, caseSensitive);
  const needle = normalizeForSearch(query, caseSensitive);
  let index = 0;
  let count = 0;
  const pieces: string[] = [];
  let cursor = 0;
  while (index < haystack.length) {
    const found = haystack.indexOf(needle, index);
    if (found === -1) {
      break;
    }
    if (found > cursor) {
      pieces.push(source.slice(cursor, found));
    }
    pieces.push(replacement);
    count += 1;
    cursor = found + query.length;
    index = found + Math.max(1, query.length);
  }
  if (count === 0) {
    return { text: source, count: 0 };
  }
  if (cursor < source.length) {
    pieces.push(source.slice(cursor));
  }
  return { text: pieces.join(""), count };
}

export function buildReplaceAllChanges(
  source: string,
  query: string,
  replacement: string,
  caseSensitive: boolean,
): { changes: { from: number; to: number; insert: string }[]; count: number } {
  if (query.length === 0) {
    return { changes: [], count: 0 };
  }
  const haystack = normalizeForSearch(source, caseSensitive);
  const needle = normalizeForSearch(query, caseSensitive);
  let index = 0;
  let count = 0;
  const changes: { from: number; to: number; insert: string }[] = [];
  while (index < haystack.length) {
    const found = haystack.indexOf(needle, index);
    if (found === -1) {
      break;
    }
    changes.push({ from: found, to: found + query.length, insert: replacement });
    count += 1;
    index = found + Math.max(1, query.length);
  }
  return { changes, count };
}

// ---------------------------------------------------------------------------
// SearchQuery-based editor operations (M8.1). These drive in-file find/replace
// through the unified query model, supporting regex, whole-word, and capture
// expansion. They dispatch mapped CodeMirror changes (no full-document rebuild)
// and preserve multi-selection intentionally.
// ---------------------------------------------------------------------------

/**
 * The ranges an in-selection query is limited to (empty: nothing to search),
 * or `null` when the query searches the whole document.
 */
export function queryScope(state: EditorState, query: SearchQuery): readonly MatchRange[] | null {
  return query.inSelection ? getSearchScope(state) : null;
}

/**
 * Find the next match at/after `from`, wrapping to the start. With `scope`
 * only matches inside it count, wrapping to its first match.
 */
export function findNextRange(
  doc: Text,
  query: SearchQuery,
  from: number,
  scope?: readonly MatchRange[] | null,
): { from: number; to: number } | null {
  if (scope) {
    const matches = findAllRangesInScope(doc, query, scope);
    return matches.find((match) => match.from >= from) ?? matches[0] ?? null;
  }
  const compiled = compileQueryInternal(query);
  if (!compiled) return null;
  try {
    // First pass: forward from `from` to end of document.
    let cursor = createQueryCursor(doc, compiled, from);
    if (!cursor.next().done) {
      return { from: cursor.value.from, to: cursor.value.to };
    }
    // Wrap: matches that start before `from`. The scan runs to the end of the
    // line holding `from` (not to `from` itself) so a whole-word check sees the
    // real character after a match that ends exactly at `from`.
    const wrapEnd = from > 0 ? doc.lineAt(Math.min(from, doc.length)).to : 0;
    cursor = createQueryCursor(doc, compiled, 0, wrapEnd);
    if (!cursor.next().done && cursor.value.from < from) {
      return { from: cursor.value.from, to: cursor.value.to };
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Find the previous match before `from`, wrapping to the end. With `scope`
 * only matches inside it count, wrapping to its last match.
 */
export function findPreviousRange(
  doc: Text,
  query: SearchQuery,
  from: number,
  scope?: readonly MatchRange[] | null,
): { from: number; to: number } | null {
  if (scope) {
    const matches = findAllRangesInScope(doc, query, scope);
    return matches.findLast((match) => match.from < from) ?? matches.at(-1) ?? null;
  }
  const compiled = compileQueryInternal(query);
  if (!compiled) return null;
  try {
    // Collect matches that start before `from`, then take the last one. Scan to
    // the end of `from`'s line so whole-word checks see the following character.
    const scanEnd = from > 0 ? doc.lineAt(Math.min(from, doc.length)).to : 0;
    const cursor = createQueryCursor(doc, compiled, 0, scanEnd);
    let last: { from: number; to: number } | null = null;
    while (!cursor.next().done) {
      const v = cursor.value;
      if (v.from >= from) break;
      last = { from: v.from, to: v.to };
    }
    if (last) return last;
    // Wrap: the last match in the whole document.
    const wrapCursor = createQueryCursor(doc, compiled);
    while (!wrapCursor.next().done) {
      const v = wrapCursor.value;
      if (v.from >= from) {
        last = { from: v.from, to: v.to };
      }
    }
    return last;
  } catch {
    return null;
  }
}

/**
 * Scroll effect for a revealed match: keep the view still when the match is
 * already on screen, otherwise centre it (a match pinned to the very top or
 * bottom edge is easy to miss).
 */
export function revealRangeEffect(view: EditorView, from: number, to: number) {
  const visible = view.visibleRanges.some((range) => from >= range.from && to <= range.to);
  return EditorView.scrollIntoView(EditorSelection.range(from, to), {
    y: visible ? "nearest" : "center",
  });
}

function selectMatch(view: EditorView, range: { from: number; to: number }): void {
  view.dispatch({
    selection: EditorSelection.range(range.from, range.to),
    effects: [...unfoldEffectsFor(view, [range]), revealRangeEffect(view, range.from, range.to)],
    userEvent: "select.search",
  });
}

/**
 * Unfold the folds that hide any of `ranges` (sorted, non-overlapping): a
 * match inside a collapsed fold would be selected but invisible.
 */
function unfoldEffectsFor(view: EditorView, ranges: readonly MatchRange[]) {
  const unfold: ReturnType<typeof unfoldEffect.of>[] = [];
  if (ranges.length === 0) return unfold;
  foldedRanges(view.state).between(ranges[0]!.from, ranges.at(-1)!.to, (from, to) => {
    // First range ending after the fold start; it is hidden if it starts before the fold end.
    let low = 0;
    let high = ranges.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (ranges[mid]!.to > from) high = mid;
      else low = mid + 1;
    }
    const range = ranges[low];
    if (range && range.from < to) {
      unfold.push(unfoldEffect.of({ from, to }));
    }
  });
  return unfold;
}

/** Most matches Select All Matches turns into selections; more makes editing crawl. */
export const MAX_SELECTED_MATCHES = 10_000;

/**
 * Select every match (only those in the find scope for an in-selection query)
 * as one multi-range selection, so typing edits them all. The match the
 * selection is on, else the next one, becomes the main selection. Returns how
 * many were selected, at most `limit` (the first ones); 0 changes nothing.
 */
export function editorSelectAllMatches(
  view: EditorView | undefined,
  query: SearchQuery,
  limit = MAX_SELECTED_MATCHES,
): number {
  if (!view || !query.text) {
    return 0;
  }
  const { doc, selection } = view.state;
  const scope = queryScope(view.state, query);
  const matches = scope
    ? findAllRangesInScope(doc, query, scope, limit)
    : findAllRangesInText(doc, query, undefined, limit);
  if (matches.length === 0) {
    return 0;
  }
  const sel = selection.main;
  let mainIndex = matches.findIndex((match) => match.from === sel.from && match.to === sel.to);
  if (mainIndex < 0) {
    mainIndex = Math.max(0, matches.findIndex((match) => match.from >= sel.from));
  }
  const main = matches[mainIndex]!;
  view.dispatch({
    selection: EditorSelection.create(
      matches.map((match) => EditorSelection.range(match.from, match.to)),
      mainIndex,
    ),
    effects: [...unfoldEffectsFor(view, matches), revealRangeEffect(view, main.from, main.to)],
    userEvent: "select.search",
  });
  return matches.length;
}

export function editorFindNext(
  view: EditorView | undefined,
  query: SearchQuery,
  options: { includeCurrent?: boolean } = {},
): boolean {
  if (!view || !query.text) {
    return false;
  }
  const sel = view.state.selection.main;
  // Incremental (type-ahead) search keeps a match that starts at the current
  // selection: after typing "f" selected the first "f", typing "o" must select
  // "fo" in the same place, not jump to the next "fo".
  const range = findNextRange(
    view.state.doc,
    query,
    options.includeCurrent ? sel.from : sel.to,
    queryScope(view.state, query),
  );
  if (!range) {
    return false;
  }
  selectMatch(view, range);
  return true;
}

export function editorFindPrevious(view: EditorView | undefined, query: SearchQuery): boolean {
  if (!view || !query.text) {
    return false;
  }
  const range = findPreviousRange(
    view.state.doc,
    query,
    view.state.selection.main.from,
    queryScope(view.state, query),
  );
  if (!range) {
    return false;
  }
  selectMatch(view, range);
  return true;
}

export function editorReplaceCurrent(
  view: EditorView | undefined,
  query: SearchQuery,
): boolean {
  if (!view || !query.text) {
    return false;
  }
  const sel = view.state.selection.main;
  // Validate the selection with a cursor starting at `from` — not a full-document
  // match list (held-down Replace was O(matches × doc)).
  const match = matchAtRange(view.state.doc, query, sel.from, sel.to, queryScope(view.state, query));
  if (!match) {
    return false;
  }
  const insert = query.regexp
    ? expandReplacement(query.replacement, match, true)
    : query.replacement;
  view.dispatch({
    changes: { from: sel.from, to: sel.to, insert },
    selection: EditorSelection.range(sel.from, sel.from + insert.length),
    userEvent: "input",
  });
  return true;
}

/**
 * Replace every match (or only those `scope` names) as one undoable edit; an
 * in-selection query keeps to the find scope. A replace limited to named
 * matches that are not all still there changes nothing and returns 0: the
 * text moved on since the caller listed them.
 */
export function editorReplaceAll(
  view: EditorView | undefined,
  query: SearchQuery,
  scope?: ReplaceScope,
): number {
  if (!view || !query.text) {
    return 0;
  }
  const within = queryScope(view.state, query);
  const { changes, count } = buildQueryReplaceAllChanges(
    view.state.doc,
    query,
    within ? { ...scope, within } : scope,
  );
  if (scope?.onlyAt && count !== scope.onlyAt.size) {
    return 0;
  }
  if (changes.length > 0) {
    view.dispatch({ changes, userEvent: "input" });
  }
  return count;
}

export function editorReplaceAndFindNext(
  view: EditorView | undefined,
  query: SearchQuery,
): boolean {
  if (!view || !query.text) {
    return false;
  }
  const sel = view.state.selection.main;
  const match = matchAtRange(view.state.doc, query, sel.from, sel.to, queryScope(view.state, query));
  if (match) {
    const insert = query.regexp
      ? expandReplacement(query.replacement, match, true)
      : query.replacement;
    view.dispatch({
      changes: { from: sel.from, to: sel.to, insert },
      selection: EditorSelection.range(sel.from, sel.from + insert.length),
      userEvent: "input",
    });
  }
  return editorFindNext(view, query);
}

export function editorSetSearchQuery(
  view: EditorView | undefined,
  query: SearchQuery,
  searchHighlightCompartment: Compartment,
): void {
  if (!view) {
    return;
  }
  view.dispatch({
    effects: searchHighlightCompartment.reconfigure(
      query.text ? [createSearchHighlightExtension(query)] : [],
    ),
  });
}

export function editorGetMatchInfo(
  view: EditorView | undefined,
  query: SearchQuery,
): MatchInfo {
  if (!view || !query.text) {
    return { total: 0, current: 0 };
  }
  const scope = queryScope(view.state, query);
  const matches = scope
    ? findAllRangesInScope(view.state.doc, query, scope)
    : findAllRangesInText(view.state.doc, query);
  if (matches.length === 0) {
    return { total: 0, current: 0 };
  }
  const sel = view.state.selection.main;
  let current = 0;
  for (let i = 0; i < matches.length; i++) {
    if (matches[i].from === sel.from && matches[i].to === sel.to) {
      current = i + 1;
      break;
    }
  }
  return { total: matches.length, current };
}

/**
 * Turn find-in-selection's scope on (from the current non-empty selection) or
 * off. Returns whether a scope is set afterwards: turning it on with nothing
 * selected sets none.
 */
export function editorSetSearchScope(view: EditorView | undefined, fromSelection: boolean): boolean {
  if (!view || view.state.field(searchScopeField, false) === undefined) {
    return false;
  }
  const ranges = fromSelection ? scopeFromSelection(view.state) : [];
  if (ranges.length === 0 && getSearchScope(view.state).length === 0) {
    return false;
  }
  view.dispatch({ effects: setSearchScopeEffect.of(ranges) });
  return ranges.length > 0;
}

export function editorGetSearchScopeInfo(view: EditorView | undefined): SearchScopeInfo {
  if (!view) {
    return { active: false, canScope: false, selectionSpansLines: false };
  }
  return {
    active: getSearchScope(view.state).length > 0,
    canScope: view.state.selection.ranges.some((range) => !range.empty),
    selectionSpansLines: selectionSpansLines(view.state),
  };
}

/**
 * Re-run the compiled query against the full document at a known match range
 * so lookbehind/lookahead and capture groups see surrounding context (same as
 * replace-all). Matching the isolated slice alone drops assertions and yields
 * a literal `$1` from expandReplacement.
 *
 * The cursor starts at the beginning of the line containing `from`, not at
 * `from` itself. `RegExpCursor` flattens each line into a standalone subject
 * string, so a pattern whose assertion looks *behind* the match start —
 * `(?<=\s)(bar)`, `(?<=foo\n)(bar)`, any token among `\s \n \r \W \D [^` —
 * finds nothing when the flattened text begins exactly at `from`, because the
 * text the assertion needs is to the left of the slice start. Starting at the
 * line head gives the assertion its context; we then pick the match whose
 * range equals the selection.
 */
function matchAtRange(
  doc: Text,
  query: SearchQuery,
  from: number,
  to: number,
  scope?: readonly MatchRange[] | null,
): RegExpExecArray | null {
  const compiled = compileQueryInternal(query);
  if (!compiled) return null;
  // In a scope the match must lie in one of its ranges, and that range is
  // searched on its own (as when the matches were listed).
  const within = scope ? scope.find((range) => range.from <= from && to <= range.to) : undefined;
  if (scope && !within) return null;
  try {
    const lineStart = doc.lineAt(Math.min(from, doc.length)).from;
    const cursor = within
      ? createQueryCursor(doc, compiled, Math.max(within.from, lineStart), within.to)
      : createQueryCursor(doc, compiled, lineStart);
    while (!cursor.next().done) {
      const value = cursor.value;
      if (value.from === from && value.to === to) {
        return value.match;
      }
      // Matches are returned in document order; once we are past the target
      // range no later match can equal it.
      if (value.from > from) {
        break;
      }
    }
  } catch {
    return null;
  }
  return null;
}
