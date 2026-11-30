import { afterEach, describe, expect, it, vi } from "vitest";
import { EditorSelection } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import {
  buildEditorExtensions,
  createEditorExtensionCompartments,
} from "./editorExtensions";

const DOC = "first line\nsecond line\nthird line";

let view: EditorView | null = null;
let parent: HTMLDivElement | null = null;

function mount(): EditorView {
  parent = document.createElement("div");
  document.body.appendChild(parent);
  view = new EditorView({
    parent,
    doc: DOC,
    extensions: buildEditorExtensions({
      compartments: createEditorExtensionCompartments(),
      language: "plaintext",
      showMinimap: false,
    }),
  });
  view.focus();
  return view;
}

function dispatchClipboard(target: EditorView, type: "copy" | "cut") {
  const clipboardData = {
    clearData: vi.fn(),
    setData: vi.fn(),
    getData: vi.fn(() => ""),
  };
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", { value: clipboardData });
  target.contentDOM.dispatchEvent(event);
  return { event, clipboardData };
}

afterEach(() => {
  view?.destroy();
  parent?.remove();
  view = null;
  parent = null;
});

describe("empty-selection clipboard guard", () => {
  it.each(["copy", "cut"] as const)(
    "%s with an empty selection leaves the clipboard and document untouched",
    (type) => {
      const editor = mount();
      editor.dispatch({ selection: { anchor: 15 } });

      const { event, clipboardData } = dispatchClipboard(editor, type);

      expect(event.defaultPrevented).toBe(true);
      expect(clipboardData.setData).not.toHaveBeenCalled();
      expect(clipboardData.clearData).not.toHaveBeenCalled();
      expect(editor.state.doc.toString()).toBe(DOC);
    },
  );

  it("guards every cursor when multiple empty selections exist", () => {
    const editor = mount();
    editor.dispatch({
      selection: EditorSelection.create([
        EditorSelection.cursor(2),
        EditorSelection.cursor(15),
      ]),
    });

    const { event, clipboardData } = dispatchClipboard(editor, "copy");

    expect(event.defaultPrevented).toBe(true);
    expect(clipboardData.setData).not.toHaveBeenCalled();
  });

  it("copies selected text when the selection is not empty", () => {
    const editor = mount();
    editor.dispatch({ selection: { anchor: 0, head: 5 } });

    const { clipboardData } = dispatchClipboard(editor, "copy");

    expect(clipboardData.setData).toHaveBeenCalledWith("text/plain", "first");
    expect(editor.state.doc.toString()).toBe(DOC);
  });

  it("cuts selected text when the selection is not empty", () => {
    const editor = mount();
    editor.dispatch({ selection: { anchor: 0, head: 6 } });

    const { clipboardData } = dispatchClipboard(editor, "cut");

    expect(clipboardData.setData).toHaveBeenCalledWith("text/plain", "first ");
    expect(editor.state.doc.toString()).toBe(DOC.slice(6));
  });
});
