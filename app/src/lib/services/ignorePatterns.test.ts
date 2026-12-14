import { describe, expect, it } from "vitest";
import {
  compileSearchGlobs,
  isIgnoredEntry,
  isPathOrParentIgnored,
  parseIgnoreFile,
  splitGlobList,
  type IgnoreRuleSet,
} from "./ignorePatterns";

function rootSet(content: string, base = ""): IgnoreRuleSet {
  return { base, rules: parseIgnoreFile(content) };
}

describe("gitignore matching", () => {
  it("matches unanchored names at any depth, files and folders", () => {
    const sets = [rootSet("*.log\nbuild\n")];
    expect(isIgnoredEntry(sets, "debug.log", false)).toBe(true);
    expect(isIgnoredEntry(sets, "a/b/debug.log", false)).toBe(true);
    expect(isIgnoredEntry(sets, "build", true)).toBe(true);
    expect(isIgnoredEntry(sets, "src/build", true)).toBe(true);
    expect(isIgnoredEntry(sets, "src/build.ts", false)).toBe(false);
  });

  it("anchors patterns with a leading or middle slash", () => {
    const sets = [rootSet("/dist\ndocs/generated\n")];
    expect(isIgnoredEntry(sets, "dist", true)).toBe(true);
    expect(isIgnoredEntry(sets, "pkg/dist", true)).toBe(false);
    expect(isIgnoredEntry(sets, "docs/generated", true)).toBe(true);
    expect(isIgnoredEntry(sets, "x/docs/generated", true)).toBe(false);
  });

  it("applies directory-only patterns to folders only", () => {
    const sets = [rootSet("Library/\n")];
    expect(isIgnoredEntry(sets, "Library", true)).toBe(true);
    expect(isIgnoredEntry(sets, "Library", false)).toBe(false);
  });

  it("supports **, ?, character classes, comments and escapes", () => {
    const sets = [rootSet("# comment\n**/tmp/**\nlogs/**/*.txt\nfile?.md\n[Tt]emp/\n\\#hash\n")];
    expect(isIgnoredEntry(sets, "a/tmp/x/y.ts", false)).toBe(true);
    expect(isIgnoredEntry(sets, "logs/a/b/c.txt", false)).toBe(true);
    expect(isIgnoredEntry(sets, "logs/c.txt", false)).toBe(true);
    expect(isIgnoredEntry(sets, "file1.md", false)).toBe(true);
    expect(isIgnoredEntry(sets, "file12.md", false)).toBe(false);
    expect(isIgnoredEntry(sets, "Temp", true)).toBe(true);
    expect(isIgnoredEntry(sets, "temp", true)).toBe(true);
    expect(isIgnoredEntry(sets, "#hash", false)).toBe(true);
    expect(isIgnoredEntry(sets, "comment", false)).toBe(false);
  });

  it("lets later negations re-include, last match wins", () => {
    const sets = [rootSet("*.lock\n!app/package.lock\n")];
    expect(isIgnoredEntry(sets, "yarn.lock", false)).toBe(true);
    expect(isIgnoredEntry(sets, "app/package.lock", false)).toBe(false);
  });

  it("scopes nested ignore files to their folder, deeper files winning", () => {
    const sets = [rootSet("*.gen.ts\n"), rootSet("!keep.gen.ts\nlocal/\n", "pkg")];
    expect(isIgnoredEntry(sets, "a.gen.ts", false)).toBe(true);
    expect(isIgnoredEntry(sets, "pkg/keep.gen.ts", false)).toBe(false);
    expect(isIgnoredEntry(sets, "pkg/local", true)).toBe(true);
    expect(isIgnoredEntry(sets, "local", true)).toBe(false);
  });

  it("treats an ignored folder as hiding everything inside it", () => {
    const sets = [rootSet("Library/\n!Library/keep.txt\n")];
    expect(isPathOrParentIgnored(sets, "Library/keep.txt")).toBe(true);
    expect(isPathOrParentIgnored(sets, "Assets/a.cs")).toBe(false);
  });

  it("ignores blank lines, CRLF and trailing spaces", () => {
    const rules = parseIgnoreFile("\r\nfoo   \r\n\r\n");
    expect(rules).toHaveLength(1);
    expect(isIgnoredEntry([{ base: "", rules }], "foo", false)).toBe(true);
  });
});

describe("search include/exclude globs", () => {
  it("returns null for an empty field", () => {
    expect(compileSearchGlobs("")).toBeNull();
    expect(compileSearchGlobs(" , ")).toBeNull();
  });

  it("matches extensions and names at any depth", () => {
    const match = compileSearchGlobs("*.ts, *.svelte")!;
    expect(match("a.ts")).toBe(true);
    expect(match("src/lib/a.svelte")).toBe(true);
    expect(match("src/lib/a.js")).toBe(false);
  });

  it("covers everything inside a matching folder", () => {
    const match = compileSearchGlobs("test")!;
    expect(match("test/a.ts")).toBe(true);
    expect(match("src/test/deep/a.ts")).toBe(true);
    expect(match("src/testing/a.ts")).toBe(false);
  });

  it("anchors ./ and / patterns to the workspace root", () => {
    const match = compileSearchGlobs("./src/lib")!;
    expect(match("src/lib/a.ts")).toBe(true);
    expect(match("app/src/lib/a.ts")).toBe(false);
    expect(compileSearchGlobs("/docs")!("docs/a.md")).toBe(true);
  });

  it("supports **, braces and case-insensitive matching", () => {
    const match = compileSearchGlobs("src/**/*.{ts,TSX}")!;
    expect(match("src/a/b/c.tsx")).toBe(true);
    expect(match("pkg/src/c.ts")).toBe(true);
    expect(match("src/c.js")).toBe(false);
    expect(splitGlobList("a,{b,c},d")).toEqual(["a", "{b,c}", "d"]);
  });

  it("accepts Windows separators and trailing slashes", () => {
    const match = compileSearchGlobs("src\\lib\\")!;
    expect(match("src/lib/a.ts")).toBe(true);
  });
});
