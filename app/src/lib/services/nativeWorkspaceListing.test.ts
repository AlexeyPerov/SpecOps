import { describe, expect, it, vi } from "vitest";
import { isIgnoredEntry } from "./ignorePatterns";
import { ignoreRuleSetsFromFiles, listWorkspaceFilesNative } from "./nativeWorkspaceListing";

const result = {
  paths: ["/ws/b.ts", "/ws/A.md", "/ws/.github/ci.yml"],
  partialErrors: ["/ws/locked"],
  ignoreFiles: [
    { base: "pkg", name: ".gitignore", content: "out/\n" },
    { base: "", name: ".gitignore", content: "!keep.secret\n" },
    { base: "", name: "exclude", content: "*.secret\n" },
  ],
  truncated: false,
  cancelled: false,
  elapsedMs: 3,
};

describe("listWorkspaceFilesNative", () => {
  it("sends the catalog policy and returns sorted paths with ignore rules", async () => {
    const call = vi.fn(async () => result);
    const listing = await listWorkspaceFilesNative("/ws", {}, call as never);
    const args = (call.mock.calls[0] as unknown as [string, { request: Record<string, unknown> }])[1];
    expect(call).toHaveBeenCalledWith("workspace_list_files", expect.objectContaining({ jobId: expect.any(Number) }));
    expect(args.request).toMatchObject({ root: "/ws", useIgnoreFiles: true, maxEntries: 100_000 });
    expect(args.request.skipNames).toContain(".git");
    expect(args.request.skipDirNames).toContain("node_modules");
    expect(args.request.skipExtensions).toContain("zip");
    expect(args.request.skipExtensions).not.toContain("png");
    expect(listing.paths).toEqual(["/ws/.github/ci.yml", "/ws/A.md", "/ws/b.ts"]);
    expect(listing.partialErrors).toEqual(["/ws/locked"]);
    expect(listing.ignoreRuleSets?.map((set) => set.base)).toEqual(["", "pkg"]);
    // `.git/info/exclude` ranks below the root .gitignore, so its negation wins.
    expect(isIgnoredEntry(listing.ignoreRuleSets!, "keep.secret", false)).toBe(false);
    expect(isIgnoredEntry(listing.ignoreRuleSets!, "other.secret", false)).toBe(true);
    expect(isIgnoredEntry(listing.ignoreRuleSets!, "pkg/out", true)).toBe(true);
  });

  it("omits ignore rules when ignore files are off", async () => {
    const call = vi.fn(async () => ({ ...result, ignoreFiles: [] }));
    const listing = await listWorkspaceFilesNative("/ws", { respectIgnoreFiles: false }, call as never);
    expect((call.mock.calls[0] as unknown as [string, { request: { useIgnoreFiles: boolean } }])[1].request.useIgnoreFiles).toBe(false);
    expect(listing.ignoreRuleSets).toBeUndefined();
  });

  it("cancels the backend walk and reports a cancelled listing", async () => {
    let cancelled = false;
    let finish: (value: unknown) => void = () => {};
    const call = vi.fn((command: string) =>
      command === "workspace_list_files" ? new Promise((resolve) => { finish = resolve; }) : Promise.resolve());
    const run = listWorkspaceFilesNative("/ws", { isCancelled: () => cancelled }, call as never);
    cancelled = true;
    await vi.waitFor(() => expect(call).toHaveBeenCalledWith("workspace_search_cancel", expect.anything()));
    finish({ ...result, cancelled: true });
    await expect(run).resolves.toMatchObject({ cancelled: true, paths: [] });
  });

  it("turns backend errors into Error messages", async () => {
    const call = vi.fn(async () => {
      throw { kind: "invalidRoot", message: "The workspace folder is not available." };
    });
    await expect(listWorkspaceFilesNative("/ws", {}, call as never)).rejects.toThrow("The workspace folder is not available.");
  });

  it("drops empty rule sets", () => {
    expect(ignoreRuleSetsFromFiles([{ base: "", name: ".gitignore", content: "# only a comment\n" }])).toEqual([]);
  });
});
