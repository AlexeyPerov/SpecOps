import { describe, expect, it } from "vitest";
import { jsRegexToNative } from "./nativeSearchPattern";

describe("jsRegexToNative", () => {
  it("keeps ordinary syntax", () => {
    expect(jsRegexToNative("foo(bar|baz)+\\.ts$")).toBe("foo(bar|baz)+\\.ts$");
    expect(jsRegexToNative("\\p{L}+\\s*\\n")).toBe("\\p{L}+\\s*\\n");
    expect(jsRegexToNative("(?<year>\\d{4})")).toBe("(?<year>[0-9]{4})");
  });

  it("rewrites JavaScript's ASCII-only classes and boundaries", () => {
    expect(jsRegexToNative("\\w+\\b\\d\\D\\W\\B")).toBe(
      "[0-9A-Za-z_]+(?-u:\\b)[0-9][^0-9][^0-9A-Za-z_](?-u:\\B)",
    );
    expect(jsRegexToNative("[\\w.-]+@[\\d]")).toBe("[0-9A-Za-z_.-]+@[0-9]");
    expect(jsRegexToNative("[^\\]x]")).toBe("[^\\]x]");
  });

  it("translates escapes spelled differently", () => {
    expect(jsRegexToNative("a\\0b")).toBe("a\\x00b");
    expect(jsRegexToNative("\\u{1F600}")).toBe("\\x{1F600}");
    expect(jsRegexToNative("[\\b]")).toBe("[\\x08]");
  });

  it("rejects features only the JavaScript engine has", () => {
    for (const pattern of ["(?<=a)b", "(?<!a)b", "a(?=b)", "a(?!b)", "(a)\\1", "(?<n>a)\\k<n>", "\\cJ", "[^]", "[]", "[\\W]"]) {
      expect(jsRegexToNative(pattern), pattern).toBeNull();
    }
  });
});
