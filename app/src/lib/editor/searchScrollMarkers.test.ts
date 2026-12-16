import { afterEach, describe, expect, it } from "vitest";
import { EditorSelection, EditorState, type Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { createSearchHighlightExtension } from "./searchHighlight";
import { createSearchQuery, type SearchQuery } from "./searchQuery";
import { searchScopeField, setSearchScopeEffect } from "./searchScope";
import {
  MAX_SCROLL_MARKER_MATCHES,
  mergeTrackMarks,
  searchScrollMarkers,
} from "./searchScrollMarkers";

describe("mergeTrackMarks", () => {
  it("rounds to whole pixels with a minimum height", () => {
    expect(mergeTrackMarks([{ top: 10.4, height: 0.3 }, { top: 40.6, height: 5.2 }])).toEqual([
      { top: 10, height: 2 },
      { top: 41, height: 5 },
    ]);
  });

  it("merges marks that touch or overlap", () => {
    expect(
      mergeTrackMarks([
        { top: 10, height: 2 },
        { top: 12, height: 2 },
        { top: 13, height: 4 },
        { top: 30, height: 2 },
      ]),
    ).toEqual([
      { top: 10, height: 7 },
      { top: 30, height: 2 },
    ]);
  });
});

describe("searchScrollMarkers", () => {
  let view: EditorView | null = null;
  afterEach(() => {
    view?.destroy();
    view = null;
  });

  /** 100 lines; "hit" on lines 1, 51 and 100 (offsets 0, 500 and 990). */
  const doc = Array.from({ length: 100 }, (_, i) =>
    i === 0 || i === 50 || i === 99 ? "hit......" : ".........",
  ).join("\n");

  const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  async function settle(): Promise<void> {
    await nextFrame();
    await nextFrame();
  }

  const highlight = (query: SearchQuery) => createSearchHighlightExtension(query);

  /** Mount with a fake 200 px tall track over 2000 px of content and a scrollbar `scrollbar` px wide. */
  function mount(
    extensions: Extension[] = [],
    selection = EditorSelection.single(0),
    scrollbar = 12,
  ): EditorView {
    view = new EditorView({
      state: EditorState.create({
        doc,
        selection,
        extensions: [searchScopeField, searchScrollMarkers, ...extensions],
      }),
      parent: document.body,
    });
    const scroller = view.scrollDOM;
    Object.defineProperty(scroller, "clientHeight", { configurable: true, get: () => 200 });
    Object.defineProperty(scroller, "scrollHeight", { configurable: true, get: () => 2000 });
    Object.defineProperty(scroller, "offsetWidth", { configurable: true, get: () => 300 + scrollbar });
    Object.defineProperty(scroller, "clientWidth", { configurable: true, get: () => 300 });
    return view;
  }

  function markers(v: EditorView) {
    const box = v.dom.querySelector<HTMLElement>(".cm-search-scroll-markers");
    if (!box) return null;
    return {
      width: box.style.width,
      height: box.style.height,
      marks: [...box.querySelectorAll<HTMLElement>(".cm-search-scroll-marker:not(.cm-search-scroll-marker-current)")]
        .map((el) => Number.parseFloat(el.style.top)),
      current: [...box.querySelectorAll<HTMLElement>(".cm-search-scroll-marker-current")]
        .filter((el) => el.style.display !== "none")
        .map((el) => Number.parseFloat(el.style.top)),
    };
  }

  it("draws nothing without a highlighted query", async () => {
    const v = mount();
    await settle();
    expect(markers(v)).toBeNull();
  });

  it("marks every match on the track, in document order, and the current one", async () => {
    const v = mount([highlight(createSearchQuery({ text: "hit" }))], EditorSelection.single(500, 503));
    await settle();
    const drawn = markers(v)!;
    expect(drawn.width).toBe("12px");
    expect(drawn.height).toBe("200px");
    expect(drawn.marks).toHaveLength(3);
    const [first, middle, last] = drawn.marks;
    expect(first).toBeLessThan(middle!);
    expect(middle).toBeLessThan(last!);
    expect(drawn.current).toEqual([middle]);

    v.dispatch({ selection: EditorSelection.single(3) });
    await settle();
    expect(markers(v)!.current).toEqual([]);
  });

  it("follows edits and goes when no match is left", async () => {
    const v = mount([highlight(createSearchQuery({ text: "hit" }))]);
    await settle();
    expect(markers(v)!.marks).toHaveLength(3);
    v.dispatch({ changes: { from: 0, to: 3, insert: "" } });
    await settle();
    expect(markers(v)!.marks).toHaveLength(2);
    v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: "nothing" } });
    await settle();
    expect(markers(v)).toBeNull();
  });

  it("keeps to the find scope for an in-selection query", async () => {
    const v = mount([highlight(createSearchQuery({ text: "hit", inSelection: true }))]);
    v.dispatch({ effects: setSearchScopeEffect.of([{ from: 400, to: 600 }]) });
    await settle();
    expect(markers(v)!.marks).toHaveLength(1);
  });

  it("draws a narrow strip when the scrollbar takes no room", async () => {
    const v = mount([highlight(createSearchQuery({ text: "hit" }))], EditorSelection.single(0), 0);
    await settle();
    expect(markers(v)!.width).toBe("6px");
  });

  it("shows at most the first matches of a very broad query", async () => {
    const many = "x".repeat(MAX_SCROLL_MARKER_MATCHES + 50);
    const v = mount([highlight(createSearchQuery({ text: "x" }))]);
    v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: many } });
    await new Promise((resolve) => setTimeout(resolve, 200));
    await settle();
    // One line: every match lands on the same pixel row and is merged.
    expect(markers(v)!.marks).toHaveLength(1);
  });
});
