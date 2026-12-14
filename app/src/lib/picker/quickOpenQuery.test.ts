import { describe, expect, it } from "vitest";
import { parseQuickOpenQuery } from "./quickOpenQuery";

describe("parseQuickOpenQuery", () => {
  it("strips a :line or :line:column suffix", () => {
    expect(parseQuickOpenQuery("app.ts:42")).toEqual({ text: "app.ts", line: 42, column: null });
    expect(parseQuickOpenQuery("app.ts:42:7")).toEqual({ text: "app.ts", line: 42, column: 7 });
    expect(parseQuickOpenQuery("src/app.ts:42:")).toEqual({ text: "src/app.ts", line: 42, column: null });
  });

  it("leaves other queries untouched", () => {
    expect(parseQuickOpenQuery("app.ts")).toEqual({ text: "app.ts", line: null, column: null });
    expect(parseQuickOpenQuery("v2")).toEqual({ text: "v2", line: null, column: null });
    expect(parseQuickOpenQuery("a:b")).toEqual({ text: "a:b", line: null, column: null });
  });

  it("ignores line 0", () => {
    expect(parseQuickOpenQuery("app.ts:0")).toEqual({ text: "app.ts", line: null, column: null });
  });
});
