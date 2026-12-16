import { afterEach, describe, expect, it } from "vitest";
import { EditorSelection, EditorState, Text } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import {
  editorFindNext,
  editorFindPrevious,
  editorGetMatchInfo,
  editorGetSearchScopeInfo,
  editorReplaceAll,
  editorReplaceAndFindNext,
  editorReplaceCurrent,
  editorSetSearchScope,
} from "./editorSearchOps";
import {
  buildReplaceAllChanges,
  createSearchQuery,
  findAllRangesInScope,
  replaceAllInString,
} from "./searchQuery";
import { createSearchHighlightExtension } from "./searchHighlight";
import {
  getSearchScope,
  scopeFromSelection,
  searchScopeField,
  selectionSpansLines,
  setSearchScopeEffect,
} from "./searchScope";

describe("scope ranges from the selection", () => {
  function state(doc: string, selection: EditorSelection): EditorState {
    return EditorState.create({
      doc,
      selection,
      extensions: [EditorState.allowMultipleSelections.of(true), searchScopeField],
    });
  }

  it("keeps every non-empty range and drops carets", () => {
    const s = state("one two three", EditorSelection.create([
      EditorSelection.range(0, 3),
      EditorSelection.cursor(5),
      EditorSelection.range(8, 13),
    ]));
    expect(scopeFromSelection(s)).toEqual([{ from: 0, to: 3 }, { from: 8, to: 13 }]);
    expect(selectionSpansLines(s)).toBe(false);
  });

  it("stops a range that runs onto the start of a later line at the line before", () => {
    // "a\nb\nc": lines 1–2 picked with Shift+Down end at the start of line 3.
    const s = state("a\nb\nc", EditorSelection.single(0, 4));
    expect(scopeFromSelection(s)).toEqual([{ from: 0, to: 3 }]);
    expect(selectionSpansLines(s)).toBe(true);
  });

  it("maps through edits: text typed or replaced at the edges stays inside", () => {
    let s = state("xx abc yy", EditorSelection.single(0));
    s = s.update({ effects: setSearchScopeEffect.of([{ from: 3, to: 6 }]) }).state;
    s = s.update({ changes: [{ from: 3, insert: ">" }, { from: 6, insert: "<" }] }).state;
    expect(s.doc.toString()).toBe("xx >abc< yy");
    expect(getSearchScope(s)).toEqual([{ from: 3, to: 8 }]);
    s = s.update({ changes: { from: 0, to: 2, insert: "" } }).state;
    expect(getSearchScope(s)).toEqual([{ from: 1, to: 6 }]);
  });

  it("is gone once its text is deleted", () => {
    let s = state("xx abc yy", EditorSelection.single(0));
    s = s.update({ effects: setSearchScopeEffect.of([{ from: 3, to: 6 }]) }).state;
    s = s.update({ changes: { from: 2, to: 7, insert: "" } }).state;
    expect(getSearchScope(s)).toEqual([]);
  });

  it("reads as empty when the field is not installed", () => {
    expect(getSearchScope(EditorState.create({ doc: "x" }))).toEqual([]);
  });
});

describe("matching inside ranges", () => {
  const scope = [{ from: 4, to: 11 }];

  it("lists only matches inside the ranges, each searched on its own", () => {
    // The scope [4, 11) holds the 2nd "foo" and the start of "foobar".
    const text = Text.of(["foo foo foobar"]);
    const query = createSearchQuery({ text: "foo" });
    expect(findAllRangesInScope(text, query, scope)).toEqual([
      { from: 4, to: 7 },
      { from: 8, to: 11 },
    ]);
    expect(findAllRangesInScope(text, query, [{ from: 0, to: 2 }, { from: 8, to: 14 }])).toEqual([
      { from: 8, to: 11 },
    ]);
  });

  it("replaces only inside the ranges", () => {
    const query = createSearchQuery({ text: "a", replacement: "_" });
    const within = [{ from: 2, to: 4 }, { from: 6, to: 8 }];
    expect(replaceAllInString("aaaaaaaaaa", query, { within })).toEqual({
      text: "aa__aa__aa",
      count: 4,
    });
    expect(buildReplaceAllChanges("aaaaaaaaaa", query, { within }).count).toBe(4);
  });
});

