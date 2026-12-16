import { afterEach, describe, expect, it } from "vitest";
import { EditorSelection, Text } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import {
  buildReplaceAllChanges,
  countReplaceAllMatches,
  editorFindNext,
  editorFindPrevious,
  editorReplaceAll,
  editorReplaceCurrent,
  findNextMatchIndex,
  findNextRange,
  findPreviousMatchIndex,
  normalizeForSearch,
  replaceSelectionText,
  selectionMatchesQuery,
} from "./editorSearchOps";
import { createSearchQuery } from "./searchQuery";

describe("editorSearchOps", () => {
  const doc = "Alpha alpha\nBETA beta";

  it("normalizes search text when case sensitivity is off", () => {
    expect(normalizeForSearch("Alpha", false)).toBe("alpha");
    expect(normalizeForSearch("Alpha", true)).toBe("Alpha");
  });

  it("finds the next match from the cursor and wraps to the start", () => {
    expect(findNextMatchIndex(doc, "alpha", false, 0)).toBe(0);
    expect(findNextMatchIndex(doc, "alpha", false, 1)).toBe(6);
    expect(findNextMatchIndex(doc, "alpha", false, 12)).toBe(0);
    expect(findNextMatchIndex(doc, "missing", false, 0)).toBeNull();
  });

  it("finds the previous match from the cursor and wraps to the end", () => {
    expect(findPreviousMatchIndex(doc, "alpha", false, 6)).toBe(0);
    expect(findPreviousMatchIndex(doc, "alpha", false, 0)).toBe(6);
    expect(findPreviousMatchIndex(doc, "BETA", true, 20)).toBe(12);
  });

  it("matches the current selection against the query", () => {
    expect(selectionMatchesQuery("alpha", "Alpha", false)).toBe(true);
    expect(selectionMatchesQuery("alpha", "Alpha", true)).toBe(false);
  });

  it("replaces the selected range and reports the new selection", () => {
    const replaced = replaceSelectionText("foo bar", 4, 7, "baz");
    expect(replaced).toEqual({ text: "foo baz", from: 4, to: 7 });
  });

  it("counts and builds replace-all changes with case-insensitive matching", () => {
    expect(countReplaceAllMatches(doc, "alpha", false)).toBe(2);
    const { changes, count } = buildReplaceAllChanges(doc, "alpha", "omega", false);
    expect(count).toBe(2);
    expect(changes).toEqual([
      { from: 0, to: 5, insert: "omega" },
      { from: 6, to: 11, insert: "omega" },
    ]);
  });
});

describe("findNextRange wrap", () => {
  it("wraps to the sole full-document match when the cursor is at the end", () => {
    const text = Text.of(["abc"]);
    const query = createSearchQuery({ text: "abc", caseSensitive: true });
    expect(findNextRange(text, query, 3)).toEqual({ from: 0, to: 3 });
  });
});

describe("editorReplaceCurrent regex captures", () => {
  let view: EditorView | undefined;

  afterEach(() => {
    view?.destroy();
    view = undefined;
  });

  it("expands lookbehind captures using document context, not the isolated slice", () => {
    view = new EditorView({
      doc: "x42",
      parent: document.body,
    });
    view.dispatch({
      selection: EditorSelection.range(1, 3),
    });
    const query = createSearchQuery({
      text: "(?<=x)(\\d+)",
      replacement: "n$1",
      regexp: true,
      caseSensitive: true,
    });
    expect(editorReplaceCurrent(view, query)).toBe(true);
    expect(view.state.doc.toString()).toBe("xn42");
  });

  it("rejects a selection that is not an exact match without scanning for replace", () => {
    view = new EditorView({
      doc: "alpha alpha alpha",
      parent: document.body,
    });
    view.dispatch({
      selection: EditorSelection.range(0, 3), // "alp", not a full match
    });
    const query = createSearchQuery({
      text: "alpha",
      replacement: "omega",
      caseSensitive: true,
    });
    expect(editorReplaceCurrent(view, query)).toBe(false);
    expect(view.state.doc.toString()).toBe("alpha alpha alpha");
  });

  it("replaces a lookbehind match whose assertion needs context left of the selection", () => {
    // `(?<=\s)bar` matches "bar" only when preceded by whitespace. A cursor
    // starting exactly at the selection start sees no leading context, so the
    // lookbehind fails and Replace used to no-op while Replace-All worked.
    view = new EditorView({
      doc: "foo bar baz",
      parent: document.body,
    });
    view.dispatch({
      selection: EditorSelection.range(4, 7), // "bar"
    });
    const query = createSearchQuery({
      text: "(?<=\\s)bar",
      replacement: "QUX",
      regexp: true,
      caseSensitive: true,
    });
    expect(editorReplaceCurrent(view, query)).toBe(true);
    expect(view.state.doc.toString()).toBe("foo QUX baz");
  });
});

