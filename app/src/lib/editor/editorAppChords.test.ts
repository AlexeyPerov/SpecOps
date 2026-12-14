import { afterEach, describe, expect, it, vi } from "vitest";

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
  resetCommandBindingOverrides,
  setCommandBindingOverrides,
} from "../commands/commandBindingRuntime";
import { isAppCommandChord } from "./editorAppChords";
import {
  KEY_CODES,
  defineOverlappingChordTests,
  mountChordHarness,
  type ChordHarness,
} from "./editorAppChords.testHarness";

const dispatched = () => vi.mocked(dispatchMenuCommand);

// jsdom reports no platform, so CodeMirror binds its Windows/Linux keys (Mod = Ctrl).
describe("app chords in the editor (Windows/Linux keys)", () => {
  defineOverlappingChordTests(
    {
      undo: {
        init: { key: "z", code: "KeyZ", keyCode: KEY_CODES.z, ctrlKey: true },
        command: "edit.undo",
      },
      redo: {
        init: { key: "y", code: "KeyY", keyCode: KEY_CODES.y, ctrlKey: true },
        command: "edit.redo",
      },
      indent: {
        init: { key: "]", code: "BracketRight", keyCode: KEY_CODES["]"], ctrlKey: true },
        command: "edit.indent",
      },
      outdent: {
        init: { key: "[", code: "BracketLeft", keyCode: KEY_CODES["["], ctrlKey: true },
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
      // Ctrl+Shift+[ / ] report the shifted character ("{" / "}"); the app
      // keymap resolves them by physical key, so they are app chords too.
      fold: {
        init: {
          key: "{",
          code: "BracketLeft",
          keyCode: KEY_CODES["["],
          ctrlKey: true,
          shiftKey: true,
        },
        command: "edit.fold",
      },
      unfold: {
        init: {
          key: "}",
          code: "BracketRight",
          keyCode: KEY_CODES["]"],
          ctrlKey: true,
          shiftKey: true,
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

describe("app chord ownership follows the binding table", () => {
  let harness: ChordHarness | null = null;

  afterEach(() => {
    harness?.destroy();
    harness = null;
    resetCommandBindingOverrides();
    dispatched().mockClear();
  });

  it("returns a chord to CodeMirror when its app command is rebound", () => {
    setCommandBindingOverrides({ "edit.indent": { mac: "Cmd+Alt+I", windows: "Ctrl+Alt+I" } });
    harness = mountChordHarness({ doc: "x" });

    const defaultChord = harness.press({
      key: "]",
      code: "BracketRight",
      keyCode: KEY_CODES["]"],
      ctrlKey: true,
    });
    expect(harness.view.state.doc.toString()).toBe("  x");
    expect(defaultChord.reachedEditorKeymaps).toBe(true);
    expect(dispatched()).not.toHaveBeenCalled();

    const override = harness.press({ key: "i", code: "KeyI", keyCode: 73, ctrlKey: true, altKey: true });
    expect(harness.view.state.doc.toString()).toBe("    x");
    expect(override.reachedEditorKeymaps).toBe(false);
    expect(dispatched().mock.calls.map((call) => call[0])).toEqual(["edit.indent"]);
  });

  it("takes a CodeMirror chord when an app command is bound to it", () => {
    // Shift+Alt+Down is CodeMirror's copyLineDown.
    setCommandBindingOverrides({
      "edit.duplicateLine": { mac: "Shift+Alt+Down", windows: "Shift+Alt+Down" },
    });
    harness = mountChordHarness({ doc: "a\nb" });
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
  });

  it("leaves chords no app command binds to CodeMirror", () => {
    harness = mountChordHarness({ doc: "a\nb" });
    const press = harness.press({
      key: "ArrowDown",
      code: "ArrowDown",
      keyCode: KEY_CODES.ArrowDown,
      shiftKey: true,
      altKey: true,
    });
    expect(harness.view.state.doc.toString()).toBe("a\na\nb");
    expect(press.reachedEditorKeymaps).toBe(true);
    expect(dispatched()).not.toHaveBeenCalled();
  });

  it("leaves keys typed during IME composition to the editor", () => {
    const chord = { key: "z", keyCode: KEY_CODES.z, ctrlKey: true };
    expect(isAppCommandChord(new KeyboardEvent("keydown", chord))).toBe(true);
    expect(
      isAppCommandChord(new KeyboardEvent("keydown", { ...chord, isComposing: true })),
    ).toBe(false);
    expect(isAppCommandChord(new KeyboardEvent("keydown", { ...chord, keyCode: 229 }))).toBe(
      false,
    );
  });
});
