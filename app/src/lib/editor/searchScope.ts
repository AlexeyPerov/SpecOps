/**
 * Find in selection: the part of the document the find panel searches when
 * its "In selection" option is on.
 *
 * The scope is taken from the selection when the option is turned on and then
 * stays put: stepping through matches moves the selection, not the scope.
 * Edits map it like any other range (text typed or replaced at either edge
 * stays inside), and it is drawn with a faint background so the user can see
 * what is being searched.
 */
import { StateEffect, StateField, type EditorState } from "@codemirror/state";
import { Decoration, EditorView, type DecorationSet } from "@codemirror/view";
import type { MatchRange } from "./searchQuery";

const NO_SCOPE: readonly MatchRange[] = Object.freeze([]);

/** Replace the scope (`null` or an empty list clears it). */
export const setSearchScopeEffect = StateEffect.define<readonly MatchRange[] | null>({
  map: (ranges, mapping) => (ranges ? mapScope(ranges, (pos, assoc) => mapping.mapPos(pos, assoc)) : null),
});

function mapScope(
  ranges: readonly MatchRange[],
  mapPos: (pos: number, assoc: number) => number,
): readonly MatchRange[] {
  const mapped: MatchRange[] = [];
  for (const range of ranges) {
    const from = mapPos(range.from, -1);
    const to = mapPos(range.to, 1);
    if (from < to) {
      mapped.push({ from, to });
    }
  }
  return mapped.length > 0 ? mapped : NO_SCOPE;
}

/** Sorted, non-overlapping, non-empty ranges; empty when there is no scope. */
export const searchScopeField = StateField.define<readonly MatchRange[]>({
  create: () => NO_SCOPE,
  update(scope, tr) {
    let next = scope;
    if (tr.docChanged && next.length > 0) {
      next = mapScope(next, (pos, assoc) => tr.changes.mapPos(pos, assoc));
    }
    for (const effect of tr.effects) {
      if (effect.is(setSearchScopeEffect)) {
        next = effect.value && effect.value.length > 0 ? effect.value : NO_SCOPE;
      }
    }
    return next;
  },
  provide: (field) =>
    EditorView.decorations.compute([field], (state) => scopeDecorations(state.field(field))),
});

const scopeMark = Decoration.mark({ class: "cm-search-scope" });

function scopeDecorations(scope: readonly MatchRange[]): DecorationSet {
  if (scope.length === 0) {
    return Decoration.none;
  }
  return Decoration.set(scope.map((range) => scopeMark.range(range.from, range.to)));
}

/** The current scope; empty when there is none (or the field is not installed). */
export function getSearchScope(state: EditorState): readonly MatchRange[] {
  return state.field(searchScopeField, false) ?? NO_SCOPE;
}

/**
 * Scope ranges for the current selection: every non-empty selection range.
 * A range that runs onto the start of a later line (a whole line picked with
 * Shift+Down or a triple click) stops at the end of the line before, so the
 * next line is not searched for an anchor such as `^`.
 */
export function scopeFromSelection(state: EditorState): MatchRange[] {
  const ranges: MatchRange[] = [];
  for (const range of state.selection.ranges) {
    let { from, to } = range;
    if (to > from && to > 0 && state.doc.lineAt(to).from === to && state.doc.lineAt(from).number < state.doc.lineAt(to).number) {
      to -= 1;
    }
    if (to > from) {
      ranges.push({ from, to });
    }
  }
  return ranges;
}

/** True when some selection range holds a line break. */
export function selectionSpansLines(state: EditorState): boolean {
  return state.selection.ranges.some(
    (range) => !range.empty && state.doc.lineAt(range.from).number !== state.doc.lineAt(range.to).number,
  );
}
