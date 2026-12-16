import { describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import ProjectReplacePreviewDialog from "./ProjectReplacePreviewDialog.svelte";
import { mountComponent } from "./_testComponentMount";
import { computeFileMatches, type ProjectSearchResult } from "../services/projectSearch";
import { planFileReplace } from "../services/projectReplacePreview";
import { createSearchQuery } from "../editor/searchQuery";

const query = createSearchQuery({ text: "foo", replacement: "bar" });
const files: Record<string, string> = {
  "/ws/src/a.ts": "keep\nfoo one foo\nend",
  "/ws/b.ts": "foo",
};
const results: ProjectSearchResult[] = Object.entries(files).map(([path, content]) => ({
  path,
  matches: computeFileMatches(content, query),
}));

async function settle(): Promise<void> {
  for (let index = 0; index < 4; index += 1) {
    await Promise.resolve();
    await tick();
  }
}

function mountDialog(overrides: Record<string, unknown> = {}) {
  const loadPlan = vi.fn(async (result: ProjectSearchResult) => ({
    ok: true as const,
    unsaved: false,
    plan: planFileReplace(files[result.path]!, query),
  }));
  const onApply = vi.fn();
  const onCancel = vi.fn();
  const mounted = mountComponent(ProjectReplacePreviewDialog, {
    open: true,
    workspaceRoot: "/ws",
    results,
    find: "foo",
    replacement: "bar",
    loadPlan,
    onApply,
    onCancel,
    ...overrides,
  });
  return { ...mounted, loadPlan, onApply, onCancel };
}

describe("replace preview dialog", () => {
  it("shows the first file's diff with the replaced text marked", async () => {
    const { loadPlan } = mountDialog();
    await settle();
    expect(loadPlan).toHaveBeenCalledWith(results[0]);
    const dialog = document.querySelector("[role='dialog']")!;
    expect(dialog.querySelector(".rp-diff-title")?.textContent).toContain("src/a.ts");
    expect([...dialog.querySelectorAll(".rp-row-removed .rp-mark")].map((mark) => mark.textContent))
      .toEqual(["foo", "foo"]);
    expect([...dialog.querySelectorAll(".rp-row-added .rp-mark")].map((mark) => mark.textContent))
      .toEqual(["bar", "bar"]);
    expect(dialog.querySelector(".rp-diff-counts")?.textContent).toContain("−1");
    expect(dialog.querySelector("[data-replace-preview-apply]")?.textContent?.trim())
      .toBe("Replace 3 matches in 2 files");
  });

  it("opens on the requested file and moves between files with the arrow keys", async () => {
    const { loadPlan } = mountDialog({ initialPath: "/ws/b.ts" });
    await settle();
    expect(loadPlan).toHaveBeenLastCalledWith(results[1]);
    const list = document.querySelector<HTMLElement>("[role='listbox']")!;
    list.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
    await settle();
    expect(loadPlan).toHaveBeenLastCalledWith(results[0]);
    expect(document.querySelector("[aria-selected='true']")?.textContent).toContain("a.ts");
  });

  it("replaces only in the files left ticked", async () => {
    const { onApply } = mountDialog();
    await settle();
    const list = document.querySelector<HTMLElement>("[role='listbox']")!;
    // Space leaves the selected (first) file out.
    list.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true }));
    await tick();
    const apply = document.querySelector<HTMLButtonElement>("[data-replace-preview-apply]")!;
    expect(apply.textContent?.trim()).toBe("Replace 1 match in 1 file");
    apply.click();
    expect(onApply).toHaveBeenCalledWith(["/ws/b.ts"]);
    const boxes = document.querySelectorAll<HTMLInputElement>(".rp-file input[type='checkbox']");
    boxes[1]!.click();
    await tick();
    expect(apply.disabled).toBe(true);
  });

  it("explains a file it cannot preview", async () => {
    mountDialog({
      loadPlan: vi.fn(async () => ({ ok: false as const, reason: "The file changed since the search." })),
    });
    await settle();
    expect(document.querySelector(".rp-diff-error")?.textContent).toBe("The file changed since the search.");
  });

  it("cancels with Escape", async () => {
    const { onCancel } = mountDialog();
    await settle();
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(onCancel).toHaveBeenCalledOnce();
  });
});
