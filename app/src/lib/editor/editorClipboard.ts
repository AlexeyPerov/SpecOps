/**
 * Clipboard behavior for editor panes.
 *
 * By default CodeMirror copies (or cuts) the whole current line when Copy/Cut
 * is invoked with an empty selection. In a notes/specs editor that silently
 * overwrites whatever the user copied earlier after a stray Cmd/Ctrl+C. This
 * guard makes Copy and Cut no-ops when every selection range is empty, which
 * matches plain text editors. Non-empty selections keep the default behavior.
 *
 * The handler runs before CodeMirror's built-in copy/cut handlers (extension
 * DOM handlers take precedence); returning `true` skips the built-in line-wise
 * copy, and `preventDefault()` keeps the native clipboard untouched. Native
 * menu Copy/Cut dispatch the same DOM events, so they are covered too.
 */
import type { Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";

function blockEmptySelection(event: ClipboardEvent, view: EditorView): boolean {
  if (!view.state.selection.ranges.every((range) => range.empty)) {
    return false;
  }
  event.preventDefault();
  return true;
}

const emptySelectionClipboardGuard: Extension = EditorView.domEventHandlers({
  copy: blockEmptySelection,
  cut: blockEmptySelection,
});

/** Disables CodeMirror's line-wise Copy/Cut when nothing is selected. */
export function emptySelectionClipboardExtension(): Extension {
  return emptySelectionClipboardGuard;
}
