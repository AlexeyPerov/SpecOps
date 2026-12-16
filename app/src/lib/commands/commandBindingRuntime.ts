import type { AppCommandId, CommandBindingOverrides } from "../domain/contracts";
import {
  chordPhysicalKey,
  currentKeymapPlatform,
  expandPlatformKeymaps,
  mergeCommandDefinitionsWithOverrides,
  type KeymapPlatform,
} from "./commandBindings";
import { commandDefinitions } from "./definitions";

let effectiveDefinitions = commandDefinitions;
const keymapCache = new Map<KeymapPlatform, Record<string, AppCommandId>>();

export function setCommandBindingOverrides(overrides: CommandBindingOverrides): void {
  effectiveDefinitions = mergeCommandDefinitionsWithOverrides(commandDefinitions, overrides);
  keymapCache.clear();
}

export function resetCommandBindingOverrides(): void {
  setCommandBindingOverrides({});
}

/** Token → command for the current platform's bindings (defaults plus overrides). */
export function getKeyBindingsByPlatform(): Readonly<Record<string, AppCommandId>> {
  const platform = currentKeymapPlatform();
  let keymap = keymapCache.get(platform);
  if (!keymap) {
    keymap = expandPlatformKeymaps(effectiveDefinitions, platform);
    keymapCache.set(platform, keymap);
  }
  return keymap;
}

/**
 * The app command bound to a keydown (the current platform's bindings, defaults
 * plus user overrides), or null.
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
  const keymap = getKeyBindingsByPlatform();
  const resolve = (key: string): AppCommandId | null =>
    keymap[[...modifiers, key].join("+")] ?? null;

  const key = event.key.toLowerCase();
  const command = resolve(key);
  if (command) {
    return command;
  }
  const physical = chordPhysicalKey(event);
  return physical && physical !== key ? resolve(physical) : null;
}
