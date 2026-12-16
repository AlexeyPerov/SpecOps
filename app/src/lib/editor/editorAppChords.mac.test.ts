import { describe, expect, it, vi } from "vitest";

// CodeMirror picks its platform keymap (Cmd vs Ctrl bindings) from
// navigator.platform when its modules load, so set it before any import.
vi.hoisted(() => {
  Object.defineProperty(window.navigator, "platform", { value: "MacIntel", configurable: true });
});

vi.mock("../commands/registry", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../commands/registry")>();
  return {
    ...actual,
    // The harness has no app state; every mapped command counts as available.
    isCommandAvailableInState: () => true,
    dispatchMenuCommand: vi.fn(actual.dispatchMenuCommand),
  };
});

import { dispatchMenuCommand } from "../commands/registry";
import {
  KEY_CODES,
  defineOverlappingChordTests,
  mountChordHarness,
} from "./editorAppChords.testHarness";

const dispatched = () => vi.mocked(dispatchMenuCommand);

describe("app chords in the editor (macOS keys)", () => {
  it("runs CodeMirror with its macOS bindings", () => {
    // Cmd-A is CodeMirror's select-all only in its macOS keymap.
    const harness = mountChordHarness({ doc: "abc" });
    try {
      harness.press({ key: "a", code: "KeyA", keyCode: 65, metaKey: true });
      expect(harness.view.state.selection.main.from).toBe(0);
      expect(harness.view.state.selection.main.to).toBe(3);
    } finally {
      harness.destroy();
    }
  });

  it("leaves Windows-only Ctrl chords to macOS text editing", () => {
    // Ctrl+D is next occurrence on Windows; on macOS it deletes forward.
    const harness = mountChordHarness({ doc: "abc" });
    try {
      const press = harness.press({ key: "d", code: "KeyD", keyCode: 68, ctrlKey: true });
      expect(harness.view.state.doc.toString()).toBe("bc");
      expect(press.reachedEditorKeymaps).toBe(true);
      expect(dispatched()).not.toHaveBeenCalled();
    } finally {
      harness.destroy();
      dispatched().mockClear();
    }
  });

  it("duplicates the line once with Shift+Option+Down", () => {
    // Also CodeMirror's copyLineDown; the app command must own it alone.
    const harness = mountChordHarness({ doc: "a\nb" });
    try {
      const press = harness.press({
        key: "ArrowDown",
        code: "ArrowDown",
        keyCode: KEY_CODES.ArrowDown,
        shiftKey: true,
        altKey: true,
      });
      expect(harness.view.state.doc.toString()).toBe("a\na\nb");
      expect(press.reachedEditorKeymaps).toBe(false);
      expect(dispatched().mock.calls.map((call) => call[0])).toEqual(["edit.duplicateLine"]);
    } finally {
      harness.destroy();
      dispatched().mockClear();
    }
  });

  it("triggers completion once with Option+Escape and with Ctrl+Space", () => {
    const harness = mountChordHarness({ doc: "abc" });
    try {
      for (const init of [
        { key: "Escape", code: "Escape", keyCode: 27, altKey: true },
        { key: " ", code: "Space", keyCode: KEY_CODES[" "], ctrlKey: true },
      ]) {
        const press = harness.press(init);
        expect(press.reachedEditorKeymaps).toBe(false);
        expect(dispatched().mock.calls.map((call) => call[0])).toEqual(["edit.triggerCompletion"]);
        dispatched().mockClear();
      }
    } finally {
      harness.destroy();
      dispatched().mockClear();
    }
  });

  // Key values are what WebKit reports on macOS (measured with the ABC
  // layout): with Cmd held Shift does not change the character (Cmd+Shift+Z
  // is "z"), but Option does (Cmd+Alt+[ is "“"); with Ctrl held the
  // unmodified character is reported (Ctrl+Alt+[ is "[").
  defineOverlappingChordTests(
    {
      undo: {
        init: { key: "z", code: "KeyZ", keyCode: KEY_CODES.z, metaKey: true },
        command: "edit.undo",
      },
      redo: {
        init: { key: "z", code: "KeyZ", keyCode: KEY_CODES.z, metaKey: true, shiftKey: true },
        command: "edit.redo",
      },
      indent: {
        init: { key: "]", code: "BracketRight", keyCode: KEY_CODES["]"], metaKey: true },
        command: "edit.indent",
      },
      outdent: {
        init: { key: "[", code: "BracketLeft", keyCode: KEY_CODES["["], metaKey: true },
        command: "edit.outdent",
      },
      moveLineUp: {
        init: { key: "ArrowUp", code: "ArrowUp", keyCode: KEY_CODES.ArrowUp, altKey: true },
        command: "edit.moveLineUp",
      },
      moveLineDown: {
        init: { key: "ArrowDown", code: "ArrowDown", keyCode: KEY_CODES.ArrowDown, altKey: true },
        command: "edit.moveLineDown",
      },
      fold: {
        init: {
          key: "“",
          code: "BracketLeft",
          keyCode: KEY_CODES["["],
          metaKey: true,
          altKey: true,
        },
        command: "edit.fold",
      },
      unfold: {
        init: {
          key: "‘",
          code: "BracketRight",
          keyCode: KEY_CODES["]"],
          metaKey: true,
          altKey: true,
        },
        command: "edit.unfold",
      },
      foldAll: {
        init: { key: "[", code: "BracketLeft", keyCode: KEY_CODES["["], ctrlKey: true, altKey: true },
        command: "edit.foldAll",
      },
      unfoldAll: {
        init: {
          key: "]",
          code: "BracketRight",
          keyCode: KEY_CODES["]"],
          ctrlKey: true,
          altKey: true,
        },
        command: "edit.unfoldAll",
      },
      triggerCompletion: {
        init: { key: " ", code: "Space", keyCode: KEY_CODES[" "], ctrlKey: true },
        command: "edit.triggerCompletion",
      },
    },
    dispatched,
  );
});
