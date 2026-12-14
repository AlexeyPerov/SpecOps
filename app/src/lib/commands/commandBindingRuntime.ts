import type { AppCommandId, CommandBindingOverrides } from "../domain/contracts";
import {
  chordPhysicalKey,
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
 *
 * The reported character is tried first, so letters follow the keyboard
 * layout (Cmd+Z is the key labelled Z on AZERTY or Dvorak). When it matches
 * nothing, the chord's physical key is tried: Option turns Cmd+Alt+P into "π"
 * on macOS and Shift turns Ctrl+Shift+[ into "{", see `chordPhysicalKey`.
 */
export function keymapCommandForEvent(event: KeyboardEvent): AppCommandId | null {
  const modifiers = [
    event.metaKey ? "Meta" : event.ctrlKey ? "Ctrl" : "",
    event.shiftKey ? "Shift" : "",
    event.altKey ? "Alt" : "",
  ].filter(Boolean);
  const resolve = (key: string): AppCommandId | null =>
    keyBindingsByPlatform[[...modifiers, key].join("+")] ?? null;

  const key = event.key.toLowerCase();
  const command = resolve(key);
  if (command) {
    return command;
  }
  const physical = chordPhysicalKey(event);
  return physical && physical !== key ? resolve(physical) : null;
}
