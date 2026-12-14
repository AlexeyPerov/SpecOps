/**
 * Test harness: a real editor (production extension groups) wired to the real
 * window keymap handler and a real command runner, so a keydown on the content
 * DOM travels the same path as in the app shell.
 *
 * Test files that use it must mock `../commands/registry` so
 * `isCommandAvailableInState` returns true (the harness has no app state) and
 * may wrap `dispatchMenuCommand` to count app command runs.
 */
import { afterEach, beforeAll, expect, it, type Mock } from "vitest";
import { EditorState, Prec, type Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { foldAll, foldCode, foldedRanges } from "@codemirror/language";
import { isolateHistory, undo } from "@codemirror/commands";
import type { AppCommandId } from "../domain/contracts";
import { createAppShellCommandHandlers } from "../services/appShellPageHandlers";
import {
  buildNamedExtensionGroups,
  createEditorExtensionCompartments,
  flattenExtensionGroups,
} from "./editorExtensions";
import { createEditorHost, editorHostToCommandRunner } from "./editorHostFactory";
import { createEditorToolController } from "./editorToolController";
import { loadLanguageSupport, type EditorLanguageId } from "./editorLanguage";

export type ChordPress = {
  /** Transactions the editor applied while the keydown was dispatched. */
  transactions: number;
  /** True when the keydown got past the app-chord guard to the editor keymaps. */
  reachedEditorKeymaps: boolean;
};

export type ChordHarness = {
  view: EditorView;
  /** Replace the document as one isolated undo step, caret at `cursor` (default 0). */
  setDoc: (doc: string, cursor?: number) => void;
  /** Apply a change as its own undo step. */
  edit: (from: number, to: number, insert: string) => void;
  press: (init: KeyboardEventInit) => ChordPress;
  destroy: () => void;
};

export function mountChordHarness(options: {
  doc: string;
  language?: EditorLanguageId;
}): ChordHarness {
  const compartments = createEditorExtensionCompartments();
  let transactions = 0;
  const reached = new WeakSet<Event>();
  const probe: Extension = [
    EditorView.updateListener.of((update) => {
      transactions += update.transactions.length;
    }),
    // Runs after the guard (highest) and before keymap handling (default).
    Prec.high(
      EditorView.domEventHandlers({
        keydown: (event) => {
          reached.add(event);
          return false;
        },
      }),
    ),
  ];
  const view = new EditorView({
    state: EditorState.create({
      doc: options.doc,
      extensions: [
        flattenExtensionGroups(
          buildNamedExtensionGroups({
            compartments,
            language: options.language ?? "plaintext",
            showMinimap: false,
          }),
        ),
        probe,
      ],
    }),
    parent: document.body,
  });

  const host = createEditorHost({
    identity: { contextId: "ws-1", paneId: "pane-1", documentId: "doc-1", generation: 1 },
    focus: () => view.focus(),
    getView: () => view,
    lineWrapCompartment: compartments.lineWrap,
    fontSizeCompartment: compartments.fontSize,
    searchHighlightCompartment: compartments.searchHighlight,
    onStatusMessage: () => {},
    updateCursor: () => {},
    getLanguage: () => options.language ?? "plaintext",
    findEnabledSnippet: () => undefined,
  });
  const runner = editorHostToCommandRunner(host);
  const editorTools = createEditorToolController({
    getActiveBinding: () => null,
    focusEditor: () => {},
    isModalOpen: () => false,
  });
  const { handleKeydown } = createAppShellCommandHandlers({
    notify: () => {},
    getSnapshot: () => ({}) as never,
    getCurrentWindowId: () => "win-1",
    getEditorRunner: () => runner,
    getEditorTools: () => editorTools,
    getOverlayOpen: () => false,
    openProjectSearch: () => {},
    openQuickOpen: () => {},
    openCommandPalette: () => {},
    setConsoleOpen: () => {},
  });
  window.addEventListener("keydown", handleKeydown);

  return {
    view,
    setDoc(doc, cursor = 0) {
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: doc },
        selection: { anchor: cursor },
        annotations: isolateHistory.of("full"),
      });
    },
    edit(from, to, insert) {
      view.dispatch({
        changes: { from, to, insert },
        annotations: isolateHistory.of("full"),
      });
    },
    press(init) {
      const event = new KeyboardEvent("keydown", { ...init, bubbles: true, cancelable: true });
      const before = transactions;
      view.contentDOM.dispatchEvent(event);
      return { transactions: transactions - before, reachedEditorKeymaps: reached.has(event) };
    },
    destroy() {
      window.removeEventListener("keydown", handleKeydown);
      view.destroy();
    },
  };
}

/**
 * One chord both CodeMirror and the app bind. `command` is the app command the
 * window keymap resolves for this keydown, or null when the app keymap does not
 * match it (CodeMirror then owns the chord).
 */
export type OverlappingChord = {
  init: KeyboardEventInit;
  command: AppCommandId | null;
};

export type OverlappingChords = Record<
  | "undo"
  | "redo"
  | "indent"
  | "outdent"
  | "moveLineUp"
  | "moveLineDown"
  | "fold"
  | "unfold"
  | "foldAll"
  | "unfoldAll"
  | "triggerCompletion",
  OverlappingChord
>;

export const KEY_CODES = {
  z: 90,
  y: 89,
  "[": 219,
  "]": 221,
  ArrowUp: 38,
  ArrowDown: 40,
  " ": 32,
} as const;

