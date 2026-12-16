import { describe, expect, it } from "vitest";
import { createSearchQuery } from "../editor/searchQuery";
import {
  applyTextChanges,
  buildReplaceDiff,
  countDiffLines,
  mapOffsetThroughChanges,
  planFileReplace,
  replacementForMatch,
  replaceScopeFor,
  updateResultAfterReplace,
  type ReplaceDiffRow,
} from "./projectReplacePreview";
import { computeFileMatches } from "./projectSearch";

const lit = (text: string, replacement: string, extra: Partial<Parameters<typeof createSearchQuery>[0]> = {}) =>
  createSearchQuery({ text, replacement, ...extra });
const re = (text: string, replacement: string) => createSearchQuery({ text, replacement, regexp: true });

/** Rows as compact strings: sign, line numbers, text with [changed] parts. */
function show(rows: readonly ReplaceDiffRow[]): string[] {
  return rows.map((row) => {
    const sign = row.kind === "removed" ? "-" : row.kind === "added" ? "+" : " ";
    const text = row.segments.map((segment) => (segment.changed ? `[${segment.text}]` : segment.text)).join("");
    return `${sign}${row.oldLine ?? "."}:${row.newLine ?? "."} ${text}`;
  });
}

describe("replacementForMatch", () => {
  it("returns the replacement as typed for a literal query", () => {
    const [match] = computeFileMatches("let foo = 1;", lit("foo", "$1bar"));
    expect(replacementForMatch(lit("foo", "$1bar"), match!)).toBe("$1bar");
  });

  it("expands capture groups against the match's line", () => {
    const query = re("(\\w+)@(\\w+)", "$2 at $1");
    const matches = computeFileMatches("mail ann@home and bob@work", query);
    expect(matches.map((match) => replacementForMatch(query, match))).toEqual(["home at ann", "work at bob"]);
  });

  it("reads look-behind context before the match", () => {
    const query = re("(?<=\\$)\\d+", "<$&>");
    const [match] = computeFileMatches("price $42", query);
    expect(replacementForMatch(query, match!)).toBe("<42>");
  });

  it("works on a cut of a long line", () => {
    const query = re("id-(\\d)", "n$1");
    expect(replacementForMatch(query, {
      lineText: "…xx id-7 yy",
      lineTextStart: 1000,
      column: 1000 + 5,
      length: 4,
    })).toBe("n7");
  });

  it("is null when the match is not found again", () => {
    const query = re("a+", "b");
    expect(replacementForMatch(query, { lineText: "xxaaa", column: 1, length: 3 })).toBeNull();
    expect(replacementForMatch(query, { lineText: "xxaaa", column: 3, length: 2 })).toBeNull();
  });
});

