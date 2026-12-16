import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSearchQuery } from "./searchQuery";
import { createPreviewSearch, PREVIEW_CURRENT_HIGHLIGHT, PREVIEW_MATCH_HIGHLIGHT } from "./previewSearch";

class FakeHighlight {
  ranges: Range[];
  constructor(...ranges: Range[]) {
    this.ranges = ranges;
  }
}

describe("createPreviewSearch", () => {
  let root: HTMLElement;
  const registry = new Map<string, FakeHighlight>();
  const globals = globalThis as unknown as { CSS?: unknown; Highlight?: unknown };
  const saved = { CSS: globals.CSS, Highlight: globals.Highlight };

  beforeEach(() => {
    registry.clear();
    globals.CSS = { highlights: { set: (name: string, value: FakeHighlight) => registry.set(name, value), delete: (name: string) => registry.delete(name) } };
    globals.Highlight = FakeHighlight;
    root = document.createElement("div");
    root.innerHTML = "<h1>Alpha <em>beta</em></h1><p>alpha gamma</p><p>al</p><p>pha</p><pre><code>ALPHA()</code></pre>";
    document.body.appendChild(root);
  });

  afterEach(() => {
    root.remove();
    globals.CSS = saved.CSS;
    globals.Highlight = saved.Highlight;
  });

  const texts = () => [...registry.get(PREVIEW_MATCH_HIGHLIGHT)?.ranges ?? []].map((range) => range.toString());
  const current = () => registry.get(PREVIEW_CURRENT_HIGHLIGHT)?.ranges[0]?.toString();

  it("finds text across inline elements but not across blocks", () => {
    const search = createPreviewSearch(() => root);
    const query = createSearchQuery({ text: "alpha" });
    expect(search.getMatchInfo(query)).toEqual({ total: 3, current: 0 });
    expect(texts()).toEqual(["Alpha", "alpha", "ALPHA"]);
    // "Alpha beta" spans a text node and an <em>.
    expect(search.getMatchInfo(createSearchQuery({ text: "alpha beta" })).total).toBe(1);
    // "al" + "pha" sit in separate paragraphs.
    expect(search.getMatchInfo(createSearchQuery({ text: "alpha", caseSensitive: true })).total).toBe(1);
  });

  it("steps forward and back with wrap-around and marks the current match", () => {
    const search = createPreviewSearch(() => root);
    const query = createSearchQuery({ text: "alpha" });
    expect(search.findNext(query, { includeCurrent: true })).toBe(true);
    expect(search.getMatchInfo(query)).toEqual({ total: 3, current: 1 });
    search.findNext(query);
    search.findNext(query);
    expect(search.getMatchInfo(query).current).toBe(3);
    expect(current()).toBe("ALPHA");
    search.findNext(query);
    expect(search.getMatchInfo(query).current).toBe(1);
    search.findPrevious(query);
    expect(search.getMatchInfo(query).current).toBe(3);
  });

  it("uses the editor's query options (whole word, regex)", () => {
    const search = createPreviewSearch(() => root);
    expect(search.getMatchInfo(createSearchQuery({ text: "al", wholeWord: true })).total).toBe(1);
    expect(search.getMatchInfo(createSearchQuery({ text: "g\\w+a", regexp: true })).total).toBe(1);
  });

  it("is read-only and clears its highlights", () => {
    const search = createPreviewSearch(() => root);
    const query = createSearchQuery({ text: "alpha", replacement: "x" });
    search.findNext(query);
    expect(search.replaceAll(query)).toBe(0);
    expect(search.replaceAndFindNext(query)).toBe(false);
    expect(root.textContent).toContain("Alpha");
    search.clear();
    expect(registry.size).toBe(0);
    search.findNext(query);
    search.setSearchQuery(createSearchQuery({ text: "" }));
    expect(registry.size).toBe(0);
  });

  it("recounts after the preview re-renders", () => {
    const search = createPreviewSearch(() => root);
    const query = createSearchQuery({ text: "alpha" });
    expect(search.getMatchInfo(query).total).toBe(3);
    root.innerHTML = "<p>alpha</p>";
    expect(search.getMatchInfo(query).total).toBe(1);
  });

  it("works without the highlight API", () => {
    globals.CSS = undefined;
    const search = createPreviewSearch(() => root);
    expect(search.findNext(createSearchQuery({ text: "gamma" }))).toBe(true);
    expect(search.getMatchInfo(createSearchQuery({ text: "gamma" }))).toEqual({ total: 1, current: 1 });
  });
});