const FOLD_DOC = ["function outer() {", "  if (x) {", "    y();", "  }", "}", ""].join("\n");

function foldCount(view: EditorView): number {
  return foldedRanges(view.state).size;
}

/**
 * Registers one test per overlapping chord. Each press must act exactly once
 * (one application of the action) and be handled by exactly one side: the app
 * command (then the editor keymaps never see the key) or CodeMirror (then no
 * app command runs).
 */
export function defineOverlappingChordTests(
  chords: OverlappingChords,
  dispatched: () => Mock,
): void {
  let harness: ChordHarness | null = null;

  beforeAll(async () => {
    await loadLanguageSupport("javascript");
  });

  afterEach(() => {
    harness?.destroy();
    harness = null;
    dispatched().mockClear();
  });

  function mount(doc: string, language?: EditorLanguageId): ChordHarness {
    harness = mountChordHarness({ doc, language });
    return harness;
  }

  /** Checked after the effect, so a regression reports the visible symptom first. */
  function expectSingleOwner(chord: OverlappingChord, press: ChordPress): void {
    const commands = dispatched().mock.calls.map((call) => call[0]);
    if (chord.command) {
      expect(commands).toEqual([chord.command]);
      expect(press.reachedEditorKeymaps).toBe(false);
    } else {
      expect(commands).toEqual([]);
      expect(press.reachedEditorKeymaps).toBe(true);
    }
  }

  it("undo reverts one step", () => {
    const h = mount("");
    h.setDoc("one", 3);
    h.edit(3, 3, " two");
    h.edit(7, 7, " three");
    const press = h.press(chords.undo.init);
    expect(h.view.state.doc.toString()).toBe("one two");
    expect(press.transactions).toBe(1);
    expectSingleOwner(chords.undo, press);
  });

  it("redo restores one step", () => {
    const h = mount("");
    h.setDoc("one", 3);
    h.edit(3, 3, " two");
    h.edit(7, 7, " three");
    undo(h.view);
    undo(h.view);
    expect(h.view.state.doc.toString()).toBe("one");
    const press = h.press(chords.redo.init);
    expect(h.view.state.doc.toString()).toBe("one two");
    expect(press.transactions).toBe(1);
    expectSingleOwner(chords.redo, press);
  });

  it("indent adds one level", () => {
    const h = mount("x");
    const press = h.press(chords.indent.init);
    expect(h.view.state.doc.toString()).toBe("  x");
    expect(press.transactions).toBe(1);
    expectSingleOwner(chords.indent, press);
  });

  it("outdent removes one level", () => {
    const h = mount("      x");
    const press = h.press(chords.outdent.init);
    expect(h.view.state.doc.toString()).toBe("    x");
    expect(press.transactions).toBe(1);
    expectSingleOwner(chords.outdent, press);
  });

  it("move line up moves one row", () => {
    const h = mount("a\nb\nc");
    h.view.dispatch({ selection: { anchor: 4 } });
    const press = h.press(chords.moveLineUp.init);
    expect(h.view.state.doc.toString()).toBe("a\nc\nb");
    expect(press.transactions).toBe(1);
    expectSingleOwner(chords.moveLineUp, press);
  });

  it("move line down moves one row", () => {
    const h = mount("a\nb\nc");
    const press = h.press(chords.moveLineDown.init);
    expect(h.view.state.doc.toString()).toBe("b\na\nc");
    expect(press.transactions).toBe(1);
    expectSingleOwner(chords.moveLineDown, press);
  });

  it("fold folds the block at the caret once", () => {
    const h = mount(FOLD_DOC, "javascript");
    h.view.dispatch({ selection: { anchor: h.view.state.doc.line(2).from } });
    const press = h.press(chords.fold.init);
    expect(foldCount(h.view)).toBe(1);
    const folded = foldedRanges(h.view.state).iter();
    expect(h.view.state.doc.lineAt(folded.from).number).toBe(2);
    expectSingleOwner(chords.fold, press);
  });

  it("unfold unfolds the block at the caret", () => {
    const h = mount(FOLD_DOC, "javascript");
    h.view.dispatch({ selection: { anchor: h.view.state.doc.line(2).from } });
    expect(foldCode(h.view)).toBe(true);
    const press = h.press(chords.unfold.init);
    expect(foldCount(h.view)).toBe(0);
    expectSingleOwner(chords.unfold, press);
  });

  it("fold all folds every block", () => {
    const h = mount(FOLD_DOC, "javascript");
    const press = h.press(chords.foldAll.init);
    expect(foldCount(h.view)).toBeGreaterThan(0);
    expectSingleOwner(chords.foldAll, press);
  });

  it("unfold all unfolds every block", () => {
    const h = mount(FOLD_DOC, "javascript");
    expect(foldAll(h.view)).toBe(true);
    const press = h.press(chords.unfoldAll.init);
    expect(foldCount(h.view)).toBe(0);
    expectSingleOwner(chords.unfoldAll, press);
  });

  it("trigger completion starts completion once", () => {
    const h = mount("alpha alp");
    h.view.dispatch({ selection: { anchor: 9 } });
    const press = h.press(chords.triggerCompletion.init);
    expect(press.transactions).toBe(1);
    expectSingleOwner(chords.triggerCompletion, press);
  });
}