describe("editor find in selection", () => {
  let view: EditorView | null = null;
  afterEach(() => {
    view?.destroy();
    view = null;
  });

  function mount(doc: string, anchor = 0, head = anchor): EditorView {
    view = new EditorView({
      doc,
      parent: document.body,
      selection: EditorSelection.single(anchor, head),
      extensions: [searchScopeField],
    });
    return view;
  }

  // Lines: "foo 1" (0–5), "foo 2" (6–11), "foo 3" (12–17), "foo 4" (18–23).
  const doc = "foo 1\nfoo 2\nfoo 3\nfoo 4";
  const scoped = createSearchQuery({ text: "foo", replacement: "bar", inSelection: true });

  function mountScoped(): EditorView {
    // Lines 2–3 selected, then limited to them.
    const v = mount(doc, 6, 17);
    expect(editorSetSearchScope(v, true)).toBe(true);
    return v;
  }

  it("takes the scope from the selection and drops it again", () => {
    const v = mount(doc, 6, 17);
    expect(editorGetSearchScopeInfo(v)).toEqual({ active: false, canScope: true, selectionSpansLines: true });
    expect(editorSetSearchScope(v, true)).toBe(true);
    expect(getSearchScope(v.state)).toEqual([{ from: 6, to: 17 }]);
    expect(editorGetSearchScopeInfo(v).active).toBe(true);
    expect(editorSetSearchScope(v, false)).toBe(false);
    expect(getSearchScope(v.state)).toEqual([]);
  });

  it("sets no scope when nothing is selected", () => {
    const v = mount(doc, 3);
    expect(editorGetSearchScopeInfo(v).canScope).toBe(false);
    expect(editorSetSearchScope(v, true)).toBe(false);
    expect(getSearchScope(v.state)).toEqual([]);
  });

  it("steps through the matches inside the scope only, wrapping within it", () => {
    const v = mountScoped();
    expect(editorFindNext(v, scoped)).toBe(true);
    expect(v.state.selection.main).toMatchObject({ from: 6, to: 9 });
    editorFindNext(v, scoped);
    expect(v.state.selection.main).toMatchObject({ from: 12, to: 15 });
    editorFindNext(v, scoped);
    expect(v.state.selection.main).toMatchObject({ from: 6, to: 9 });
    editorFindPrevious(v, scoped);
    expect(v.state.selection.main).toMatchObject({ from: 12, to: 15 });
    expect(editorGetMatchInfo(v, scoped)).toEqual({ total: 2, current: 2 });
  });

  it("ignores the scope for a query that is not limited to the selection", () => {
    const v = mountScoped();
    const whole = createSearchQuery({ text: "foo", replacement: "bar" });
    expect(editorGetMatchInfo(v, whole).total).toBe(4);
    expect(editorReplaceAll(v, whole)).toBe(4);
  });

  it("finds nothing when the option is on but there is no scope", () => {
    const v = mount(doc, 0);
    expect(editorGetMatchInfo(v, scoped).total).toBe(0);
    expect(editorFindNext(v, scoped)).toBe(false);
    expect(editorReplaceAll(v, scoped)).toBe(0);
  });

  it("replaces all inside the scope, which then still covers the new text", () => {
    const v = mountScoped();
    const longer = createSearchQuery({ text: "\\d", replacement: "[$&]", regexp: true, inSelection: true });
    expect(editorReplaceAll(v, longer)).toBe(2);
    expect(v.state.doc.toString()).toBe("foo 1\nfoo [2]\nfoo [3]\nfoo 4");
    expect(getSearchScope(v.state)).toEqual([{ from: 6, to: 21 }]);
    expect(editorReplaceAll(v, scoped)).toBe(2);
    expect(v.state.doc.toString()).toBe("foo 1\nbar [2]\nbar [3]\nfoo 4");
  });

  it("replaces the current match only when it lies in the scope", () => {
    const v = mountScoped();
    v.dispatch({ selection: EditorSelection.single(0, 3) });
    expect(editorReplaceCurrent(v, scoped)).toBe(false);
    // Replace-and-find moves on to the first match in the scope instead.
    expect(editorReplaceAndFindNext(v, scoped)).toBe(true);
    expect(v.state.doc.toString()).toBe(doc);
    expect(v.state.selection.main).toMatchObject({ from: 6, to: 9 });
    expect(editorReplaceAndFindNext(v, scoped)).toBe(true);
    expect(v.state.doc.toString()).toBe("foo 1\nbar 2\nfoo 3\nfoo 4");
    expect(v.state.selection.main).toMatchObject({ from: 12, to: 15 });
  });

  it("highlights only the matches inside the scope, and the scope itself", () => {
    view = new EditorView({
      state: EditorState.create({
        doc,
        selection: EditorSelection.single(6, 17),
        extensions: [searchScopeField, createSearchHighlightExtension(scoped)],
      }),
      parent: document.body,
    });
    const highlighted = () =>
      [...view!.dom.querySelectorAll(".cm-search-match, .cm-search-match-current")].map(
        (el) => el.textContent,
      );
    expect(highlighted()).toEqual([]);
    editorSetSearchScope(view, true);
    expect(highlighted()).toEqual(["foo", "foo"]);
    const scopeText = [...view.dom.querySelectorAll(".cm-search-scope")]
      .map((el) => el.textContent)
      .join("");
    expect(scopeText).toContain("foo 2");
    expect(scopeText).toContain("foo 3");
    expect(scopeText).not.toContain("1");
    editorSetSearchScope(view, false);
    expect(highlighted()).toEqual([]);
    expect(view.dom.querySelectorAll(".cm-search-scope").length).toBe(0);
  });
});
