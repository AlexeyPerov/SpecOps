import { beforeEach, describe, expect, it, vi } from "vitest";
import { appState } from "../state/appState";
import { createAppShellProjectTreeHandlers } from "./appShellProjectTreeHandlers";
import type { createProjectTreeController } from "./projectTreeController";

vi.mock("../state/chatStore", () => ({ chatStore: { runAccessPreflight: vi.fn() } }));

describe("project tree workspace restore", () => {
  beforeEach(() => appState.resetAppState());

  function setup() {
    appState.addWorkspace("/a");
    appState.updateActiveWorkspaceLayout({ expandedProjectTreePaths: ["/a/folder"] });
    appState.addWorkspace("/b");
    appState.updateActiveWorkspaceLayout({ expandedProjectTreePaths: ["/b/other"] });
    let activeRoot = "/a";
    const pending: Array<() => void> = [];
    const loadProjectTreeRoot = vi.fn(() => new Promise<void>((resolve) => pending.push(resolve)));
    const restoreExpandedPaths = vi.fn(async () => {});
    const handlers = createAppShellProjectTreeHandlers({
      getActiveWorkspaceRoot: () => activeRoot,
      getIsSessionTabActive: () => false,
      getCurrentWindowId: () => "main",
      notify: vi.fn(),
      projectTreeController: { loadProjectTreeRoot, restoreExpandedPaths } as unknown as ReturnType<typeof createProjectTreeController>,
    });
    return { handlers, pending, restoreExpandedPaths, setRoot: (root: string) => { activeRoot = root; } };
  }

  it("reads the loaded workspace layout even when another context is active after await", async () => {
    const { handlers, pending, restoreExpandedPaths } = setup();
    const loading = handlers.loadProjectTreeRoot();
    // B is active in appState; A's load must never consume B's tree preferences.
    pending[0]();
    await loading;
    expect(restoreExpandedPaths).toHaveBeenCalledExactlyOnceWith("/a", ["/a/folder"]);
  });

  it("discards stale restores during A → B → A, including an older load of the same root", async () => {
    const { handlers, pending, restoreExpandedPaths, setRoot } = setup();
    const firstA = handlers.loadProjectTreeRoot();
    setRoot("/b");
    const loadingB = handlers.loadProjectTreeRoot();
    setRoot("/a");
    const secondA = handlers.loadProjectTreeRoot();
    pending[2]();
    await secondA;
    pending[1]();
    await loadingB;
    pending[0]();
    await firstA;
    expect(restoreExpandedPaths).toHaveBeenCalledExactlyOnceWith("/a", ["/a/folder"]);
  });
});
