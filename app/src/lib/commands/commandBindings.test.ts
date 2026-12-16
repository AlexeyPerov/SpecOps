import { describe, expect, it } from "vitest";
import type { CommandDefinition } from "../domain/contracts";
import { mockNavigatorPlatform } from "../test/helpers";
import {
  expandPlatformKeymaps,
  bindingToKeymapToken,
  bindingToMenuAccelerator,
  findKeymapConflict,
  formatBindingForDisplay,
  getEffectiveBinding,
  keyboardEventToBinding,
  listShortcutCommands,
  mergeCommandDefinitionsWithOverrides,
  normalizeCommandBindingOverrides,
} from "./commandBindings";
import { commandDefinitions } from "./registry";

describe("commandBindings", () => {
  it("maps Cmd to Ctrl on the windows platform instead of dropping it", () => {
    expect(bindingToKeymapToken("Cmd+K", "windows")).toBe("Ctrl+k");
    expect(bindingToKeymapToken("Cmd+Shift+G", "windows")).toBe("Ctrl+Shift+g");
    expect(bindingToKeymapToken("Cmd+K", "mac")).toBe("Meta+k");
  });

  it("merges overrides into effective bindings", () => {
    const definition: CommandDefinition = {
      id: "file.save",
      label: "Save",
      menuPath: "File/Save",
      category: "File",
      paletteIntent: "palette",
      binding: { mac: "Cmd+S", windows: "Ctrl+S" },
    };
    expect(getEffectiveBinding(definition, { "file.save": { mac: "Cmd+Shift+S" } })).toEqual({
      mac: "Cmd+Shift+S",
      windows: "Ctrl+S",
    });
  });

  it("rebuilds keymap from merged definitions", () => {
    const merged = mergeCommandDefinitionsWithOverrides(commandDefinitions, {
      "file.save": { mac: "Cmd+Shift+K" },
    });
    const keymap = expandPlatformKeymaps(merged, "mac");
    expect(keymap["Meta+Shift+k"]).toBe("file.save");
    expect(keymap["Meta+s"]).toBeUndefined();
    expect(expandPlatformKeymaps(merged, "windows")["Ctrl+s"]).toBe("file.save");
  });

  it("reports conflicts with alternate default chords", () => {
    const merged = mergeCommandDefinitionsWithOverrides(commandDefinitions, {});
    // F3 is Find Next's alternate chord on macOS.
    expect(findKeymapConflict(merged, "file.save", "F3", "mac")).toBe("edit.findNext");
    const rebound = mergeCommandDefinitionsWithOverrides(commandDefinitions, {
      "edit.findNext": { mac: "Cmd+Alt+G" },
    });
    expect(findKeymapConflict(rebound, "file.save", "F3", "mac")).toBeNull();
  });

  it("checks conflicts only against the platform being edited", () => {
    const merged = mergeCommandDefinitionsWithOverrides(commandDefinitions, {});
    // Ctrl+N is file.new on Windows only; on macOS it is free.
    expect(findKeymapConflict(merged, "file.save", "Ctrl+N", "mac")).toBeNull();
    expect(findKeymapConflict(merged, "file.save", "Ctrl+N", "windows")).toBe("file.new");
  });

  it("lists only commands with a binding on the current platform", () => {
    const restore = mockNavigatorPlatform("MacIntel");
    const rows = listShortcutCommands(commandDefinitions, {});
    restore();
    expect(rows.some((row) => row.id === "file.save")).toBe(true);
    expect(rows.some((row) => row.id === "file.openRecent")).toBe(false);
  });

  it("lists the extra default shortcuts of the current platform", () => {
    const restore = mockNavigatorPlatform("MacIntel");
    const rows = listShortcutCommands(commandDefinitions, {});
    restore();
    expect(rows.find((row) => row.id === "tab.next")?.alternates).toEqual(["Ctrl+Tab"]);
    expect(rows.find((row) => row.id === "tab.previous")?.alternates).toEqual([
      "Ctrl+Shift+Tab",
    ]);
    expect(rows.find((row) => row.id === "edit.findNext")?.alternates).toEqual(["F3"]);
    expect(rows.find((row) => row.id === "file.save")?.alternates).toEqual([]);
  });

  it("lists no extra shortcuts on Windows and Linux", () => {
    const restore = mockNavigatorPlatform("Win32");
    const rows = listShortcutCommands(commandDefinitions, {});
    restore();
    expect(rows.every((row) => row.alternates.length === 0)).toBe(true);
  });

  it("drops extra shortcuts that were rebound or taken by another command", () => {
    const restore = mockNavigatorPlatform("MacIntel");
    const rebound = listShortcutCommands(commandDefinitions, { "tab.next": { mac: "Cmd+Alt+N" } });
    const taken = listShortcutCommands(commandDefinitions, { "file.save": { mac: "Ctrl+Tab" } });
    restore();
    expect(rebound.find((row) => row.id === "tab.next")?.alternates).toEqual([]);
    expect(taken.find((row) => row.id === "tab.next")?.alternates).toEqual([]);
    expect(taken.find((row) => row.id === "tab.previous")?.alternates).toEqual([
      "Ctrl+Shift+Tab",
    ]);
  });

  it("turns bindings into native menu accelerators", () => {
    expect(bindingToMenuAccelerator("Cmd+Shift+]", "mac")).toBe("Cmd+Shift+]");
    expect(bindingToMenuAccelerator("Shift+Alt+Down", "mac")).toBe("Shift+Alt+Down");
    expect(bindingToMenuAccelerator("Alt+Escape", "mac")).toBe("Alt+Escape");
    expect(bindingToMenuAccelerator("Ctrl+Space", "mac")).toBe("Ctrl+Space");
    expect(bindingToMenuAccelerator("Cmd+F2", "mac")).toBe("Cmd+F2");
    expect(bindingToMenuAccelerator("Cmd+K", "windows")).toBe("Ctrl+K");
    expect(bindingToMenuAccelerator("Ctrl+Shift+Tab", "windows")).toBe("Ctrl+Shift+Tab");
    expect(bindingToMenuAccelerator("none", "mac")).toBeNull();
    expect(bindingToMenuAccelerator("", "mac")).toBeNull();
    // Keys the native menu cannot parse are left off the menu.
    expect(bindingToMenuAccelerator("Cmd+ф", "mac")).toBeNull();
    expect(bindingToMenuAccelerator("Cmd++", "mac")).toBeNull();
    expect(bindingToMenuAccelerator("Cmd+Unidentified", "mac")).toBeNull();
    expect(bindingToMenuAccelerator("Hyper+K", "mac")).toBeNull();
  });

  it("detects keymap conflicts", () => {
    const merged = mergeCommandDefinitionsWithOverrides(commandDefinitions, {});
    expect(findKeymapConflict(merged, "file.new", "Cmd+S", "mac")).toBe("file.save");
    expect(findKeymapConflict(merged, "file.save", "Cmd+S", "mac")).toBeNull();
  });

  it("parses keyboard events into binding strings on macOS", () => {
    const restore = mockNavigatorPlatform("MacIntel");
    const binding = keyboardEventToBinding({
      key: "s",
      metaKey: true,
      shiftKey: false,
      ctrlKey: false,
      altKey: false,
    } as KeyboardEvent);
    restore();
    expect(binding).toBe("Cmd+S");
  });

  it("records the physical key when the character differs", () => {
    const record = (init: KeyboardEventInit) =>
      keyboardEventToBinding(new KeyboardEvent("keydown", init));
    let restore = mockNavigatorPlatform("MacIntel");
    try {
      // Option changes the character on macOS (values measured in WebKit).
      expect(record({ key: "π", code: "KeyP", metaKey: true, altKey: true })).toBe("Cmd+Alt+P");
      expect(record({ key: "“", code: "BracketLeft", metaKey: true, altKey: true })).toBe(
        "Cmd+Alt+[",
      );
      expect(record({ key: "¡", code: "Digit1", metaKey: true, altKey: true })).toBe("Cmd+Alt+1");
      // Non-Latin layout.
      expect(record({ key: "я", code: "KeyZ", metaKey: true })).toBe("Cmd+Z");
      // Latin letters keep the layout's letter (AZERTY: A sits on the US Q key).
      expect(record({ key: "a", code: "KeyQ", metaKey: true })).toBe("Cmd+A");
    } finally {
      restore();
    }
    restore = mockNavigatorPlatform("Win32");
    try {
      expect(record({ key: "{", code: "BracketLeft", ctrlKey: true, shiftKey: true })).toBe(
        "Ctrl+Shift+[",
      );
      // Ctrl+Alt is AltGr on Windows: keep the typed character.
      expect(record({ key: "@", code: "KeyQ", ctrlKey: true, altKey: true })).toBe("Ctrl+Alt+@");
    } finally {
      restore();
    }
  });

  it("finds conflicts for recorded Option chords", () => {
    const restore = mockNavigatorPlatform("MacIntel");
    let recorded: string | null;
    try {
      recorded = keyboardEventToBinding(
        new KeyboardEvent("keydown", { key: "π", code: "KeyP", metaKey: true, altKey: true }),
      );
    } finally {
      restore();
    }
    const merged = mergeCommandDefinitionsWithOverrides(commandDefinitions, {});
    expect(findKeymapConflict(merged, "file.new", recorded ?? "", "mac")).toBe("workspace.switch");
  });

  it("normalizes persisted override records", () => {
    expect(
      normalizeCommandBindingOverrides({
        "file.save": { mac: "Cmd+Shift+S", windows: 1 },
        invalid: "x",
      }),
    ).toEqual({ "file.save": { mac: "Cmd+Shift+S" } });
  });

  it("formats bindings for display on macOS", () => {
    const restore = mockNavigatorPlatform("MacIntel");
    expect(formatBindingForDisplay("Cmd+Shift+S")).toBe("⇧⌘S");
    expect(formatBindingForDisplay("Cmd+Shift+]")).toBe("⇧⌘]");
    expect(formatBindingForDisplay("Cmd+Alt+Shift+Ctrl+K")).toBe("⌃⌥⇧⌘K");
    expect(formatBindingForDisplay("Shift+Cmd+Alt+1")).toBe("⌥⇧⌘1");
    expect(formatBindingForDisplay("Ctrl+Shift+Tab")).toBe("⌃⇧Tab");
    expect(formatBindingForDisplay("Cmd++")).toBe("⌘+");
    expect(formatBindingForDisplay("Shift+F3")).toBe("⇧F3");
    expect(formatBindingForDisplay("none")).toBe("None");
    restore();
  });

  it("keeps the written modifier order on Windows and Linux", () => {
    const restore = mockNavigatorPlatform("Win32");
    expect(formatBindingForDisplay("Ctrl+Shift+S")).toBe("Ctrl+Shift+S");
    restore();
  });
});