describe("buildReplaceDiff", () => {
  const content = ["one", "two foo", "three", "four", "five", "six", "seven", "eight foo", "nine"].join("\n");

  it("shows each changed line as removed + added with the replaced text marked", () => {
    const plan = planFileReplace("a foo b foo\nnext", lit("foo", "barr"));
    expect(plan.hunks).toHaveLength(1);
    expect(show(plan.hunks[0]!.rows)).toEqual([
      "-1:. a [foo] b [foo]",
      "+.:1 a [barr] b [barr]",
      " 2:2 next",
    ]);
  });

  it("keeps two context lines and splits far-apart changes into hunks", () => {
    const plan = planFileReplace(content, lit("foo", "bar"));
    expect(plan.hunks.map((hunk) => [hunk.oldStart, hunk.newStart])).toEqual([[1, 1], [6, 6]]);
    expect(show(plan.hunks[0]!.rows)).toEqual([
      " 1:1 one",
      "-2:. two [foo]",
      "+.:2 two [bar]",
      " 3:3 three",
      " 4:4 four",
    ]);
    expect(show(plan.hunks[1]!.rows)).toEqual([
      " 6:6 six",
      " 7:7 seven",
      "-8:. eight [foo]",
      "+.:8 eight [bar]",
      " 9:9 nine",
    ]);
  });

  it("merges changes whose context lines meet", () => {
    const plan = planFileReplace(content, lit("foo", "bar"), undefined, 3);
    expect(plan.hunks).toHaveLength(1);
    expect(countDiffLines(plan.hunks)).toEqual({ removed: 2, added: 2 });
  });

  it("numbers later lines after a replacement that adds lines", () => {
    const text = "a\nb X\nc\nd\ne\nf X\ng";
    const changes = [
      { from: 4, to: 5, insert: "1\n2" },
      { from: 14, to: 15, insert: "Y" },
    ];
    const hunks = buildReplaceDiff(text, changes, 1);
    expect(hunks).toHaveLength(2);
    expect(show(hunks[0]!.rows)).toEqual([
      " 1:1 a",
      "-2:. b [X]",
      "+.:2 b [1]",
      "+.:3 [2]",
      " 3:4 c",
    ]);
    expect(hunks[1]!.newStart).toBe(6);
    expect(show(hunks[1]!.rows)).toEqual([
      " 5:6 e",
      "-6:. f [X]",
      "+.:7 f [Y]",
      " 7:8 g",
    ]);
  });

  it("joins lines when a match spans a line break", () => {
    const hunks = buildReplaceDiff("ab\ncd\nef", [{ from: 1, to: 4, insert: "-" }], 0);
    expect(show(hunks[0]!.rows)).toEqual([
      "-1:. a[b]",
      "-2:. [c]d",
      "+.:1 a[-]d",
    ]);
  });

  it("leaves out replacements that keep the same text", () => {
    expect(planFileReplace("foo foo", lit("foo", "foo")).hunks).toEqual([]);
    expect(planFileReplace("foo foo", lit("foo", "foo")).changes).toHaveLength(2);
  });
});

describe("planFileReplace", () => {
  it("replaces only the listed matches and reports moved ones", () => {
    const query = lit("foo", "bar");
    expect(planFileReplace("foo foo foo", query, new Set([4])).newContent).toBe("foo bar foo");
    expect(planFileReplace("foo foo foo", query, new Set([4])).stale).toBe(false);
    expect(planFileReplace("foo foo foo", query, new Set([4, 9])).stale).toBe(true);
  });
});

describe("offsets", () => {
  it("applies changes and maps offsets past them", () => {
    const changes = [{ from: 0, to: 3, insert: "x" }, { from: 8, to: 11, insert: "longer" }];
    expect(applyTextChanges("foo bar foo baz", changes)).toBe("x bar longer baz");
    expect(mapOffsetThroughChanges(4, changes)).toBe(2);
    expect(mapOffsetThroughChanges(12, changes)).toBe(13);
  });
});

describe("result updates", () => {
  const query = lit("foo", "a");
  const content = "foo foo\nfoo";
  const matches = computeFileMatches(content, query);

  it("narrows Replace All to the listed matches once some are dismissed", () => {
    expect(replaceScopeFor({ path: "/f", matches })).toBeUndefined();
    expect(replaceScopeFor({ path: "/f", matches: matches.slice(1), partial: true }))
      .toEqual(new Set([4, 8]));
  });

  it("moves the file's other matches after one is replaced", () => {
    const plan = planFileReplace(content, query, new Set([0]));
    const updated = updateResultAfterReplace({ path: "/f", matches }, new Set([0]), plan.changes, plan.newContent, query);
    expect(updated?.matches.map((match) => [match.from, match.line, match.column, match.lineText])).toEqual([
      [2, 1, 3, "a foo"],
      [6, 2, 1, "foo"],
    ]);
    expect(updated?.partial).toBe(false);
  });

  it("does not list matches the replacement created", () => {
    const grow = lit("foo", "foofoo");
    const plan = planFileReplace(content, grow, new Set([0]));
    const updated = updateResultAfterReplace({ path: "/f", matches }, new Set([0]), plan.changes, plan.newContent, grow);
    expect(updated?.matches.map((match) => match.from)).toEqual([7, 11]);
    expect(updated?.partial).toBe(true);
  });

  it("drops the file when nothing listed is left", () => {
    const plan = planFileReplace("foo", query);
    expect(updateResultAfterReplace({ path: "/f", matches: computeFileMatches("foo", query) },
      new Set([0]), plan.changes, plan.newContent, query)).toBeNull();
  });
});
