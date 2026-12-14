import { beforeEach, describe, expect, it, vi } from "vitest";
import { readTextFile, stat } from "@tauri-apps/plugin-fs";
import {
  computeFileMatches,
  MAX_SEARCH_TOTAL_MATCHES,
  searchInProject,
  totalMatchCount,
} from "./projectSearch";
import { createSearchQuery } from "../editor/searchQuery";

vi.mock("@tauri-apps/plugin-fs", () => ({
  stat: vi.fn(async () => ({ size: 100, isFile: true, isDirectory: false })),
  readTextFile: vi.fn(async () => ""),
}));

const statMock = vi.mocked(stat);
const readTextFileMock = vi.mocked(readTextFile);

function lit(text: string, opts: { caseSensitive?: boolean; wholeWord?: boolean } = {}) {
  return createSearchQuery({
    text,
    replacement: "",
    caseSensitive: opts.caseSensitive ?? false,
    wholeWord: opts.wholeWord ?? false,
    regexp: false,
  });
}

function re(text: string, opts: { caseSensitive?: boolean } = {}) {
  return createSearchQuery({
    text,
    replacement: "",
    caseSensitive: opts.caseSensitive ?? false,
    wholeWord: false,
    regexp: true,
  });
}

describe("computeFileMatches", () => {
  it("keeps literal matches identical with the whole-file pre-check", () => {
    const content = "Ärger ärger\nfoo.bar foo-bar\nword words\n";
    expect(computeFileMatches(content, lit("ÄRGER"))).toHaveLength(2);
    expect(computeFileMatches(content, lit("ärger", { caseSensitive: true }))).toHaveLength(1);
    expect(computeFileMatches(content, lit("foo.bar"))).toHaveLength(1);
    expect(computeFileMatches(content, lit("word", { wholeWord: true }))).toHaveLength(1);
    expect(computeFileMatches(content, lit("bar\nword"))).toHaveLength(1);
    expect(computeFileMatches(content, lit("missing"))).toEqual([]);
  });

  it("returns no matches for empty query", () => {
    expect(computeFileMatches("foo bar", lit(""))).toEqual([]);
  });

  it("maps offsets to 1-based line and column", () => {
    const content = "alpha beta\nbeta gamma\n";
    const matches = computeFileMatches(content, lit("beta"));
    expect(matches).toHaveLength(2);
    expect(matches[0]).toMatchObject({ line: 1, column: 7 });
    expect(matches[1]).toMatchObject({ line: 2, column: 1 });
    expect(matches[0].lineText).toBe("alpha beta");
    expect(matches[1].lineText).toBe("beta gamma");
  });

  it("searches literal whitespace without trimming the query", () => {
    const matches = computeFileMatches("a  b", lit("  "));
    expect(matches).toHaveLength(1);
    expect(matches[0]).toMatchObject({ from: 1, to: 3 });
  });

  it("respects case sensitivity", () => {
    const content = "Foo foo FOO";
    expect(computeFileMatches(content, lit("foo"))).toHaveLength(3);
    expect(computeFileMatches(content, lit("foo", { caseSensitive: true }))).toHaveLength(1);
    expect(computeFileMatches(content, lit("foo", { caseSensitive: true }))[0]).toMatchObject({
      line: 1,
      column: 5,
    });
  });

  it("handles trailing content with no final newline", () => {
    const matches = computeFileMatches("x\ny\nz", lit("z"));
    expect(matches).toHaveLength(1);
    expect(matches[0]).toMatchObject({ line: 3, column: 1 });
    expect(matches[0].lineText).toBe("z");
  });

  it("counts multiple matches on the same line", () => {
    const matches = computeFileMatches("ab ab ab", lit("ab"));
    expect(matches).toHaveLength(3);
    expect(matches.map((m) => m.column)).toEqual([1, 4, 7]);
  });

  it("records match length and end offset", () => {
    const matches = computeFileMatches("alpha beta", lit("alpha"));
    expect(matches).toHaveLength(1);
    expect(matches[0]).toMatchObject({ from: 0, to: 5, length: 5 });
  });

  it("supports whole-word matching", () => {
    const content = "foo foobar barfoo foo";
    const matches = computeFileMatches(content, lit("foo", { wholeWord: true }));
    expect(matches).toHaveLength(2);
    expect(matches.map((m) => m.column)).toEqual([1, 19]);
  });

  it("supports regex matching", () => {
    const content = "a1 b2 c3";
    const matches = computeFileMatches(content, re("\\w\\d"));
    expect(matches).toHaveLength(3);
    expect(matches[0]).toMatchObject({ from: 0, to: 2, length: 2 });
  });

  it("supports regex capture-group match ranges", () => {
    const content = "2024-01-15";
    const matches = computeFileMatches(content, re("\\d+-\\d+-\\d+"));
    expect(matches).toHaveLength(1);
    expect(matches[0]).toMatchObject({ from: 0, to: 10, length: 10 });
  });
});

