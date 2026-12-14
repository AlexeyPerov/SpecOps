/**
 * Chords bound to app commands belong to the app, not to CodeMirror.
 *
 * App commands run from the window keymap (`appShellPageHandlers`
 * `handleKeydown`), a bubble-phase listener on `window`. CodeMirror handles the
 * same keydown first, on its content DOM, and its keymaps only call
 * `preventDefault`, so the event still reaches the window keymap. Every chord
 * bound in both places therefore ran twice: Cmd/Ctrl+Z undid two steps,
 * Cmd/Ctrl+Shift+Z / Ctrl+Y redid two, Cmd/Ctrl+] / [ indented or outdented
 * two levels, Alt+Up / Alt+Down moved a line two rows, and the fold chords and
 * Ctrl+Space ran their editor action twice.
 *
 * This handler runs before every editor keymap (default, history, fold,
 * completion, snippets). When the chord is bound to an app command, it marks
 * the key as handled so no editor keymap acts on it, and the window keymap runs
 * the command once. The binding table is the one the window keymap reads, user
 * overrides included: a chord rebound away from an app command falls back to
 * CodeMirror's default, and a chord rebound onto one is taken from CodeMirror.
 *
 * CodeMirror calls `preventDefault` on a handled key; that is harmless here
 * because the window keymap prevents the default of every chord it runs anyway.
 * Keys typed during IME composition are left alone, as the window keymap
 * ignores them too.
 */
import { Prec, type Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { keymapCommandForEvent } from "../commands/commandBindingRuntime";

/** keyCode browsers report for keys that belong to an IME composition. */
const IME_PROCESS_KEY_CODE = 229;

/** True when the window keymap, not CodeMirror, should handle this keydown. */
export function isAppCommandChord(event: KeyboardEvent): boolean {
  if (event.isComposing || event.keyCode === IME_PROCESS_KEY_CODE) {
    return false;
  }
  return keymapCommandForEvent(event) !== null;
}

let appChordGuard: Extension | null = null;

/** Highest-precedence keydown handler that yields app chords to the window keymap. */
export function appCommandChordGuard(): Extension {
  appChordGuard ??= Prec.highest(
    EditorView.domEventHandlers({
      keydown: (event) => isAppCommandChord(event),
    }),
  );
  return appChordGuard;
}
