import { afterEach, describe, expect, it, vi } from "vitest";
import { EditorSelection, EditorState, Transaction } from "@codemirror/state";
import { undo, undoDepth } from "@codemirror/commands";
import { foldEffect, foldedRanges } from "@codemirror/language";
import { createEditorDocumentSessionCache } from "./editorDocumentSessionCache";
import { createEditorWorkbenchRuntime } from "./editorWorkbenchRuntime";
import {
  createEditorViewController,
  type EditorViewController,
  type EditorViewControllerProps,
} from "./editorViewController";
import { dispatchUserEdit } from "./codeMirrorFixture";
import { bookmarkField, toggleBookmarkEffect } from "./editorBookmarks";
import { getSearchScope, setSearchScopeEffect } from "./searchScope";
import {
  storeOriginAnnotation,
  transactionHasStoreOrigin,
} from "./editorTransactions";

function baseProps(
  overrides: Partial<EditorViewControllerProps> = {},
): EditorViewControllerProps {
  return {
    content: "document-a",
    documentId: "doc-a",
    contextId: "tabs-default",
    paneId: "pane-1",
    scrollTop: 0,
    wrapLines: false,
    zoomPercent: 100,
    language: "plaintext",
    decoratePlaintextSymbols: true,
    showMinimap: false,
    showFoldGutter: true,
    autoClosePairs: true,
    autoSuggest: false,
    enabledSnippets: [],
    ...overrides,
  };
}