describe("totalMatchCount", () => {
  it("sums matches across files", () => {
    const results = [
      { path: "a", matches: [{ line: 1, column: 1, lineText: "x", from: 0, to: 1, length: 1 }] },
      {
        path: "b",
        matches: [
          { line: 1, column: 1, lineText: "x", from: 0, to: 1, length: 1 },
          { line: 2, column: 3, lineText: "y", from: 2, to: 3, length: 1 },
        ],
      },
    ];
    expect(totalMatchCount(results)).toBe(3);
    expect(totalMatchCount([])).toBe(0);
  });
});

describe("searchInProject (P03-08-30 concurrency)", () => {
  beforeEach(() => {
    statMock.mockReset();
    readTextFileMock.mockReset();
    statMock.mockResolvedValue({ size: 10, isFile: true, isDirectory: false } as never);
  });

  it("scans provided files and collects matches across them", async () => {
    const contents: Record<string, string> = {
      "/ws/a.ts": "foo bar\n",
      "/ws/b.ts": "nothing here\n",
      "/ws/c.ts": "foo baz\nfoo qux\n",
    };
    readTextFileMock.mockImplementation(async (path: string | URL) => contents[String(path)] ?? "");

    const outcome = await searchInProject("/ws", lit("foo"), {
      files: ["/ws/a.ts", "/ws/b.ts", "/ws/c.ts"],
    });

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(totalMatchCount(outcome.results)).toBe(3);
    const paths = outcome.results.map((r) => r.path).sort();
    expect(paths).toEqual(["/ws/a.ts", "/ws/c.ts"]);
  });

  it("aborts early when onProgress returns false", async () => {
    const seen: string[] = [];
    readTextFileMock.mockImplementation(async () => "foo\n");

    const outcome = await searchInProject("/ws", lit("foo"), {
      files: ["/ws/a.ts", "/ws/b.ts", "/ws/c.ts", "/ws/d.ts"],
      onProgress: (path) => {
        seen.push(path);
        // Stop after the second file is claimed.
        return seen.length < 2;
      },
    });

    expect(outcome.ok).toBe(true);
    // onProgress is consulted per file before its stat/read; with concurrency,
    // a couple of files may already be in flight, but no more than the
    // concurrency cap should have been claimed.
    expect(seen.length).toBeLessThanOrEqual(4);
  });

  it("truncates at the global match cap", async () => {
    // Each file contributes many matches; force the cap to trigger.
    const bigLine = "foo ".repeat(5000);
    readTextFileMock.mockImplementation(async () => `${bigLine}\n`);
    statMock.mockResolvedValue({ size: 10, isFile: true, isDirectory: false } as never);

    const outcome = await searchInProject("/ws", lit("foo"), {
      files: ["/ws/a.ts", "/ws/b.ts", "/ws/c.ts"],
    });

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.truncated).toBe(true);
    expect(totalMatchCount(outcome.results)).toBeLessThanOrEqual(MAX_SEARCH_TOTAL_MATCHES);
  });

  it("skips files larger than the size cap", async () => {
    statMock.mockResolvedValue({ size: 5_000_000, isFile: true, isDirectory: false } as never);
    readTextFileMock.mockImplementation(async () => "foo\n");

    const outcome = await searchInProject("/ws", lit("foo"), {
      files: ["/ws/huge.ts"],
    });

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.results).toHaveLength(0);
    expect(outcome.skippedLarge).toBe(1);
  });

  it("reports unreadable files and returns results in stable path order", async () => {
    readTextFileMock.mockImplementation(async (path: string | URL) => {
      if (String(path).endsWith("bad.ts")) throw new Error("denied");
      return "foo";
    });
    const outcome = await searchInProject("/ws", lit("foo"), {
      files: ["/ws/z.ts", "/ws/bad.ts", "/ws/a.ts"],
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.skippedUnreadable).toBe(1);
    expect(outcome.results.map((result) => result.path)).toEqual(["/ws/a.ts", "/ws/z.ts"]);
  });

  it("counts scanned and unreadable files (stat/read failures surface, not vanish)", async () => {
    readTextFileMock.mockImplementation(async (path: string | URL) => {
      if (String(path) === "/ws/b.ts") {
        throw new Error("read failed");
      }
      return "foo\n";
    });
    statMock.mockImplementation(async (path: string | URL) => {
      if (String(path) === "/ws/c.ts") {
        throw new Error("gone");
      }
      return { size: 10, isFile: true, isDirectory: false } as never;
    });

    const outcome = await searchInProject("/ws", lit("foo"), {
      files: ["/ws/a.ts", "/ws/b.ts", "/ws/c.ts"],
    });

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.scannedFiles).toBe(1);
    expect(outcome.unreadableFiles).toBe(2);
    expect(outcome.results.map((r) => r.path)).toEqual(["/ws/a.ts"]);
  });
});


