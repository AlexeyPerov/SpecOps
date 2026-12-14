import type { AppCommandId, CommandBindingOverrides } from "../domain/contracts";
import {
  expandPlatformKeymaps,
  mergeCommandDefinitionsWithOverrides,
} from "./commandBindings";
import { commandDefinitions } from "./definitions";

let keyBindingsByPlatform = expandPlatformKeymaps(commandDefinitions);

export function setCommandBindingOverrides(overrides: CommandBindingOverrides): void {
  keyBindingsByPlatform = expandPlatformKeymaps(
    mergeCommandDefinitionsWithOverrides(commandDefinitions, overrides),
  );
}

export function resetCommandBindingOverrides(): void {
  setCommandBindingOverrides({});
}

export function getKeyBindingsByPlatform(): Readonly<Record<string, AppCommandId>> {
  return keyBindingsByPlatform;
}

/**
 * The app command bound to a keydown (defaults plus user overrides), or null.
 * The window keymap and the editor's app-chord guard both resolve chords here,
 * so they always agree on which chords belong to app commands.
 */
export function keymapCommandForEvent(event: KeyboardEvent): AppCommandId | null {
  const token = [
    event.metaKey ? "Meta" : event.ctrlKey ? "Ctrl" : "",
    event.shiftKey ? "Shift" : "",
    event.altKey ? "Alt" : "",
    event.key.toLowerCase(),
  ]
    .filter(Boolean)
    .join("+");

  return keyBindingsByPlatform[token] ?? null;
}
