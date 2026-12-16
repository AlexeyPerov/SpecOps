import { describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import ProjectSearchPanel from "./ProjectSearchPanel.svelte";
import ProjectSearchPanelHarness from "./ProjectSearchPanel.harness.svelte";
import { mountComponent } from "./_testComponentMount";

describe("workspace search panel", () => {
  it("shows one progress label and an enabled Stop action", async () => {
    const onRunSearch = vi.fn();
    const { host } = mountComponent(ProjectSearchPanel, { query: "foo", running: true, status: "Searching… 1 files", onRunSearch });
    await tick();
    expect(host.textContent?.match(/Searching/g)).toHaveLength(1);
    const stop = [...host.querySelectorAll("button")].find(button => button.textContent?.trim() === "Stop")!;
    expect(stop.disabled).toBe(false);
    stop.click();
    expect(onRunSearch).toHaveBeenCalledOnce();
    host.querySelector("input")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(onRunSearch).toHaveBeenCalledOnce();
  });
  it("explains search-as-you-type and scope before the first search", () => {
    const { host } = mountComponent(ProjectSearchPanel, { workspaceRoot: "/ws" });
    expect(host.textContent).toContain("Type to search saved files");
    expect(host.textContent).toContain("Skips files in .gitignore, binary files");
  });
  it("highlights a match far into a long line and displays a relative file path", () => {
    const { host } = mountComponent(ProjectSearchPanel, {
      workspaceRoot: "/ws", query: "needle", results: [{ path: "/ws/src/a.ts", matches: [{
        from: 2000, to: 2006, column: 2001, line: 1, length: 6, lineText: "x".repeat(2000) + "needle suffix",
      }] }],
    });
    expect(host.querySelector(".ps-file-name")?.textContent).toBe("a.ts");
    expect(host.querySelector(".ps-file-dir")?.textContent).toBe("src");
    expect(host.querySelector("mark")?.textContent).toBe("needle");
    expect(host.querySelector(".ps-match-text")!.textContent!.length).toBeLessThan(200);
  });

  const match = (line: number, column: number, text: string) => ({
    line, column, length: 3, lineText: text, from: line * 100 + column, to: line * 100 + column + 3,
  });
  const twoFiles = [
    { path: "/ws/src/a.ts", matches: [match(1, 1, "foo a"), match(4, 3, "x foo")] },
    { path: "/ws/b.ts", matches: [match(2, 1, "foo b")] },
  ];

  it("opens a clicked match at its column, keeping focus in the list", () => {
    const onOpenResult = vi.fn();
    const { host } = mountComponent(ProjectSearchPanel, {
      workspaceRoot: "/ws", query: "foo", results: twoFiles, onOpenResult,
    });
    const matches = host.querySelectorAll<HTMLButtonElement>(".ps-match");
    matches[1]!.click();
    expect(onOpenResult).toHaveBeenCalledWith("/ws/src/a.ts", { line: 4, column: 3, length: 3 }, { focusEditor: false });
  });

  it("navigates results with the arrow keys and opens with Enter", async () => {
    const onOpenResult = vi.fn();
    const { host } = mountComponent(ProjectSearchPanel, {
      workspaceRoot: "/ws", query: "foo", results: twoFiles, onOpenResult,
    });
    await tick();
    const input = host.querySelector<HTMLInputElement>("input")!;
    input.focus();
    const key = (key: string) => (document.activeElement as HTMLElement).dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
    );
    key("ArrowDown");
    expect((document.activeElement as HTMLElement).dataset.psRow).toBe("file");
    key("ArrowDown");
    key("ArrowDown");
    expect(document.activeElement?.textContent).toContain("x foo");
    key("Enter");
    expect(onOpenResult).toHaveBeenCalledWith("/ws/src/a.ts", { line: 4, column: 3, length: 3 }, { focusEditor: true });
    // Left from a match goes to its file; Left again collapses it.
    key("ArrowLeft");
    expect((document.activeElement as HTMLElement).dataset.psFile).toBe("/ws/src/a.ts");
    key("ArrowLeft");
    await tick();
    expect(host.querySelectorAll(".ps-match")).toHaveLength(1);
    key("ArrowUp");
    expect(document.activeElement).toBe(input);
  });

  it("keeps collapsed files collapsed while more results stream in", async () => {
    let setResults: (next: typeof twoFiles) => void = () => {};
    const { host } = mountComponent(ProjectSearchPanelHarness, {
      initialResults: [twoFiles[0]!],
      expose: (setter: (next: typeof twoFiles) => void) => { setResults = setter; },
    });
    await tick();
    host.querySelector<HTMLButtonElement>(".ps-file")!.click();
    await tick();
    expect(host.querySelectorAll(".ps-match")).toHaveLength(0);
    setResults(twoFiles);
    await tick();
    // a.ts stays collapsed; only b.ts's match is shown.
    expect(host.querySelectorAll(".ps-match")).toHaveLength(1);
  });

  it("edits include/exclude patterns and the ignore-files toggle from the details row", async () => {
    const onFiltersChange = vi.fn();
    const { host } = mountComponent(ProjectSearchPanel, {
      workspaceRoot: "/ws", query: "foo", onFiltersChange,
      filters: { include: "", exclude: "", useIgnoreFiles: true },
    });
    expect(host.querySelector("input[aria-label='Files to include']")).toBeNull();
    host.querySelector<HTMLButtonElement>("[data-ps-details-toggle]")!.click();
    await tick();
    const include = host.querySelector<HTMLInputElement>("input[aria-label='Files to include']")!;
    include.value = "*.ts";
    include.dispatchEvent(new Event("input", { bubbles: true }));
    expect(onFiltersChange).toHaveBeenCalledWith({ include: "*.ts" });
    const exclude = host.querySelector<HTMLInputElement>("input[aria-label='Files to exclude']")!;
    exclude.value = "vendor";
    exclude.dispatchEvent(new Event("input", { bubbles: true }));
    expect(onFiltersChange).toHaveBeenCalledWith({ exclude: "vendor" });
    const ignoreToggle = [...host.querySelectorAll("button")].find((button) => button.textContent?.trim() === ".gitignore")!;
    expect(ignoreToggle.getAttribute("aria-pressed")).toBe("true");
    ignoreToggle.click();
    expect(onFiltersChange).toHaveBeenCalledWith({ useIgnoreFiles: false });
  });

  it("reveals the filter rows when opened with a folder scope", async () => {
    const { host } = mountComponent(ProjectSearchPanel, {
      workspaceRoot: "/ws", focusNonce: 1,
      filters: { include: "./src/lib", exclude: "", useIgnoreFiles: true },
    });
    await tick();
    expect(host.querySelector<HTMLInputElement>("input[aria-label='Files to include']")?.value).toBe("./src/lib");
    expect(host.querySelector("[data-ps-details-toggle]")?.classList.contains("search-control-btn-active")).toBe(true);
  });

  it("moves between the bottom and the side and sizes itself for each", () => {
    const onDockChange = vi.fn();
    const bottom = mountComponent(ProjectSearchPanel, { workspaceRoot: "/ws", dock: "bottom" as const, heightPx: 240, onDockChange });
    const bottomPanel = bottom.host.querySelector<HTMLElement>(".project-search-panel")!;
    expect(bottomPanel.classList.contains("project-search-panel-side")).toBe(false);
    expect(bottomPanel.getAttribute("style")).toContain("--panel-height: 240px");
    bottom.host.querySelector<HTMLButtonElement>("[data-ps-dock-toggle]")!.click();
    expect(onDockChange).toHaveBeenCalledWith("side");

    const side = mountComponent(ProjectSearchPanel, { workspaceRoot: "/ws", dock: "side" as const, widthPx: 420, onDockChange });
    const sidePanel = side.host.querySelector<HTMLElement>(".project-search-panel")!;
    expect(sidePanel.classList.contains("project-search-panel-side")).toBe(true);
    expect(sidePanel.getAttribute("style")).toContain("--panel-width: 420px");
    expect(side.host.querySelector("[role='separator']")?.getAttribute("aria-orientation")).toBe("vertical");
    side.host.querySelector<HTMLButtonElement>("[data-ps-dock-toggle]")!.click();
    expect(onDockChange).toHaveBeenLastCalledWith("bottom");
  });

  it("marks files whose results come from unsaved editor text", () => {
    const { host } = mountComponent(ProjectSearchPanel, {
      workspaceRoot: "/ws", query: "foo",
      results: [
        { path: "/ws/a.ts", unsaved: true, matches: [match(1, 1, "foo")] },
        { path: "/ws/b.ts", matches: [match(1, 1, "foo")] },
      ],
    });
    const rows = host.querySelectorAll(".ps-file");
    expect(rows[0]!.querySelector(".ps-file-unsaved")?.getAttribute("title")).toContain("Unsaved changes");
    expect(rows[1]!.querySelector(".ps-file-unsaved")).toBeNull();
  });

  function replaceActionsMock() {
    return { preview: vi.fn(), replace: vi.fn(), dismiss: vi.fn() };
  }

  it("shows each match as it would read after the replace, with row actions", async () => {
    const replaceActions = replaceActionsMock();
    const { host } = mountComponent(ProjectSearchPanel, {
      workspaceRoot: "/ws", query: "foo", replaceValue: "bar", results: twoFiles, replaceActions,
    });
    await tick();
    expect(host.querySelector(".ps-hit-new")).toBeNull();
    expect(host.querySelector("[data-ps-action='replace']")).toBeNull();
    host.querySelector<HTMLButtonElement>("button[title='Show replace']")!.click();
    await tick();
    const first = host.querySelector(".ps-match-text")!;
    expect(first.querySelector(".ps-hit-old")?.textContent).toBe("foo");
    expect(first.querySelector(".ps-hit-new")?.textContent).toBe("bar");

    const fileRow = host.querySelector(".ps-file")!.parentElement!;
    fileRow.querySelector<HTMLButtonElement>("[data-ps-action='replace']")!.click();
    expect(replaceActions.replace).toHaveBeenCalledWith("/ws/src/a.ts");
    fileRow.querySelector<HTMLButtonElement>("[data-ps-action='preview']")!.click();
    expect(replaceActions.preview).toHaveBeenCalledWith("/ws/src/a.ts");
    const matchRow = host.querySelectorAll(".ps-match")[1]!.parentElement!;
    matchRow.querySelector<HTMLButtonElement>("[data-ps-action='replace']")!.click();
    expect(replaceActions.replace).toHaveBeenCalledWith("/ws/src/a.ts", 403);
    matchRow.querySelector<HTMLButtonElement>("[data-ps-action='dismiss']")!.click();
    expect(replaceActions.dismiss).toHaveBeenCalledWith("/ws/src/a.ts", 403);
    host.querySelector<HTMLButtonElement>("[data-project-replace-preview]")!.click();
    expect(replaceActions.preview).toHaveBeenLastCalledWith();
  });

  it("dismisses the focused row with Delete and replaces it with Mod+Enter", async () => {
    const replaceActions = replaceActionsMock();
    const { host } = mountComponent(ProjectSearchPanel, {
      workspaceRoot: "/ws", query: "foo", replaceValue: "bar", results: twoFiles, replaceActions,
    });
    await tick();
    const row = host.querySelectorAll<HTMLButtonElement>(".ps-match")[0]!;
    row.focus();
    row.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true }));
    expect(replaceActions.dismiss).toHaveBeenCalledWith("/ws/src/a.ts", 101);
    // Replace needs replace mode on.
    row.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true }));
    expect(replaceActions.replace).not.toHaveBeenCalled();
    host.querySelector<HTMLButtonElement>("button[title='Show replace']")!.click();
    await tick();
    host.querySelectorAll<HTMLButtonElement>(".ps-match")[0]!.focus();
    document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true }));
    expect(replaceActions.replace).toHaveBeenCalledWith("/ws/src/a.ts", 101);
  });

  it("hides row actions while a search runs", () => {
    const { host } = mountComponent(ProjectSearchPanel, {
      workspaceRoot: "/ws", query: "foo", results: twoFiles, running: true, replaceActions: replaceActionsMock(),
    });
    expect(host.querySelector(".ps-row-actions")).toBeNull();
  });
});