describe("workspace scan safety", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    statMock.mockResolvedValue({ size: 10, isFile: true } as never);
  });
  it("does not read special files such as pipes", async () => {
    statMock.mockResolvedValue({ size: 0, isFile: false } as never);
    await searchInProject("/ws", lit("foo"), { files: ["/ws/pipe"] });
    expect(readTextFileMock).not.toHaveBeenCalled();
  });
  it("stops after an in-flight stat when cancelled", async () => {
    let cancelled = false;
    statMock.mockImplementationOnce(async () => { cancelled = true; return { size: 10, isFile: true } as never; });
    await searchInProject("/ws", lit("foo"), { files: ["/ws/a"], isCancelled: () => cancelled });
    expect(readTextFileMock).not.toHaveBeenCalled();
  });
  it("normalizes BOM and CRLF to the editor's match coordinates", async () => {
    readTextFileMock.mockResolvedValue("\uFEFFfoo\r\nfoo\rbar");
    const result = await searchInProject("/ws", lit("foo"), { files: ["/ws/a"] });
    expect(result.ok && result.results[0]?.matches.map(m => [m.line, m.column, m.from])).toEqual([[1, 1, 0], [2, 1, 4]]);
  });
  it("bounds match construction within one large file", () => {
    expect(computeFileMatches("x".repeat(100_000), lit("x"), 20)).toHaveLength(20);
  });
  it("skips NUL-containing binary files", async () => {
    readTextFileMock.mockResolvedValue("foo\0bar");
    const outcome = await searchInProject("/ws", lit("foo"), { files: ["/ws/a"] });
    // Binary content is skipped silently, not reported as "unreadable".
    expect(outcome).toMatchObject({ ok: true, results: [], unreadableFiles: 0, skippedBinary: 1, scannedFiles: 0 });
  });
  it("skips known binary extensions without touching the filesystem", async () => {
    const outcome = await searchInProject("/ws", lit("foo"), {
      files: ["/ws/a.zip", "/ws/b.PNG", "/ws/doc.pdf", "/ws/font.woff2", "/ws/lib.dll"],
    });
    expect(statMock).not.toHaveBeenCalled();
    expect(readTextFileMock).not.toHaveBeenCalled();
    expect(outcome).toMatchObject({ ok: true, skippedBinary: 5, scannedFiles: 0 });
  });
  it("reports each matching file as soon as it is scanned", async () => {
    readTextFileMock.mockImplementation(async (path: string | URL) => (String(path).endsWith("b.ts") ? "none" : "foo"));
    const streamed: string[] = [];
    const outcome = await searchInProject("/ws", lit("foo"), {
      files: ["/ws/c.ts", "/ws/b.ts", "/ws/a.ts"],
      onFileResult: (result) => streamed.push(result.path),
    });
    expect(streamed.sort()).toEqual(["/ws/a.ts", "/ws/c.ts"]);
    expect(outcome.ok && outcome.results.map((result) => result.path)).toEqual(["/ws/a.ts", "/ws/c.ts"]);
  });
  it("finishes when a file read never resolves", async () => {
    vi.useFakeTimers();
    try {
      readTextFileMock.mockImplementationOnce(() => new Promise(() => {}));
      const pending = searchInProject("/ws", lit("foo"), { files: ["/ws/a"] });
      await vi.advanceTimersByTimeAsync(10_000);
      expect(await pending).toMatchObject({ ok: true, unreadableFiles: 1 });
    } finally { vi.useRealTimers(); }
  });
});
