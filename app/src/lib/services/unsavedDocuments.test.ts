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

  it("edits through a mounted editor so the change can be undone there", () => {
    const replaceAll = vi.fn(() => ({ ok: true as const, value: 2 }));
    const setContent = vi.fn();
    const count = replaceInOpenDocument("ctx" as never, "doc", query, {
      getHost: () => ({ actions: { search: { replaceAll } } }) as never,
      getContent: () => "foo foo",
      setContent,
    });
    expect(count).toBe(2);
    expect(replaceAll).toHaveBeenCalledWith(query);
    expect(setContent).not.toHaveBeenCalled();
  });

  it("updates the stored text when no editor shows the document", () => {
    const setContent = vi.fn();
    const deps = { getHost: () => null, getContent: () => "foo x foo", setContent };
    expect(replaceInOpenDocument("ctx" as never, "doc", query, deps)).toBe(2);
    expect(setContent).toHaveBeenCalledWith("ctx", "doc", "bar x bar");
    setContent.mockClear();
    expect(replaceInOpenDocument("ctx" as never, "doc", query, { ...deps, getContent: () => "none" })).toBe(0);
    expect(replaceInOpenDocument("ctx" as never, "doc", query, { ...deps, getContent: () => null })).toBe(0);
    expect(setContent).not.toHaveBeenCalled();
  });
});