describe("editorReplaceAll", () => {
  let view: EditorView | undefined;

  afterEach(() => {
    view?.destroy();
    view = undefined;
  });

  it("replaces using the live Text document (no string rebuild)", () => {
    view = new EditorView({
      doc: "alpha\nbeta alpha",
      parent: document.body,
    });
    const query = createSearchQuery({
      text: "alpha",
      replacement: "omega",
      caseSensitive: true,
    });
    expect(editorReplaceAll(view, query)).toBe(2);
    expect(view.state.doc.toString()).toBe("omega\nbeta omega");
  });

  it("replaces only the named matches, and nothing when one has moved", () => {
    view = new EditorView({ doc: "alpha alpha alpha", parent: document.body });
    const query = createSearchQuery({ text: "alpha", replacement: "x" });
    expect(editorReplaceAll(view, query, { onlyAt: new Set([0, 13]) })).toBe(0);
    expect(view.state.doc.toString()).toBe("alpha alpha alpha");
    expect(editorReplaceAll(view, query, { onlyAt: new Set([6]) })).toBe(1);
    expect(view.state.doc.toString()).toBe("alpha x alpha");
  });
});

describe("editor find navigation", () => {
  let view: EditorView | null = null;
  afterEach(() => {
    view?.destroy();
    view = null;
  });

  function mount(doc: string, anchor = 0, head = anchor): EditorView {
    view = new EditorView({ doc, parent: document.body, selection: EditorSelection.single(anchor, head) });
    return view;
  }

  it("type-ahead keeps the match at the selection start instead of skipping it", () => {
    const v = mount("xx foo fo foo", 0);
    // Typing "f" selects the first "f".
    expect(editorFindNext(v, createSearchQuery({ text: "f" }), { includeCurrent: true })).toBe(true);
    expect(v.state.selection.main).toMatchObject({ from: 3, to: 4 });
    // Typing "o" extends it in place: "fo" at 3, not the next "fo" at 7.
    editorFindNext(v, createSearchQuery({ text: "fo" }), { includeCurrent: true });
    expect(v.state.selection.main).toMatchObject({ from: 3, to: 5 });
    editorFindNext(v, createSearchQuery({ text: "foo" }), { includeCurrent: true });
    expect(v.state.selection.main).toMatchObject({ from: 3, to: 6 });
    // Explicit Find Next still moves on.
    editorFindNext(v, createSearchQuery({ text: "foo" }));
    expect(v.state.selection.main).toMatchObject({ from: 10, to: 13 });
  });

  it("does not accept a whole-word match glued to the text after the wrap point", () => {
    // Caret after "foo" inside "foofoo": the wrap scan used to stop at the
    // caret and saw "foo" followed by nothing, i.e. a whole word.
    const doc = Text.of(["foofoo"]);
    const query = createSearchQuery({ text: "foo", wholeWord: true });
    expect(findNextRange(doc, query, 3)).toBeNull();
    const v = mount("foofoo foo", 3);
    expect(editorFindPrevious(v, query)).toBe(true);
    expect(v.state.selection.main).toMatchObject({ from: 7, to: 10 });
  });
});
