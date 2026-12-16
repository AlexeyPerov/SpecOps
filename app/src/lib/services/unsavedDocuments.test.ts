import { beforeEach, describe, expect, it, vi } from "vitest";
import { appState } from "../state/appState";
import { createSearchQuery } from "../editor/searchQuery";
import { collectUnsavedWorkspaceDocuments, replaceInOpenDocument } from "./unsavedDocuments";

vi.mock("./themeStore", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./themeStore")>();
  return {
    ...actual,
    loadThemeFile: vi.fn().mockResolvedValue(actual.defaultThemeFile),
    saveThemeFile: vi.fn().mockResolvedValue(undefined),
  };
});

function documentIdFor(path: string): string {
  return appState.getActiveDocuments().find((document) => document.filePath === path)!.id;
}

describe("collectUnsavedWorkspaceDocuments", () => {
  beforeEach(() => {
    appState.resetAppState();
  });

  it("returns edited text documents inside the workspace only", () => {
    appState.openFileInTab("/ws/a.ts", "saved a");
    appState.openFileInTab("/ws/b.ts", "saved b");
    appState.openFileInTab("/elsewhere/c.ts", "saved c");
    appState.setDocumentContent(documentIdFor("/ws/a.ts"), "edited a");
    appState.setDocumentContent(documentIdFor("/elsewhere/c.ts"), "edited c");
    const unsaved = collectUnsavedWorkspaceDocuments(appState.getSnapshot(), "/ws");
    expect(unsaved).toEqual([
      expect.objectContaining({ path: "/ws/a.ts", content: "edited a", documentId: documentIdFor("/ws/a.ts") }),
    ]);
  });

  it("ignores documents edited back to their saved text", () => {
    appState.openFileInTab("/ws/a.ts", "same");
    appState.setDocumentContent(documentIdFor("/ws/a.ts"), "changed");
    appState.setDocumentContent(documentIdFor("/ws/a.ts"), "same");
    expect(collectUnsavedWorkspaceDocuments(appState.getSnapshot(), "/ws")).toEqual([]);
  });
});

describe("replaceInOpenDocument", () => {
  const query = createSearchQuery({ text: "foo", replacement: "bar" });

  function hostWith(text: string, replaceAll: ReturnType<typeof vi.fn>) {
    return {
      actions: { search: { replaceAll } },
      queries: { document: { getDocumentContent: () => ({ ok: true as const, value: text }) } },
    } as never;
  }

  it("edits through a mounted editor so the change can be undone there", () => {
    const replaceAll = vi.fn(() => ({ ok: true as const, value: 2 }));
    const setContent = vi.fn();
    const outcome = replaceInOpenDocument("ctx" as never, "doc", query, {
      getHost: () => hostWith("foo foo", replaceAll),
      getContent: () => "stale store text",
      setContent,
    });
    expect(outcome).toEqual({
      ok: true,
      count: 2,
      content: "bar bar",
      changes: [{ from: 0, to: 3, insert: "bar" }, { from: 4, to: 7, insert: "bar" }],
    });
    expect(replaceAll).toHaveBeenCalledWith(query, undefined);
    expect(setContent).not.toHaveBeenCalled();
  });

  it("updates the stored text when no editor shows the document", () => {
    const setContent = vi.fn();
    const deps = { getHost: () => null, getContent: () => "foo x foo", setContent };
    expect(replaceInOpenDocument("ctx" as never, "doc", query, deps)).toMatchObject({ ok: true, count: 2 });
    expect(setContent).toHaveBeenCalledWith("ctx", "doc", "bar x bar");
    setContent.mockClear();
    expect(replaceInOpenDocument("ctx" as never, "doc", query, { ...deps, getContent: () => "none" }))
      .toEqual({ ok: false, reason: "no-matches" });
    expect(replaceInOpenDocument("ctx" as never, "doc", query, { ...deps, getContent: () => null }))
      .toEqual({ ok: false, reason: "gone" });
    expect(setContent).not.toHaveBeenCalled();
  });

  it("replaces only the listed matches, and nothing when one of them moved", () => {
    const setContent = vi.fn();
    const deps = { getHost: () => null, getContent: () => "foo x foo", setContent };
    expect(replaceInOpenDocument("ctx" as never, "doc", query, deps, { onlyAt: new Set([6]) }))
      .toMatchObject({ ok: true, count: 1, content: "foo x bar" });
    expect(setContent).toHaveBeenCalledWith("ctx", "doc", "foo x bar");
    setContent.mockClear();
    expect(replaceInOpenDocument("ctx" as never, "doc", query, deps, { onlyAt: new Set([0, 5]) }))
      .toEqual({ ok: false, reason: "stale" });
    expect(setContent).not.toHaveBeenCalled();
  });
});