describe("createEditorViewController", () => {
  let controller: EditorViewController | undefined;
  let parent: HTMLDivElement | undefined;

  afterEach(() => {
    controller?.destroy();
    controller = undefined;
    parent?.remove();
    parent = undefined;
    expect(document.body.querySelector(".cm-editor")).toBeNull();
  });

  function mountController(
    props: EditorViewControllerProps = baseProps(),
    options: {
      onDocumentDirty?: (content: string) => void;
      onScrollTopChange?: (documentId: string, scrollTop: number) => void;
      maxEntries?: number;
    } = {},
  ) {
    const sessionCache = createEditorDocumentSessionCache({
      maxEntries: options.maxEntries,
    });
    const workbench = createEditorWorkbenchRuntime({
      getActiveContextId: () => props.contextId,
      getActivePaneId: () => props.paneId,
      getActiveDocumentId: () => props.documentId,
    });
    const dirty = options.onDocumentDirty ?? vi.fn();
    const scroll = options.onScrollTopChange ?? vi.fn();
    controller = createEditorViewController({
      workbench,
      sessionCache,
      onStatusMessage: () => {},
      onDocumentDirty: dirty,
      onScrollTopChange: scroll,
    });
    parent = document.createElement("div");
    document.body.appendChild(parent);
    controller.update(props);
    controller.mount(parent);
    return { controller, sessionCache, workbench, dirty, scroll };
  }

  it("reports user edits and ignores store-origin replacements", () => {
    const dirty = vi.fn();
    mountController(baseProps(), { onDocumentDirty: dirty });
    const view = controller!.getView()!;

    dispatchUserEdit(view, {
      changes: { from: 10, to: 10, insert: "-edited" },
    });
    expect(dirty).toHaveBeenCalledTimes(1);
    expect(dirty).toHaveBeenCalledWith("document-a-edited");

    dirty.mockClear();
    controller!.update(
      baseProps({ content: "external-reload" }),
    );
    expect(dirty).not.toHaveBeenCalled();
    expect(view.state.doc.toString()).toBe("external-reload");
  });

  it("publishes every document change, user or store, for live match counts", () => {
    const { workbench } = mountController();
    const changes = vi.fn();
    workbench.subscribeDocumentChange(changes);
    dispatchUserEdit(controller!.getView()!, { changes: { from: 0, to: 0, insert: "x" } });
    expect(changes).toHaveBeenCalledTimes(1);
    controller!.update(baseProps({ content: "external-reload" }));
    expect(changes).toHaveBeenCalledTimes(2);
  });

  it("restores selection and undo history across A → B → A", () => {
    mountController();
    const view = controller!.getView()!;

    view.dispatch({
      selection: EditorSelection.range(2, 8),
    });
    dispatchUserEdit(view, {
      changes: { from: 10, to: 10, insert: "-edited" },
    });
    const selectionAfterA = {
      from: view.state.selection.main.from,
      to: view.state.selection.main.to,
    };
    expect(view.state.doc.toString()).toBe("document-a-edited");

    controller!.update(
      baseProps({
        content: "document-b",
        documentId: "doc-b",
      }),
    );
    expect(view.state.doc.toString()).toBe("document-b");
    view.dispatch({ selection: EditorSelection.cursor(9) });
    dispatchUserEdit(view, {
      changes: { from: 0, to: 0, insert: "x" },
    });
    expect(view.state.doc.toString()).toBe("xdocument-b");

    controller!.update(
      baseProps({
        content: "document-a-edited",
        documentId: "doc-a",
      }),
    );

    expect(view.state.doc.toString()).toBe("document-a-edited");
    expect(view.state.selection.main.from).toBe(selectionAfterA.from);
    expect(view.state.selection.main.to).toBe(selectionAfterA.to);

    undo(view);
    expect(view.state.doc.toString()).toBe("document-a");
  });

  it("drops a find-in-selection scope when the document is switched away", () => {
    mountController();
    const view = controller!.getView()!;
    view.dispatch({ effects: setSearchScopeEffect.of([{ from: 0, to: 8 }]) });
    expect(getSearchScope(view.state)).toEqual([{ from: 0, to: 8 }]);

    controller!.update(baseProps({ content: "document-b", documentId: "doc-b" }));
    controller!.update(baseProps());
    expect(view.state.doc.toString()).toBe("document-a");
    expect(getSearchScope(view.state)).toEqual([]);
  });

  it("does not resurrect stale cached content after external reload of inactive doc", () => {
    const { sessionCache } = mountController();
    const view = controller!.getView()!;

    dispatchUserEdit(view, {
      changes: { from: 10, to: 10, insert: "-old" },
    });
    expect(view.state.doc.toString()).toBe("document-a-old");

    controller!.update(
      baseProps({ content: "document-b", documentId: "doc-b" }),
    );
    expect(sessionCache.has({ contextId: "tabs-default", paneId: "pane-1", documentId: "doc-a" })).toBe(true);

    // Simulate disk reload invalidation for inactive A.
    sessionCache.invalidateDocument("doc-a");
    controller!.update(
      baseProps({
        content: "document-a-reloaded",
        documentId: "doc-a",
      }),
    );

    expect(view.state.doc.toString()).toBe("document-a-reloaded");
    undo(view);
    // Fresh session after invalidation — undo must not revive pre-reload content.
    expect(view.state.doc.toString()).toBe("document-a-reloaded");
  });

  it("flushes scroll once on document switch", () => {
    const scroll = vi.fn();
    mountController(baseProps({ scrollTop: 0 }), { onScrollTopChange: scroll });
    const view = controller!.getView()!;
    // jsdom may not persist scrollTop; still verify a forced flush occurs once.
    Object.defineProperty(view.scrollDOM, "scrollTop", {
      configurable: true,
      get: () => 40,
      set: () => {},
    });

    controller!.update(
      baseProps({
        content: "document-b",
        documentId: "doc-b",
        scrollTop: 5,
      }),
    );

    expect(scroll).toHaveBeenCalledTimes(1);
    expect(scroll).toHaveBeenCalledWith("doc-a", 40);
  });

  it("ignores late language loads after a newer document generation", async () => {
    mountController(baseProps({ language: "plaintext" }));
    const view = controller!.getView()!;
    const generationBefore = controller!.getDocumentGeneration();

    // Switch documents quickly; async language work from a prior generation must not apply.
    controller!.update(
      baseProps({
        content: "json-doc",
        documentId: "doc-json",
        language: "json",
      }),
    );
    const generationAfter = controller!.getDocumentGeneration();
    expect(generationAfter).toBeGreaterThan(generationBefore);

    controller!.update(
      baseProps({
        content: "plain-again",
        documentId: "doc-plain",
        language: "plaintext",
      }),
    );

    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(controller!.getTrackedDocumentId()).toBe("doc-plain");
    expect(view.state.doc.toString()).toBe("plain-again");
  });

  it("destroy is idempotent and preserves portable sessions without touching other panes", () => {
    const { sessionCache } = mountController();
    controller!.update(
      baseProps({ content: "document-b", documentId: "doc-b" }),
    );
    expect(sessionCache.has({ contextId: "tabs-default", paneId: "pane-1", documentId: "doc-a" })).toBe(true);
    // Other pane sessions for the same document must survive teardown.
    sessionCache.save(
      { contextId: "tabs-default", paneId: "pane-2", documentId: "doc-a" },
      EditorState.create({ doc: "from-other-pane" }),
    );

    controller!.destroy();
    controller!.destroy();
    expect(sessionCache.has({ contextId: "tabs-default", paneId: "pane-1", documentId: "doc-a" })).toBe(true);
    expect(sessionCache.has({ contextId: "tabs-default", paneId: "pane-2", documentId: "doc-a" })).toBe(true);
    expect(controller!.getView()).toBeUndefined();
    controller = undefined;
  });

  it("restores portable selection, undo, folds, and bookmarks after controller eviction", () => {
    const props = baseProps({ content: "first line\nsecond line\nthird line" });
    const sessionCache = createEditorDocumentSessionCache();
    const workbench = createEditorWorkbenchRuntime({
      getActiveContextId: () => props.contextId,
      getActivePaneId: () => props.paneId,
      getActiveDocumentId: () => props.documentId,
    });
    const deps = {
      workbench,
      sessionCache,
      onStatusMessage: () => {},
      onDocumentDirty: vi.fn(),
      onScrollTopChange: vi.fn(),
    };
    parent = document.createElement("div");
    document.body.appendChild(parent);
    controller = createEditorViewController(deps);
    controller.update(props);
    controller.mount(parent);
    const firstView = controller.getView()!;
    dispatchUserEdit(firstView, { changes: { from: firstView.state.doc.length, insert: "!" } });
    firstView.dispatch({
      selection: EditorSelection.range(2, 8),
      effects: [
        foldEffect.of({ from: 11, to: 22 }),
        toggleBookmarkEffect.of({ positions: [11] }),
      ],
    });
    firstView.scrollDOM.scrollTop = 47;
    expect(undoDepth(firstView.state)).toBeGreaterThan(0);

    controller.destroy();
    parent.replaceChildren();
    controller = createEditorViewController(deps);
    controller.update(baseProps({ ...props, content: "first line\nsecond line\nthird line!" }));
    controller.mount(parent);
    const restored = controller.getView()!;

    expect(restored.state.selection.main.from).toBe(2);
    expect(restored.state.selection.main.to).toBe(8);
    expect(undoDepth(restored.state)).toBeGreaterThan(0);
    expect(restored.state.field(bookmarkField)).toEqual([11]);
    expect(restored.scrollDOM.scrollTop).toBe(47);
    const folds: Array<[number, number]> = [];
    foldedRanges(restored.state).between(0, restored.state.doc.length, (from, to) => {
      folds.push([from, to]);
    });
    expect(folds).toEqual([[11, 22]]);
    undo(restored);
    expect(restored.state.doc.toString()).toBe("first line\nsecond line\nthird line");
  });

  it("drops undo history from the portable snapshot for large documents on eviction", () => {
    // P03-08-22: evicting a large document must not serialize the unbounded
    // undo stack (and restore must not pay the deserialize cost). Folds and
    // bookmarks are preserved; only history is dropped for big files.
    // Use newline-separated content so a bookmark away from line 1 keeps its
    // position (the bookmark field dedupes by line).
    const line = "x".repeat(64) + "\n";
    const largeContent = line.repeat(Math.ceil((300 * 1024) / line.length));
    const props = baseProps({ content: largeContent });
    const sessionCache = createEditorDocumentSessionCache();
    const workbench = createEditorWorkbenchRuntime({
      getActiveContextId: () => props.contextId,
      getActivePaneId: () => props.paneId,
      getActiveDocumentId: () => props.documentId,
    });
    const deps = {
      workbench,
      sessionCache,
      onStatusMessage: () => {},
      onDocumentDirty: vi.fn(),
      onScrollTopChange: vi.fn(),
    };
    parent = document.createElement("div");
    document.body.appendChild(parent);
    controller = createEditorViewController(deps);
    controller.update(props);
    controller.mount(parent);
    const firstView = controller.getView()!;
    dispatchUserEdit(firstView, {
      changes: { from: firstView.state.doc.length, insert: "!" },
    });
    firstView.dispatch({
      effects: [
        foldEffect.of({ from: 0, to: 100 }),
        toggleBookmarkEffect.of({ positions: [130] }),
      ],
    });
    expect(undoDepth(firstView.state)).toBeGreaterThan(0);

    controller.destroy();
    parent.replaceChildren();
    controller = createEditorViewController(deps);
    controller.update(baseProps({ ...props, content: `${largeContent}!` }));
    controller.mount(parent);
    const restored = controller.getView()!;

    // History was dropped — undo depth is zero on restore.
    expect(undoDepth(restored.state)).toBe(0);
    // Folds and bookmarks survive.
    expect(restored.state.field(bookmarkField)).toEqual([130]);
    const folds: Array<[number, number]> = [];
    foldedRanges(restored.state).between(0, restored.state.doc.length, (from, to) => {
      folds.push([from, to]);
    });
    expect(folds).toEqual([[0, 100]]);
  });

  it("restores the persisted scroll when a parked editor is evicted with a zero DOM scroll", () => {
    // A parked (display: none) editor reports scrollTop === 0 from the DOM.
    // Eviction must capture the persisted document-state scroll (props.scrollTop)
    // instead of the zeroed DOM read, otherwise reactivation jumps to the top.
    const props = baseProps({
      content: "first line\nsecond line\nthird line",
      scrollTop: 120,
    });
    const sessionCache = createEditorDocumentSessionCache();
    const workbench = createEditorWorkbenchRuntime({
      getActiveContextId: () => props.contextId,
      getActivePaneId: () => props.paneId,
      getActiveDocumentId: () => props.documentId,
    });
    const deps = {
      workbench,
      sessionCache,
      onStatusMessage: () => {},
      onDocumentDirty: vi.fn(),
      onScrollTopChange: vi.fn(),
    };
    parent = document.createElement("div");
    document.body.appendChild(parent);
    controller = createEditorViewController(deps);
    controller.update(props);
    controller.mount(parent);
    // Force the DOM scroll to 0, mirroring a display:none parked host.
    Object.defineProperty(controller.getView()!.scrollDOM, "scrollTop", {
      configurable: true,
      value: 0,
    });

    controller.destroy();
    parent.replaceChildren();
    controller = createEditorViewController(deps);
    controller.update(props);
    controller.mount(parent);
    const restored = controller.getView()!;

    // Reactivation applies the captured persisted scroll (120), not the zeroed
    // DOM read that a parked display:none editor would have produced.
    expect(restored.scrollDOM.scrollTop).toBe(120);
  });

  it("marks store-origin transactions so dirty sync can ignore them", () => {
    mountController();
    const view = controller!.getView()!;
    const tr = view.state.update({
      changes: { from: 0, to: 0, insert: "?" },
      annotations: [storeOriginAnnotation.of("sync")],
    });
    expect(transactionHasStoreOrigin([tr])).toBe(true);

    const userTr = view.state.update({
      changes: { from: 0, to: 0, insert: "!" },
      userEvent: "input",
    });
    expect(transactionHasStoreOrigin([userTr])).toBe(false);
  });

  it("reconfigures the completion compartment when autoClosePairs/autoSuggest change", () => {
    mountController();
    const view = controller!.getView()!;
    const compartments = controller!.getCompartments();
    const before = compartments.completion.get(view.state);

    // Flip autoClosePairs off and autoSuggest on.
    controller!.update(baseProps({ autoClosePairs: false, autoSuggest: true }));

    const after = compartments.completion.get(view.state);
    expect(after).not.toBe(before);
  });

  it("is idempotent when completion settings do not change", () => {
    mountController();
    const view = controller!.getView()!;
    const compartments = controller!.getCompartments();
    const before = compartments.completion.get(view.state);

    controller!.update(baseProps({ autoClosePairs: true, autoSuggest: false }));

    const after = compartments.completion.get(view.state);
    expect(after).toBe(before);
  });

  it("does not dispatch a content replacement when the store emits the same content reference", () => {
    // P03-08-19: app-state emits fire on every cursor move / unrelated change.
    // The same content reference must short-circuit without re-materializing
    // the buffer or dispatching a no-op replacement transaction. A dispatch
    // produces a new EditorState, so `view.state` identity is a faithful
    // "did anything happen" signal.
    mountController();
    const view = controller!.getView()!;
    const stateBefore = view.state;

    controller!.update(baseProps());
    controller!.update(baseProps());
    controller!.update(baseProps());

    expect(view.state).toBe(stateBefore);
  });

  it("does not dispatch when the store re-derives the same content by value", () => {
    // The store may produce a new string instance with the same text (e.g. a
    // reducer that spreads the documents array). The controller must detect
    // the value equality via length + toString() and skip the dispatch, then
    // remember the new reference so subsequent emits are reference-cheap.
    mountController();
    const view = controller!.getView()!;
    const stateBefore = view.state;

    controller!.update(baseProps({ content: "document-a" }));

    expect(view.state).toBe(stateBefore);
  });

  it("records the user-edit content as the new agreement reference", () => {
    // After a user edit, the store echoes the new content back. The controller
    // must treat that echo as reference-equal (no dispatch) because the dirty
    // listener already recorded the same string as the agreement.
    const dirty = vi.fn();
    mountController(baseProps(), { onDocumentDirty: dirty });
    const view = controller!.getView()!;

    dispatchUserEdit(view, {
      changes: { from: view.state.doc.length, insert: "!" },
    });
    expect(dirty).toHaveBeenLastCalledWith("document-a!");
    const stateAfterEdit = view.state;

    // Store echoes the edited content back with the SAME reference the dirty
    // listener produced (real app-state uses that exact string).
    controller!.update(baseProps({ content: "document-a!" }));
    expect(view.state).toBe(stateAfterEdit);
  });
});
