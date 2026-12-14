import { describe, expect, it, vi } from "vitest";
import { createSearchQuery } from "../editor/searchQuery";
import { searchWorkspaceNative, type NativeSearchBridge } from "./nativeWorkspaceSearch";

const match = { line: 1, column: 1, length: 3, from: 0, to: 3, lineText: "foo" };
const summary = {
  scannedFiles: 3, skippedLarge: 0, skippedBinary: 1, unreadableFiles: 0,
  totalMatches: 2, truncated: false, cancelled: false, elapsedMs: 12,
};

function fakeBridge(run: (args: Record<string, unknown>, emit: (event: unknown) => void) => Promise<unknown>) {
  let emit: (event: unknown) => void = () => {};
  const invoke = vi.fn(async (command: string, args: Record<string, unknown>) => {
    if (command === "workspace_search") return run(args, emit);
    return undefined;
  });
  const bridge: NativeSearchBridge = {
    invoke: invoke as NativeSearchBridge["invoke"],
    createChannel: (onMessage) => {
      emit = onMessage as (event: unknown) => void;
      return { channel: true };
    },
  };
  return { bridge, invoke };
}

describe("searchWorkspaceNative", () => {
  it("sends the file policy and streams results in path order", async () => {
    const streamed: string[] = [];
    const progress: number[] = [];
    const { bridge, invoke } = fakeBridge(async (_args, emit) => {
      emit({ kind: "files", results: [{ path: "/ws/b.ts", matches: [match] }] });
      emit({ kind: "progress", scanned: 3 });
      emit({ kind: "files", results: [{ path: "/ws/a.ts", matches: [match] }] });
      return summary;
    });
    const outcome = await searchWorkspaceNative(
      "/ws",
      createSearchQuery({ text: "foo", wholeWord: true }),
      { include: "*.ts", exclude: "vendor", useIgnoreFiles: false, onFileResult: (r) => streamed.push(r.path), onProgress: (n) => progress.push(n) },
      bridge,
    );
    const request = (invoke.mock.calls[0]![1] as { request: Record<string, unknown> }).request;
    expect(request).toMatchObject({
      root: "/ws", pattern: "foo", isRegex: false, wholeWord: true, useIgnoreFiles: false,
      maxFileBytes: 4 * 1024 * 1024, maxMatches: 10_000,
    });
    expect(request.include).toEqual(["^(?:.*/)?[^/]*\\.ts$"]);
    expect(request.exclude).toEqual(["^(?:.*/)?vendor$"]);
    expect(request.skipNames).toContain(".git");
    expect(request.skipDirNames).toContain("node_modules");
    expect(request.skipExtensions).toEqual(expect.arrayContaining(["png", "pdf", "zip"]));
    expect(streamed).toEqual(["/ws/b.ts", "/ws/a.ts"]);
    expect(progress).toEqual([3]);
    expect(outcome).toMatchObject({ kind: "done", scannedFiles: 3, skippedBinary: 1, elapsedMs: 12 });
    expect(outcome.kind === "done" && outcome.results.map((r) => r.path)).toEqual(["/ws/a.ts", "/ws/b.ts"]);
  });

  it("translates regex queries and falls back when the native engine cannot express them", async () => {
    const { bridge, invoke } = fakeBridge(async () => ({ ...summary, totalMatches: 0 }));
    await searchWorkspaceNative("/ws", createSearchQuery({ text: "\\w+", regexp: true }), {}, bridge);
    expect((invoke.mock.calls[0]![1] as { request: { pattern: string } }).request.pattern).toBe("[0-9A-Za-z_]+");

    invoke.mockClear();
    const lookbehind = await searchWorkspaceNative("/ws", createSearchQuery({ text: "(?<=a)b", regexp: true }), {}, bridge);
    expect(lookbehind.kind).toBe("unsupported");
    expect(invoke).not.toHaveBeenCalled();

    const rejected = fakeBridge(async () => {
      throw { kind: "invalidPattern", message: "unsupported" };
    });
    const outcome = await searchWorkspaceNative("/ws", createSearchQuery({ text: "x", regexp: true }), {}, rejected.bridge);
    expect(outcome).toEqual({ kind: "unsupported", reason: "unsupported" });
  });

  it("reports other failures as errors", async () => {
    const { bridge } = fakeBridge(async () => {
      throw { kind: "invalidRoot", message: "The workspace folder is not available." };
    });
    await expect(searchWorkspaceNative("/ws", createSearchQuery({ text: "x" }), {}, bridge))
      .rejects.toThrow("The workspace folder is not available.");
  });

  it("asks the backend to cancel once the caller is no longer interested", async () => {
    let cancelled = false;
    let finish: (value: unknown) => void = () => {};
    const { bridge, invoke } = fakeBridge(() => new Promise((resolve) => { finish = resolve; }));
    const run = searchWorkspaceNative("/ws", createSearchQuery({ text: "x" }), { isCancelled: () => cancelled }, bridge);
    cancelled = true;
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith("workspace_search_cancel", expect.objectContaining({ searchId: expect.any(Number) })));
    finish({ ...summary, totalMatches: 0, cancelled: true });
    await expect(run).resolves.toMatchObject({ kind: "done", cancelled: true });
  });

  it("waits for results still in flight when the command returns first", async () => {
    let emit: (event: unknown) => void = () => {};
    const { bridge } = fakeBridge(async (_args, send) => {
      emit = send;
      return summary;
    });
    const run = searchWorkspaceNative("/ws", createSearchQuery({ text: "foo" }), {}, bridge);
    await new Promise((resolve) => setTimeout(resolve, 10));
    emit({ kind: "files", results: [{ path: "/ws/a.ts", matches: [match, match] }] });
    const outcome = await run;
    expect(outcome.kind === "done" && outcome.results).toHaveLength(1);
  });
});
