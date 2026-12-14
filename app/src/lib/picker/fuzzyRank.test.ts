import { describe, expect, it } from "vitest";
import { fuzzyRank, type FuzzyCandidate } from "./fuzzyRank";

function ids(matches: { item: string }[]): string[] {
  return matches.map((m) => m.item);
}

describe("fuzzyRank", () => {
  it("preserves caller ordering for an empty query", () => {
    const candidates: FuzzyCandidate<string>[] = [
      { item: "c", text: "charlie" },
      { item: "a", text: "alpha" },
      { item: "b", text: "bravo" },
    ];
    expect(ids(fuzzyRank(candidates, ""))).toEqual(["c", "a", "b"]);
    expect(ids(fuzzyRank(candidates, "   "))).toEqual(["c", "a", "b"]);
    expect(fuzzyRank(candidates, "")[0]?.ranges).toEqual([]);
  });

  it("is case insensitive", () => {
    const candidates: FuzzyCandidate<string>[] = [
      { item: "save", text: "Save File" },
      { item: "open", text: "Open File" },
    ];
    expect(ids(fuzzyRank(candidates, "SAVE"))).toEqual(["save"]);
    expect(ids(fuzzyRank(candidates, "oPeN"))).toEqual(["open"]);
  });

  it("prefers contiguous matches over scattered ones", () => {
    const candidates: FuzzyCandidate<string>[] = [
      { item: "scattered", text: "s_a_v_e_me" },
      { item: "contiguous", text: "save-document" },
    ];
    expect(ids(fuzzyRank(candidates, "save"))[0]).toBe("contiguous");
  });

  it("prefers word-boundary and label-start matches", () => {
    const candidates: FuzzyCandidate<string>[] = [
      { item: "mid", text: "unsaveable" },
      { item: "start", text: "SaveAll" },
      { item: "boundary", text: "File Save" },
    ];
    const ranked = ids(fuzzyRank(candidates, "save"));
    expect(ranked[0]).toBe("start");
    expect(ranked).toContain("boundary");
  });

  it("ranks path basenames ahead of directory-only hits", () => {
    const candidates: FuzzyCandidate<string>[] = [
      { item: "dir", text: "save/utils/helper.ts" },
      { item: "base", text: "src/save.ts" },
    ];
    expect(ids(fuzzyRank(candidates, "save"))[0]).toBe("base");
  });

  it("matches path separators flexibly via alt texts", () => {
    const candidates: FuzzyCandidate<string>[] = [
      {
        item: "file",
        text: "editorWorkbenchRuntime.ts",
        altTexts: ["app/src/lib/editor/editorWorkbenchRuntime.ts"],
      },
    ];
    expect(ids(fuzzyRank(candidates, "editor/workbench"))).toEqual(["file"]);
    expect(ids(fuzzyRank(candidates, "eWR"))).toEqual(["file"]);
  });

  it("supports acronym-style queries on camelCase labels", () => {
    const candidates: FuzzyCandidate<string>[] = [
      { item: "toggle", text: "toggleFindReplace" },
      { item: "other", text: "openWorkspaceManager" },
    ];
    expect(ids(fuzzyRank(candidates, "tfr"))).toEqual(["toggle"]);
  });

  it("matches command labels and search-term aliases", () => {
    const candidates: FuzzyCandidate<string>[] = [
      {
        item: "find",
        text: "Find / Replace",
        altTexts: ["search", "app.toggleFindReplace"],
      },
      { item: "goto", text: "Go To Line", altTexts: ["jump"] },
    ];
    expect(ids(fuzzyRank(candidates, "search"))).toEqual(["find"]);
    expect(ids(fuzzyRank(candidates, "jump"))).toEqual(["goto"]);
  });

  it("applies recentScore as a tie-break boost", () => {
    const candidates: FuzzyCandidate<string>[] = [
      { item: "old", text: "notes.md", recentScore: 0 },
      { item: "new", text: "notes.md", recentScore: 5 },
    ];
    // Same primary text → recent wins
    expect(ids(fuzzyRank(candidates, "notes"))[0]).toBe("new");
  });

  it("never lets recentScore outweigh a better match", () => {
    const candidates: FuzzyCandidate<string>[] = [
      { item: "scattered-recent", text: "s_a_v_e_me", recentScore: 1_000_000 },
      { item: "exact", text: "save", recentScore: 0 },
    ];
    expect(ids(fuzzyRank(candidates, "save"))).toEqual(["exact", "scattered-recent"]);
  });

  it("adds a bounded boost to the score", () => {
    const candidates: FuzzyCandidate<string>[] = [
      { item: "plain", text: "notes.md" },
      { item: "boosted", text: "notes.md", boost: 10 },
    ];
    const ranked = fuzzyRank(candidates, "notes");
    expect(ids(ranked)).toEqual(["boosted", "plain"]);
    expect(ranked[0]!.score - ranked[1]!.score).toBe(10);
  });

  it("breaks remaining ties by original index (stable)", () => {
    const candidates: FuzzyCandidate<string>[] = [
      { item: "first", text: "alpha" },
      { item: "second", text: "alpha" },
      { item: "third", text: "alpha" },
    ];
    expect(ids(fuzzyRank(candidates, "alpha"))).toEqual(["first", "second", "third"]);
  });

  it("bounds returned results", () => {
    const candidates: FuzzyCandidate<string>[] = Array.from({ length: 20 }, (_, i) => ({
      item: `f${i}`,
      text: `file-${i}.ts`,
    }));
    expect(fuzzyRank(candidates, "file", { limit: 5 })).toHaveLength(5);
    expect(fuzzyRank(candidates, "", { limit: 3 })).toHaveLength(3);
    expect(fuzzyRank(candidates, "file", { limit: 0 })).toHaveLength(0);
  });

  it("returns match ranges on the primary text", () => {
    const [match] = fuzzyRank([{ item: "x", text: "SaveFile" }], "sf");
    expect(match?.ranges.length).toBeGreaterThan(0);
    for (const range of match?.ranges ?? []) {
      expect(range.start).toBeLessThan(range.end);
      expect(range.start).toBeGreaterThanOrEqual(0);
    }
  });

  it("aligns to the contiguous hit rather than the first occurrence of each letter", () => {
    const [match] = fuzzyRank([{ item: "x", text: "ProjectSearchPanel.svelte" }], "panel");
    expect(match?.ranges).toEqual([{ start: 13, end: 18 }]);
  });

  it("aligns to the tightest window when there is no contiguous hit", () => {
    // Greedy alignment would take the "p" of "Project", 13 characters away.
    const [match] = fuzzyRank([{ item: "x", text: "ProjectSearchPanel" }], "pnl");
    expect(match?.ranges).toEqual([
      { start: 13, end: 14 },
      { start: 15, end: 16 },
      { start: 17, end: 18 },
    ]);
  });

  it("prefers word starts for acronym queries", () => {
    const [match] = fuzzyRank([{ item: "x", text: "editorWorkbenchRuntime.ts" }], "ewr");
    expect(match?.ranges).toEqual([
      { start: 0, end: 1 },
      { start: 6, end: 7 },
      { start: 15, end: 16 },
    ]);
  });

  it("ranks a contiguous word hit above an earlier scattered one", () => {
    const candidates: FuzzyCandidate<string>[] = [
      { item: "scattered", text: "pageAnalyticsNewEventLog.ts" },
      { item: "word", text: "ProjectSearchPanel.svelte" },
    ];
    expect(ids(fuzzyRank(candidates, "panel"))).toEqual(["word", "scattered"]);
  });

  it("matches every whitespace-separated word, in any order", () => {
    const candidates: FuzzyCandidate<string>[] = [
      { item: "wrap", text: "Toggle Word Wrap", altTexts: ["View"] },
      { item: "minimap", text: "Toggle Minimap", altTexts: ["View"] },
      { item: "wrap-only", text: "Wrap Selection", altTexts: ["Edit"] },
    ];
    expect(ids(fuzzyRank(candidates, "toggle wrap"))).toEqual(["wrap"]);
    expect(ids(fuzzyRank(candidates, "wrap toggle"))).toEqual(["wrap"]);
    // A word may match an alt text (category) instead of the label.
    expect(ids(fuzzyRank(candidates, "view minimap"))).toEqual(["minimap"]);
    const [match] = fuzzyRank(candidates, "toggle wrap");
    expect(match?.ranges).toEqual([
      { start: 0, end: 6 },
      { start: 12, end: 16 },
    ]);
  });

  it("treats non-ASCII letters as word characters", () => {
    const candidates: FuzzyCandidate<string>[] = [
      { item: "mid", text: "Перепланировка" },
      { item: "start", text: "Планирование задач" },
    ];
    expect(ids(fuzzyRank(candidates, "план"))).toEqual(["start", "mid"]);
  });

  it("keeps ranges aligned when lowercasing changes string length", () => {
    const [match] = fuzzyRank([{ item: "x", text: "İstanbul notes" }], "notes");
    expect(match?.ranges).toEqual([{ start: 9, end: 14 }]);
  });

  it("contains no UI markup in scores or ranges", () => {
    const [match] = fuzzyRank([{ item: { id: 1 }, text: "Open" }], "op");
    expect(match).toEqual({
      item: { id: 1 },
      score: expect.any(Number),
      ranges: expect.any(Array),
    });
    expect(JSON.stringify(match)).not.toMatch(/<|>|span|mark|class=/i);
  });
});
