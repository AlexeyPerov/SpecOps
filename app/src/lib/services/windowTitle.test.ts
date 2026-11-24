import { describe, expect, it, vi } from "vitest";
import { APP_WINDOW_TITLE, composeWindowTitle, createWindowTitleSync } from "./windowTitle";

describe("composeWindowTitle", () => {
  it("joins the active tab and workspace name", () => {
    expect(composeWindowTitle({ tabLabel: "spec.md", workspaceRoot: "/Users/me/notes/proto" })).toBe(
      "spec.md — proto",
    );
  });

  it("falls back to whichever part exists, then the app name", () => {
    expect(composeWindowTitle({ tabLabel: "router.txt", workspaceRoot: null })).toBe("router.txt");
    expect(composeWindowTitle({ tabLabel: null, workspaceRoot: "/Users/me/notes/vibe" })).toBe("vibe");
    expect(composeWindowTitle({ tabLabel: "  ", workspaceRoot: undefined })).toBe(APP_WINDOW_TITLE);
  });

  it("does not repeat a tab label equal to the workspace name", () => {
    expect(composeWindowTitle({ tabLabel: "proto", workspaceRoot: "/x/proto" })).toBe("proto");
  });
});

describe("createWindowTitleSync", () => {
  it("skips repeated titles and retries after a failure", async () => {
    const setTitle = vi.fn().mockRejectedValueOnce(new Error("denied")).mockResolvedValue(undefined);
    const sync = createWindowTitleSync(setTitle);
    const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
    sync("a");
    await flush();
    sync("a");
    sync("a");
    await flush();
    expect(setTitle).toHaveBeenCalledTimes(2);
  });
});
